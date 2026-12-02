import type { Db } from "@adapter/db";
import { MlApi, MlHttpClient, TokenService, type FetchLike, type MlOAuthConfig } from "@adapter/mercadolivre";
import { JOBS, syncJobId, type SyncAccountJob } from "@adapter/shared/queues";
import { mlConfigured } from "@adapter/shared/env";
import type { ApiConfig } from "../config";

export interface MlDeps {
  oauth: MlOAuthConfig;
  http: MlHttpClient;
  api: MlApi;
  tokens: TokenService;
}

/** Dependências da integração; null quando as credenciais do DevCenter não foram configuradas. */
export function createMlDeps(config: ApiConfig, db: Db, fetchImpl?: FetchLike): MlDeps | null {
  const env = config.env;
  if (!mlConfigured(env)) return null;
  const oauth: MlOAuthConfig = {
    clientId: env.ML_CLIENT_ID!,
    clientSecret: env.ML_CLIENT_SECRET!,
    redirectUri: env.ML_REDIRECT_URI!,
    authUrl: env.ML_AUTH_URL,
    usePkce: env.ML_USE_PKCE,
  };
  const http = new MlHttpClient({ baseUrl: env.ML_API_URL, ...(fetchImpl ? { fetchImpl } : {}) });
  return { oauth, http, api: new MlApi(http), tokens: new TokenService(db, config.keyRing, http, oauth) };
}

/** Subconjunto da Queue do BullMQ usado pela API (facilita testes sem Redis). */
export interface SyncQueue {
  add(
    name: string,
    data: SyncAccountJob,
    opts: { jobId: string; removeOnComplete: boolean; removeOnFail: boolean; attempts: number; backoff: { type: "exponential"; delay: number } },
  ): Promise<{ id?: string | undefined }>;
  remove(jobId: string): Promise<unknown>;
}

export async function enqueueSync(queue: SyncQueue, job: SyncAccountJob): Promise<string> {
  const jobId = syncJobId(job.accountId, job.kind);
  // jobId determinístico: se já houver execução pendente da conta, não duplica.
  await queue.add(JOBS.syncAccount, job, {
    jobId,
    removeOnComplete: true,
    removeOnFail: true,
    attempts: 3,
    backoff: { type: "exponential", delay: 30_000 },
  });
  return jobId;
}
