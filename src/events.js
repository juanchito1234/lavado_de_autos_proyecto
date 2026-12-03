import { ensure } from "./core.js";
export function parseBookingMessage(message) {
  ensure(
    message.payload?.booking_id && message.tenant_id && message.id,
    400,
    "Evento de reserva incompleto.",
  );
  return message.payload;
}
export function buildPaymentNotice(message) {
  ensure(
    ["PaymentSucceeded", "PaymentFailed"].includes(message.event),
    400,
    "Evento de pago inválido.",
  );
  return parseBookingMessage(message);
}
