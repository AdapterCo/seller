/** Nomes de filas e jobs compartilhados entre o scheduler e os processadores. */
export const QUEUES = {
  maintenance: "maintenance",
} as const;

export const JOBS = {
  purgeExpired: "purge-expired",
} as const;

/** Prefixo de chaves no Redis (permite compartilhar instância com outros serviços). */
export const QUEUE_PREFIX = "adapter-seller";
