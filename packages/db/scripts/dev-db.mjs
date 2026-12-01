// PostgreSQL local para desenvolvimento SEM Docker (pacote embedded-postgres).
// Dados persistem em <raiz>/.data/postgres. Escuta apenas em 127.0.0.1.
// Uso: pnpm dev:db   (Ctrl+C para parar). Depois: pnpm db:migrate:deploy
import EmbeddedPostgres from "embedded-postgres";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const dataDir = resolve(root, ".data/postgres");
const port = Number(process.env.DEV_DB_PORT ?? 5432);
const user = "adapter";
const password = "adapter_dev"; // somente desenvolvimento local
const database = "adapter_seller";

const server = new EmbeddedPostgres({
  databaseDir: dataDir,
  user,
  password,
  port,
  persistent: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  postgresFlags: ["-c", "listen_addresses=127.0.0.1"],
});

if (!existsSync(resolve(dataDir, "PG_VERSION"))) await server.initialise();
await server.start();

const admin = new pg.Client({ connectionString: `postgresql://${user}:${password}@127.0.0.1:${port}/postgres` });
await admin.connect();
const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
if (exists.rowCount === 0) await admin.query(`CREATE DATABASE "${database}" ENCODING 'UTF8' TEMPLATE template0`);
await admin.end();

console.log(`PostgreSQL de desenvolvimento ativo: postgresql://${user}:${password}@127.0.0.1:${port}/${database}`);
console.log("Ctrl+C para parar.");

const stop = async () => {
  await server.stop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
