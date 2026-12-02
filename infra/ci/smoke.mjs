#!/usr/bin/env node
/**
 * Teste de ponta a ponta da pilha Docker de PRODUÇÃO (somente CI), via HTTP pelo nginx (web).
 * Integrações por SIMULADOR do Mercado Livre — dados fictícios; não é homologação.
 *
 *   seed    conecta a conta (OAuth), espera o worker importar pela fila (Redis/BullMQ), gera um lote
 *           pela fila, baixa PDF/CSV, exporta relatório e grava o estado esperado em SMOKE_STATE_FILE.
 *   verify  depois de backup → perda total dos volumes → restauração: confere login, pedidos, lote,
 *           arquivos byte a byte (sha256) e que os tokens restaurados ainda decifram (nova sincronização).
 *
 * Env: SMOKE_BASE_URL (padrão http://127.0.0.1:8080), SMOKE_ORIGIN (= APP_URL), SMOKE_EMAIL,
 *      SMOKE_PASSWORD, SMOKE_STATE_FILE.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const BASE = process.env.SMOKE_BASE_URL ?? "http://127.0.0.1:8080";
const ORIGIN = required("SMOKE_ORIGIN");
const EMAIL = required("SMOKE_EMAIL");
const PASSWORD = required("SMOKE_PASSWORD");
const STATE_FILE = required("SMOKE_STATE_FILE");
const API = `${BASE}/api/v1`;

function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`defina ${name}`);
  return v;
}

function check(cond, message) {
  if (!cond) throw new Error(`FALHOU: ${message}`);
  log(`ok - ${message}`);
}

const log = (msg) => process.stdout.write(`${msg}
`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(label, fn, timeoutMs = 120_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`FALHOU: tempo esgotado esperando ${label}`);
    await sleep(2000);
  }
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Cliente com cookie de sessão + CSRF, como o navegador (Origin = APP_URL, atrás de proxy HTTPS). */
async function login() {
  const res = await fetch(`${API}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-proto": "https" },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  check(res.status === 200, `login (${res.status})`);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const { csrfToken } = await res.json();
  const call = (method, path, body, extra = {}) =>
    fetch(`${API}${path}`, {
      method,
      redirect: "manual",
      headers: {
        origin: ORIGIN,
        "x-forwarded-proto": "https",
        cookie,
        "x-csrf-token": csrfToken,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...extra,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  const json = async (method, path, body, extra) => {
    const r = await call(method, path, body, extra);
    const text = await r.text();
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  const download = async (fileId) => {
    const r = await call("GET", `/files/${fileId}/download`);
    check(r.status === 200, `download do arquivo ${fileId}`);
    return Buffer.from(await r.arrayBuffer());
  };
  return { call, json, download };
}

async function waitReady() {
  await until("web/api prontos", async () => {
    try {
      const [web, ready] = await Promise.all([fetch(`${BASE}/healthz`), fetch(`${API}/health/ready`)]);
      return web.ok && ready.ok;
    } catch {
      return false;
    }
  });
  log("ok - /healthz e /api/v1/health/ready (banco + Redis)");
}

async function lastSuccess(c, accountId) {
  const { items } = await c.json("GET", "/accounts");
  const a = items.find((x) => x.id === accountId);
  return a?.sync?.lastSuccessAt ? Date.parse(a.sync.lastSuccessAt) : null;
}

async function seed() {
  await waitReady();

  const home = await fetch(`${BASE}/`);
  check(home.ok && (home.headers.get("content-security-policy") ?? "").includes("default-src 'self'"), "SPA servida com CSP");
  check(!!home.headers.get("strict-transport-security"), "HSTS presente");
  check((await fetch(`${API}/orders`)).status === 401, "API exige sessão (401 sem cookie)");

  const c = await login();

  // OAuth do app contra o simulador: o navegador seria redirecionado para ML_AUTH_URL; aqui o
  // callback é chamado direto com o código fixo do simulador e o state emitido pela API.
  const { authorizationUrl } = await c.json("POST", "/accounts/mercadolivre/connect");
  const auth = new URL(authorizationUrl);
  check(auth.searchParams.get("code_challenge_method") === "S256", "OAuth com PKCE S256");
  const cb = await c.call("GET", `/oauth/mercadolivre/callback?code=fixture-code&state=${auth.searchParams.get("state")}`);
  const location = cb.headers.get("location") ?? "";
  check(cb.status === 303 && location.includes("resultado=conectada"), `callback OAuth conecta a conta (${cb.status} ${new URL(location || ORIGIN).searchParams.get("resultado")})`);

  const { items: accounts } = await c.json("GET", "/accounts");
  check(accounts.length === 1 && accounts[0].status === "ACTIVE", "conta ativa");
  const accountId = accounts[0].id;

  // API → Redis → worker: a importação inicial é um job BullMQ.
  await until("importação pelo worker", () => lastSuccess(c, accountId));
  log("ok - worker importou pela fila (sync BullMQ)");
  const orders = (await c.json("GET", "/orders")).items;
  check(orders.length >= 4, `pedidos importados (${orders.length})`);

  const eligible = (await c.json("GET", `/shipments?labelState=ELIGIBLE&accountId=${accountId}`)).items.map((s) => s.id);
  check(eligible.length >= 1, `envios elegíveis (${eligible.length})`);

  const created = await c.json("POST", "/batches", { accountId, shipmentIds: eligible }, { "idempotency-key": randomUUID() });
  const batchId = created.batchId;
  const batch = await until("lote gerado pelo worker", async () => {
    const b = await c.json("GET", `/batches/${batchId}`);
    if (["FAILED", "PARTIAL"].includes(b.status)) throw new Error(`FALHOU: lote terminou como ${b.status}`);
    return b.status === "READY" ? b : null;
  });
  log("ok - worker gerou o lote pela fila (BullMQ)");
  const pdfFile = batch.files.find((f) => f.kind === "LABELS_PDF");
  const csvFile = batch.files.find((f) => f.kind === "PICKING_CSV");
  const pdf = await c.download(pdfFile.id);
  check(pdf.subarray(0, 5).toString() === "%PDF-", "PDF de etiquetas íntegro");
  const picking = await c.download(csvFile.id);

  const report = await c.json("POST", "/reports/export", { type: "orders" });
  const reportCsv = await c.download(report.fileId);
  check(reportCsv.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), "CSV de relatório com BOM");

  const audit = (await c.json("GET", "/audit?limit=100")).items.map((a) => a.action);
  check(audit.includes("batch.create") && audit.includes("report.export"), "auditoria registrada");

  writeFileSync(
    STATE_FILE,
    JSON.stringify(
      {
        accountId,
        batchId,
        orders: orders.length,
        files: { [pdfFile.id]: sha256(pdf), [csvFile.id]: sha256(picking), [report.fileId]: sha256(reportCsv) },
      },
      null,
      2,
    ),
  );
  log(`estado gravado em ${STATE_FILE}`);
}

async function verify() {
  const state = JSON.parse(readFileSync(STATE_FILE, "utf8"));
  await waitReady();
  const c = await login(); // usuário e hash de senha restaurados
  const orders = (await c.json("GET", "/orders")).items;
  check(orders.length === state.orders, `pedidos restaurados (${orders.length})`);
  const batch = await c.json("GET", `/batches/${state.batchId}`);
  check(batch.status === "READY", "lote restaurado (READY)");
  for (const [fileId, hash] of Object.entries(state.files)) {
    check(sha256(await c.download(fileId)) === hash, `arquivo ${fileId} idêntico ao original (sha256)`);
  }
  // Tokens OAuth cifrados restaurados + mesma TOKEN_ENCRYPTION_KEY → nova sincronização funciona.
  const before = (await lastSuccess(c, state.accountId)) ?? 0;
  const res = await c.call("POST", `/accounts/${state.accountId}/sync`, { kind: "AUTO" });
  check(res.status === 202, "sincronização manual aceita após restauração");
  await until("sincronização após restauração", async () => ((await lastSuccess(c, state.accountId)) ?? 0) > before);
  log("ok - tokens restaurados decifrados; worker sincronizou com Redis novo");
}

const mode = process.argv[2];
if (mode === "seed") await seed();
else if (mode === "verify") await verify();
else {
  console.error("uso: node infra/ci/smoke.mjs seed|verify");
  process.exit(2);
}
