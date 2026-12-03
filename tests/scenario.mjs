import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { identity } from "../src/identity.js";
import { catalog } from "../src/catalog.js";
import { booking } from "../src/booking.js";
import { settle } from "../src/payment.js";
import { consume } from "../src/notification.js";
import { capacityMinutes, makePdf, auditing } from "../src/reports.js";
import { identitySQL, claims } from "../src/db.js";
export async function scenario(run) {
  process.env.JWT_SECRET = "x".repeat(40);
  process.env.BOT_INTERNAL_SECRET = "y".repeat(40);
  const req = { get: () => process.env.BOT_INTERNAL_SECRET },
    t = randomUUID(),
    other = randomUUID();
  let user, owner, sid, vid, row, session;
  for (const tenant of [t, other])
    await run(tenant, (d) =>
      identity.createTenant(
        d,
        { name: "Centro", telegram_id: "42", accepted: true },
        null,
        {},
        req,
      ),
    );
  await run(t, async (d) => {
    session = await identity.telegramLogin(
      d,
      { telegram_id: "43", accepted: true },
      null,
      {},
      req,
    );
    assert.equal(claims("Bearer " + session.access_token).tenant_id, t);
    user = await d.one(identitySQL + "u.id=$1", [session.user_id]);
    owner = await d.one(identitySQL + "r.name='OWNER'");
    await identity.correctProfile(d, { full_name: "Andrea" }, user);
    assert.equal((await identity.users(d)).items.length, 2);
    const employee = await identity.addUser(
      d,
      { telegram_id: "44", role: "EMPLOYEE" },
      owner,
    );
    await identity.editUser(d, { role: "ADMIN" }, owner, {
      userId: employee.id,
    });
    await identity.deactivate(d, {}, owner, { userId: employee.id });
    assert.equal(
      (await identity.refresh(d, { refresh_token: session.refresh_token }))
        .role,
      "CLIENT",
    );
  });
  const date = "2035-01-02",
    day = new Date(date).getUTCDay();
  await run(t, async (d) => {
    sid = (
      await catalog.addService(d, { name: "Básico", default_duration_min: 45 })
    ).id;
    vid = (await catalog.vehicles(d))[0].id;
    await catalog.price(d, {
      service_id: sid,
      vehicle_type_id: vid,
      price_cents: 2000000,
    });
    await catalog.setSchedule(d, {
      day_of_week: day,
      open_time: "08:00",
      close_time: "12:00",
      max_positions: 1,
      max_staff: 1,
    });
    await catalog.setCapacity(d, {
      date,
      start_time: "10:00",
      end_time: "11:00",
      max_positions: 0,
      max_staff: 1,
    });
    assert.equal((await catalog.catalog(d))[0].prices.length, 1);
  });
  const selection = {
    service_id: sid,
    vehicle_type_id: vid,
    start_time: date + "T08:00:00-05:00",
    plate: "ABC123",
  };
  await run(t, async (d) => {
    row = await booking.createBooking(d, selection, user);
    assert.equal(row.status, "PENDING");
  });
  await assert.rejects(
    run(t, (d) =>
      booking.createBooking(d, { ...selection, plate: "DEF456" }, user),
    ),
    /Franja completa/,
  );
  await run(other, async (d) => {
    assert.equal((await d.query("SELECT * FROM booking")).length, 0);
    assert.equal((await catalog.catalog(d)).length, 0);
  });
  await assert.rejects(
    run(other, (d) =>
      d.query(
        "INSERT INTO service_catalog(tenant_id,name,default_duration_min) VALUES($1,'X',10)",
        [t],
      ),
    ),
    /row-level security/,
  );
  await run(t, async (d) => {
    await d.query(
      "INSERT INTO payment(tenant_id,booking_id,provider_tx_id,status,amount_cents) VALUES($1,$2,'cs_test','INITIATED',2000000)",
      [t, row.id],
    );
    const session = {
      id: "cs_test",
      payment_status: "paid",
      amount_total: 2000000,
      currency: "cop",
      payment_intent: "pi_test",
      metadata: { booking_id: row.id },
    };
    await settle(d, session, "checkout.session.completed");
    await settle(d, session, "checkout.session.completed");
    assert.equal(
      (await booking.booking(d, {}, user, { bookingId: row.id })).status,
      "CONFIRMED",
    );
    for (const e of await d.query("SELECT * FROM outbox ORDER BY created_at")) {
      await consume(d, e);
      await consume(d, e);
    }
    assert.equal(
      (
        await d.query(
          "SELECT * FROM notification WHERE body='Recibimos tu pago.' OR body LIKE 'Recibimos tu pago.%'",
        )
      ).length,
      1,
    );
    await booking.changeBooking(
      d,
      { start_time: date + "T09:00:00-05:00" },
      user,
      { bookingId: row.id },
    );
    await booking.changeBooking(
      d,
      { status: "CANCELLED", accepted_fee_cents: 0 },
      user,
      { bookingId: row.id },
    );
    assert.equal(
      (
        await d.query("SELECT * FROM booking_event WHERE booking_id=$1", [
          row.id,
        ])
      ).length,
      4,
    );
    const records = await booking.bookings(d, {}, user);
    const bytes = await makePdf("Centro", date, date, records, 180);
    assert.equal(bytes.subarray(0, 4).toString(), "%PDF");
    assert.equal(
      capacityMinutes(
        (await catalog.schedule(d)).weekly,
        [
          {
            day: date,
            start_time: "10:00",
            end_time: "11:00",
            max_staff: 0,
            max_positions: 0,
          },
        ],
        date,
        date,
      ),
      180,
    );
    const incident = await auditing.incident(d, {
      description: "Caso de prueba",
    });
    assert.equal(
      (
        await auditing.recordFiling(d, { reference: "TEST" }, owner, {
          incidentId: incident.id,
        })
      ).reference,
      "TEST",
    );
    assert.equal((await identity.profile(d, {}, user)).bookings.length, 1);
    await identity.eraseProfile(d, {}, user);
    assert.equal(
      (await d.one("SELECT telegram_id FROM app_user WHERE id=$1", [user.id]))
        .telegram_id,
      null,
    );
  });
  return { tenant: t, booking: row.id };
}
