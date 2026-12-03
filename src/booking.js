import { emit, uid } from "./db.js";
import { slots, fee, ensure, localDate, transition } from "./core.js";
import { bump } from "./catalog.js";
import { redis } from "./cache.js";
export async function availability(d, b, exclude = null, cache = false) {
  const cfg = await d.one(
    "SELECT default_duration_min AS duration,price_cents,revision FROM service_catalog s JOIN pricing p ON p.service_id=s.id CROSS JOIN tenant WHERE s.active AND s.id=$1 AND vehicle_type_id=$2",
    [b.service_id, b.vehicle_type_id],
  );
  ensure(cfg, 404, "No hay tarifa para este vehículo.");
  const key = [
    "slots",
    d.tenant,
    cfg.revision,
    b.date,
    b.service_id,
    b.vehicle_type_id,
  ].join(":");
  if (cache && redis.isReady) {
    const hit = await redis.get(key).catch(() => null);
    if (hit)
      return {
        ...cfg,
        slots: JSON.parse(hit).filter(
          (x) => Date.parse(x.start_time) > Date.now(),
        ),
      };
  }
  const schedule = await d.one(
    "SELECT * FROM schedule WHERE day_of_week=extract(dow from $1::date)",
    [b.date],
  );
  const overrides = await d.query("SELECT * FROM capacity_slot WHERE date=$1", [
    b.date,
  ]);
  const busy = await d.query(
    "SELECT start_time,end_time FROM booking WHERE status<>'CANCELLED' AND end_time>$1 AND start_time<$1::timestamptz+interval '1 day' AND id IS DISTINCT FROM $2",
    [b.date + "T00:00:00-05:00", exclude],
  );
  const result = slots({
    date: b.date,
    schedule,
    overrides,
    busy,
    duration: cfg.duration,
  });
  if (cache && redis.isReady)
    await redis.set(key, JSON.stringify(result), { EX: 30 }).catch(() => {});
  return { ...cfg, slots: result };
}
async function upcoming(d, b, except = null) {
  for (let n = 1; n <= 7; n++) {
    const date = new Date(Date.parse(b.date) + n * 86400000)
      .toISOString()
      .slice(0, 10);
    const next = await availability(d, { ...b, date }, except, !except);
    const free = next.slots.filter((x) => x.available);
    if (free.length) return free.slice(0, 6);
  }
  return [];
}
async function selectSlot(d, b, except) {
  const info = await availability(
    d,
    { ...b, date: localDate(b.start_time) },
    except,
  );
  const chosen = info.slots.find(
    (x) => Date.parse(x.start_time) === Date.parse(b.start_time) && x.available,
  );
  if (!chosen) {
    let alternatives = info.slots.filter((x) => x.available).slice(0, 6);
    if (!alternatives.length)
      alternatives = await upcoming(
        d,
        { ...b, date: localDate(b.start_time) },
        except,
      );
    ensure(
      false,
      409,
      "Franja completa o fuera de horario. Elige otra hora.",
      "FULL",
      { alternatives },
    );
  }
  ensure(
    !(await d.one(
      "SELECT 1 FROM booking WHERE plate=$1 AND status<>'CANCELLED' AND start_time<$3 AND end_time>$2 AND id IS DISTINCT FROM $4",
      [b.plate, chosen.start_time, chosen.end_time, except],
    )),
    409,
    "El vehículo ya tiene una cita en ese horario.",
  );
  return { ...chosen, price_cents: info.price_cents };
}
export async function record(d, row, event) {
  const { plate, request_key, ...snapshot } = row;
  await d.query(
    "INSERT INTO booking_event(tenant_id,booking_id,version,event,payload) SELECT $1,$2,coalesce(max(version),0)+1,$3,$4 FROM booking_event WHERE booking_id=$2",
    [d.tenant, row.id, event, snapshot],
  );
  await emit(d, "booking-events", event, {
    booking_id: row.id,
    status: row.status,
    start_time: row.start_time,
    fee_cents: row.fee_cents,
  });
  await bump(d);
  return row;
}
export async function getBooking(d, id, u, lock = false) {
  const row = await d.one(
    "SELECT * FROM booking WHERE id=$1" + (lock ? " FOR UPDATE" : ""),
    [id],
  );
  ensure(
    row && (u.role !== "CLIENT" || row.client_id === u.id),
    404,
    "Reserva no encontrada.",
  );
  return row;
}
export const booking = {
  async availability(d, b) {
    const result = await availability(d, b, null, true);
    return result.slots.some((x) => x.available)
      ? result
      : { ...result, alternatives: await upcoming(d, b) };
  },
  bookings: (d, b, u) =>
    d.query(
      "SELECT b.*,s.name AS service FROM booking b JOIN service_catalog s ON s.id=b.service_id WHERE ($1::uuid IS NULL OR client_id=$1) AND ($2::date IS NULL OR (start_time AT TIME ZONE 'America/Bogota')::date=$2) ORDER BY start_time DESC",
      [u.role === "CLIENT" ? u.id : null, b.date],
    ),
  async booking(d, b, u, p) {
    const row = await getBooking(d, p.bookingId, u);
    const { deliverySummary } = await import("./grpc.js");
    return { ...row, delivery: await deliverySummary(d.tenant, row.id) };
  },
  async createBooking(d, b, u) {
    await d.lock();
    if (b.request_key) {
      const previous = await d.one(
        "SELECT * FROM booking WHERE client_id=$1 AND request_key=$2",
        [u.id, b.request_key],
      );
      if (previous) return previous;
    }
    const s = await selectSlot(d, b, null);
    ensure(
      b.expected_price_cents === undefined ||
        b.expected_price_cents === s.price_cents,
      409,
      "La tarifa cambió. Consulta de nuevo antes de confirmar.",
    );
    return record(
      d,
      await d.one(
        "INSERT INTO booking(tenant_id,id,client_id,service_id,vehicle_type_id,plate,start_time,end_time,status,price_cents,request_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'PENDING',$9,$10) RETURNING *",
        [
          d.tenant,
          uid(),
          u.id,
          b.service_id,
          b.vehicle_type_id,
          b.plate,
          s.start_time,
          s.end_time,
          s.price_cents,
          b.request_key,
        ],
      ),
      "BookingCreated",
    );
  },
  async changeBooking(d, b, u, p) {
    await d.lock();
    const old = await getBooking(d, p.bookingId, u, true);
    if (b.start_time) {
      ensure(
        !b.status &&
          ["PENDING", "CONFIRMED"].includes(old.status) &&
          Date.parse(old.start_time) > Date.now() &&
          (old.client_id === u.id || ["OWNER", "ADMIN"].includes(u.role)),
        403,
        "No puedes reprogramar esta cita.",
      );
      const s = await selectSlot(
        d,
        { ...old, start_time: b.start_time },
        old.id,
      );
      return record(
        d,
        await d.one(
          "UPDATE booking SET start_time=$2,end_time=$3 WHERE id=$1 RETURNING *",
          [old.id, s.start_time, s.end_time],
        ),
        "BookingRescheduled",
      );
    }
    ensure(
      transition(old.status, b.status, u.role, old.client_id === u.id),
      403,
      "Cambio de estado no permitido.",
    );
    let penalty = 0;
    if (b.status === "CANCELLED") {
      ensure(
        Date.parse(old.start_time) > Date.now(),
        409,
        "La cita ya comenzó.",
      );
      penalty = fee(old.price_cents, old.start_time);
      ensure(
        b.accepted_fee_cents === penalty,
        409,
        "Confirma el valor de la penalización.",
        "FEE",
        { fee_cents: penalty },
      );
    }
    return record(
      d,
      await d.one(
        "UPDATE booking SET status=$2,fee_cents=$3 WHERE id=$1 RETURNING *",
        [old.id, b.status, penalty],
      ),
      b.status === "CANCELLED" ? "BookingCancelled" : "BookingUpdated",
    );
  },
};
