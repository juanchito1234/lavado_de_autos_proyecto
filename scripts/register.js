import { readFileSync } from "node:fs";
for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) process.env[m[1]] ??= m[2];
}
const { BOT_TOKEN, PUBLIC_URL, TELEGRAM_WEBHOOK_SECRET } = process.env;
if (
  !BOT_TOKEN ||
  !TELEGRAM_WEBHOOK_SECRET ||
  !PUBLIC_URL?.startsWith("https://")
)
  throw Error("Completa la configuración de Telegram.");
for (const [method, body] of [
  [
    "setWebhook",
    {
      url: PUBLIC_URL + "/telegram",
      secret_token: TELEGRAM_WEBHOOK_SECRET,
      allowed_updates: ["message", "callback_query"],
    },
  ],
  [
    "setMyCommands",
    {
      commands: [
        ["start", "Entrar al lavadero"],
        ["menu", "Menú principal"],
        ["reservar", "Elegir servicio y hora"],
        ["mis_reservas", "Pagar o cancelar una cita"],
        ["reportes", "Informes del establecimiento"],
        ["audit", "Auditoría del establecimiento"],
      ].map(([command, description]) => ({ command, description })),
    },
  ],
]) {
  const r = await fetch(
    "https://api.telegram.org/bot" + BOT_TOKEN + "/" + method,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  if (!r.ok) throw Error(method + " falló: " + r.status);
  console.log(method + " completado.");
}
