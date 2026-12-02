/**
 * Cria a primeira organização e o primeiro OWNER.
 *
 * Proteções:
 * - só executa se ainda não existir nenhum OWNER no banco (bootstrap único);
 * - não há senha padrão: a senha é digitada interativamente (sem eco) ou, em automação,
 *   lida da variável BOOTSTRAP_OWNER_PASSWORD (remova-a do ambiente depois);
 * - precisa de acesso direto ao banco (executado no servidor/contêiner, nunca via HTTP).
 *
 * Uso:
 *   pnpm bootstrap:owner -- --email voce@empresa.com.br --name "Seu Nome" --org "Minha Loja"
 */
import { createPrisma } from "@adapter/db";
import { parseArgs } from "node:util";
import { z } from "zod";
import { hashPassword, passwordPolicyError } from "../lib/password";

const argsSchema = z.object({
  email: z.email().max(254),
  name: z.string().trim().min(2).max(120),
  org: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug deve conter apenas a-z, 0-9 e hífens")
    .max(60)
    .optional(),
});

function slugify(value: string): string {
  return (
    value
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "organizacao"
  );
}

async function readHidden(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    // Entrada não interativa: lê a primeira linha do stdin.
    const chunks: Buffer[] = [];
    for await (const chunk of stdin) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString("utf8").split(/\r?\n/)[0] ?? "";
  }
  process.stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (c === "\u0003") {
          stdin.setRawMode(false);
          reject(new Error("Cancelado"));
          return;
        }
        if (c === "\u007f" || c === "\b") value = value.slice(0, -1);
        else value += c;
      }
    };
    stdin.on("data", onData);
  });
}

async function main() {
  // pnpm repassa o separador "--" literal: descartado antes do parse estrito.
  const argv = process.argv.slice(2);
  if (argv[0] === "--") argv.shift();
  const { values } = parseArgs({
    args: argv,
    options: {
      email: { type: "string" },
      name: { type: "string" },
      org: { type: "string" },
      slug: { type: "string" },
    },
    allowPositionals: false,
  });
  const parsed = argsSchema.safeParse(values);
  if (!parsed.success) {
    console.error("Argumentos inválidos:");
    for (const issue of parsed.error.issues) console.error(`  --${issue.path.join(".")}: ${issue.message}`);
    console.error('Uso: pnpm bootstrap:owner -- --email voce@empresa.com.br --name "Seu Nome" --org "Minha Loja"');
    process.exit(2);
  }
  const { name, org } = parsed.data;
  const email = parsed.data.email.trim().toLowerCase();
  const slug = parsed.data.slug ?? slugify(org);

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL não definida.");
    process.exit(2);
  }
  const db = createPrisma({ connectionString: databaseUrl, maxConnections: 2 });

  try {
    const owners = await db.membership.count({ where: { role: "OWNER" } });
    if (owners > 0) {
      console.error("Bootstrap já realizado: já existe ao menos um OWNER. Use convites pela aplicação.");
      process.exit(3);
    }

    let password = process.env.BOOTSTRAP_OWNER_PASSWORD ?? "";
    if (!password) {
      password = await readHidden("Senha do OWNER (mín. 12 caracteres): ");
      const confirm = await readHidden("Confirme a senha: ");
      if (password !== confirm) {
        console.error("As senhas não conferem.");
        process.exit(2);
      }
    }
    const policy = passwordPolicyError(password, email);
    if (policy) {
      console.error(policy);
      process.exit(2);
    }
    const passwordHash = await hashPassword(password);

    const result = await db.$transaction(async (tx) => {
      // Revalida dentro da transação (evita duas execuções simultâneas).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('adapter-seller:bootstrap-owner'))`;
      if ((await tx.membership.count({ where: { role: "OWNER" } })) > 0) throw new Error("Bootstrap já realizado.");
      const tenant = await tx.tenant.create({ data: { name: org, slug } });
      if (await tx.user.findUnique({ where: { email }, select: { id: true } })) {
        throw new Error("Já existe um usuário com este e-mail.");
      }
      const user = await tx.user.create({ data: { email, name, passwordHash } });
      await tx.membership.create({ data: { tenantId: tenant.id, userId: user.id, role: "OWNER" } });
      await tx.auditLog.create({
        data: { tenantId: tenant.id, actorUserId: user.id, action: "bootstrap.owner_created", targetType: "user", targetId: user.id },
      });
      return { tenant, user };
    });

    console.log(`Organização "${result.tenant.name}" (${result.tenant.slug}) criada.`);
    console.log(`OWNER ${result.user.email} criado. Acesse a aplicação e faça login.`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error("Falha no bootstrap:", err instanceof Error ? err.message : err);
  process.exit(1);
});
