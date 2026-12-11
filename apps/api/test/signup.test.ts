import { TERMS_VERSION } from "@adapter/shared";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_ORIGIN, cookieFrom, createTestApp, login, seedTenant, testConfig, type TestContext } from "./helpers";

const LEGAL = { LEGAL_COMPANY_NAME: "Empresa de Teste Ltda", LEGAL_COMPANY_DOCUMENT: "00.000.000/0000-00", LEGAL_CONTACT_EMAIL: "privacidade@example.test" };
const STRONG = "Senha-Forte-Cadastro-1!";

let open: TestContext;
let closed: TestContext;
beforeAll(async () => {
  open = await createTestApp({ SIGNUP_ENABLED: "true", SIGNUP_RATE_LIMIT_PER_HOUR: "1000", ...LEGAL });
  closed = await createTestApp();
});
afterAll(async () => {
  await open.close();
  await closed.close();
});

const body = (over: Record<string, unknown> = {}) => ({
  company: "Loja Cadastro",
  name: "Pessoa Cadastro",
  email: `c-${randomUUID().slice(0, 8)}@example.test`,
  password: STRONG,
  acceptTerms: true,
  termsVersion: TERMS_VERSION,
  ...over,
});
const signup = (ctx: TestContext, payload: Record<string, unknown>, remoteAddress = "10.1.0.1") =>
  ctx.app.inject({ method: "POST", url: "/api/v1/signup", remoteAddress, headers: { origin: APP_ORIGIN }, payload });

describe("cadastro de empresas", () => {
  it("fica fechado por padrão e sem dados da empresa responsável", async () => {
    expect((await signup(closed, body())).statusCode).toBe(403);
    const info = await closed.app.inject({ method: "GET", url: "/api/v1/public/info" });
    expect(info.json()).toEqual({ signupEnabled: false, termsVersion: TERMS_VERSION, legal: null });
  });

  it("aberto, mostra os dados da empresa responsável", async () => {
    const info = await open.app.inject({ method: "GET", url: "/api/v1/public/info" });
    expect(info.json()).toEqual({
      signupEnabled: true,
      termsVersion: TERMS_VERSION,
      legal: { companyName: LEGAL.LEGAL_COMPANY_NAME, document: LEGAL.LEGAL_COMPANY_DOCUMENT, contactEmail: LEGAL.LEGAL_CONTACT_EMAIL },
    });
  });

  it("cria a organização com a pessoa como administradora, já conectada, e grava o aceite", async () => {
    const payload = body({ email: `Maiusculo-${randomUUID().slice(0, 8)}@Example.test` });
    const res = await signup(open, payload);
    expect(res.statusCode).toBe(201);
    const me = res.json();
    expect(me.role).toBe("OWNER");
    expect(me.tenant.name).toBe("Loja Cadastro");
    expect(me.user.email).toBe(String(payload.email).toLowerCase());

    const cookie = cookieFrom(res);
    expect((await open.app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie } })).statusCode).toBe(200);
    const user = await open.db.user.findUniqueOrThrow({ where: { email: me.user.email } });
    expect(user.termsVersion).toBe(TERMS_VERSION);
    expect(user.termsAcceptedAt).toBeInstanceOf(Date);
    const log = await open.db.auditLog.findFirstOrThrow({ where: { tenantId: me.tenant.id, action: "tenant.signup" } });
    expect(JSON.stringify(log)).not.toContain(STRONG);
    await login(open.app, me.user.email, STRONG);
  });

  it("a nova organização não vê nada de outras", async () => {
    const other = await seedTenant(open.db);
    const res = await signup(open, body());
    const me = res.json();
    expect(me.memberships).toHaveLength(1);
    const headers = { origin: APP_ORIGIN, cookie: cookieFrom(res), "x-csrf-token": me.csrfToken };
    const sw = await open.app.inject({ method: "POST", url: "/api/v1/auth/tenant", headers, payload: { tenantId: other.tenantId } });
    expect(sw.statusCode).toBe(404);
  });

  it("mesmo nome de empresa gera endereço diferente", async () => {
    const a = (await signup(open, body({ company: "Loja Igual" }))).json();
    const b = (await signup(open, body({ company: "Loja Igual" }))).json();
    expect(a.tenant.slug).not.toBe(b.tenant.slug);
  });

  it("recusa sem aceite, termos antigos, senha fraca e e-mail já cadastrado, sem criar nada", async () => {
    const before = await open.db.tenant.count();
    expect((await signup(open, body({ acceptTerms: false }))).statusCode).toBe(400);
    expect((await signup(open, body({ termsVersion: "2000-01-01" }))).statusCode).toBe(409);
    expect((await signup(open, body({ password: "curta" }))).statusCode).toBe(400);
    const { owner } = await seedTenant(open.db);
    const dup = await signup(open, body({ email: owner.email.toUpperCase() }));
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.message).toContain("já tem conta");
    expect(await open.db.tenant.count()).toBe(before + 1);
  });

  it("limita cadastros por hora de cada IP", async () => {
    const ctx = await createTestApp({ SIGNUP_ENABLED: "true", SIGNUP_RATE_LIMIT_PER_HOUR: "2", ...LEGAL });
    try {
      const codes = [];
      for (let i = 0; i < 3; i++) codes.push((await signup(ctx, body(), "10.2.0.1")).statusCode);
      expect(codes).toEqual([201, 201, 429]);
    } finally {
      await ctx.close();
    }
  });

  it("não sobe aberto sem os dados da empresa responsável", () => {
    expect(() => testConfig({ SIGNUP_ENABLED: "true" })).toThrow("LEGAL_COMPANY_NAME");
  });
});
