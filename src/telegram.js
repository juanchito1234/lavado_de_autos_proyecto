import express from "express";
import { Agent } from "node:https";
import axios from "axios";
import { Telegraf, Markup } from "telegraf";
import { z } from "zod";
import { redis } from "./cache.js";
import { operations } from "../contracts/sdk.js";
import { chunks, equal, legal, localDate } from "./core.js";
const env = process.env;
const root = () => env.API_BASE_URL || "http://gateway:8080/api/v1";
const id = z.string().uuid(),
  date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  plate = z.string().regex(/^[A-Z0-9]{5,8}$/);
const slotCache = new Map();
const money = (x) =>
  new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP" }).format(
    x / 100,
  );
const hour = (x) =>
  new Date(x).toLocaleTimeString("es-CO", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Bogota",
  });
const button = (s, v) => Markup.button.callback(s, v),
  kb = (buttons) => Markup.inlineKeyboard(buttons.map((b) => [b]));
async function call(s, name, data = {}, params = {}, agent = false) {
  const op = operations[name],
    path = op.path.replace(/\{(\w+)\}/g, (_, k) => params[k] || s.tenant);
  const client = axios.create({ baseURL: root(), timeout: 30000 });
  client.interceptors.request.use((c) => {
    if (s.access_token) {
      c.headers.Authorization = "Bearer " + s.access_token;
      c.headers["X-Tenant-ID"] = s.tenant;
      c.headers["X-User-Role"] = s.role;
    }
    return c;
  });
  async function send() {
    return (
      await client.request({
        method: op.method,
        url: path,
        params: op.method === "get" ? data : undefined,
        data: op.method === "get" ? undefined : data,
        headers: agent ? {} : { "X-Bot-Secret": env.BOT_INTERNAL_SECRET },
      })
    ).data;
  }
  try {
    if (name === "availability" && !agent) {
      const key = [
        s.tenant,
        s.user_id,
        data.date,
        data.service_id,
        data.vehicle_type_id,
      ].join(":");
      const hit = slotCache.get(key);
      if (hit && hit.until > Date.now()) return hit.result;
      const result = await send();
      if (slotCache.size >= 500)
        slotCache.delete(slotCache.keys().next().value);
      slotCache.set(key, { until: Date.now() + 30000, result });
      return result;
    }
    const result = await send();
    if (["createBooking", "changeBooking"].includes(name)) slotCache.clear();
    return result;
  } catch (e) {
    if (e.response?.status !== 401 || !s.refresh_token) throw e;
    Object.assign(
      s,
      (
        await axios.post(root() + "/auth/refresh", {
          refresh_token: s.refresh_token,
        })
      ).data,
    );
    return send();
  }
}
export function mountBot(app, store = redis) {
  const bot = new Telegraf(env.BOT_TOKEN, {
    telegram: { agent: new Agent({ family: 4, keepAlive: true }) },
  });
  let loadingBotInfo;
  const stages = new WeakMap();
  function diagnostic(update, error) {
    const msg = String(error?.message || "");
    const reason = msg.includes("Chat ocupado") ? "LOCK_BUSY" :
      msg.includes("client is closed") ? "REDIS_CLOSED" :
      msg.includes("offline") ? "REDIS_OFFLINE" :
      msg.includes("READONLY") ? "REDIS_READONLY" :
      msg.includes("MISCONF") ? "REDIS_PERSISTENCE" :
      msg.includes("WRONGTYPE") ? "REDIS_WRONGTYPE" :
      msg.includes("button URL") ? "INVALID_BUTTON_URL" :
      error?.response?.error_code || String(error?.code || error?.name || "ERROR").replace(/[^A-Za-z0-9_]/g,"").slice(0,40);
    console.error(JSON.stringify({event:"webhook_failure",stage:stages.get(update)||"dispatch",reason}));
  }
  bot.catch(error => { throw error; });
  bot.use(async (ctx, next) => {
    if (ctx.chat?.type !== "private") return;
    const key = "bot:session:" + ctx.chat.id,
      lock = key + ":lock",
      token = String(ctx.update.update_id);
    stages.set(ctx.update,"session_lock");
    if (!(await store.set(lock, token, { NX: true, EX: 180 })))
      throw Error("Chat ocupado");
    try {
    stages.set(ctx.update,"session_read");
    const s = JSON.parse((await store.get(key)) || "{}");
    ctx.state.s = s;
    if (ctx.callbackQuery || ctx.message?.text?.startsWith("/")) delete s.ai;
    if (s.handled?.includes(token)) {
      return;
    }
    try {
      stages.set(ctx.update,"handler");
      await next();
    } catch (e) {
      diagnostic(ctx.update,e);
      stages.set(ctx.update,"error_reply");
      const error = e.response?.data?.error;
      if (error?.code === "FULL" && error.details.alternatives?.length) {
        s.slots = error.details.alternatives;
        await ctx.reply(
          error.message,
          kb(
            s.slots.map((x, i) =>
              button(
                localDate(x.start_time) + " · " + hour(x.start_time),
                "slot:" + i,
              ),
            ),
          ),
        );
      } else
        await ctx.reply(
          error?.message ||
            "No pudimos completar la operación. Usa /menu para volver a intentarlo.",
        );
    }
      stages.set(ctx.update,"session_save");
      s.handled = [...(s.handled || []).slice(-63), token];
      await store.set(key, JSON.stringify(s), { EX: 86400 });
    } finally {
      await store.eval(
        "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end",
        { keys: [lock], arguments: [token] },
      ).catch(error => {stages.set(ctx.update,"session_unlock");throw error;});
    }
  });
  const session = (c) => c.state.s;
  // Buttons sent by an older bot version may still be present in the chat.
  bot.action(/^groq_accept:(\d+)$/, c => menu(c));
  function appLink(s, view = "agenda") {
    return env.PUBLIC_URL + "/app/?tenant=" + s.tenant + "&view=" + view;
  }
  async function menu(c) {
    const s = session(c);
    if (!s.access_token) return c.reply("Usa /start para entrar.");
    const rows = [
      button("Reservar", "reserve"),
      button("Mis reservas", "mine"),
      Markup.button.webApp("Abrir agenda y privacidad", appLink(s)),
    ];
    if (["OWNER", "ADMIN"].includes(s.role))
      rows.push(
        Markup.button.webApp("Administración e informes", appLink(s, "admin")),
      );
    return c.reply("¿Qué deseas hacer? Puedes usar los botones o escribir, por ejemplo, «quiero reservar un lavado».", kb(rows));
  }
  bot.start(async (c) => {
    const s = session(c);
    if (c.startPayload && id.safeParse(c.startPayload).success) {
      for (const k of Object.keys(s)) delete s[k];
      s.tenant = c.startPayload;
      s.step = "accept";
      return c.reply(
        legal,
        kb([button("Acepto", "accept"), button("Rechazo", "reject")]),
      );
    }
    if (s.access_token) return menu(c);
    return c.reply(
      "Bienvenido a TurnoLavado. Entra con el enlace de tu lavadero o registra un establecimiento.",
      kb([
        button("Crear lavadero", "new"),
        button("Ingresar con código", "join"),
      ]),
    );
  });
  bot.action("new", async (c) => {
    session(c).step = "new";
    await c.reply("Escribe el nombre de tu lavadero.");
  });
  bot.action("join", async (c) => {
    session(c).step = "join";
    await c.reply("Escribe el código UUID del lavadero.");
  });
  bot.action("reject", async (c) => {
    for (const k of Object.keys(session(c))) delete session(c)[k];
    await c.reply("Se cerró el registro. Puedes volver con /start.");
  });
  bot.action("accept", async (c) => {
    const s = session(c);
    if (s.step !== "accept") return menu(c);
    const data = { telegram_id: String(c.from.id), accepted: true };
    const result = s.newName
      ? await call({}, "createTenant", { ...data, name: s.newName })
      : await call(s, "telegramLogin", { ...data, tenant_id: s.tenant });
    Object.assign(s, result, {
      tenant: result.tenant_id,
      step: null,
      newName: null,
    });
    await c.reply("Tu lavadero: " + env.TELEGRAM_URL + "?start=" + s.tenant);
    return menu(c);
  });
  bot.command("menu", menu);
  bot.command("asistente", c => {
    session(c).step = null;
    return menu(c);
  });
  bot.command("sin_ia", async c => {
    delete session(c).aiConsent;
    delete session(c).aiRequest;
    delete session(c).ai;
    return c.reply("Asistente desactivado. Puedes seguir usando /menu.");
  });
  async function reserve(c) {
    const s = session(c);
    if (!s.access_token) return menu(c);
    s.catalog = await call(s, "catalog");
    s.vehicles = await call(s, "vehicles");
    s.step = null;
    return c.reply(
      "Selecciona el tipo de vehículo.",
      kb(s.vehicles.map((v, i) => button(v.type, "vehicle:" + i))),
    );
  }
  bot.command("reservar", reserve);
  bot.action("reserve", reserve);
  bot.action(/^vehicle:(\d+)$/, async (c) => {
    const s = session(c);
    s.vehicle = s.vehicles[+c.match[1]].id;
    s.services = s.catalog.filter((t) =>
      t.prices.some((p) => p.vehicle_type_id === s.vehicle),
    );
    return c.reply(
      s.services.length
        ? "Elige un servicio."
        : "El lavadero aún no tiene tarifas para este vehículo.",
      kb(
        s.services.map((t, i) =>
          button(
            t.name +
              " · " +
              t.default_duration_min +
              " min · " +
              money(
                t.prices.find((p) => p.vehicle_type_id === s.vehicle)
                  .price_cents,
              ),
            "service:" + i,
          ),
        ),
      ),
    );
  });
  bot.action(/^service:(\d+)$/, async (c) => {
    const s = session(c);
    s.service = s.services[+c.match[1]].id;
    s.step = "date";
    await c.reply("Escribe la fecha de tu cita (AAAA-MM-DD).");
  });
  bot.action(/^slot:(\d+)$/, async (c) => {
    const s = session(c);
    s.chosen = s.slots[+c.match[1]];
    s.step = "plate";
    await c.reply("Escribe la placa del vehículo.");
  });
  bot.action("book", async (c) => {
    const s = session(c);
    if (s.step !== "confirm") return menu(c);
    const b = await call(s, "createBooking", {
      vehicle_type_id: s.vehicle,
      service_id: s.service,
      start_time: s.chosen.start_time,
      plate: s.plate,
      expected_price_cents: s.price,
      request_key: s.requestKey,
    });
    s.step = null;
    await c.reply("Reserva registrada.", kb([button("Pagar", "pay:" + b.id)]));
    try {
      const p = await call(s, "pay", {}, { bookingId: b.id });
      await c.reply(
        "Completa el pago en la pasarela.",
        kb([Markup.button.url("Pagar reserva", p.url)]),
      );
    } catch {
      await c.reply("Puedes reintentar el pago desde /mis_reservas.");
    }
  });
  bot.action(/^pay:(.+)$/, async (c) => {
    const p = await call(session(c), "pay", {}, { bookingId: c.match[1] });
    await c.reply(
      "Pago seguro",
      kb([Markup.button.url("Abrir pasarela", p.url)]),
    );
  });
  async function mine(c) {
    const s = session(c),
      all = (await call(s, "bookings")).filter(
        (b) => b.client_id === s.user_id,
      );
    await c.reply(
      all.length ? "Tus reservas más recientes" : "Tu historial está vacío.",
    );
    for (const b of all.slice(0, 10)) {
      const controls = [];
      if (b.status === "PENDING") controls.push(button("Pagar", "pay:" + b.id));
      if (["CONFIRMED", "PENDING"].includes(b.status))
        controls.push(button("Cancelar", "cancel:" + b.id));
      await c.reply(
        b.service +
          " · " +
          localDate(b.start_time) +
          " " +
          hour(b.start_time) +
          " · " +
          b.status +
          " · " +
          money(b.price_cents),
        kb(controls),
      );
    }
  }
  bot.command("mis_reservas", mine);
  bot.action("mine", mine);
  bot.action(/^cancel:(.+)$/, async (c) => {
    const s = session(c),
      b = await call(s, "booking", {}, { bookingId: c.match[1] });
    const fee =
      Date.parse(b.start_time) - Date.now() < 3600000
        ? Math.round(b.price_cents * 0.2)
        : 0;
    s.cancel = { id: b.id, fee };
    await c.reply(
      "¿Confirmas la cancelación con penalización de " + money(fee) + "?",
      kb([
        button("Confirmar cancelación", "cancel_yes"),
        button("Volver", "mine"),
      ]),
    );
  });
  bot.action("cancel_yes", async (c) => {
    const s = session(c);
    await call(
      s,
      "changeBooking",
      { status: "CANCELLED", accepted_fee_cents: s.cancel.fee },
      { bookingId: s.cancel.id },
    );
    s.cancel = null;
    await c.reply("Reserva cancelada.");
  });
  async function reports(c) {
    const s = session(c);
    if (!["ADMIN", "OWNER"].includes(s.role))
      return c.reply("Se requiere el rol de administrador o dueño.");
    return c.reply("Selecciona el período del informe.",
      kb([Markup.button.webApp("Generar PDF", appLink(s, "reportes"))]));
  }
  bot.command("reportes", reports);
  async function audit(c) {
    if (!["OWNER", "ADMIN"].includes(session(c).role))
      return c.reply("Se requiere el rol de administrador o dueño.");
    const list = await call(session(c), "audit");
    for (const text of chunks(
      list
        .slice(0, 30)
        .map((x) => x.timestamp + " " + x.role + " " + x.action)
        .join("\n") || "Sin registros.",
    ))
      await c.reply(text);
  }
  bot.command("audit", audit);
  bot.on("text", async (c) => {
    const s = session(c),
      text = c.message.text.trim();
    if (text.length > 5000) return c.reply("El texto supera el límite.");
    if (s.step === "new" || s.step === "join") {
      if (s.step === "join") {
        if (!id.safeParse(text).success) return c.reply("Código inválido.");
        s.tenant = text;
        s.newName = null;
      } else {
        s.newName = z.string().min(1).max(255).parse(text);
      }
      s.step = "accept";
      return c.reply(
        legal,
        kb([button("Acepto", "accept"), button("Rechazo", "reject")]),
      );
    }
    if (s.step === "date") {
      if (!date.safeParse(text).success) return c.reply("Usa AAAA-MM-DD.");
      const a = await call(s, "availability", {
        date: text,
        service_id: s.service,
        vehicle_type_id: s.vehicle,
      });
      s.slots = a.slots.filter((x) => x.available);
      if (!s.slots.length) s.slots = a.alternatives || [];
      s.price = a.price_cents;
      return c.reply(
        s.slots.length
          ? "Horarios de Bogotá."
          : "Sin cupos. Escribe otra fecha.",
        kb(
          s.slots.map((x, i) =>
            button(
              localDate(x.start_time) + " · " + hour(x.start_time),
              "slot:" + i,
            ),
          ),
        ),
      );
    }
    if (s.step === "plate") {
      if (!plate.safeParse(text.toUpperCase()).success)
        return c.reply("Usa de 5 a 8 letras o números.");
      s.plate = text.toUpperCase();
      s.requestKey = String(c.update.update_id);
      s.step = "confirm";
      return c.reply(
        "¿Reservar el " +
          localDate(s.chosen.start_time) +
          " a las " +
          hour(s.chosen.start_time) +
          " por " +
          money(s.price) +
          "?",
        kb([button("Confirmar reserva", "book")]),
      );
    }
    if (!s.access_token || text.startsWith("/")) return menu(c);
    const words = text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
    if (/\bauditoria\b/.test(words)) return audit(c);
    if (/\b(informes?|reportes?|pdf)\b/.test(words)) return reports(c);
    if (/\b(privacidad|datos personales|perfil|promociones)\b/.test(words))
      return c.reply("Abre la sección de privacidad.", kb([Markup.button.webApp("Mi privacidad", appLink(s, "privacidad"))]));
    if (/\b(reprogram\w*|reagend\w*|cambiar (?:la |mi )?(?:fecha|hora)|agenda del lavadero)\b/.test(words))
      return c.reply("Elige la cita en tu agenda.", kb([Markup.button.webApp("Abrir agenda", appLink(s))]));
    if (/\b(cancel\w*|anular|pagar|pagos?|mis (?:citas|reservas)|historial|(?:ver|consultar|revisar) mi (?:cita|reserva))\b/.test(words))
      return mine(c);
    if (/\b(administr\w*|configur\w*|agregar|editar|eliminar|modificar|desactivar)\b/.test(words)) {
      if (!["OWNER", "ADMIN"].includes(s.role)) return menu(c);
      return c.reply("Elige qué deseas gestionar.", kb([Markup.button.webApp("Abrir administración", appLink(s, "admin"))]));
    }
    if (/\b(reservar|reserva|agendar|cita|turno|disponibilidad|lavar)\b/.test(words)) return reserve(c);
    if (/\b(servicios?|catalogo|tarifas?|precios?)\b/.test(words)) {
      const catalog = await call(s, "catalog");
      if (!catalog.length) return c.reply("Tu lavadero aún no tiene servicios en el catálogo.");
      const lines = catalog.map(item => {
        const prices = item.prices.map(p => p.type + ": " + money(p.price_cents));
        return item.name + " (" + item.default_duration_min + " min)" + (prices.length ? " · " + prices.join(", ") : "");
      });
      const parts = chunks(lines.join("\n"));
      for (const [i, part] of parts.entries())
        await c.reply(part, i === parts.length - 1 ? kb([button("Reservar", "reserve")]) : undefined);
      return;
    }
    return menu(c);
  });
  bot.on("callback_query", (c) => c.answerCbQuery());
  app.post("/telegram", express.json({ limit: "5mb" }), async (req, res) => {
    if (
      !equal(
        req.get("x-telegram-bot-api-secret-token"),
        env.TELEGRAM_WEBHOOK_SECRET,
      )
    )
      return res.sendStatus(403);
    try {
      // Share the initial lookup, but let the next delivery retry a failed one.
      if (!bot.botInfo) {
        loadingBotInfo ??= bot.telegram.getMe().finally(() => { loadingBotInfo = undefined; });
        bot.botInfo = await loadingBotInfo;
      }
      if (req.body.callback_query)
        await bot.telegram
          .answerCbQuery(req.body.callback_query.id)
          .catch(() => {});
      await bot.handleUpdate(req.body);
      res.sendStatus(200);
    } catch (error) {
      diagnostic(req.body,error);
      res.sendStatus(503);
    }
  });
}
