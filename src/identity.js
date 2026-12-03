import argon2 from "argon2";
import { identitySQL, issue, emit } from "./db.js";
import { ensure, equal, hash, legal, verifyTelegram } from "./core.js";
const safe = (u) => ({
  id: u.id,
  telegram_id: u.telegram_id,
  full_name: u.full_name,
  email: u.email,
  role: u.role,
  active: u.active,
  consent_at: u.consent_at,
  promotions: u.promotions,
});
function trusted(req) {
  ensure(
    equal(req.get("x-bot-secret"), process.env.BOT_INTERNAL_SECRET),
    403,
    "Origen no autorizado.",
  );
}
async function setRole(d, id, role) {
  await d.query(
    "INSERT INTO user_role VALUES($1,$2,$3) ON CONFLICT(tenant_id,user_id) DO UPDATE SET name=excluded.name",
    [d.tenant, id, role],
  );
}
async function accept(d, id, promo = false) {
  await d.query(
    "UPDATE app_user SET consent_hash=$2,consent_at=now(),promotions=$3 WHERE id=$1",
    [id, hash(legal), promo],
  );
}
async function target(d, id, u) {
  const t = await d.one(identitySQL + "u.id=$1 FOR UPDATE", [id]);
  ensure(t, 404, "Usuario no encontrado.");
  ensure(
    t.role !== "OWNER" || u.role === "OWNER",
    403,
    "Solo el dueño gestiona a otros dueños.",
  );
  return t;
}
async function preserveOwner(d, t) {
  if (t.role === "OWNER")
    ensure(
      (
        await d.one(
          "SELECT count(*)::int AS n FROM user_role r JOIN app_user u ON u.id=r.user_id AND u.active WHERE r.name='OWNER'",
        )
      ).n > 1,
      409,
      "Asigna otro dueño primero.",
    );
}
export const identity = {
  async createTenant(d, b, u, p, req) {
    trusted(req);
    await d.query("INSERT INTO tenant_registry VALUES($1)", [d.tenant]);
    await d.query("INSERT INTO tenant(tenant_id,name) VALUES($1,$2)", [
      d.tenant,
      b.name,
    ]);
    const owner = await d.one(
      "INSERT INTO app_user(tenant_id,telegram_id) VALUES($1,$2) RETURNING *",
      [d.tenant, b.telegram_id],
    );
    await setRole(d, owner.id, "OWNER");
    await accept(d, owner.id);
    await d.query(
      "INSERT INTO vehicle_type(tenant_id,type) SELECT $1,unnest(ARRAY['Automóvil','Camioneta','Moto'])",
      [d.tenant],
    );
    return issue(d, { ...owner, role: "OWNER" });
  },
  async telegramLogin(d, b, u, p, req) {
    let tg;
    if (b.init_data) tg = verifyTelegram(b.init_data, process.env.BOT_TOKEN);
    else {
      trusted(req);
      tg = b.telegram_id;
    }
    ensure(tg, 400, "Falta el usuario.");
    ensure(
      await d.one("SELECT 1 FROM tenant WHERE status='ACTIVE'"),
      404,
      "Lavadero no disponible.",
    );
    if (b.accepted)
      await d.query(
        "INSERT INTO app_user(tenant_id,telegram_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
        [d.tenant, tg],
      );
    const user = await d.one(
      "SELECT * FROM app_user WHERE telegram_id=$1 FOR UPDATE",
      [tg],
    );
    ensure(user?.active, 403, "Primero acepta el aviso en el bot.");
    await d.query(
      "INSERT INTO user_role VALUES($1,$2,'CLIENT') ON CONFLICT DO NOTHING",
      [d.tenant, user.id],
    );
    if (b.accepted) await accept(d, user.id, user.promotions);
    ensure(
      b.accepted || user.consent_hash === hash(legal),
      403,
      "Se requiere consentimiento vigente.",
    );
    return issue(d, await d.one(identitySQL + "u.id=$1", [user.id]));
  },
  async login(d, b) {
    const u = await d.one(identitySQL + "u.email=$1", [b.email.toLowerCase()]);
    ensure(
      u?.password_hash && (await argon2.verify(u.password_hash, b.password)),
      401,
      "Credenciales inválidas.",
    );
    ensure(u.consent_hash === hash(legal), 403, "Acepta el aviso en Telegram.");
    return issue(d, u);
  },
  async refresh(d, b) {
    const r = await d.one(
      "DELETE FROM refresh_session WHERE digest=$1 AND expires_at>now() RETURNING user_id",
      [hash(b.refresh_token)],
    );
    ensure(r, 401, "Sesión vencida.");
    const u = await d.one(identitySQL + "u.id=$1", [r.user_id]);
    ensure(u?.consent_hash === hash(legal), 401, "Accede de nuevo.");
    return issue(d, u);
  },
  async logout(d, b, u) {
    await d.query("UPDATE app_user SET version=version+1 WHERE id=$1", [u.id]);
    await d.query("DELETE FROM refresh_session WHERE user_id=$1", [u.id]);
    return { ok: true };
  },
  tenant: (d) =>
    d.one("SELECT tenant_id AS id,name,status,created_at FROM tenant"),
  editTenant: (d, b) =>
    d.one("UPDATE tenant SET name=$1 RETURNING name", [b.name]),
  async users(d, b = {}) {
    const page = Number(b.page || 1),
      size = Number(b.size || 50);
    return {
      items: (
        await d.query(
          identitySQL.replace(
            "WHERE u.active AND ",
            "ORDER BY u.id LIMIT $1 OFFSET $2",
          ),
          [size, (page - 1) * size],
        )
      ).map(safe),
      total: (await d.one("SELECT count(*)::int AS n FROM app_user")).n,
      page,
      size,
    };
  },
  roles: (d) => d.query("SELECT id,name FROM role ORDER BY name"),
  async addUser(d, b, u) {
    if (b.role_ids)
      b.role = (
        await d.one("SELECT name FROM role WHERE id=$1", [b.role_ids[0]])
      )?.name;
    ensure(b.role, 400, "Selecciona un rol válido.");
    ensure(
      b.role !== "OWNER" || u.role === "OWNER",
      403,
      "Permiso insuficiente.",
    );
    const v = await d.one(
      "INSERT INTO app_user(tenant_id,telegram_id,full_name,email,password_hash) VALUES($1,$2,$3,$4,$5) RETURNING *",
      [
        d.tenant,
        b.telegram_id,
        b.full_name,
        b.email?.toLowerCase(),
        b.password ? await argon2.hash(b.password) : null,
      ],
    );
    await setRole(d, v.id, b.role);
    return safe({ ...v, role: b.role });
  },
  async editUser(d, b, u, p) {
    if (b.role_ids) {
      b.role = (
        await d.one("SELECT name FROM role WHERE id=$1", [b.role_ids[0]])
      )?.name;
      ensure(b.role, 400, "Rol inválido.");
    }
    await d.lock();
    const t = await target(d, p.userId, u);
    if (b.role && b.role !== t.role) {
      ensure(
        b.role !== "OWNER" || u.role === "OWNER",
        403,
        "Permiso insuficiente.",
      );
      await preserveOwner(d, t);
      await setRole(d, t.id, b.role);
    }
    await d.query(
      "UPDATE app_user SET full_name=coalesce($2,full_name),version=version+1 WHERE id=$1",
      [t.id, b.full_name],
    );
    return safe(await d.one(identitySQL + "u.id=$1", [t.id]));
  },
  async deactivate(d, b, u, p) {
    await d.lock();
    const t = await target(d, p.userId, u);
    await preserveOwner(d, t);
    await d.query(
      "UPDATE app_user SET active=false,version=version+1 WHERE id=$1",
      [t.id],
    );
    return { deleted: true };
  },
  async profile(d, b, u) {
    return {
      ...safe(u),
      bookings: await d.query(
        "SELECT id,status,start_time,plate FROM booking WHERE client_id=$1 ORDER BY start_time DESC",
        [u.id],
      ),
    };
  },
  async correctProfile(d, b, u) {
    await d.query("UPDATE app_user SET full_name=$1 WHERE id=$2", [
      b.full_name,
      u.id,
    ]);
    return { ok: true };
  },
  async consent(d, b, u, p) {
    ensure(u.id === p.userId, 403, "Acceso denegado.");
    if (b.accepted) await accept(d, u.id, b.promotions || false);
    else {
      await d.query(
        "UPDATE app_user SET consent_hash=null, consent_at=null,promotions=false WHERE id=$1",
        [u.id],
      );
      await identity.logout(d, b, u);
    }
    return { accepted: b.accepted };
  },
  async eraseProfile(d, b, u) {
    await d.lock();
    await preserveOwner(d, u);
    ensure(
      !(await d.one(
        "SELECT 1 FROM booking WHERE client_id=$1 AND status IN ('PENDING','CONFIRMED','IN_PROGRESS')",
        [u.id],
      )),
      409,
      "Completa o cancela las reservas activas primero.",
    );
    await d.query("DELETE FROM notification WHERE chat=$1", [u.telegram_id]);
    await d.query("UPDATE booking SET plate='' WHERE client_id=$1", [u.id]);
    await d.query(
      "UPDATE app_user SET active=false,telegram_id=null,email=null,password_hash=null,full_name=null,consent_hash=null,consent_at=null,promotions=false,version=version+1 WHERE id=$1",
      [u.id],
    );
    await d.query("DELETE FROM refresh_session WHERE user_id=$1", [u.id]);
    return { deleted: true };
  },
};
