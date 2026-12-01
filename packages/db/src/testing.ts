/**
 * Utilitários de teste: PostgreSQL real para testes de integração.
 *
 * - Se TEST_DATABASE_ADMIN_URL estiver definida (ex.: serviço postgres no CI), cria bancos
 *   descartáveis nela.
 * - Caso contrário, sobe um PostgreSQL embutido (pacote embedded-postgres) em diretório
 *   temporário, sem Docker.
 * Em ambos os casos aplica as migrations com `prisma migrate deploy` (mesmo caminho de produção).
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const DB_PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface TestDatabaseServer {
  /** Cria um banco novo, aplica migrations e retorna a URL. */
  createDatabase(name: string): Promise<string>;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", rej);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => (typeof addr === "object" && addr ? res(addr.port) : rej(new Error("porta indisponível"))));
    });
  });
}

export function migrate(databaseUrl: string): void {
  const prismaCli = join(DB_PACKAGE_DIR, "node_modules", "prisma", "build", "index.js");
  const result = spawnSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: DB_PACKAGE_DIR,
    env: { ...process.env, DATABASE_URL: databaseUrl, PRISMA_HIDE_UPDATE_MESSAGE: "1" },
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`prisma migrate deploy falhou:\n${result.stdout}\n${result.stderr}`);
  }
}

function withDatabase(adminUrl: string, name: string): string {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

async function createAndMigrate(adminUrl: string, name: string): Promise<string> {
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error("nome de banco inválido");
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    // UTF-8 explícito: no Windows o cluster pode nascer com WIN1252.
    await client.query(`CREATE DATABASE "${name}" ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0`);
  } finally {
    await client.end();
  }
  const url = withDatabase(adminUrl, name);
  migrate(url);
  return url;
}

export async function startTestDatabaseServer(): Promise<TestDatabaseServer> {
  const external = process.env.TEST_DATABASE_ADMIN_URL;
  if (external) {
    return {
      createDatabase: (name) => createAndMigrate(external, name),
      stop: async () => {},
    };
  }

  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const dir = mkdtempSync(join(tmpdir(), "adapter-seller-pg-"));
  const port = await freePort();
  const password = randomBytes(12).toString("hex");
  const server = new EmbeddedPostgres({
    databaseDir: join(dir, "data"),
    user: "postgres",
    password,
    port,
    persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    onLog: () => {},
    onError: () => {},
  });
  await server.initialise();
  await server.start();
  const adminUrl = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;

  return {
    createDatabase: (name) => createAndMigrate(adminUrl, name),
    stop: async () => {
      await server.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
