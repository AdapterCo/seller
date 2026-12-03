import { z } from "zod";

/** Preferências de operação da organização (tenants.settings); ausentes = padrão do servidor. */
export const tenantSettingsSchema = z.object({
  pollIntervalSeconds: z.number().int().min(60).max(3600),
  fileRetentionDays: z.number().int().min(1).max(90),
  initialImportDays: z.number().int().min(1).max(60),
});
export type TenantSettings = z.infer<typeof tenantSettingsSchema>;

/** Só os valores gravados e válidos; o resto fica a cargo do padrão de quem chama. */
export function storedSettings(json: unknown): Partial<TenantSettings> {
  const source = (json ?? {}) as Record<string, unknown>;
  const out: Partial<TenantSettings> = {};
  for (const key of Object.keys(tenantSettingsSchema.shape) as (keyof TenantSettings)[]) {
    const parsed = tenantSettingsSchema.shape[key].safeParse(source[key]);
    if (parsed.success) out[key] = parsed.data;
  }
  return out;
}

export function settingsDefaults(env: { POLL_INTERVAL_SECONDS: number; FILE_RETENTION_DAYS: number; INITIAL_IMPORT_DAYS: number }): TenantSettings {
  return { pollIntervalSeconds: env.POLL_INTERVAL_SECONDS, fileRetentionDays: env.FILE_RETENTION_DAYS, initialImportDays: env.INITIAL_IMPORT_DAYS };
}
