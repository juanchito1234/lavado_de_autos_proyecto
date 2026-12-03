import { ensure } from "./core.js";
import { emit } from "./db.js";
export const bump = (d) => d.query("UPDATE tenant SET revision=revision+1");
async function changed(d, condition, args) {
  const affected = await d.query(
    "SELECT id FROM booking WHERE start_time>now() AND status IN ('PENDING','CONFIRMED') AND " +
      condition,
    args,
  );
  for (const b of affected)
    await emit(d, "booking-events", "ScheduleChanged", { booking_id: b.id });
  await bump(d);
  return { updated: true, affected: affected.length };
}
export const catalog = {
  vehicles: (d) => d.query("SELECT id,type FROM vehicle_type ORDER BY type"),
  addVehicle: (d, b) =>
    d.one(
      "INSERT INTO vehicle_type(tenant_id,type) VALUES($1,$2) RETURNING id,type",
      [d.tenant, b.type],
    ),
  catalog: (d) =>
    d.query(
      "SELECT s.*, coalesce((SELECT jsonb_agg(jsonb_build_object('vehicle_type_id',p.vehicle_type_id,'type',v.type,'price_cents',p.price_cents) ORDER BY v.type) FROM pricing p JOIN vehicle_type v ON v.id=p.vehicle_type_id WHERE p.service_id=s.id),'[]'::jsonb) AS prices FROM service_catalog s WHERE active ORDER BY name",
    ),
  addService: (d, b) =>
    d.one(
      "INSERT INTO service_catalog(tenant_id,name,description,default_duration_min) VALUES($1,$2,$3,$4) RETURNING *",
      [d.tenant, b.name, b.description || "", b.default_duration_min],
    ),
  async editService(d, b, u, p) {
    await d.lock();
    const row = await d.one(
      "UPDATE service_catalog SET name=coalesce($2,name),description=coalesce($3,description),default_duration_min=coalesce($4,default_duration_min) WHERE id=$1 AND active RETURNING *",
      [p.serviceId, b.name, b.description, b.default_duration_min],
    );
    ensure(row, 404, "Servicio inexistente.");
    await bump(d);
    return row;
  },
  async retireService(d, b, u, p) {
    await d.lock();
    ensure(
      await d.one(
        "UPDATE service_catalog SET active=false WHERE id=$1 RETURNING id",
        [p.serviceId],
      ),
      404,
      "Servicio inexistente.",
    );
    await bump(d);
    return { deleted: true };
  },
  async price(d, b) {
    await d.lock();
    const result = await d.one(
      "INSERT INTO pricing VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id,service_id,vehicle_type_id) DO UPDATE SET price_cents=excluded.price_cents RETURNING *",
      [d.tenant, b.service_id, b.vehicle_type_id, b.price_cents],
    );
    await bump(d);
    return result;
  },
  async schedule(d) {
    return {
      weekly: await d.query("SELECT * FROM schedule ORDER BY day_of_week"),
      overrides: await d.query(
        "SELECT * FROM capacity_slot WHERE date>=current_date-1 ORDER BY date,start_time",
      ),
    };
  },
  async setSchedule(d, b) {
    await d.lock();
    ensure(b.open_time < b.close_time, 400, "Revisa la hora de cierre.");
    await d.query(
      "INSERT INTO schedule VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,day_of_week) DO UPDATE SET open_time=excluded.open_time,close_time=excluded.close_time,max_positions=excluded.max_positions,max_staff=excluded.max_staff",
      [
        d.tenant,
        b.day_of_week,
        b.open_time,
        b.close_time,
        b.max_positions,
        b.max_staff,
      ],
    );
    return changed(
      d,
      "extract(dow from start_time AT TIME ZONE 'America/Bogota')=$1",
      [b.day_of_week],
    );
  },
  async setCapacity(d, b) {
    await d.lock();
    ensure(b.start_time < b.end_time, 400, "Revisa el intervalo.");
    ensure(
      !(await d.one(
        "SELECT 1 FROM capacity_slot WHERE date=$1 AND start_time<>$2 AND start_time<$3 AND end_time>$2",
        [b.date, b.start_time, b.end_time],
      )),
      409,
      "Las excepciones de capacidad se solapan.",
    );
    await d.query(
      "INSERT INTO capacity_slot VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,date,start_time) DO UPDATE SET end_time=excluded.end_time,max_positions=excluded.max_positions,max_staff=excluded.max_staff",
      [
        d.tenant,
        b.date,
        b.start_time,
        b.end_time,
        b.max_positions,
        b.max_staff,
      ],
    );
    return changed(
      d,
      "(start_time AT TIME ZONE 'America/Bogota')::date=$1 AND (start_time AT TIME ZONE 'America/Bogota')::time<$3 AND (end_time AT TIME ZONE 'America/Bogota')::time>$2",
      [b.date, b.start_time, b.end_time],
    );
  },
};
