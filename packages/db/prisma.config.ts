import { config } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "prisma/config";

// .env da raiz do monorepo (se existir); variáveis já definidas no ambiente prevalecem.
config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../.env"), quiet: true });

// DATABASE_URL vem do ambiente (ou do .env em desenvolvimento). Comandos que não
// acessam o banco (generate, migrate diff) funcionam sem ela.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env.DATABASE_URL ?? "",
  },
});
