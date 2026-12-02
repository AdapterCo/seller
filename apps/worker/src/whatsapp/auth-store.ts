import type { Db } from "@adapter/db";
import { decryptSecret, encryptSecret, type KeyRing } from "@adapter/shared/crypto";
import { BufferJSON, initAuthCreds, proto, type AuthenticationCreds, type AuthenticationState, type SignalDataTypeMap } from "baileys";

/** Sessão do WhatsApp no banco, cada valor cifrado e vinculado à organização e à chave. */
export interface AuthStore {
  state: AuthenticationState;
  saveCreds(): Promise<void>;
  /** Termina as gravações na fila e ignora as novas (após desconectar, elas recriariam a sessão apagada). */
  close(): Promise<void>;
}

export async function loadAuthStore(db: Db, ring: KeyRing, tenantId: string): Promise<AuthStore> {
  const aad = (key: string) => `wa:${tenantId}:${key}`;
  const decode = (key: string, enc: string): unknown => JSON.parse(decryptSecret(ring, enc, aad(key)), BufferJSON.reviver);
  let closed = false;
  // Gravações em série: a última sempre vence.
  let queue: Promise<void> = Promise.resolve();

  const write = (entries: [string, unknown][]): Promise<void> => {
    if (closed) return Promise.resolve();
    // Serializa agora: o Baileys altera os objetos depois.
    const rows = entries.map(([key, value]) => ({ key, valueEnc: value == null ? null : encryptSecret(ring, JSON.stringify(value, BufferJSON.replacer), aad(key)) }));
    const run = queue.then(async () => {
      await db.$transaction(
        rows.map(({ key, valueEnc }) =>
          valueEnc === null
            ? db.whatsAppAuthKey.deleteMany({ where: { tenantId, key } })
            : db.whatsAppAuthKey.upsert({ where: { tenantId_key: { tenantId, key } }, create: { tenantId, key, valueEnc }, update: { valueEnc } }),
        ),
      );
    });
    queue = run.catch(() => undefined);
    return run;
  };

  const stored = await db.whatsAppAuthKey.findUnique({ where: { tenantId_key: { tenantId, key: "creds" } } });
  const creds = stored ? (decode("creds", stored.valueEnc) as AuthenticationCreds) : initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          await queue;
          const rows = await db.whatsAppAuthKey.findMany({ where: { tenantId, key: { in: ids.map((id) => `${type}:${id}`) } } });
          const out: { [id: string]: SignalDataTypeMap[T] } = {};
          for (const row of rows) {
            let value = decode(row.key, row.valueEnc);
            if (type === "app-state-sync-key") value = proto.Message.AppStateSyncKeyData.fromObject(value as object);
            out[row.key.slice(type.length + 1)] = value as SignalDataTypeMap[T];
          }
          return out;
        },
        set: (data) => write(Object.entries(data).flatMap(([type, values]) => Object.entries(values ?? {}).map(([id, v]): [string, unknown] => [`${type}:${id}`, v]))),
      },
    },
    saveCreds: () => write([["creds", creds]]),
    close: async () => {
      closed = true;
      await queue;
    },
  };
}
