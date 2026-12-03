import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
const secret = () => randomBytes(32).toString("hex"),
  app = secret();
const values = {
  JWT_SECRET: secret(),
  TELEGRAM_WEBHOOK_SECRET: secret(),
  BOT_INTERNAL_SECRET: secret(),
  DB_OWNER_PASSWORD: secret(),
  APP_DB_PASSWORD: app,
  DATABASE_URL: "postgres://lavadero_app:" + app + "@postgres:5432/lavadero",
  AWS_SECRET_ACCESS_KEY: secret(),
};
const env = readFileSync(".env.example", "utf8")
  .split("\n")
  .map((line) => {
    const k = line.split("=")[0];
    return values[k] ? k + "=" + values[k] : line;
  })
  .join("\n");
writeFileSync(".env", env, { flag: "wx", mode: 0o600 });
console.log(
  "Se creó .env. Completa los valores de Telegram, Stripe y tu URL HTTPS. Después ejecuta node scripts/runtime-env.js.",
);
