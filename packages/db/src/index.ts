import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client";

export * from "./generated/prisma/client";

export interface CreatePrismaOptions {
  connectionString: string;
  /** Tamanho máximo do pool de conexões por processo. */
  maxConnections?: number;
}

export function createPrisma({ connectionString, maxConnections = 10 }: CreatePrismaOptions): PrismaClient {
  // TimeZone=UTC na sessão: o driver envia Date como horário UTC sem fuso; com outro fuso de sessão
  // os instantes seriam gravados deslocados (e comparações com now() ficariam erradas).
  const adapter = new PrismaPg({ connectionString, max: maxConnections, options: "-c TimeZone=UTC" });
  return new PrismaClient({ adapter });
}

export type Db = PrismaClient;
