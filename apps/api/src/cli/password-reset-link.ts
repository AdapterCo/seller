/**
 * Cria um link de uso único para o usuário definir uma nova senha. Exige acesso ao servidor
 * (nunca via HTTP); a senha atual continua valendo até o link ser usado.
 *
 * Uso: docker compose run --rm api node dist/cli/password-reset-link.js --email voce@empresa.com.br
 */
import { createPrisma } from "@adapter/db";
import { parseArgs } from "node:util";
import { loadApiConfig } from "../config";
import { createResetToken, RESET_TTL_MINUTES } from "../lib/password-reset";

async function main() {
  // pnpm repassa o separador "--" literal: descartado antes do parse estrito.
  const argv = process.argv.slice(2);
  if (argv[0] === "--") argv.shift();
  const { values } = parseArgs({ args: argv, options: { email: { type: "string" } } });
  if (!values.email) {
    console.error("Uso: password-reset-link --email voce@empresa.com.br");
    process.exitCode = 2;
    return;
  }
  const config = loadApiConfig();
  const db = createPrisma({ connectionString: config.env.DATABASE_URL, maxConnections: 2 });
  try {
    const user = await db.user.findUnique({ where: { email: values.email.trim().toLowerCase() }, include: { memberships: { select: { tenantId: true } } } });
    if (!user || user.status !== "ACTIVE") {
      console.error("Não há usuário ativo com este e-mail.");
      process.exitCode = 3;
      return;
    }
    await db.auditLog.createMany({
      data: user.memberships.map((m) => ({ tenantId: m.tenantId, actorUserId: null, action: "auth.password_reset_link", targetType: "user", targetId: user.id })),
    });
    console.log(`Link válido por ${RESET_TTL_MINUTES} minutos e uma única vez. Entregue por um canal seguro:`);
    console.log(`${config.appOrigin}/nova-senha#token=${createResetToken(config.env.SESSION_SECRET, user)}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error("Falha ao criar o link:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
