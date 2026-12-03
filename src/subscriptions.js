import { identitySQL } from "./db.js";
import { reporting } from "./reports.js";
export async function subscription(d, b, u) {
  if (b.enabled)
    await d.query(
      "INSERT INTO report_subscription(tenant_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [d.tenant, u.id],
    );
  else
    await d.query("DELETE FROM report_subscription WHERE user_id=$1", [u.id]);
  return { enabled: b.enabled };
}
export async function monthly(d) {
  const period = await d.one(
    "SELECT (date_trunc('month',now() AT TIME ZONE 'America/Bogota')-interval '1 month')::date::text AS from,(date_trunc('month',now() AT TIME ZONE 'America/Bogota')-interval '1 day')::date::text AS to",
  );
  for (const row of await d.query(
    "SELECT * FROM report_subscription WHERE last_month IS DISTINCT FROM $1 FOR UPDATE SKIP LOCKED",
    [period.from],
  )) {
    const u = await d.one(
      identitySQL +
        "u.id=$1 AND r.name IN ('OWNER','ADMIN') AND u.consent_at IS NOT NULL",
      [row.user_id],
    );
    if (u) await reporting.report(d, period, u);
    await d.query(
      "UPDATE report_subscription SET last_month=$1 WHERE user_id=$2",
      [period.from, row.user_id],
    );
  }
}
