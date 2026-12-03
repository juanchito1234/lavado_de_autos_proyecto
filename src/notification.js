import { Kafka, logLevel } from "kafkajs";
import { pool, transaction } from "./db.js";
import { chunks } from "./core.js";
import { reconcile } from "./payment.js";
const topics = [
  "booking-events",
  "payment-events",
  "notification-events",
  "report-events",
];
const captions = {
  BookingCreated: "Reserva registrada. Puedes pagar desde Mis reservas.",
  BookingConfirmed: "Tu reserva está confirmada.",
  BookingRescheduled: "Se modificó la hora de la cita.",
  BookingUpdated: "La atención cambió de estado.",
  BookingCancelled: "Cita cancelada.",
  ScheduleChanged:
    "Cambió el horario o la capacidad del lavadero. Revisa tu cita.",
  PaymentFailed:
    "El pago falló o venció. Puedes reintentar desde Mis reservas.",
  PaymentSucceeded: "Recibimos tu pago.",
};
export async function enqueue(
  d,
  key,
  chat,
  body,
  runAt = new Date(),
  booking = null,
  reminder = false,
) {
  if (chat)
    await d.query(
      "INSERT INTO notification(tenant_id,key,chat,body,run_at,booking_id,reminder) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING",
      [d.tenant, key, chat, body, runAt, booking, reminder],
    );
}
export async function consume(d, msg) {
  if (msg.event === "ReportReady") {
    const u = await d.one(
      "SELECT telegram_id FROM app_user JOIN user_role ON user_id=id WHERE id=$1 AND active AND consent_at IS NOT NULL AND name IN ('OWNER','ADMIN')",
      [msg.payload.requested_by],
    );
    await enqueue(d, msg.id, u?.telegram_id, "REPORT:" + msg.payload.report_id);
    return;
  }
  const title = captions[msg.event];
  if (!title) return;
  const { parseBookingMessage, buildPaymentNotice } = await import(
    "./events.js"
  );
  (msg.event.startsWith("Payment") ? buildPaymentNotice : parseBookingMessage)(
    msg,
  );
  const b = await d.one(
    "SELECT b.*,u.telegram_id,u.active,u.consent_at FROM booking b JOIN app_user u ON u.id=b.client_id WHERE b.id=$1",
    [msg.payload.booking_id],
  );
  if (!b) return;
  const when = new Date(msg.payload.start_time || b.start_time).toLocaleString(
      "es-CO",
      { timeZone: "America/Bogota" },
    ),
    body =
      title +
      "\n" +
      when +
      " · " +
      (msg.payload.status || b.status) +
      (msg.event === "BookingCancelled"
        ? " · Penalización COP " + Number(msg.payload.fee_cents) / 100
        : "");
  if (b.active && b.consent_at)
    await enqueue(d, msg.id, b.telegram_id, body, new Date(), b.id);
  if (msg.event === "BookingCancelled") {
    for (const u of await d.query(
      "SELECT telegram_id FROM app_user JOIN user_role ON user_id=id WHERE active AND consent_at IS NOT NULL AND name IN ('EMPLOYEE','OWNER','ADMIN') AND id<>$1",
      [b.client_id],
    ))
      await enqueue(d, msg.id + u.telegram_id, u.telegram_id, body);
  }
  if (
    ["BookingCreated", "BookingRescheduled", "BookingCancelled"].includes(
      msg.event,
    )
  ) {
    await d.query(
      "DELETE FROM notification WHERE booking_id=$1 AND reminder AND sent_at IS NULL",
      [b.id],
    );
    const reminder = new Date(Date.parse(b.start_time) - 3600000);
    if (
      reminder > Date.now() &&
      b.active &&
      b.consent_at &&
      ["PENDING", "CONFIRMED"].includes(b.status)
    )
      await enqueue(
        d,
        "reminder:" + b.id + ":" + reminder.toISOString(),
        b.telegram_id,
        "Tu reserva comienza en una hora.",
        reminder,
        b.id,
        true,
      );
  }
}
export async function telegram(method, body) {
  const r = await fetch(
    "https://api.telegram.org/bot" + process.env.BOT_TOKEN + "/" + method,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    },
  );
  if (!r.ok) throw Error("Telegram " + r.status);
  return r.json();
}
export async function deliver(d) {
  const rows = await d.query(
    "SELECT * FROM notification WHERE sent_at IS NULL AND run_at<=now() ORDER BY run_at LIMIT 10 FOR UPDATE SKIP LOCKED",
  );
  for (const n of rows) {
    try {
      const u = await d.one(
        "SELECT u.id,r.name FROM app_user u JOIN user_role r ON r.user_id=u.id WHERE telegram_id=$1 AND active AND consent_at IS NOT NULL",
        [n.chat],
      );
      if (
        u &&
        n.body.startsWith("REPORT:") &&
        ["OWNER", "ADMIN"].includes(u.name)
      ) {
        const { deliverReport } = await import("./reports.js");
        await deliverReport(d, n, u);
      } else if (u && !n.body.startsWith("REPORT:")) {
        const valid =
          !n.reminder ||
          (await d.one(
            "SELECT 1 FROM booking WHERE id=$1 AND status IN ('PENDING','CONFIRMED') AND start_time>now()",
            [n.booking_id],
          ));
        if (valid)
          for (const text of chunks(n.body))
            await telegram("sendMessage", { chat_id: n.chat, text });
      }
      await d.query("UPDATE notification SET sent_at=now() WHERE key=$1", [
        n.key,
      ]);
    } catch {
      await d.query(
        "UPDATE notification SET attempts=attempts+1,run_at=now()+least(3600,30*(attempts+1))*interval '1 second' WHERE key=$1",
        [n.key],
      );
    }
  }
}
export async function eachTenant(fn) {
  for (const t of (await pool.query("SELECT id FROM tenant_registry")).rows) {
    try {
      await transaction(t.id, fn);
    } catch (e) {
      console.error(JSON.stringify({ worker: true, error: e.code || e.name }));
    }
  }
}
function timer(ms, work) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await work();
    } catch (e) {
      console.error(JSON.stringify({ worker: true, error: e.code || e.name }));
    } finally {
      running = false;
    }
  };
  setInterval(run, ms);
  void run();
}
export async function workers(
  domain,
  { makeKafka = (options) => new Kafka(options), schedule = timer } = {},
) {
  if (domain === "reporting") {
    const { monthly } = await import("./subscriptions.js");
    const { purgeReports } = await import("./downloads.js");
    const { storage } = await import("./reports.js");
    schedule(3600000, () =>
      eachTenant(async (d) => {
        await monthly(d);
        await purgeReports(d, storage);
      }),
    );
    return;
  }
  if (domain === "payment") {
    schedule(60000, () => eachTenant(reconcile));
    return;
  }
  if (domain === "audit") {
    schedule(3600000, () =>
      eachTenant(async (d) => {
        await d.query(
          "DELETE FROM audit_log WHERE timestamp<now()-interval '1 year'",
        );
        await d.query("DELETE FROM refresh_session WHERE expires_at<now()");
        await d.query(
          "DELETE FROM notification WHERE sent_at<now()-interval '7 days'",
        );
      }),
    );
    return;
  }
  if (domain !== "notification") return;
  const kafka = makeKafka({
    clientId: "turnolavado",
    brokers: process.env.KAFKA_BROKERS.split(","),
    ssl: process.env.KAFKA_TLS === "true",
    sasl: process.env.KAFKA_USER
      ? {
          mechanism: "scram-sha-512",
          username: process.env.KAFKA_USER,
          password: process.env.KAFKA_PASSWORD,
        }
      : undefined,
    logLevel: logLevel.ERROR,
  });
  const admin = kafka.admin();
  await admin.connect();
  await admin.createTopics({
    topics: topics.map((topic) => ({
      topic,
      numPartitions: 3,
      replicationFactor: Number(process.env.KAFKA_REPLICATION || 1),
    })),
  });
  await admin.disconnect();
  const producer = kafka.producer(),
    consumer = kafka.consumer({ groupId: "turnolavado-notifications-v1" });
  await producer.connect();
  await consumer.connect();
  await consumer.subscribe({ topics, fromBeginning: true });
  await consumer.run({
    eachMessage: async ({ message }) => {
      const msg = JSON.parse(message.value.toString());
      await transaction(msg.tenant_id, (d) => consume(d, msg));
    },
  });
  schedule(1000, () =>
    eachTenant(async (d) => {
      await d.lock();
      const rows = await d.query(
        "SELECT * FROM outbox WHERE published_at IS NULL ORDER BY created_at,id LIMIT 40",
      );
      for (const r of rows) {
        await producer.send({
          topic: r.topic,
          messages: [{ key: d.tenant, value: JSON.stringify(r) }],
        });
        await d.query("UPDATE outbox SET published_at=now() WHERE id=$1", [
          r.id,
        ]);
      }
    }),
  );
  schedule(3000, () => eachTenant(deliver));
}
