import { test } from "node:test";
import { MessageConsumerPact, Matchers } from "@pact-foundation/pact";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { checkoutAmount } from "../src/payment.js";
test("Booking proporciona a Payment una reserva pendiente con precio en centavos", async () => {
  const p = new MessageConsumerPact({
    consumer: "Payment",
    provider: "Booking",
    dir: process.env.PACT_DIR || path.join(tmpdir(), "turnolavado-pacts"),
  });
  await p
    .expectsToReceive("Reserva disponible para pagar")
    .withContent({
      id: Matchers.uuid("c4a33bd0-dead-4222-aaaa-ed8c18d81111"),
      price_cents: Matchers.integer(2500000),
      status: "PENDING",
    })
    .verify(async (msg) => {
      assert.equal(checkoutAmount(msg.contents), 2500000);
    });
});
