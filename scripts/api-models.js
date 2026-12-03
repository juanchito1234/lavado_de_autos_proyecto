const str = { type: "string" },
  id = { type: "string", format: "uuid" },
  dt = { type: "string", format: "date-time" },
  num = { type: "integer" },
  bool = { type: "boolean" };
const obj = (props, required = []) => ({
  type: "object",
  properties: props,
  ...(required.length ? { required } : {}),
});
const arr = (items) => ({ type: "array", items }),
  ref = (name) => ({ $ref: "#/components/schemas/" + name });
const token = obj(
  {
    access_token: str,
    refresh_token: str,
    tenant_id: id,
    user_id: id,
    role: str,
    expires_in: num,
  },
  ["access_token", "tenant_id", "role"],
);
const user = obj(
  {
    id,
    telegram_id: str,
    email: str,
    full_name: str,
    active: bool,
    role: str,
    consent_at: dt,
    promotions: bool,
  },
  ["id"],
);
const book = obj(
  {
    id,
    tenant_id: id,
    client_id: id,
    vehicle_type_id: id,
    service_id: id,
    plate: str,
    start_time: dt,
    end_time: dt,
    price_cents: num,
    fee_cents: num,
    status: {
      type: "string",
      enum: ["PENDING", "CONFIRMED", "IN_PROGRESS", "COMPLETED", "CANCELLED"],
    },
  },
  ["id", "start_time", "end_time", "status", "price_cents"],
);
const price = obj({ service_id: id, vehicle_type_id: id, price_cents: num });
const service = obj({
  id,
  name: str,
  description: str,
  default_duration_min: num,
  prices: arr(price),
});
const vehicle = obj({ id, type: str }),
  tenant = obj({ id, name: str, status: str, created_at: dt }),
  mut = obj({ ok: bool, updated: bool, deleted: bool, affected: num });
const audit = obj({
  id,
  role: str,
  user_id: id,
  action: str,
  entity: str,
  entity_id: id,
  timestamp: dt,
});
const period = obj({
  day_of_week: num,
  date: str,
  start_time: str,
  end_time: str,
  open_time: str,
  close_time: str,
  max_positions: num,
  max_staff: num,
});
const incident = obj({
  id,
  description: str,
  created_at: dt,
  reference: str,
  filed_at: dt,
});
export const models = {
  Session: token,
  User: user,
  Booking: book,
  Service: service,
  Vehicle: vehicle,
  Pricing: price,
  Tenant: tenant,
  Audit: audit,
  Incident: incident,
};
export const responses = {
  roles: arr(obj({ id, name: str })),
  login: ref("Session"),
  refresh: token,
  createTenant: token,
  telegramLogin: token,
  logout: mut,
  tenant,
  editTenant: obj({ name: str }),
  users: obj({ items: arr(user), total: num, page: num, size: num }),
  addUser: user,
  editUser: user,
  deactivate: mut,
  consent: obj({ accepted: bool }),
  profile: obj({ ...user.properties, bookings: arr(book) }),
  correctProfile: mut,
  eraseProfile: mut,
  vehicles: arr(vehicle),
  addVehicle: vehicle,
  catalog: arr(service),
  addService: service,
  editService: service,
  retireService: mut,
  price,
  schedule: obj({ weekly: arr(period), overrides: arr(period) }),
  setSchedule: mut,
  setCapacity: mut,
  availability: obj({
    duration: num,
    price_cents: num,
    slots: arr(
      obj({ start_time: dt, end_time: dt, available: bool }, [
        "start_time",
        "end_time",
        "available",
      ]),
    ),
  }),
  bookings: arr(book),
  booking: book,
  createBooking: book,
  changeBooking: book,
  pay: obj({ url: { type: "string", format: "uri" }, status: str }),
  report: obj({ report_id: id, status: str, download_url: str }),
  audit: arr(audit),
  incidents: arr(incident),
  incident,
  recordFiling: incident,
  subscription: obj({ enabled: bool }),
  notify: obj({ queued: bool }),
};
