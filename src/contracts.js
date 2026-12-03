const id = { type: "string", format: "uuid" },
  short = { type: "string", minLength: 1, maxLength: 255 },
  day = { type: "string", format: "date" },
  instant = { type: "string", format: "date-time" };
const integer = (min, max) => ({ type: "integer", minimum: min, maximum: max });
const role = { enum: ["OWNER", "ADMIN", "EMPLOYEE", "CLIENT"] },
  clock = { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" };
const telegram = { type: "string", pattern: "^[1-9][0-9]{0,18}$" },
  flag = { type: "boolean" };
const password = { type: "string", minLength: 10, maxLength: 128 },
  email = { type: "string", format: "email", maxLength: 255 };
const A = ["OWNER", "ADMIN"],
  staff = [...A, "EMPLOYEE"],
  all = [...staff, "CLIENT"];
const T = "/tenants/:tenantId",
  routes = [];
function add(
  domain,
  method,
  path,
  name,
  roles,
  fields = {},
  required = Object.keys(fields),
) {
  routes.push({
    domain,
    method,
    path,
    name,
    roles,
    schema: {
      type: "object",
      properties: fields,
      required,
      additionalProperties: false,
    },
  });
}
add("auth", "post", "/auth/login", "login", [], {
  tenant_id: id,
  email,
  password,
});
add("auth", "post", "/auth/refresh", "refresh", [], { refresh_token: short });
add("auth", "post", "/auth/logout", "logout", all);
add(
  "auth",
  "post",
  "/auth/telegram",
  "telegramLogin",
  [],
  {
    tenant_id: id,
    init_data: { type: "string", maxLength: 8192 },
    telegram_id: telegram,
    accepted: flag,
  },
  ["tenant_id"],
);
add("tenant", "post", "/tenants", "createTenant", [], {
  name: short,
  telegram_id: telegram,
  accepted: { const: true },
});
add("tenant", "get", T, "tenant", all);
add("tenant", "get", T + "/roles", "roles", A);
add("tenant", "patch", T, "editTenant", A, { name: short });
add(
  "tenant",
  "get",
  T + "/users",
  "users",
  A,
  {
    page: { type: "string", pattern: "^[1-9][0-9]{0,4}$" },
    size: { type: "string", pattern: "^([1-9][0-9]?|100)$" },
  },
  [],
);
add(
  "tenant",
  "post",
  T + "/users",
  "addUser",
  A,
  {
    telegram_id: telegram,
    full_name: short,
    role,
    role_ids: { type: "array", items: id, minItems: 1, maxItems: 1 },
    email,
    password,
  },
  ["telegram_id"],
);
add(
  "tenant",
  "patch",
  T + "/users/:userId",
  "editUser",
  A,
  {
    role,
    role_ids: { type: "array", items: id, minItems: 1, maxItems: 1 },
    full_name: short,
  },
  [],
);
add("tenant", "delete", T + "/users/:userId", "deactivate", A);
add(
  "tenant",
  "post",
  T + "/users/:userId/consent",
  "consent",
  all,
  { accepted: flag, promotions: flag },
  ["accepted"],
);
add("tenant", "get", T + "/me", "profile", all);
add("tenant", "patch", T + "/me", "correctProfile", all, { full_name: short });
add("tenant", "delete", T + "/me", "eraseProfile", all);
add("catalog", "get", T + "/vehicles", "vehicles", all);
add("catalog", "post", T + "/vehicles", "addVehicle", A, { type: short });
add("catalog", "get", T + "/catalog", "catalog", all);
const service = {
  name: short,
  description: { type: "string", maxLength: 1000 },
  default_duration_min: integer(1, 1440),
};
add("catalog", "post", T + "/catalog", "addService", A, service, [
  "name",
  "default_duration_min",
]);
add(
  "catalog",
  "patch",
  T + "/catalog/:serviceId",
  "editService",
  A,
  service,
  [],
);
add("catalog", "delete", T + "/catalog/:serviceId", "retireService", A);
add("catalog", "post", T + "/pricing", "price", A, {
  service_id: id,
  vehicle_type_id: id,
  price_cents: integer(1, 99999999),
});
const cap = { max_positions: integer(0, 100), max_staff: integer(0, 100) };
add("catalog", "get", T + "/schedule", "schedule", all);
add("catalog", "put", T + "/schedule", "setSchedule", A, {
  day_of_week: integer(0, 6),
  open_time: clock,
  close_time: clock,
  ...cap,
});
add("catalog", "put", T + "/capacity", "setCapacity", A, {
  date: day,
  start_time: clock,
  end_time: clock,
  ...cap,
});
add("booking", "get", T + "/availability", "availability", all, {
  date: day,
  service_id: id,
  vehicle_type_id: id,
});
add("booking", "get", T + "/bookings", "bookings", all, { date: day }, []);
add("booking", "get", T + "/bookings/:bookingId", "booking", all);
const selection = {
  service_id: id,
  vehicle_type_id: id,
  start_time: instant,
  plate: { type: "string", pattern: "^[A-Z0-9]{5,8}$" },
};
add(
  "booking",
  "post",
  T + "/bookings",
  "createBooking",
  all,
  {
    ...selection,
    request_key: short,
    expected_price_cents: integer(1, 99999999),
  },
  Object.keys(selection),
);
add(
  "booking",
  "patch",
  T + "/bookings/:bookingId",
  "changeBooking",
  all,
  {
    status: { enum: ["CANCELLED", "CONFIRMED", "IN_PROGRESS", "COMPLETED"] },
    start_time: instant,
    accepted_fee_cents: integer(0, 99999999),
  },
  [],
);
add("payment", "post", T + "/bookings/:bookingId/pay", "pay", all);
add(
  "reporting",
  "get",
  T + "/reports",
  "report",
  A,
  {
    from: day,
    to: day,
    type: { enum: ["DAILY", "WEEKLY", "MONTHLY", "CUSTOM"] },
  },
  ["from", "to"],
);
add(
  "audit",
  "get",
  T + "/audit",
  "audit",
  A,
  { from: day, to: day, entity: short, entity_id: id },
  [],
);
add("audit", "get", T + "/incidents", "incidents", A);
add("audit", "post", T + "/incidents", "incident", A, { description: short });
add("audit", "patch", T + "/incidents/:incidentId", "recordFiling", A, {
  reference: short,
});
add("reporting", "put", T + "/reports/subscription", "subscription", A, {
  enabled: flag,
});
add("notification", "post", T + "/notifications", "notify", A, {
  booking_id: id,
  type: { enum: ["UPDATED", "CONFIRM"] },
  payload: {
    type: "object",
    properties: { text: short },
    required: ["text"],
    additionalProperties: false,
  },
});
export { routes };
