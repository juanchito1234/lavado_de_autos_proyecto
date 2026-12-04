import { jest } from "@jest/globals";
import { once } from "node:events";
import express from "express";
import nock from "nock";
import request from "supertest";
import { setup } from "./harness.js";
import { pool } from "../src/db.js";
import { createApp } from "../src/main.js";
import { mountBot } from "../src/telegram.js";

test("Telegram abre los flujos de catálogo y reserva sin consultar a Groq", async () => {
  Object.assign(process.env, {
    JWT_SECRET: "x".repeat(32), BOT_INTERNAL_SECRET: "test",
    BOT_TOKEN: "123:test", TELEGRAM_WEBHOOK_SECRET: "hook", GROQ_API_KEY: "test",
  });
  const db = await setup();
  const query = (sql, args) => db.pg.query(sql, args);
  const connection = jest.spyOn(pool, "connect").mockResolvedValue({ query, release() {} });
  const servers = [];
  try {
    for (const domain of ["tenant", "catalog", "gateway"]) {
      const server = (await createApp(domain)).listen(0, "127.0.0.1");
      servers.push(server);
      await once(server, "listening");
      const origin = "http://127.0.0.1:" + server.address().port;
      if (domain === "gateway") process.env.API_BASE_URL = origin + "/api/v1";
      else process.env["UPSTREAM_" + domain.toUpperCase()] = origin;
    }
    const api = request(process.env.API_BASE_URL);
    const { body: session } = await api.post("/tenants").set("x-bot-secret", "test")
      .send({ name: "Lavadero de prueba", telegram_id: "42", accepted: true }).expect(200);
    await api.post("/tenants/" + session.tenant_id + "/catalog")
      .set("authorization", "Bearer " + session.access_token)
      .send({ name: "Lavado exterior", default_duration_min: 30 }).expect(200);
    const store = new Map([["bot:session:42", JSON.stringify({ ...session, tenant: session.tenant_id })]]);
    const app = express();
    mountBot(app, {
      get: key => store.get(key),
      set: (key, value) => store.set(key, value),
      eval: async (_, options) => store.delete(options.keys[0]),
    });
    const replies = [];
    const telegram = nock("https://api.telegram.org").persist();
    telegram.post("/bot123:test/getMe").reply(200, { ok: true, result: { id: 123, username: "test", is_bot: true } });
    telegram.post("/bot123:test/answerCallbackQuery").reply(200, { ok: true, result: true });
    telegram.post("/bot123:test/sendMessage").reply((_, body) => {
      replies.push(body);
      return [200, { ok: true, result: { message_id: 2 } }];
    });
    const send = update => request(app).post("/telegram").set("x-telegram-bot-api-secret-token", "hook").send(update).expect(200);
    const from = { id: 42, is_bot: false, first_name: "Prueba" };
    const chat = { id: 42, type: "private" };
    const message = { message_id: 1, date: 1, chat, from, text: "qué servicios tengo" };
    await send({ update_id: 1, message });
    expect(replies[0].text).toContain("Lavado exterior (30 min)");
    const reserve = replies[0].reply_markup.inline_keyboard[0][0].callback_data;
    expect(reserve).toBe("reserve");
    await send({ update_id: 2, callback_query: { id: "click", from, message, data: reserve } });
    expect(replies[1].text).toBe("Selecciona el tipo de vehículo.");
    await send({ update_id: 3, message: { ...message, text: "Quiero hacer una reserva" } });
    expect(replies[2].reply_markup).toEqual(replies[1].reply_markup);
  } finally {
    nock.cleanAll();
    for (const server of servers) server.close();
    connection.mockRestore();
    await db.pg.close();
  }
}, 60000);
