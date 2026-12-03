import {
  createHash,
  randomBytes,
  timingSafeEqual,
  createHmac,
} from "node:crypto";
export class Problem extends Error {
  constructor(status, message, code = "INVALID", details = {}) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}
export function ensure(ok, status, message, code, details) {
  if (!ok) throw new Problem(status, message, code, details);
}
export const hash = (value) => createHash("sha256").update(value).digest("hex");
export const nonce = () => randomBytes(32).toString("hex");
export const equal = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
export const legal =
  process.env.LEGAL_NOTICE ||
  "El establecimiento es responsable del tratamiento y TurnoLavado actúa como encargado. Usaremos tu identificador de Telegram, nombre, tipo de vehículo, placa e historial para gestionar reservas, pagos y notificaciones. Al aceptar autorizas expresamente el tratamiento y la transferencia internacional necesaria para usar Telegram. Puedes consultar, corregir o solicitar la supresión desde Privacidad. El consentimiento comercial es independiente y revocable.";
export function verifyTelegram(raw, token, now = Date.now()) {
  const p = new URLSearchParams(raw),
    sig = p.get("hash");
  p.delete("hash");
  const data = [...p]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => k + "=" + v)
    .join("\n");
  const key = createHmac("sha256", "WebAppData").update(token).digest();
  const age = now / 1000 - Number(p.get("auth_date"));
  ensure(
    age >= -30 &&
      age <= 3600 &&
      equal(sig, createHmac("sha256", key).update(data).digest("hex")),
    401,
    "Abre de nuevo la Mini App desde Telegram.",
  );
  const uid = String(JSON.parse(p.get("user") || "{}").id);
  ensure(/^[1-9]\d{0,18}$/.test(uid), 401, "Usuario Telegram inválido.");
  return uid;
}
export const localDate = (t) =>
  new Date(Number(new Date(t)) - 5 * 3600000).toISOString().slice(0, 10);
export const clockMs = (date, time) =>
  Date.parse(date + "T" + time.slice(0, 5) + ":00-05:00");
export function fee(price, start, now = Date.now()) {
  return Date.parse(start) - now < 3600000 ? Math.round(price * 0.2) : 0;
}
export function slots(
  { date, schedule, overrides = [], busy = [], duration },
  now = Date.now(),
) {
  if (!schedule) return [];
  const open = clockMs(date, schedule.open_time),
    close = clockMs(date, schedule.close_time);
  const bands = overrides.map((x) => ({
    ...x,
    a: clockMs(date, x.start_time),
    b: clockMs(date, x.end_time),
  }));
  const intervals = busy.map((x) => [
    +new Date(x.start_time),
    +new Date(x.end_time),
  ]);
  const changes = new Set([
    open,
    close,
    ...bands.flatMap((x) => [x.a, x.b]),
    ...intervals.flat(),
  ]);
  const edges = [...changes]
    .filter((x) => x >= open && x <= close)
    .sort((a, b) => a - b);
  const full = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const t = edges[i],
      c = bands.find((x) => x.a <= t && t < x.b) || schedule;
    if (
      intervals.filter(([a, b]) => a <= t && t < b).length >=
      c.max_staff * c.max_positions
    )
      full.push([t, edges[i + 1]]);
  }
  const out = [];
  for (let t = open; t + duration * 60000 <= close; t += 15 * 60000) {
    const end = t + duration * 60000;
    if (t > now)
      out.push({
        start_time: new Date(t).toISOString(),
        end_time: new Date(end).toISOString(),
        available: !full.some(([a, b]) => a < end && b > t),
      });
  }
  return out;
}
export function transition(before, after, role, own) {
  if (after === "CANCELLED")
    return (
      (own || ["OWNER", "ADMIN"].includes(role)) &&
      ["PENDING", "CONFIRMED"].includes(before)
    );
  return (
    role !== "CLIENT" &&
    {
      PENDING: "CONFIRMED",
      CONFIRMED: "IN_PROGRESS",
      IN_PROGRESS: "COMPLETED",
    }[before] === after
  );
}
export function chunks(s, n = 4000) {
  const list = [];
  let part = "";
  for (const c of s) {
    if (part.length + c.length > n) {
      list.push(part);
      part = "";
    }
    part += c;
  }
  if (part) list.push(part);
  return list;
}
