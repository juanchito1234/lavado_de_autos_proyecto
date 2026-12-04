const tg = window.Telegram?.WebApp,
  qs = new URLSearchParams(location.search),
  tenant = qs.get("tenant"),
  base = "/api/v1/tenants/" + tenant;
const view = document.querySelector("#view"),
  feedback = document.querySelector("#feedback");
let session,
  services = [],
  vehicles = [],
  active = "";
const previewRole = window.parent !== window && ["OWNER","ADMIN","EMPLOYEE","CLIENT"].includes(qs.get("preview")) ? qs.get("preview") : null;
function example(url,method){
  if(method !== "GET") throw Error("Vista previa de solo lectura.");
  const path=url.split("?")[0].slice(base.length);
  const service={id:"lavado",name:"Lavado exterior",default_duration_min:30,prices:[{type:"Automóvil",vehicle_type_id:"auto",price_cents:2500000}]};
  const day=new URL(url,location.origin).searchParams.get("date") || today();
  const booking={id:"demo",client_id:"demo",service:"Lavado exterior",start_time:day+"T10:00:00-05:00",plate:"ABC123",status:"CONFIRMED",price_cents:2500000};
  const user={id:"demo",full_name:"Andrea · Ejemplo",role:previewRole,active:true,telegram_id:"123456",consent_at:today(),bookings:[booking]};
  const data={"":{name:"Lavadero de ejemplo"},"/catalog":[service],"/vehicles":[{id:"auto",type:"Automóvil"}],"/bookings":[booking],"/users":{items:[user]},"/schedule":{weekly:[{day_of_week:1,open_time:"08:00",close_time:"18:00",max_positions:2,max_staff:2}],overrides:[]},"/incidents":[],"/me":user,"/audit":[],"/availability":{slots:[]}};
  if(!(path in data)) throw Error("Acción disponible en la cuenta real.");
  return data[path];
}
const admin = () => ["OWNER", "ADMIN"].includes(session.role),
  today = () => new Date(Date.now() - 18000000).toISOString().slice(0, 10);
const labels = {
  PENDING: "Pendiente",
  CONFIRMED: "Confirmada",
  IN_PROGRESS: "En curso",
  COMPLETED: "Finalizada",
  CANCELLED: "Cancelada",
  OWNER: "Dueño",
  ADMIN: "Administrador",
  EMPLOYEE: "Empleado",
  CLIENT: "Cliente",
};
const money = (n) =>
  new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP" }).format(
    n / 100,
  );
function el(tag, text, parent = view) {
  const x = document.createElement(tag);
  if (text !== undefined) x.textContent = text;
  parent.append(x);
  return x;
}
async function request(url, method = "GET", data, retry = true) {
  if(previewRole) return example(url,method);
  const r = await fetch(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(session ? { Authorization: "Bearer " + session.access_token } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const v = await r.json();
  if (!r.ok) {
    if (r.status === 401 && retry && session) {
      await login();
      return request(url, method, data, false);
    }
    throw Error(v.error?.message || "Error de conexión.");
  }
  return v;
}
async function login() {
  session = await request(
    "/api/v1/auth/telegram",
    "POST",
    { tenant_id: tenant, init_data: tg.initData },
    false,
  );
}
function confirmAction(title, detail, acceptLabel, destructive = false) {
  const popup = document.querySelector("#confirmation");
  const accept = popup.querySelector('[value="accept"]');
  const back = popup.querySelector('[value="back"]');
  popup.querySelector("h3").textContent = title;
  popup.querySelector("p").textContent = detail;
  accept.textContent = acceptLabel;
  back.textContent = "Volver";
  accept.classList.toggle("cancel", destructive);
  back.classList.toggle("cancel", !destructive);
  popup.querySelector("form").append(destructive ? accept : back);
  popup.returnValue = "";
  const result = new Promise(resolve => {
    popup.addEventListener("close", () => resolve(popup.returnValue === "accept"), { once: true });
  });
  popup.showModal();
  back.focus();
  return result;
}
function action(parent, label, fn) {
  const b = el("button", label, parent);
  const last = parent.querySelector(":scope > button.cancel");
  if (last) parent.insertBefore(b, last);
  b.type = "button";
  b.onclick = async () => {
    b.disabled = true;
    feedback.textContent = "";
    try {
      await fn();
    } catch (e) {
      feedback.textContent = e.message;
    } finally {
      b.disabled = false;
    }
  };
  return b;
}
function panel(label) {
  const d = el("details");
  el("summary", label, d);
  const toolbar = el("div", undefined, d);
  toolbar.className = "toolbar";
  const grid = el("div", undefined, d);
  grid.className = "records";
  return grid;
}
function form(parent, title, fields, submit, fn) {
  const filter = submit === "Consultar" && parent === view;
  const toolbar = parent.matches(".records") ? parent.previousElementSibling : parent;
  let dialog;
  let launcher;
  if (!filter) {
    const caption = title || (submit === "Guardar" ? "Editar establecimiento" : submit);
    dialog = el("dialog", undefined, parent);
    dialog.setAttribute("aria-label", caption);
    launcher = action(toolbar, caption, () => dialog.showModal());
    dialog.addEventListener("close", () => launcher.focus());
    el("h3", caption, dialog);
  }
  const f = el("form", undefined, dialog || parent);
  if(filter) f.className = "filter";
  const inputs = {};
  for (const [key, label, type, options] of fields) {
    const l = el("label", label, f);
    const x = el(type === "select" ? "select" : "input", undefined, l);
    if (type === "select") {
      for (const [value, name] of options) {
        const o = el("option", name, x);
        o.value = value;
      }
    } else {
      x.type = type;
      if (options !== undefined) x.value = options;
    }
    x.required = true;
    inputs[key] = x;
  }
  const b = el("button", submit, f);
  if(dialog) action(f, "Volver", () => dialog.close()).className = "cancel";
  f.onsubmit = async (e) => {
    e.preventDefault();
    b.disabled = true;
    feedback.textContent = "";
    try {
      const completed = await fn(
        Object.fromEntries(
          Object.entries(inputs).map(([k, x]) => [
            k,
            x.type === "number" ? Number(x.value) : x.value,
          ]),
        ),
      );
      if(dialog?.open && completed !== false) dialog.close();
    } catch (err) {
      if(dialog){
        const error = dialog.querySelector("[role=alert]") || el("p", undefined, dialog);
        error.setAttribute("role","alert");error.textContent = err.message;
      } else feedback.textContent = err.message;
    } finally {
      b.disabled = false;
    }
  };
  return f;
}
const pair = (k, l, items) => [k, l, "select", items];
async function agenda(day = today()) {
  view.replaceChildren();
  el("h2", session.role === "CLIENT" ? "Mis reservas" : "Agenda de atención");
  form(view, "", [["date", "Fecha", "date", day]], "Consultar", (b) =>
    agenda(b.date),
  );
  const list = await request(base + "/bookings?date=" + day);
  if (!list.length) el("p", "No hay reservas para esta fecha.");
  for (const r of list) {
    const card = el("article"),
      when = new Date(r.start_time);
    el("h3", r.service, card);
    el(
      "p",
      when.toLocaleTimeString("es-CO", {
        timeZone: "America/Bogota",
        hour: "2-digit",
        minute: "2-digit",
      }) +
        " · " +
        labels[r.status] +
        " · " +
        r.plate,
      card,
    );
    el("small", money(r.price_cents), card);
    const own = r.client_id === session.user_id;
    const actions = el("div", undefined, card);
    actions.className = "action-row";
    const update = async (b) => {
      await request(base + "/bookings/" + r.id, "PATCH", b);
      await agenda(day);
    };
    if (session.role !== "CLIENT") {
      const next = {
        PENDING: "CONFIRMED",
        CONFIRMED: "IN_PROGRESS",
        IN_PROGRESS: "COMPLETED",
      }[r.status];
      if (next)
        action(actions, "Marcar " + labels[next], async () => {
          if (await confirmAction("Cambiar estado de la cita", r.service + " · " + r.plate, "Marcar " + labels[next]))
            await update({ status: next });
        });
    }
    if (
      (own || admin()) &&
      ["PENDING", "CONFIRMED"].includes(r.status) &&
      when > Date.now()
    ) {
      action(actions, "Cancelar", async () => {
        const fee =
          when - Date.now() < 3600000 ? Math.round(r.price_cents * 0.2) : 0;
        if (await confirmAction("¿Cancelar esta reserva?", r.service + " · " + r.plate + ". Penalización: " + money(fee) + ".", "Cancelar reserva", true))
          await update({ status: "CANCELLED", accepted_fee_cents: fee });
      }).className = "cancel";
      form(
        actions,
        "Reprogramar",
        [["day", "Nueva fecha", "date", day]],
        "Ver horarios",
        async (b) => {
          const q = new URLSearchParams({
            date: b.day,
            service_id: r.service_id,
            vehicle_type_id: r.vehicle_type_id,
          });
          const a = await request(base + "/availability?" + q);
          const free = a.slots.filter((x) => x.available);
          if (!free.length) throw Error("Sin cupos en esa fecha.");
          form(
            actions,
            "",
            [
              pair(
                "start_time",
                "Hora de Bogotá",
                free.map((x) => [
                  x.start_time,
                  new Date(x.start_time).toLocaleTimeString("es-CO", {
                    timeZone: "America/Bogota",
                  }),
                ]),
              ),
            ],
            "Confirmar cambio",
            update,
          );
        },
      );
    }
  }
}
async function administration() {
  const opened = new Set([...view.querySelectorAll("details[open] > summary")].map(s=>s.textContent));
  view.replaceChildren();
  el("h2", "Administración");
  const post =
    (url, method = "POST") =>
    async (b) => {
      await request(base + url, method, b);
      await administration();
      feedback.textContent = "Cambios guardados.";
    };
  [services, vehicles] = await Promise.all([
    request(base + "/catalog"),
    request(base + "/vehicles"),
  ]);
  const catalog = panel("Servicios y tarifas"),
    serviceOpts = services.map((s) => [s.id, s.name]),
    vehOpts = vehicles.map((v) => [v.id, v.type]);
  catalog.parentElement.open = true;
  form(
    catalog,
    "Agregar servicio",
    [
      ["name", "Nombre", "text"],
      ["default_duration_min", "Duración en minutos", "number", 30],
    ],
    "Agregar",
    post("/catalog"),
  );
  for (const s of services) {
    const card = el("article", undefined, catalog);
    el("h3", s.name, card);
    el(
      "p",
      s.prices.map((p) => p.type + " · " + money(p.price_cents)).join("\n") || "Sin tarifas",
      card,
    );
    form(
      card,
      "Editar",
      [
        ["name", "Nombre", "text", s.name],
        ["default_duration_min", "Duración", "number", s.default_duration_min],
      ],
      "Guardar",
      post("/catalog/" + s.id, "PATCH"),
    );
    action(card, "Retirar servicio", async () => {
      if (await confirmAction("¿Retirar el servicio?", s.name + " dejará de aparecer en el catálogo.", "Retirar servicio", true))
        await post("/catalog/" + s.id, "DELETE")();
    });
  }
  form(
    catalog,
    "Tipo de vehículo",
    [["type", "Nombre", "text"]],
    "Agregar",
    post("/vehicles"),
  );
  if (services.length)
    form(
      catalog,
      "Tarifa",
      [
        pair("service_id", "Servicio", serviceOpts),
        pair("vehicle_type_id", "Vehículo", vehOpts),
        ["cop", "Precio en pesos colombianos", "number", 25000],
      ],
      "Guardar tarifa",
      (b) =>
        post("/pricing")({
          service_id: b.service_id,
          vehicle_type_id: b.vehicle_type_id,
          price_cents: Math.round(b.cop * 100),
        }),
    );
  const sched = panel("Horarios y capacidad"),
    cap = [
      ["max_positions", "Puestos", "number", 1],
      ["max_staff", "Operarios disponibles", "number", 1],
    ],
    days = [
      "Domingo",
      "Lunes",
      "Martes",
      "Miércoles",
      "Jueves",
      "Viernes",
      "Sábado",
    ];
  const current = await request(base + "/schedule");
  for (const s of current.weekly)
    el(
      "p",
      days[s.day_of_week] +
        " " +
        s.open_time +
        " – " +
        s.close_time +
        " · " +
        s.max_positions * s.max_staff +
        " cupos",
      sched,
    );
  for (const s of current.overrides)
    el(
      "p",
      String(s.date).slice(0, 10) +
        " " +
        s.start_time +
        " – " +
        s.end_time +
        " · " +
        s.max_positions * s.max_staff +
        " cupos",
      sched,
    );
  form(
    sched,
    "Horario semanal",
    [
      pair(
        "day_of_week",
        "Día",
        days.map((s, i) => [i, s]),
      ),
      ["open_time", "Apertura", "time", "08:00"],
      ["close_time", "Cierre", "time", "18:00"],
      ...cap,
    ],
    "Aplicar",
    (b) =>
      post("/schedule", "PUT")({ ...b, day_of_week: Number(b.day_of_week) }),
  );
  form(
    sched,
    "Excepción por fecha",
    [
      ["date", "Fecha", "date", today()],
      ["start_time", "Inicio", "time", "08:00"],
      ["end_time", "Fin", "time", "12:00"],
      ...cap,
    ],
    "Aplicar",
    post("/capacity", "PUT"),
  );
  const team = panel("Usuarios y permisos"),
    roles = Object.entries(labels).filter(
      ([k]) =>
        ["OWNER", "ADMIN", "EMPLOYEE", "CLIENT"].includes(k) &&
        (session.role === "OWNER" || k !== "OWNER"),
    );
  form(
    team,
    "Agregar usuario",
    [
      ["telegram_id", "ID numérico de Telegram", "text"],
      ["full_name", "Nombre", "text"],
      pair("role", "Rol", roles),
    ],
    "Registrar",
    post("/users"),
  );
  for (const u of (await request(base + "/users")).items) {
    if (!u.active) continue;
    const c = el("article", undefined, team);
    el("p", (u.full_name || u.telegram_id) + " · " + labels[u.role], c);
    if (u.role === "OWNER" && session.role !== "OWNER") continue;
    form(
      c,
      "",
      [pair("role", "Nuevo rol", roles)],
      "Cambiar rol",
      async (b) => {
        if (!await confirmAction("¿Cambiar el rol?", "Nuevo rol: " + (labels[b.role] || b.role) + ".", "Aplicar cambio"))
          return false;
        await post("/users/" + u.id, "PATCH")(b);
      },
    );
    action(c, "Desactivar", async () => {
      if (await confirmAction("¿Desactivar este usuario?", u.full_name || u.telegram_id, "Desactivar usuario", true))
        await post("/users/" + u.id, "DELETE")();
    });
  }
  const general = panel("Establecimiento");
  el("p", "Código para clientes: " + tenant, general);
  form(
    general,
    "",
    [["name", "Nombre", "text", document.querySelector("#name").textContent]],
    "Guardar",
    post("", "PATCH"),
  );
  const inc = panel("Incidentes de seguridad");
  form(
    inc,
    "Registrar incidente",
    [["description", "Descripción", "text"]],
    "Registrar",
    post("/incidents"),
  );
  for (const i of await request(base + "/incidents")) {
    el(
      "p",
      i.description + " · " + (i.reference || "Pendiente de radicación"),
      inc,
    );
    if (!i.reference)
      form(
        inc.lastElementChild,
        "",
        [["reference", "Radicado ante la SIC", "text"]],
        "Guardar radicado",
        post("/incidents/" + i.id, "PATCH"),
      );
  }
  for(const section of view.querySelectorAll("details")) if(opened.has(section.querySelector("summary").textContent)) section.open=true;
}
async function reports() {
  view.replaceChildren();
  el("h2", "Informes y auditoría");
  form(
    view,
    "Reporte de operación",
    [
      ["from", "Desde", "date", today().slice(0, 8) + "01"],
      ["to", "Hasta", "date", today()],
    ],
    "Generar PDF",
    async (b) => {
      await request(base + "/reports?" + new URLSearchParams(b));
      feedback.textContent =
        "Informe generado. Lo recibirás en el chat de Telegram.";
    },
  );
  for (const [enabled, label] of [
    [true, "Recibir informe mensual"],
    [false, "Desactivar informe mensual"],
  ])
    action(view, label, async () => {
      await request(base + "/reports/subscription", "PUT", { enabled });
      feedback.textContent = enabled
        ? "Informe mensual activado."
        : "Informe mensual desactivado.";
    });
  action(view, "Consultar auditoría", async () => {
    const rows = await request(base + "/audit");
    const box = el("article");
    for (const r of rows.slice(0, 100))
      el("p", r.timestamp + " · " + r.role + " · " + r.action, box);
  });
}
async function privacy() {
  view.replaceChildren();
  el("h2", "Mis datos");
  const u = await request(base + "/me");
  el("p", "ID Telegram " + u.telegram_id + " · Consentimiento " + u.consent_at);
  el("p", "Reservas en tu historial: " + u.bookings.length);
  for (const b of u.bookings)
    el("small", b.start_time + " · " + labels[b.status] + " · " + b.plate);
  form(
    view,
    "Corrección",
    [["full_name", "Nombre", "text", u.full_name || ""]],
    "Actualizar",
    async (b) => {
      await request(base + "/me", "PATCH", b);
      await privacy();
    },
  );
  action(
    view,
    u.promotions ? "Dar de baja promociones" : "Autorizar promociones",
    async () => {
      await request(base + "/users/" + u.id + "/consent", "POST", {
        accepted: true,
        promotions: !u.promotions,
      });
      await privacy();
    },
  );
  action(view, "Solicitar supresión", async () => {
    if (await confirmAction("¿Suprimir tus datos personales?", "Se eliminarán tus datos personales de este lavadero.", "Suprimir datos", true)) {
      await request(base + "/me", "DELETE");
      tg.close();
    }
  });
}
async function open(key) {
  active = key;
  for (const b of document.querySelectorAll("nav button"))
    b.setAttribute("aria-current", String(b.dataset.key === key));
  feedback.textContent = "";
  await {
    agenda,
    admin: administration,
    reportes: reports,
    privacidad: privacy,
  }[key]();
}
try {
  if (!previewRole && (!tg?.initData || !tenant))
    throw Error("Abre esta Mini App desde el menú de tu lavadero en Telegram.");
  if(previewRole){session={role:previewRole,user_id:"demo"};}else{tg.ready();tg.expand();await login();}
  const t = await request(base);
  document.querySelector("#name").textContent = t.name;
  document.querySelector("#identity").textContent = labels[session.role];
  const tabs = [
    ["agenda", "Agenda"],
    ...(admin()
      ? [
          ["admin", "Administrar"],
          ["reportes", "Informes"],
        ]
      : []),
    ["privacidad", "Privacidad"],
  ];
  for (const [k, l] of tabs) {
    action(document.querySelector("#nav"), l, () => open(k)).dataset.key = k;
  }
  if(admin() && !previewRole){
    action(document.querySelector("#nav"),"Vista previa de roles",()=>{
      const box=el("dialog",undefined,document.body);
      box.style.cssText="width:min(56rem,96vw);max-height:94dvh";
      box.setAttribute("aria-label","Vista previa de roles");
      el("h3","Vista previa · Datos de ejemplo",box);
      const label=el("label","Ver la Mini App como",box);
      const select=el("select",undefined,label);
      for(const role of ["CLIENT","EMPLOYEE","ADMIN","OWNER"])el("option",labels[role],select).value=role;
      action(box,"Volver a mi cuenta",()=>box.close());
      const frame=el("iframe",undefined,box);
      frame.style.cssText="width:100%;height:64dvh;border:0;margin-top:.75rem";
      const show=()=>{frame.title="Vista de "+labels[select.value];frame.src=location.pathname+"?preview="+select.value+"&tenant=ejemplo";};
      select.onchange=show;box.addEventListener("close",()=>box.remove());box.showModal();show();
    });
  }
  await open(
    tabs.some(([k]) => k === qs.get("view")) ? qs.get("view") : "agenda",
  );
} catch (e) {
  feedback.textContent = e.message;
}
