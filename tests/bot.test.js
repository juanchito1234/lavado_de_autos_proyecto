import express from "express";
import request from "supertest";
import nock from "nock";
import { mountBot } from "../src/telegram.js";
const tenant = "fbb36502-20d8-4d8c-88ce-4e950cdfd281",
  svc = "fbb36502-20d8-4d8c-88ce-4e950cdfd282",
  vehicle = "fbb36502-20d8-4d8c-88ce-4e950cdfd283",
  book = "fbb36502-20d8-4d8c-88ce-4e950cdfd284";
test("Webhook simulado: consentimiento, catálogo, reserva, pago, cancelación y comandos", async () => {
  const app = express(),
    memory = new Map(),
    store = {
      get: (k) => memory.get(k),
      set: (k, v, o) => {
        if (o?.NX && memory.has(k)) return null;
        memory.set(k, v);
        return "OK";
      },
      del: (k) => memory.delete(k),
      eval: async (s, o) => memory.delete(o.keys[0]),
    };
  Object.assign(process.env, {
    BOT_TOKEN: "12345:dummy",
    BOT_INTERNAL_SECRET: "bot",
    TELEGRAM_WEBHOOK_SECRET: "hook",
    TELEGRAM_URL: "https://t.me/lavadobot",
    PUBLIC_URL: "https://example.test",
    API_BASE_URL: "http://turnolavado.test/api/v1",
  });
  mountBot(app, store);
  const sent = [];
  nock("https://api.telegram.org")
    .post("/bot12345:dummy/getMe")
    .replyWithError({ code: "ETIMEDOUT", message: "Connection timed out" });
  const tg = nock("https://api.telegram.org").persist();
  tg.post("/bot12345:dummy/getMe").reply(200, {
    ok: true,
    result: {
      id: 12345,
      is_bot: true,
      username: "lavadobot",
      first_name: "Lavado",
    },
  });
  tg.post("/bot12345:dummy/sendMessage").reply((_, body) => {
    sent.push(body.text);
    return [200, { ok: true, result: { message_id: 10 } }];
  });
  tg.post("/bot12345:dummy/answerCallbackQuery").reply(200, {
    ok: true,
    result: true,
  });
  const api = nock("http://turnolavado.test"),
    prefix = "/api/v1/tenants/" + tenant;
  api.post("/api/v1/auth/telegram").reply(200, {
    tenant_id: tenant,
    role: "CLIENT",
    user_id: svc,
    access_token: "test",
    refresh_token: "test",
  });
  const s = {
    id: svc,
    name: "Interior",
    default_duration_min: 30,
    prices: [{ vehicle_type_id: vehicle, price_cents: 2000000 }],
  };
  api.get(prefix + "/catalog").reply(200, [s]);
  api.get(prefix + "/vehicles").reply(200, [{ type: "Moto", id: vehicle }]);
  const slot = {
    start_time: "2035-01-02T13:00:00Z",
    end_time: "2035-01-02T13:30:00Z",
    available: true,
  };
  api
    .get(prefix + "/availability")
    .query(true)
    .reply(200, { slots: [slot], price_cents: 2000000 });
  const row = {
    id: book,
    ...slot,
    price_cents: 2000000,
    client_id: svc,
    status: "PENDING",
    service: "Interior",
  };
  api
    .post(
      prefix + "/bookings",
      (b) => b.plate === "ABC123" && b.expected_price_cents === 2000000,
    )
    .reply(200, row);
  api
    .post(prefix + "/bookings/" + book + "/pay")
    .twice()
    .reply(200, { url: "https://checkout.stripe.com/test" });
  api.get(prefix + "/bookings").reply(200, [row]);
  api.get(prefix + "/bookings/" + book).reply(200, row);
  api
    .patch(prefix + "/bookings/" + book, {
      status: "CANCELLED",
      accepted_fee_cents: 0,
    })
    .reply(200, { status: "CANCELLED" });
  let seq = 1;
  const chat = { type: "private", id: 43 },
    from = { id: 43, first_name: "Ana", is_bot: false };
  async function update(text, callback = false) {
    const message = { message_id: seq, date: 2000000000, chat, from, text };
    if (text.startsWith("/"))
      message.entities = [
        { type: "bot_command", offset: 0, length: text.split(" ")[0].length },
      ];
    const payload = callback
      ? { callback_query: { id: String(seq), data: text, from, message } }
      : { message };
    await request(app)
      .post("/telegram")
      .set("x-telegram-bot-api-secret-token", "hook")
      .send({ update_id: seq++, ...payload })
      .expect(200);
  }
  try {
    await request(app).post("/telegram").send({}).expect(403);
    await request(app).post("/telegram")
      .set("x-telegram-bot-api-secret-token", "hook")
      .send({ update_id: 0 })
      .expect(503);
    await update("/start " + tenant);
    await update("accept", true);
    await update("/menu");
    await update("Voy a hacer una reserva");
    expect(sent.at(-1)).toBe("Selecciona el tipo de vehículo.");
    await update("vehicle:0", true);
    await update("service:0", true);
    await update("mañana");
    await update("2035-01-02");
    await update("slot:0", true);
    await update("!");
    await update("abc123");
    await update("book", true);
    await update("/mis_reservas");
    await update("pay:" + book, true);
    await update("cancel:" + book, true);
    await update("cancel_yes", true);
    await update("/reportes");
    expect(api.pendingMocks()).toEqual([]);
    expect(sent).toContain("Reserva cancelada.");
    expect(sent.join(" ")).toMatch(/Completa el pago/);
  } finally {
    nock.cleanAll();
  }
}, 30000);
