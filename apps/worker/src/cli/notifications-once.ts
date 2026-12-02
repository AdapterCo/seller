/**
 * Executa uma rodada do agendador e do despacho de WhatsApp sem fila (operação/diagnóstico ou
 * ambiente sem Redis). Mesmas garantias do worker: deduplicação de ocorrências e outbox com lease.
 *
 * Uso: pnpm notifications:once
 */
import { createPrisma } from "@adapter/db";
import { processBatch } from "@adapter/expedition";
import { MlApi, MlHttpClient, TokenService } from "@adapter/mercadolivre";
import { parseKeyRing } from "@adapter/shared/crypto";
import { ConfigError, mlConfigured, parseEnv, syncCliEnvSchema } from "@adapter/shared/env";
import { LocalStorage } from "@adapter/storage";
import { createWhatsAppProvider } from "@adapter/whatsapp";
import { hostname } from "node:os";
import { outboxTick, scheduleTick } from "../processors/notifications";

async function main() {
  let env;
  try {
    env = parseEnv(syncCliEnvSchema);
  } catch (err) {
    console.error(err instanceof ConfigError ? err.message : err);
    process.exitCode = 2;
    return;
  }
  const db = createPrisma({ connectionString: env.DATABASE_URL, maxConnections: 3 });
  try {
    const storage = new LocalStorage(env.STORAGE_PATH);
    const provider = createWhatsAppProvider(env);
    let generate = async (_t: string, _b: string): Promise<unknown> => {
      throw new Error("Integração Mercado Livre não configurada: lotes agendados não podem ser gerados");
    };
    if (mlConfigured(env)) {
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
        storage,
        api: new MlApi(http),
        tokens,
        workerId: `cli:${hostname()}:${process.pid}`,
        config: { fetchMode: env.LABEL_FETCH_MODE, chunkSize: env.LABEL_BATCH_MAX_IDS, retentionDays: env.FILE_RETENTION_DAYS },
      };
      generate = (tenantId, batchId) => processBatch(deps, { tenantId, batchId });
    }
    const notif = { db, storage, provider, processBatch: generate };
    console.log(JSON.stringify({ schedules: await scheduleTick(notif), outbox: await outboxTick(notif), provider: provider.name, providerEnabled: provider.enabled }));
  } finally {
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error("Falha:", err instanceof Error ? `${err.name}: ${err.message}` : err);
  process.exitCode = 1;
});
