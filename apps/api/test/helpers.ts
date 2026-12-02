import { createPrisma, type Db, type Role } from "@adapter/db";
import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import { inject } from "vitest";
import { buildApp, type AppDeps } from "../src/app";
import { loadApiConfig, type ApiConfig } from "../src/config";
import { hashPassword } from "../src/lib/password";

export const APP_ORIGIN = "http://localhost:5173";
export const PASSWORD = "Senha-de-Teste-123!";

let passwordHash: Promise<string> | undefined;

export function testConfig(overrides: Record<string, string> = {}): ApiConfig {
  return loadApiConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_URL: inject("databaseUrl"),
    APP_URL: APP_ORIGIN,
    SESSION_SECRET: randomBytes(32).toString("hex"),
    TOKEN_ENCRYPTION_KEY: `v1:${randomBytes(32).toString("base64")}`,
    TRUST_PROXY: "false",
    LOGIN_RATE_LIMIT_PER_MINUTE: "1000",
    ...overrides,
  });
}

export interface TestContext {
  app: FastifyInstance;
  db: Db;
  close(): Promise<void>;
}

export async function createTestApp(
  overrides: Record<string, string> = {},
  extra: Pick<AppDeps, "mlFetch" | "syncQueue" | "batchQueue" | "storage" | "whatsapp" | "logStream"> = {},
): Promise<TestContext> {
  const config = testConfig(overrides);
  const db = createPrisma({ connectionString: config.env.DATABASE_URL, maxConnections: 5 });
  // Com logStream usa a configuração de log de produção (redação); sem ele, silencioso.
  const app = await buildApp({ config, db, ...(extra.logStream ? {} : { logger: false }), ...extra });
  await app.ready();
  return {
    app,
    db,
    close: async () => {
      await app.close();
      await db.$disconnect();
    },
  };
}

export interface SeededUser {
  userId: string;
  email: string;
  membershipId: string;
}

export interface SeededTenant {
  tenantId: string;
  owner: SeededUser;
}

const uid = () => randomUUID().slice(0, 8);

/** Cria organização fictícia com um OWNER (dados de teste). */
export async function seedTenant(db: Db, name = `Loja ${uid()}`): Promise<SeededTenant> {
  const tenant = await db.tenant.create({ data: { name, slug: `loja-${uid()}-${uid()}` } });
  const owner = await addUser(db, tenant.id, "OWNER");
  return { tenantId: tenant.id, owner };
}

export async function addUser(db: Db, tenantId: string, role: Role, email = `u-${uid()}@example.test`): Promise<SeededUser> {
  passwordHash ??= hashPassword(PASSWORD);
  const user = await db.user.upsert({
    where: { email },
    create: { email, name: `Usuário ${role}`, passwordHash: await passwordHash },
    update: {},
  });
  const membership = await db.membership.create({ data: { tenantId, userId: user.id, role } });
  return { userId: user.id, email, membershipId: membership.id };
}

export interface Client {
  cookie: string;
  csrf: string;
  request(opts: InjectOptions): Promise<LightMyRequestResponse>;
}

export function cookieFrom(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : [raw];
  const session = list.find((c): c is string => typeof c === "string" && c.startsWith("as_session="));
  if (!session) throw new Error("cookie de sessão ausente");
  return session.split(";")[0]!;
}

/** Faz login e retorna um cliente autenticado (cookie + CSRF + Origin corretos). */
export async function login(app: FastifyInstance, email: string, password = PASSWORD): Promise<Client> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    headers: { origin: APP_ORIGIN },
    payload: { email, password },
  });
  if (res.statusCode !== 200) throw new Error(`login falhou: ${res.statusCode} ${res.body}`);
  const cookie = cookieFrom(res);
  const csrf = res.json().csrfToken as string;
  return {
    cookie,
    csrf,
    request: (opts) =>
      app.inject({
        ...opts,
        headers: { origin: APP_ORIGIN, cookie, "x-csrf-token": csrf, ...(opts.headers ?? {}) },
      }),
  };
}
