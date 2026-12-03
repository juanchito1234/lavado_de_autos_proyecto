import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import { readFileSync } from "node:fs";
import { equal } from "./core.js";
import { transaction } from "./db.js";
const api = grpc.loadPackageDefinition(
  protoLoader.loadSync("proto/notification.proto", {
    keepCase: true,
    defaults: true,
  }),
).lavadero;
const ca = () =>
  process.env.GRPC_CA_FILE ? readFileSync(process.env.GRPC_CA_FILE) : null;
let client;
export async function deliverySummary(tenant, id) {
  if (!process.env.NOTIFICATION_GRPC) return undefined;
  client ??= new api.Notifications(
    process.env.NOTIFICATION_GRPC,
    ca() ? grpc.credentials.createSsl(ca()) : grpc.credentials.createInsecure(),
  );
  const meta = new grpc.Metadata();
  meta.set("x-service-key", process.env.BOT_INTERNAL_SECRET);
  return new Promise((resolve) =>
    client.bookingDelivery(
      { tenant_id: tenant, booking_id: id },
      meta,
      { deadline: Date.now() + 500 },
      (err, result) => resolve(err ? undefined : result),
    ),
  );
}
export async function serveDelivery() {
  const server = new grpc.Server();
  server.addService(api.Notifications.service, {
    bookingDelivery: async (call, cb) => {
      if (
        !equal(
          call.metadata.get("x-service-key")[0],
          process.env.BOT_INTERNAL_SECRET,
        )
      )
        return cb({
          code: grpc.status.PERMISSION_DENIED,
          message: "Origen inválido.",
        });
      try {
        const r = await transaction(call.request.tenant_id, (d) =>
          d.one(
            "SELECT count(*) FILTER(WHERE sent_at IS NOT NULL)::int AS sent,count(*) FILTER(WHERE sent_at IS NULL)::int AS pending FROM notification WHERE booking_id=$1",
            [call.request.booking_id],
          ),
        );
        cb(null, r);
      } catch {
        cb({ code: grpc.status.INTERNAL, message: "Consulta fallida." });
      }
    },
  });
  const creds = ca()
    ? grpc.ServerCredentials.createSsl(
        ca(),
        [
          {
            cert_chain: readFileSync(process.env.GRPC_CERT_FILE),
            private_key: readFileSync(process.env.GRPC_KEY_FILE),
          },
        ],
        false,
      )
    : grpc.ServerCredentials.createInsecure();
  await new Promise((ok, fail) =>
    server.bindAsync(process.env.GRPC_BIND || "0.0.0.0:50051", creds, (e) =>
      e ? fail(e) : ok(),
    ),
  );
  return server;
}
