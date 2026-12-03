import jwt from "jsonwebtoken";
import { GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { ensure } from "./core.js";
import { transaction } from "./db.js";
export function downloadUrl(tenant, user, id) {
  const token = jwt.sign({ tenant, user, id }, process.env.JWT_SECRET, {
    algorithm: "HS256",
    issuer: "turnolavado-download",
    audience: "report",
    expiresIn: 600,
  });
  return process.env.PUBLIC_URL + "/downloads/" + token;
}
export async function streamReport(token, res, storage) {
  let grant;
  try {
    grant = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: "turnolavado-download",
      audience: "report",
    });
  } catch {
    ensure(false, 403, "Enlace vencido o inválido.");
  }
  const r = await transaction(grant.tenant, (d) =>
    d.one(
      "SELECT object_key FROM report_request q JOIN app_user u ON u.id=q.requested_by JOIN user_role r ON r.user_id=u.id WHERE q.id=$1 AND u.id=$2 AND u.active AND u.consent_at IS NOT NULL AND r.name IN ('OWNER','ADMIN')",
      [grant.id, grant.user],
    ),
  );
  ensure(r, 404, "El informe ya no está disponible.");
  const file = await storage.send(
    new GetObjectCommand({ Bucket: process.env.S3_BUCKET, Key: r.object_key }),
  );
  res.set({
    "content-type": "application/pdf",
    "content-disposition": "attachment; filename=informe.pdf",
    "cache-control": "private, no-store",
    "referrer-policy": "no-referrer",
  });
  file.Body.on("error", () => res.destroy());
  file.Body.pipe(res);
}
export async function purgeReports(d, storage) {
  for (const r of await d.query(
    "SELECT * FROM report_request WHERE created_at<now()-interval '1 day' LIMIT 100 FOR UPDATE SKIP LOCKED",
  )) {
    await storage.send(
      new DeleteObjectCommand({
        Bucket: process.env.S3_BUCKET,
        Key: r.object_key,
      }),
    );
    await d.query("DELETE FROM report_request WHERE id=$1", [r.id]);
  }
}
