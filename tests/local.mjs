import { test } from "node:test";
import { setup } from "./harness.js";
import { scenario } from "./scenario.mjs";
test("Migraciones, aislamiento RLS, usuarios, agenda, pagos, notificaciones y PDF", async () => {
  const h = await setup();
  try {
    await scenario(h.run);
  } finally {
    await h.pg.close();
  }
});
