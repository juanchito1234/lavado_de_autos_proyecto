import { MessageConsumerPact, Matchers } from "@pact-foundation/pact";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPaymentNotice, parseBookingMessage } from "../src/events.js";
import { tmpdir } from "node:os";
import path from "node:path";
import { mkdirSync } from "node:fs";
const dir = process.env.PACT_DIR || path.join(tmpdir(), "turnolavado-pacts");
mkdirSync(dir, { recursive: true });
for (const [provider, event, fn] of [
  ["Booking", "BookingCreated", parseBookingMessage],
  ["Payment", "PaymentSucceeded", buildPaymentNotice],
]) {
  test(
    provider + " entrega el contrato de eventos a Notification",
    async () => {
      const p = new MessageConsumerPact({
        consumer: "Notification",
        provider,
        dir,
      });
      const example = {
        id: "a4a33bd0-dead-4222-aaaa-ed8c18d81111",
        tenant_id: "b4a33bd0-dead-4222-aaaa-ed8c18d81111",
        event,
        payload: { booking_id: "c4a33bd0-dead-4222-aaaa-ed8c18d81111" },
      };
      await p
        .expectsToReceive(event)
        .withContent({
          id: Matchers.uuid(example.id),
          tenant_id: Matchers.uuid(example.tenant_id),
          event,
          payload: { booking_id: Matchers.uuid(example.payload.booking_id) },
        })
        .verify(async (message) => {
          assert.equal(
            fn(message.contents).booking_id,
            example.payload.booking_id,
          );
        });
    },
  );
}
