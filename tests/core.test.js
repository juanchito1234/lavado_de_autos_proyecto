import {
  chunks,
  slots,
  fee,
  transition,
  verifyTelegram,
  localDate,
  hash,
  equal,
} from "../src/core.js";
import { createHmac } from "node:crypto";
const date = "2030-01-02",
  schedule = {
    open_time: "08:00",
    close_time: "10:00",
    max_staff: 2,
    max_positions: 3,
  },
  at = (t) => date + "T" + t + ":00-05:00";
const calc = (n, extra = {}) =>
  slots(
    {
      date,
      schedule,
      duration: 45,
      busy: Array.from({ length: n }, () => ({
        start_time: at("08:30"),
        end_time: at("08:45"),
      })),
      ...extra,
    },
    0,
  );
test("la sexta reserva ocupa el último puesto durante todo el intervalo", () => {
  expect(calc(5)[0].available).toBe(true);
  expect(calc(6)[0].available).toBe(false);
  expect(calc(6)[3].available).toBe(true);
});
test("duración, cierre, franja en cero y ausencia de horario", () => {
  expect(calc(0)).toHaveLength(6);
  expect(calc(0, { duration: 121 })).toEqual([]);
  expect(calc(0, { schedule: null })).toEqual([]);
  expect(
    calc(0, {
      overrides: [
        {
          start_time: "08:40",
          end_time: "08:41",
          max_positions: 5,
          max_staff: 0,
        },
      ],
    })[0].available,
  ).toBe(false);
});
test("el corte de penalización es estrictamente menor a una hora", () => {
  const t = at("09:00");
  expect(fee(12345, t, Date.parse(t) - 3600000)).toBe(0);
  expect(fee(12345, t, Date.parse(t) - 3599999)).toBe(2469);
});
test("transiciones y permisos", () => {
  expect(transition("PENDING", "CANCELLED", "CLIENT", true)).toBe(true);
  expect(transition("PENDING", "CANCELLED", "CLIENT", false)).toBe(false);
  expect(transition("CONFIRMED", "IN_PROGRESS", "EMPLOYEE", false)).toBe(true);
  expect(transition("COMPLETED", "CANCELLED", "OWNER", true)).toBe(false);
  expect(transition("PENDING", "COMPLETED", "EMPLOYEE", false)).toBe(false);
});
test("texto Unicode, zona Bogotá y comparación segura", () => {
  expect(chunks("ab🚗c", 3)).toEqual(["ab", "🚗c"]);
  expect(chunks("")).toEqual([]);
  expect(localDate("2030-01-01T03:00:00Z")).toBe("2029-12-31");
  expect(equal(hash("abc"), hash("abc"))).toBe(true);
  expect(equal(undefined, "")).toBe(false);
});
test("Mini App verifica autenticidad y antigüedad", () => {
  const token = "secret",
    now = 1900000000000;
  const p = new URLSearchParams({
    auth_date: String(now / 1000),
    user: '{"id":42}',
  });
  p.set(
    "hash",
    createHmac(
      "sha256",
      createHmac("sha256", "WebAppData").update(token).digest(),
    )
      .update("auth_date=" + now / 1000 + '\nuser={"id":42}')
      .digest("hex"),
  );
  expect(verifyTelegram(p.toString(), token, now)).toBe("42");
  expect(() => verifyTelegram(p.toString(), token, now + 3601000)).toThrow();
  p.set("user", '{"id":43}');
  expect(() => verifyTelegram(p.toString(), token, now)).toThrow();
});
