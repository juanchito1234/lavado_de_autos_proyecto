import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import { downloadUrl } from "./downloads.js";
import { ensure } from "./core.js";
import { emit, uid } from "./db.js";
export const storage = new S3Client({
  region: process.env.AWS_REGION || "us-east-1",
  endpoint: process.env.S3_ENDPOINT || undefined,
  forcePathStyle: !!process.env.S3_ENDPOINT,
});
const ref = (key) => ({ Bucket: process.env.S3_BUCKET, Key: key });
const dateFmt = (t) =>
  new Date(t).toLocaleString("es-CO", { timeZone: "America/Bogota" });
// Integrate weekly capacity and dated overrides at each interval boundary.
export function capacityMinutes(weekly, overrides, from, to) {
  const minutes = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  let sum = 0;
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const dt = new Date(t),
      day = dt.toISOString().slice(0, 10),
      s = weekly.find((r) => r.day_of_week === dt.getUTCDay());
    if (!s) continue;
    const a = minutes(s.open_time),
      b = minutes(s.close_time),
      base = s.max_positions * s.max_staff;
    sum += (b - a) * base;
    for (const o of overrides.filter((o) => o.day === day)) {
      const width = Math.max(
        0,
        Math.min(b, minutes(o.end_time)) - Math.max(a, minutes(o.start_time)),
      );
      sum += width * (o.max_positions * o.max_staff - base);
    }
  }
  return sum;
}
export async function makePdf(name, from, to, rows, capacity) {
  const pdf = await PDFDocument.create(),
    font = await pdf.embedFont(StandardFonts.Helvetica);
  let page, y;
  const clean = (s) => String(s).replace(/[^\x20-\x7e\xa0-\xff]/g, "?");
  function newPage() {
    page = pdf.addPage([595, 842]);
    y = 794;
    page.drawText("TurnoLavado   /   Informe de operación", {
      x: 40,
      y,
      size: 15,
      font,
      color: rgb(0.05, 0.32, 0.31),
    });
    y -= 30;
  }
  function line(s, size = 10) {
    if (y < 50) newPage();
    page.drawText(clean(s).slice(0, 100), { x: 40, y, size, font });
    y -= 17;
  }
  newPage();
  line(name, 14);
  line(from + " a " + to + "  |  Bogotá");
  const count = {},
    cancelled = rows.filter((r) => r.status === "CANCELLED").length;
  let used = 0;
  for (const r of rows) {
    count[r.service] = (count[r.service] || 0) + 1;
    if (r.status !== "CANCELLED")
      used += (new Date(r.end_time) - new Date(r.start_time)) / 60000;
  }
  line("Reservas: " + rows.length + "    Cancelaciones: " + cancelled);
  line(
    "Ocupación programada: " +
      (capacity
        ? ((100 * used) / capacity).toFixed(1) + " %"
        : "Sin capacidad configurada") +
      "    Minutos reservados / disponibles: " +
      used +
      " / " +
      capacity,
  );
  line("Servicios por número de solicitudes", 12);
  for (const [s, n] of Object.entries(count).sort((a, b) => b[1] - a[1]))
    line(s + "   " + n);
  line("Agenda del período", 12);
  line(
    "Fecha y hora                  Servicio                  Estado                  Valor COP / penalización",
  );
  for (const r of rows)
    line(
      dateFmt(r.start_time) +
        "   " +
        r.service.slice(0, 18) +
        "   " +
        r.status +
        "   " +
        r.price_cents / 100 +
        " / " +
        r.fee_cents / 100,
      9,
    );
  return Buffer.from(await pdf.save());
}
export const reporting = {
  async report(d, b, u) {
    ensure(
      b.to >= b.from && Date.parse(b.to) - Date.parse(b.from) <= 366 * 86400000,
      400,
      "Selecciona hasta un año.",
    );
    const rows = await d.query(
      "SELECT b.*,s.name AS service FROM booking b JOIN service_catalog s ON b.service_id=s.id WHERE (start_time AT TIME ZONE 'America/Bogota')::date BETWEEN $1 AND $2 ORDER BY start_time",
      [b.from, b.to],
    );
    const capacity = capacityMinutes(
      await d.query("SELECT * FROM schedule"),
      await d.query(
        "SELECT *,date::text AS day FROM capacity_slot WHERE date BETWEEN $1 AND $2",
        [b.from, b.to],
      ),
      b.from,
      b.to,
    );
    const file = await makePdf(
        (await d.one("SELECT name FROM tenant")).name,
        b.from,
        b.to,
        rows,
        capacity,
      ),
      id = uid(),
      key = d.tenant + "/" + id + ".pdf";
    await storage.send(
      new PutObjectCommand({
        ...ref(key),
        Body: file,
        ContentType: "application/pdf",
      }),
    );
    await d.query(
      "INSERT INTO report_request(tenant_id,id,requested_by,object_key) VALUES($1,$2,$3,$4)",
      [d.tenant, id, u.id, key],
    );
    await emit(d, "report-events", "ReportReady", {
      report_id: id,
      requested_by: u.id,
    });
    return {
      report_id: id,
      status: "READY",
      download_url: downloadUrl(d.tenant, u.id, id),
    };
  },
};
export async function deliverReport(d, n, u) {
  const report = await d.one(
    "SELECT object_key FROM report_request WHERE id=$1 AND requested_by=$2",
    [n.body.slice(7), u.id],
  );
  if (!report) return;
  const cmd = new GetObjectCommand(ref(report.object_key)),
    file = await storage.send(cmd);
  if (file.ContentLength > 5 * 1024 * 1024) {
    file.Body.destroy();
    const { telegram } = await import("./notification.js");
    await telegram("sendMessage", {
      chat_id: n.chat,
      text: downloadUrl(d.tenant, u.id, n.body.slice(7)),
    });
    return;
  }
  const form = new FormData();
  form.set("chat_id", n.chat);
  form.set(
    "document",
    new Blob([await file.Body.transformToByteArray()], {
      type: "application/pdf",
    }),
    "informe.pdf",
  );
  const result = await fetch(
    "https://api.telegram.org/bot" + process.env.BOT_TOKEN + "/sendDocument",
    { method: "POST", body: form, signal: AbortSignal.timeout(20000) },
  );
  ensure(result.ok, 502, "Telegram no recibió el informe.");
}
export const auditing = {
  audit: (d, b) =>
    d.query(
      "SELECT * FROM audit_log WHERE ($1::date IS NULL OR timestamp>=($1::date::timestamp AT TIME ZONE 'America/Bogota')) AND ($2::date IS NULL OR timestamp<(($2::date+1)::timestamp AT TIME ZONE 'America/Bogota')) AND ($3::text IS NULL OR entity=$3) AND ($4::uuid IS NULL OR entity_id=$4) ORDER BY timestamp DESC LIMIT 1000",
      [b.from, b.to, b.entity, b.entity_id],
    ),
  incidents: (d) => d.query("SELECT * FROM incident ORDER BY created_at DESC"),
  async incident(d, b) {
    const r = await d.one(
      "INSERT INTO incident(tenant_id,description) VALUES($1,$2) RETURNING *",
      [d.tenant, b.description],
    );
    await alertOwners(d, r.id);
    return r;
  },
  async recordFiling(d, b, u, p) {
    const r = await d.one(
      "UPDATE incident SET reference=$2,filed_at=now() WHERE id=$1 RETURNING *",
      [p.incidentId, b.reference],
    );
    ensure(r, 404, "Incidente inexistente.");
    return r;
  },
};
export async function alertOwners(d, id) {
  await d.query(
    "INSERT INTO notification(tenant_id,key,chat,body) SELECT $1,$2||u.id::text,u.telegram_id,$3 FROM app_user u JOIN user_role r ON u.id=r.user_id WHERE u.active AND u.consent_at IS NOT NULL AND r.name IN ('OWNER','ADMIN') AND u.telegram_id IS NOT NULL ON CONFLICT DO NOTHING",
    [
      d.tenant,
      "incident:" + id,
      "Incidente " +
        id +
        ". Evalúa y radica el reporte ante la SIC dentro del plazo aplicable. Registra el número de radicado en la Mini App.",
    ],
  );
}
