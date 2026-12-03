import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
export async function setup() {
  const pg = new PGlite();
  await pg.exec("CREATE ROLE lavadero_app");
  for (const f of readdirSync("db/migration").sort())
    await pg.exec(readFileSync("db/migration/" + f, "utf8"));
  await pg.exec("SET ROLE lavadero_app");
  async function run(tenant, fn) {
    return pg.transaction(async (c) => {
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      const d = {
        tenant,
        query: (sql, args = []) => c.query(sql, args).then((r) => r.rows),
        one: (sql, args = []) => c.query(sql, args).then((r) => r.rows[0]),
      };
      d.lock = () =>
        d.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
          tenant,
        ]);
      return fn(d);
    });
  }
  return { pg, run };
}
