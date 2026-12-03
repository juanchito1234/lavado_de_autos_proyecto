import pg from "pg";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { ensure, hash, nonce } from "./core.js";
const env = process.env;
export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  max: Number(env.DB_POOL || 8),
});
export async function transaction(tenant, fn) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
    const db = {
      tenant,
      query: (sql, args = []) => c.query(sql, args).then((r) => r.rows),
      one: async (sql, args = []) => (await c.query(sql, args)).rows[0],
    };
    db.lock = () =>
      db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        tenant,
      ]);
    const value = await fn(db);
    await c.query("COMMIT");
    return value;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
export async function emit(d, topic, event, payload) {
  await d.query(
    "INSERT INTO outbox(tenant_id,topic,event,payload) VALUES($1,$2,$3,$4)",
    [d.tenant, topic, event, payload],
  );
}
export function audit(d, u, action, entity, id) {
  return d.query(
    "INSERT INTO audit_log(tenant_id,user_id,role,action,entity,entity_id) VALUES($1,$2,$3,$4,$5,$6)",
    [d.tenant, u?.id, u?.role || "SYSTEM", action, entity, id],
  );
}
export const identitySQL =
  "SELECT u.*, r.name AS role FROM app_user u JOIN user_role r ON (r.tenant_id,r.user_id)=(u.tenant_id,u.id) WHERE u.active AND ";
export async function issue(d, u) {
  const raw = d.tenant + "." + nonce();
  await d.query(
    "INSERT INTO refresh_session VALUES($1,$2,$3,now()+interval '14 days')",
    [d.tenant, u.id, hash(raw)],
  );
  return {
    access_token: jwt.sign(
      { tenant_id: d.tenant, role: u.role, v: u.version },
      env.JWT_SECRET,
      {
        algorithm: "HS256",
        subject: u.id,
        issuer: "turnolavado",
        expiresIn: "15m",
      },
    ),
    refresh_token: raw,
    expires_in: 900,
    tenant_id: d.tenant,
    role: u.role,
    user_id: u.id,
  };
}
export function claims(header) {
  try {
    return jwt.verify((header || "").replace(/^Bearer /, ""), env.JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: "turnolavado",
    });
  } catch {
    ensure(false, 401, "Sesión vencida o inválida.", "AUTH");
  }
}
export function uid() {
  return randomUUID();
}
