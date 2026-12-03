import { setup } from "./harness.js";
import { scenario } from "./scenario.mjs";
test("Recorrido de negocio y aislamiento con SQL de producción", async () => {
  const h = await setup();
  try {
    await scenario(h.run);
  } finally {
    await h.pg.close();
  }
}, 45000);
