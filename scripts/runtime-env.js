import { readFileSync, writeFileSync } from "node:fs";
const contents = readFileSync(".env", "utf8")
  .split(/\r?\n/)
  .filter((x) => !/^\s*(DB_OWNER_PASSWORD|APP_DB_PASSWORD|GROQ_API_KEY)=/.test(x))
  .join("\n");
writeFileSync(".env.runtime", contents, { mode: 0o600 });
const values = Object.fromEntries(
  contents
    .split(/\r?\n/)
    .filter((line) => line.includes("="))
    .map((line) => [
      line.slice(0, line.indexOf("=")),
      line.slice(line.indexOf("=") + 1),
    ]),
);
writeFileSync(
  ".s3-config.json",
  JSON.stringify({
    identities: [
      {
        name: "reporting",
        credentials: [
          {
            accessKey: values.AWS_ACCESS_KEY_ID,
            secretKey: values.AWS_SECRET_ACCESS_KEY,
          },
        ],
        actions: ["Admin", "Read", "Write", "List", "Tagging"],
      },
    ],
  }),
  { mode: 0o600 },
);
console.log("Configuración de ejecución actualizada.");
