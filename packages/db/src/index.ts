import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client";

export * from "./generated/prisma/client";

export interface CreatePrismaOptions {
  connectionString: string;
  /** Tamanho máximo do pool de conexões por processo. */
  maxConnections?: number;
}

export function createPrisma({ connectionString, maxConnections = 10 }: CreatePrismaOptions): PrismaClient {
  const adapter = new PrismaPg({ connectionString, max: maxConnections });
  return new PrismaClient({ adapter });
}

export type Db = PrismaClient;
