import { writeFileSync, mkdirSync, cpSync } from "node:fs";
import { routes } from "../src/contracts.js";
import { models, responses } from "./api-models.js";
mkdirSync("contracts", { recursive: true });
cpSync("db/migration", "helm/turnolavado/migrations", { recursive: true });
const paths = {};
const schemas = {
  ...models,
  Error: {
    type: "object",
    properties: {
      error: {
        type: "object",
        properties: {
          code: { type: "string" },
          message: { type: "string" },
          details: { type: "object" },
        },
      },
    },
  },
};
for (const r of routes) {
  const path = r.path.replace(/:(\w+)/g, "{$1}");
  const params = [...r.path.matchAll(/:(\w+)/g)].map((m) => ({
    name: m[1],
    in: "path",
    required: true,
    schema: { type: "string", format: "uuid" },
  }));
  const schema = JSON.parse(
    JSON.stringify(r.schema).replace(/"const":true/g, '"enum":[true]'),
  );
  if (r.method === "get")
    for (const [name, s] of Object.entries(schema.properties))
      params.push({
        name,
        in: "query",
        required: schema.required.includes(name),
        schema: s,
      });
  const op = {
    operationId: r.name,
    tags: [r.domain],
    security: r.roles.length ? [{ bearer: [] }] : [],
    parameters: params,
    responses: {
      200: {
        description: "Operación realizada",
        content: { "application/json": { schema: responses[r.name] } },
      },
      default: {
        description: "Error",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
          },
        },
      },
    },
  };
  if (r.method !== "get" && Object.keys(schema.properties).length)
    op.requestBody = {
      required: true,
      content: { "application/json": { schema } },
    };
  (paths[path] ??= {})[r.method] = op;
}
paths["/payments/webhook"] = {
  post: {
    operationId: "stripeWebhook",
    tags: ["payment"],
    parameters: [
      {
        in: "header",
        name: "stripe-signature",
        required: true,
        schema: { type: "string" },
      },
    ],
    requestBody: {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            required: ["type", "data"],
            properties: { type: { type: "string" }, data: { type: "object" } },
          },
        },
      },
    },
    responses: {
      200: { description: "Evento recibido" },
      400: { description: "Firma inválida" },
    },
  },
};
const spec = {
  openapi: "3.0.3",
  info: { title: "TurnoLavado", version: "1.0.0" },
  servers: [{ url: "/api/v1" }],
  paths,
  components: {
    schemas,
    securitySchemes: {
      bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    },
  },
};
writeFileSync("contracts/openapi.json", JSON.stringify(spec, null, 2) + "\n");
const ops = {};
for (const [path, methods] of Object.entries(spec.paths))
  for (const [method, op] of Object.entries(methods))
    ops[op.operationId] = { method, path };
writeFileSync(
  "contracts/sdk.js",
  "export const operations = " + JSON.stringify(ops, null, 2) + ";\n",
);
