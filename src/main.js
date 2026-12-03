import express from "express";
import { Readable } from "node:stream";
import { streamReport } from "./downloads.js";
import { storage } from "./reports.js";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { readFileSync } from "node:fs";
import path from "node:path";
import swagger from "swagger-ui-express";
import prom from "prom-client";
import { routes } from "./contracts.js";
import { uid, transaction, claims, identitySQL, audit, pool } from "./db.js";
import { ensure, legal, hash } from "./core.js";
import { identity } from "./identity.js";
import { catalog } from "./catalog.js";
import { booking } from "./booking.js";
import { payment, webhook } from "./payment.js";
import { subscription } from "./subscriptions.js";
import { serveDelivery } from "./grpc.js";
import { workers, enqueue } from "./notification.js";
import { reporting, auditing, alertOwners } from "./reports.js";
import { startRedis } from "./cache.js";
const prefix = "/api/v1",
  validate = new Ajv({ strict: false });
addFormats(validate);
const handlers = {
  ...identity,
  ...catalog,
  ...booking,
  ...payment,
  ...reporting,
  ...auditing,
  subscription,
  async notify(d, b, u, p, req) {
    ensure(
      req.get("x-bot-secret") === process.env.BOT_INTERNAL_SECRET &&
        !!process.env.BOT_INTERNAL_SECRET,
      403,
      "Solo para el bot.",
    );
    const recipient = await d.one(
      "SELECT telegram_id FROM app_user JOIN booking ON app_user.id=booking.client_id WHERE booking.id=$1 AND active AND consent_at IS NOT NULL",
      [b.booking_id],
    );
    ensure(recipient, 404, "Reserva no encontrada.");
    await enqueue(
      d,
      uid(),
      recipient.telegram_id,
      b.payload.text,
      new Date(),
      b.booking_id,
    );
    return { queued: true };
  },
};
prom.collectDefaultMetrics();
const latency = new prom.Histogram({
  name: "http_seconds",
  help: "Tiempo de respuesta",
  labelNames: ["domain", "status"],
  buckets: [0.1, 0.25, 0.5, 1, 2, 5, 10],
});
export async function createApp(domain) {
  const app = express();
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)
    throw Error("Configura JWT_SECRET (32 caracteres como mínimo).");
  const asyncRoute = (fn) => (req, res, next) =>
    Promise.resolve(fn(req, res)).catch(next);
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const end = latency.startTimer();
    res.on("finish", () => {
      end({ domain, status: res.statusCode });
      console.log(
        JSON.stringify({
          domain,
          method: req.method,
          status: res.statusCode,
          route: req.route?.path || "other",
        }),
      );
    });
    next();
  });
  app.get(
    "/metrics",
    asyncRoute(async (q, r) =>
      r.type(prom.register.contentType).send(await prom.register.metrics()),
    ),
  );
  app.get("/health", (q, r) => r.json({ ok: true }));
  app.get(
    "/ready",
    asyncRoute(async (q, r) => {
      await pool.query("SELECT 1");
      if (domain === "bot") {
        const response = await fetch(
          new URL("/health", process.env.API_BASE_URL || "http://gateway:8080"),
          { signal: AbortSignal.timeout(2200) },
        );
        ensure(response.ok, 503, "Gateway no disponible.");
      }
      r.json({ ready: true });
    }),
  );
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  function proxy(target) {
    return asyncRoute(async (req, res) => {
      const headers = {};
      for (const k of [
        "content-type",
        "authorization",
        "x-bot-secret",
        "stripe-signature",
        "x-telegram-bot-api-secret-token",
      ])
        if (req.get(k)) headers[k] = req.get(k);
      const origin =
        process.env["UPSTREAM_" + target.toUpperCase()] ||
        "http://" + target + ":8080";
      const r = await fetch(origin + req.originalUrl, {
        method: req.method,
        headers,
        body:
          req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
        signal: AbortSignal.timeout(60000),
      });
      if (req.path.startsWith("/downloads/") && r.ok) {
        res.type("application/pdf").set({
          "content-disposition": "attachment; filename=informe.pdf",
          "cache-control": "private, no-store",
          "referrer-policy": "no-referrer",
        });
        return Readable.fromWeb(r.body)
          .on("error", () => res.destroy())
          .pipe(res);
      }
      res
        .status(r.status)
        .type(r.headers.get("content-type") || "application/json")
        .send(Buffer.from(await r.arrayBuffer()));
    });
  }
  if (domain === "reporting")
    app.get(
      "/downloads/:token",
      asyncRoute((q, r) => streamReport(q.params.token, r, storage)),
    );
  if (domain === "gateway") {
    app.get("/downloads/:token", proxy("reporting"));
    app.use("/app", express.static(path.resolve("miniapp")));
    app.use(
      "/docs",
      swagger.serve,
      swagger.setup(JSON.parse(readFileSync("contracts/openapi.json"))),
    );
    app.get("/openapi.json", (q, r) =>
      r.sendFile(path.resolve("contracts/openapi.json")),
    );
    app.use(express.raw({ type: "*/*", limit: "5mb" }));
    app.post("/telegram", proxy("bot"));
    app.post(prefix + "/payments/webhook", proxy("payment"));
    for (const r of routes)
      app[r.method](
        prefix + r.path,
        async (q, s, n) => {
          try {
            if (r.roles.length) {
              const c = claims(q.get("authorization"));
              if (q.params.tenantId && q.params.tenantId !== c.tenant_id) {
                await transaction(c.tenant_id, async (d) => {
                  await audit(
                    d,
                    { id: c.sub, role: c.role },
                    "DENIED:tenant",
                    r.domain,
                    null,
                  );
                  const description =
                    "Intento de acceso a otro establecimiento";
                  await d.lock();
                  if (
                    !(await d.one(
                      "SELECT 1 FROM incident WHERE description=$1 AND created_at>=current_date",
                      [description],
                    ))
                  ) {
                    const i = await d.one(
                      "INSERT INTO incident(tenant_id,description) VALUES($1,$2) RETURNING id",
                      [d.tenant, description],
                    );
                    await alertOwners(d, i.id);
                  }
                }).catch(() => {});
                ensure(false, 403, "Acceso denegado.");
              }
            }
            n();
          } catch (e) {
            n(e);
          }
        },
        proxy(r.domain),
      );
  } else if (domain === "bot") {
    const { mountBot } = await import("./telegram.js");
    mountBot(app);
  } else {
    if (domain === "payment")
      app.post(
        prefix + "/payments/webhook",
        express.raw({ type: "application/json" }),
        asyncRoute(async (q, r) =>
          r.json(await webhook(q.body, q.get("stripe-signature"))),
        ),
      );
    app.use(express.json({ limit: "64kb" }));
    for (const route of routes.filter((x) => x.domain === domain)) {
      const check = validate.compile(route.schema);
      app[route.method](
        prefix + route.path,
        asyncRoute(async (req, res) => {
          const b = route.method === "get" ? req.query : req.body || {},
            p = req.params;
          ensure(check(b), 400, "Revisa los campos enviados.", "VALIDATION", {
            fields: check.errors?.map(
              (e) => e.instancePath || e.params.missingProperty,
            ),
          });
          for (const id of Object.values(p))
            ensure(uuid.test(id), 400, "Identificador inválido.");
          const c = route.roles.length
            ? claims(req.get("authorization"))
            : null;
          const tid =
            p.tenantId ||
            c?.tenant_id ||
            b.tenant_id ||
            (route.name === "refresh" ? b.refresh_token.split(".")[0] : uid());
          ensure(uuid.test(tid), 400, "Negocio inválido.");
          ensure(!c || c.tenant_id === tid, 403, "Acceso denegado.");
          const result = await transaction(tid, async (d) => {
            let u;
            if (c) {
              u = await d.one(identitySQL + "u.id=$1", [c.sub]);
              ensure(
                u && u.version === c.v && u.role === c.role,
                401,
                "Accede de nuevo.",
              );
              ensure(
                route.roles.includes(u.role),
                403,
                "Tu rol no permite esta operación.",
              );
              ensure(
                u.consent_hash === hash(legal),
                403,
                "Se requiere autorización de datos.",
              );
            }
            const out = await handlers[route.name](d, b, u, p, req);
            if (
              route.method !== "get" ||
              ["report", "audit", "profile"].includes(route.name)
            )
              await audit(
                d,
                u ||
                  (out?.user_id ? { id: out.user_id, role: out.role } : null),
                route.name,
                domain,
                p.bookingId || p.userId || out?.id || null,
              );
            return out;
          }).catch(async (e) => {
            if ([401, 403].includes(e.status) && c)
              await transaction(c.tenant_id, (d) =>
                audit(
                  d,
                  { id: c.sub, role: c.role },
                  "DENIED:" + route.name,
                  domain,
                  null,
                ),
              ).catch(() => {});
            throw e;
          });
          res.json(result);
        }),
      );
    }
  }
  app.use((q, r) =>
    r.status(404).json({
      error: { code: "NOT_FOUND", message: "Ruta desconocida.", details: {} },
    }),
  );
  app.use((e, req, res, next) => {
    const conflict = ["23505", "23P01"].includes(e.code),
      bad = ["23503", "23514", "22P02", "22007"].includes(e.code),
      status = e.status || (conflict ? 409 : bad ? 400 : 500);
    res.status(status).json({
      error: {
        code: e.code || "ERROR",
        message: conflict
          ? "El registro ya existe."
          : bad
            ? "Datos relacionados inválidos."
            : status >= 500
              ? "Servicio temporalmente no disponible."
              : e.message,
        details: e.details || {},
      },
    });
  });
  return app;
}
export async function start(domain = process.env.DOMAIN || "gateway") {
  const app = await createApp(domain);
  if (domain === "bot" || domain === "booking") startRedis();
  if (domain === "notification") await serveDelivery();
  await workers(domain);
  return app.listen(process.env.PORT || 8080, "0.0.0.0");
}
