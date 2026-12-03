import { createClient } from "redis";
export const redis = createClient({
  url: process.env.REDIS_URL,
  disableOfflineQueue: true,
  socket: { connectTimeout: 2000 },
});
redis.on("error", () => {});
export function startRedis() {
  if (!redis.isOpen) redis.connect().catch(() => {});
}
