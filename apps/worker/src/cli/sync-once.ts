/**
 * Executa uma sincronização imediata de uma conta, sem fila (operação/diagnóstico).
 * Respeita o mesmo lease por conta do worker: se houver sincronização em andamento,
 * retorna SKIPPED_LOCKED sem executar.
 *
 * Uso: pnpm sync:once -- --account <uuid> [--kind AUTO|RECONCILE]
 */
import { createPrisma } from "@adapter/db";
import { MlApi, MlHttpClient, syncAccount, TokenService } from "@adapter/mercadolivre";
import { parseKeyRing } from "@adapter/shared/crypto";
import { ConfigError, mlConfigured, parseEnv, syncCliEnvSchema } from "@adapter/shared/env";
import { hostname } from "node:os";
import { parseArgs } from "node:util";

async function main() {
  // pnpm repassa o separador "--" literal: descartado antes do parse estrito.
  const argv = process.argv.slice(2);
  if (argv[0] === "--") argv.shift();
  const { values } = parseArgs({
    args: argv,
    options: { account: { type: "string" }, kind: { type: "string", default: "AUTO" } } });
  if (!values.account || !/^[0-9a-f-]{36}$/i.test(values.account) || !["AUTO", "RECONCILE"].includes(values.kind!)) {
    console.error("Uso: pnpm sync:once -- --account <uuid> [--kind AUTO|RECONCILE]");
    process.exit(2);
  }
  let env;
  try {
    env = parseEnv(syncCliEnvSchema);
  } catch (err) {
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(2);
  }
  if (!mlConfigured(env)) {
    console.error("Integração Mercado Livre não configurada (ML_CLIENT_ID/SECRET/REDIRECT_URI).");
    process.exit(2);
  }
  const db = createPrisma({ connectionString: env.DATABASE_URL, maxConnections: 3 });
  try {
    const account = await db.marketplaceAccount.findUnique({ where: { id: values.account }, select: { tenantId: true } });
    if (!account) {
      console.error("Conta não encontrada.");
      process.exit(3);
    }
    const http = new MlHttpClient({ baseUrl: env.ML_API_URL });
    const tokens = new TokenService(db, parseKeyRing(env.TOKEN_ENCRYPTION_KEY), http, {
      clientId: env.ML_CLIENT_ID!,
      clientSecret: env.ML_CLIENT_SECRET!,
      redirectUri: env.ML_REDIRECT_URI!,
      authUrl: env.ML_AUTH_URL,
      usePkce: env.ML_USE_PKCE,
    });
    const outcome = await syncAccount(
      { db, api: new MlApi(http), tokens, workerId: `cli:${hostname()}:${process.pid}`, config: { initialImportDays: env.INITIAL_IMPORT_DAYS } },
      { tenantId: account.tenantId, accountId: values.account, kind: values.kind as "AUTO" | "RECONCILE" },
    );
    console.log(JSON.stringify(outcome));
    process.exitCode = outcome.result === "SUCCEEDED" || outcome.result === "SKIPPED_LOCKED" ? 0 : 1;
  } finally {
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error("Falha:", err instanceof Error ? err.name : err);
  // exitCode (e não exit): deixa conexões fecharem — evita assert do libuv no Windows.
  process.exitCode = 1;
});
