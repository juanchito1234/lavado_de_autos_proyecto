import { jest } from "@jest/globals";
import request from "supertest";
import { randomUUID } from "node:crypto";
import nock from "nock";
import Stripe from "stripe";
import { S3Client } from "@aws-sdk/client-s3";
import { setup } from "./harness.js";
import { pool, transaction } from "../src/db.js";
import { createApp } from "../src/main.js";
import { deliver, eachTenant, workers } from "../src/notification.js";
import { consume } from "../src/notification.js";
import { reconcile } from "../src/payment.js";
import { monthly } from "../src/subscriptions.js";
import { serveDelivery, deliverySummary } from "../src/grpc.js";
test("Contratos HTTP, pasarela firmada, reportes y entrega de notificaciones", async () => {
  Object.assign(process.env, {
    BOT_INTERNAL_SECRET: "verified",
    JWT_SECRET: "s".repeat(32),
    STRIPE_SECRET: "sk_test_dummy",
    PUBLIC_URL: "https://test.invalid",
    STRIPE_WEBHOOK_SECRET: "whsec_dummy",
    TELEGRAM_URL: "https://t.me/test",
    AWS_ACCESS_KEY_ID: "test",
    AWS_SECRET_ACCESS_KEY: "test",
    AWS_REGION: "us-east-1",
    S3_BUCKET: "reportes",
  });
  const h = await setup(),
    q = async (s, a) => h.pg.query(s, a),
    pg = jest
      .spyOn(pool, "connect")
      .mockResolvedValue({ query: q, release: () => {} }),
    pq = jest.spyOn(pool, "query").mockImplementation(q);
  const storage = jest.spyOn(S3Client.prototype, "send").mockResolvedValue({});
  const apps = {};
  for (const k of [
    "gateway",
    "auth",
    "tenant",
    "catalog",
    "booking",
    "payment",
    "reporting",
    "audit",
    "notification",
  ])
    apps[k] = await createApp(k);
  const prefix = "/api/v1",
    s = process.env.BOT_INTERNAL_SECRET;
  let grpc, fetchMock;
  try {
    await request(apps.gateway).get("/health").expect(200);
    await request(apps.gateway).get("/ready").expect(200);
    await request(apps.gateway).get("/metrics").expect(200);
    await request(apps.gateway).get("/openapi.json").expect(200);
    await request(apps.gateway).get("/missing").expect(404);
    const create = await request(apps.tenant)
      .post(prefix + "/tenants")
      .set("x-bot-secret", s)
      .send({ name: "Lavadero Río", telegram_id: "42", accepted: true })
      .expect(200);
    const tenant = create.body.tenant_id,
      base = prefix + "/tenants/" + tenant,
      owner = create.body.access_token;
    const api = (svc, method, path, b, token = owner) => {
      const req = request(apps[svc])
        [method](base + path)
        .set("authorization", "Bearer " + token);
      return b ? req.send(b) : req;
    };
    await api("tenant", "get", "").expect(200);
    await api("catalog", "post", "/catalog", {
      name: "Inválido",
      default_duration_min: 0,
    }).expect(400);
    await api("tenant", "patch", "", { name: "Río" }).expect(200);
    const user = (
      await api("tenant", "post", "/users", {
        telegram_id: "43",
        role: "CLIENT",
        full_name: "Ana",
        email: "ana@example.test",
        password: "pass_solo_prueba",
      }).expect(200)
    ).body;
    const login = await request(apps.auth)
      .post(prefix + "/auth/telegram")
      .set("x-bot-secret", s)
      .send({ tenant_id: tenant, telegram_id: "43", accepted: true })
      .expect(200);
    const token = login.body.access_token;
    await request(apps.auth)
      .post(prefix + "/auth/login")
      .send({
        tenant_id: tenant,
        email: "ana@example.test",
        password: "pass_solo_prueba",
      })
      .expect(200);
    await api("tenant", "get", "/users", null, token).expect(403);
    await api("tenant", "get", "/users?page=1&size=1").expect(200);
    await request(apps.gateway)
      .get(prefix + "/tenants/" + randomUUID())
      .set("authorization", "Bearer " + token)
      .expect(403);
    await request(apps.gateway)
      .get(base + "/bookings")
      .expect(401);
    const catalogue = (
      await api("catalog", "post", "/catalog", {
        name: "Lavado",
        default_duration_min: 30,
      }).expect(200)
    ).body;
    await api("catalog", "patch", "/catalog/" + catalogue.id, {
      description: "Exterior",
    }).expect(200);
    const veh = (
      await api("catalog", "post", "/vehicles", { type: "Furgón" }).expect(200)
    ).body;
    const selection = { service_id: catalogue.id, vehicle_type_id: veh.id };
    await api("catalog", "post", "/pricing", {
      ...selection,
      price_cents: 1500000,
    }).expect(200);
    await api("catalog", "put", "/schedule", {
      day_of_week: 2,
      open_time: "08:00",
      close_time: "18:00",
      max_staff: 1,
      max_positions: 1,
    }).expect(200);
    const a = (
      await api(
        "booking",
        "get",
        "/availability?" +
          new URLSearchParams({ ...selection, date: "2035-01-02" }),
      ).expect(200)
    ).body;
    const input = {
      ...selection,
      start_time: a.slots[0].start_time,
      plate: "ABC123",
      request_key: "55",
      expected_price_cents: 1500000,
    };
    const b = (
      await api("booking", "post", "/bookings", input, token).expect(200)
    ).body;
    expect(
      (await api("booking", "post", "/bookings", input, token).expect(200)).body
        .id,
    ).toBe(b.id);
    nock("https://api.stripe.com")
      .post("/v1/checkout/sessions")
      .reply(400, { error: { message: "Simulación de indisponibilidad" } });
    await api(
      "payment",
      "post",
      "/bookings/" + b.id + "/pay",
      {},
      token,
    ).expect(502);
    const nextDay = await api(
      "booking",
      "get",
      "/availability?" +
        new URLSearchParams({ ...selection, date: "2035-01-03" }),
    );
    expect(nextDay.body.alternatives.length).toBeGreaterThan(0);
    const backend = apps.booking.listen(0, "127.0.0.1");
    await new Promise((resolve) => backend.once("listening", resolve));
    process.env.UPSTREAM_BOOKING = "http://127.0.0.1:" + backend.address().port;
    try {
      await request(apps.gateway)
        .get(base + "/bookings/" + b.id)
        .set("authorization", "Bearer " + token)
        .expect(200)
        .expect((r) => expect(r.body.id).toBe(b.id));
    } finally {
      delete process.env.UPSTREAM_BOOKING;
      await new Promise((resolve) => backend.close(resolve));
    }
    const checkout = {
      id: "cs_test",
      url: "https://checkout.stripe.com/test",
      payment_intent: "pi_test",
      metadata: { tenant_id: tenant, booking_id: b.id },
      payment_status: "paid",
      amount_total: 1500000,
      currency: "cop",
      status: "complete",
    };
    nock("https://api.stripe.com")
      .post("/v1/checkout/sessions")
      .reply(200, checkout);
    await api(
      "payment",
      "post",
      "/bookings/" + b.id + "/pay",
      {},
      token,
    ).expect(200);
    await api(
      "payment",
      "post",
      "/bookings/" + b.id + "/pay",
      {},
      token,
    ).expect(200);
    const raw = JSON.stringify({
      id: "evt_test",
      object: "event",
      type: "checkout.session.completed",
      data: { object: checkout },
    });
    const signature = Stripe.webhooks.generateTestHeaderString({
      payload: raw,
      secret: process.env.STRIPE_WEBHOOK_SECRET,
    });
    for (const sig of ["bad", signature, signature])
      await request(apps.payment)
        .post(prefix + "/payments/webhook")
        .set("Content-Type", "application/json")
        .set("stripe-signature", sig)
        .send(raw)
        .expect(sig === "bad" ? 400 : 200);
    await api(
      "booking",
      "patch",
      "/bookings/" + b.id,
      { status: "CANCELLED", accepted_fee_cents: 0 },
      token,
    ).expect(200);
    nock("https://api.stripe.com")
      .post("/v1/refunds")
      .reply(200, { id: "re_test" });
    await transaction(tenant, reconcile);
    const generated = await api(
      "reporting",
      "get",
      "/reports?from=2035-01-01&to=2035-01-31",
    ).expect(200);
    const { Readable } = await import("node:stream");
    storage.mockResolvedValueOnce({
      Body: Readable.from([Buffer.from("%PDF-test")]),
    });
    await request(apps.reporting)
      .get(new URL(generated.body.download_url).pathname)
      .expect("content-type", /pdf/)
      .expect(200);
    await request(apps.reporting).get("/downloads/invalid").expect(403);
    await api("reporting", "put", "/reports/subscription", {
      enabled: true,
    }).expect(200);
    await transaction(tenant, monthly);
    await api("reporting", "put", "/reports/subscription", {
      enabled: false,
    }).expect(200);
    await api("audit", "get", "/audit").expect(200);
    await api("audit", "get", "/incidents").expect(200);
    await transaction(tenant, async (d) => {
      for (const e of await d.query("SELECT * FROM outbox ORDER BY created_at"))
        await consume(d, e);
    });
    const originalFetch = globalThis.fetch;
    fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, opts) =>
        String(url).startsWith("https://api.telegram.org")
          ? new Response('{"ok":true}', { status: 200 })
          : originalFetch(url, opts),
      );
    storage.mockImplementation(async () => ({
      ContentLength: 16,
      Body: { transformToByteArray: async () => Buffer.from("%PDF-test") },
    }));
    await eachTenant(deliver);
    await transaction(tenant, async (d) =>
      expect(
        (await d.query("SELECT * FROM notification WHERE sent_at IS NOT NULL"))
          .length,
      ).toBeGreaterThan(2),
    );
    process.env.GRPC_BIND = "127.0.0.1:53561";
    process.env.NOTIFICATION_GRPC = process.env.GRPC_BIND;
    grpc = await serveDelivery();
    expect((await deliverySummary(tenant, b.id)).sent).toBeGreaterThan(0);
    const pending = [],
      published = [];
    let handle;
    const empty = async () => {},
      producer = { connect: empty, send: async (m) => published.push(m) },
      consumer = {
        connect: empty,
        subscribe: empty,
        run: async (opts) => {
          handle = opts.eachMessage;
        },
      };
    process.env.KAFKA_BROKERS = "local:9092";
    const deps = {
      makeKafka: () => ({
        admin: () => ({
          connect: empty,
          createTopics: empty,
          disconnect: empty,
        }),
        producer: () => producer,
        consumer: () => consumer,
      }),
      schedule: (ms, job) => pending.push(job),
    };
    for (const domain of ["notification", "reporting", "audit", "payment"])
      await workers(domain, deps);
    for (const work of pending) await work();
    expect(published.length).toBeGreaterThan(0);
    await handle({
      message: { value: Buffer.from(published[0].messages[0].value) },
    });
    await api("catalog", "delete", "/catalog/" + catalogue.id).expect(200);
    await api(
      "tenant",
      "post",
      "/users/" + user.id + "/consent",
      { accepted: false },
      token,
    ).expect(200);
    await api("tenant", "get", "/me", null, token).expect(401);
  } finally {
    grpc?.forceShutdown();
    delete process.env.NOTIFICATION_GRPC;
    fetchMock?.mockRestore();
    pg.mockRestore();
    pq.mockRestore();
    storage.mockRestore();
    nock.cleanAll();
    await h.pg.close();
  }
}, 90000);
