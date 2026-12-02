/**
 * Processa imediatamente os lotes pendentes ou abandonados, sem fila (operação/diagnóstico ou
 * ambiente sem Redis). Usa o mesmo lease do worker: lotes em processamento são ignorados.
 *
 * Uso: pnpm batches:once [-- --batch <uuid>]
 */
import { createPrisma } from "@adapter/db";
import { findRecoverableBatches, processBatch } from "@adapter/expedition";
import { MlApi, MlHttpClient, TokenService } from "@adapter/mercadolivre";
import { parseKeyRing } from "@adapter/shared/crypto";
import { ConfigError, mlConfigured, parseEnv, syncCliEnvSchema } from "@adapter/shared/env";
import { LocalStorage } from "@adapter/storage";
import { hostname } from "node:os";
import { parseArgs } from "node:util";

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === "--") argv.shift();
  const { values } = parseArgs({ args: argv, options: { batch: { type: "string" } } });
  if (values.batch && !/^[0-9a-f-]{36}$/i.test(values.batch)) {
    console.error("Uso: pnpm batches:once [-- --batch <uuid>]");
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
    const http = new MlHttpClient({ baseUrl: env.ML_API_URL });
    const tokens = new TokenService(db, parseKeyRing(env.TOKEN_ENCRYPTION_KEY), http, {
      clientId: env.ML_CLIENT_ID!,
      clientSecret: env.ML_CLIENT_SECRET!,
      redirectUri: env.ML_REDIRECT_URI!,
      authUrl: env.ML_AUTH_URL,
      usePkce: env.ML_USE_PKCE,
    });
    const deps = {
      db,
      storage: new LocalStorage(env.STORAGE_PATH),
      api: new MlApi(http),
      tokens,
      workerId: `cli:${hostname()}:${process.pid}`,
      config: {
        fetchMode: env.LABEL_FETCH_MODE,
        chunkSize: env.LABEL_BATCH_MAX_IDS,
        retentionDays: env.FILE_RETENTION_DAYS,
        volumeMaxBytes: Math.floor(env.LABEL_PDF_VOLUME_MAX_MB * 1024 * 1024),
      },
    };
    const targets = values.batch
      ? await db.labelBatch.findMany({ where: { id: values.batch }, select: { id: true, tenantId: true } })
      : await findRecoverableBatches(db, new Date(), 0);
    if (targets.length === 0) console.log("Nenhum lote pendente.");
    for (const b of targets) {
      const outcome = await processBatch(deps, { tenantId: b.tenantId, batchId: b.id });
      console.log(JSON.stringify({ batchId: b.id, ...outcome }));
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error("Falha:", err instanceof Error ? `${err.name}: ${err.message}` : err);
  // exitCode (e não exit): deixa conexões fecharem — evita assert do libuv no Windows.
  process.exitCode = 1;
});
