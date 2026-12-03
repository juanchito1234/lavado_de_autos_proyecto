import Stripe from "stripe";
import { ensure } from "./core.js";
import { emit, transaction } from "./db.js";
import { getBooking, record } from "./booking.js";
let client,
  failures = 0,
  until = 0;
function stripe() {
  return (client ??= new Stripe(process.env.STRIPE_SECRET, {
    timeout: 7000,
    maxNetworkRetries: 1,
  }));
}
async function remote(fn) {
  ensure(Date.now() >= until, 503, "La pasarela está temporalmente ocupada.");
  try {
    const result = await fn();
    failures = 0;
    return result;
  } catch (e) {
    if (++failures >= 3) {
      until = Date.now() + 30000;
      failures = 0;
    }
    throw Object.assign(
      new Error("La pasarela no respondió. Puedes reintentar."),
      { status: 502, code: "PAYMENT_UNAVAILABLE" },
    );
  }
}
export function checkoutAmount(booking) {
  ensure(
    booking.status === "PENDING" &&
      Number.isSafeInteger(booking.price_cents) &&
      booking.price_cents > 0,
    409,
    "La reserva no tiene un importe pendiente válido.",
  );
  return booking.price_cents;
}
export const payment = {
  async pay(d, b, u, p) {
    await d.lock();
    const booking = await getBooking(d, p.bookingId, u, true);
    ensure(
      booking.client_id === u.id &&
        booking.status === "PENDING" &&
        Date.parse(booking.start_time) > Date.now(),
      409,
      "La reserva no admite pago.",
    );
    let pay = await d.one(
      "SELECT * FROM payment WHERE booking_id=$1 AND status NOT IN ('FAILED','EXPIRED')",
      [booking.id],
    );
    if (pay?.url && pay.status === "INITIATED")
      return { url: pay.url, status: pay.status };
    // Stable retry key even when provider succeeds but database commit fails.
    const attempt = await d.one(
      "SELECT count(*) AS n FROM payment WHERE booking_id=$1",
      [booking.id],
    );
    const session = await remote(() =>
      stripe().checkout.sessions.create(
        {
          mode: "payment",
          payment_method_types: ["card"],
          client_reference_id: booking.id,
          metadata: { tenant_id: d.tenant, booking_id: booking.id },
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: "cop",
                unit_amount: checkoutAmount(booking),
                product_data: { name: "Reserva de lavado" },
              },
            },
          ],
          success_url: process.env.TELEGRAM_URL,
          cancel_url: process.env.TELEGRAM_URL,
        },
        { idempotencyKey: "checkout-" + booking.id + "-" + attempt.n },
      ),
    );
    pay = await d.one(
      "INSERT INTO payment(tenant_id,booking_id,provider_tx_id,url,status,amount_cents) VALUES($1,$2,$3,$4,'INITIATED',$5) RETURNING url,status",
      [d.tenant, booking.id, session.id, session.url, booking.price_cents],
    );
    return pay;
  },
};
export async function settle(d, session, event) {
  await d.lock();
  const p = await d.one(
    "SELECT * FROM payment WHERE provider_tx_id=$1 FOR UPDATE",
    [session.id],
  );
  ensure(p, 503, "Pago pendiente de conciliación.");
  if (p.status !== "INITIATED") return;
  if (
    event === "checkout.session.expired" ||
    event === "checkout.session.async_payment_failed"
  ) {
    await d.query("UPDATE payment SET status=$2 WHERE id=$1", [
      p.id,
      event.endsWith("expired") ? "EXPIRED" : "FAILED",
    ]);
    await emit(d, "payment-events", "PaymentFailed", {
      booking_id: p.booking_id,
    });
    return;
  }
  if (session.payment_status !== "paid") return;
  ensure(
    session.amount_total === p.amount_cents &&
      session.currency === "cop" &&
      session.metadata.booking_id === p.booking_id,
    409,
    "Datos de pago inconsistentes.",
  );
  await d.query("UPDATE payment SET status='SUCCESS',intent=$2 WHERE id=$1", [
    p.id,
    session.payment_intent,
  ]);
  const booking = await d.one("SELECT * FROM booking WHERE id=$1 FOR UPDATE", [
    p.booking_id,
  ]);
  if (booking.status === "PENDING")
    await record(
      d,
      await d.one(
        "UPDATE booking SET status='CONFIRMED' WHERE id=$1 RETURNING *",
        [booking.id],
      ),
      "BookingConfirmed",
    );
  await emit(d, "payment-events", "PaymentSucceeded", {
    booking_id: booking.id,
  });
}
export async function webhook(raw, signature) {
  let e;
  try {
    e = stripe().webhooks.constructEvent(
      raw,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET,
    );
  } catch {
    ensure(false, 400, "Firma de pago inválida.");
  }
  if (
    [
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "checkout.session.expired",
      "checkout.session.async_payment_failed",
    ].includes(e.type)
  ) {
    const s = e.data.object;
    await transaction(s.metadata.tenant_id, (d) => settle(d, s, e.type));
  }
  return { received: true };
}
export async function reconcile(d) {
  const rows = await d.query(
    "SELECT p.*,b.status AS booking_status,b.fee_cents FROM payment p JOIN booking b ON b.id=p.booking_id WHERE p.status='INITIATED' OR (p.status='SUCCESS' AND b.status='CANCELLED' AND refunded_cents<amount_cents-b.fee_cents) ORDER BY p.checked_at NULLS FIRST,p.id LIMIT 100",
  );
  for (const p of rows) {
    await d.query("UPDATE payment SET checked_at=now() WHERE id=$1", [p.id]);
    if (p.status === "INITIATED") {
      const s = await remote(() =>
        stripe().checkout.sessions.retrieve(p.provider_tx_id),
      );
      if (p.booking_status === "CANCELLED" && s.status === "open")
        await remote(() => stripe().checkout.sessions.expire(s.id));
      else
        await settle(
          d,
          s,
          s.status === "expired"
            ? "checkout.session.expired"
            : "checkout.session.completed",
        );
    } else {
      const amount = p.amount_cents - p.fee_cents;
      await remote(() =>
        stripe().refunds.create(
          { payment_intent: p.intent, amount },
          { idempotencyKey: "refund-" + p.id + "-" + amount },
        ),
      );
      await d.query("UPDATE payment SET refunded_cents=$2 WHERE id=$1", [
        p.id,
        amount,
      ]);
    }
  }
}
