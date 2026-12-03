import { test } from "node:test";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import { readFileSync, readdirSync } from "node:fs";
import { scenario } from "./scenario.mjs";
test("PostgreSQL real con rol sin BYPASSRLS y concurrencia", async () => {
  const box = process.env.TEST_MIGRATION_URL
    ? {
        getConnectionUri: () => process.env.TEST_MIGRATION_URL,
        stop: async () => {},
      }
    : await new PostgreSqlContainer("postgres:16-alpine").start();
  const owner = new pg.Client({ connectionString: box.getConnectionUri() });
  await owner.connect();
  try {
    await owner.query("CREATE ROLE lavadero_app LOGIN PASSWORD 'local_test'");
    for (const f of readdirSync("db/migration").sort())
      await owner.query(readFileSync("db/migration/" + f, "utf8"));
    const url = new URL(box.getConnectionUri());
    url.username = "lavadero_app";
    url.password = "local_test";
    const app = new pg.Pool({ connectionString: url.href });
    const run = async (tenant, fn) => {
      const c = await app.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
        const d = {
          tenant,
          one: (s, a) => c.query(s, a).then((r) => r.rows[0]),
          query: (s, a) => c.query(s, a).then((r) => r.rows),
        };
        d.lock = () =>
          d.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
            tenant,
          ]);
        const out = await fn(d);
        await c.query("COMMIT");
        return out;
      } catch (e) {
        await c.query("ROLLBACK");
        throw e;
      } finally {
        c.release();
      }
    };
    try {
      const { tenant } = await scenario(run);
      const { booking } = await import("../src/booking.js");
      const attempts = await Promise.allSettled(
        Array.from({ length: 10 }, (_, i) =>
          run(tenant, async (d) => {
            const s = await d.one("SELECT * FROM pricing"),
              u = await d.one(
                "SELECT u.id FROM app_user u JOIN user_role r ON u.id=r.user_id WHERE r.name='OWNER'",
              );
            return booking.createBooking(
              d,
              {
                ...s,
                start_time: "2035-01-02T08:00:00-05:00",
                plate: "ABC12" + i,
              },
              u,
            );
          }),
        ),
      );
      if (attempts.filter((x) => x.status === "fulfilled").length !== 1)
        throw Error("Se esperaba exactamente una reserva.");
    } finally {
      await app.end();
    }
  } finally {
    await owner.end();
    await box.stop();
  }
});
