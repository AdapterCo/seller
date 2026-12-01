import { hash, verify } from "@node-rs/argon2";

/**
 * Argon2id (algoritmo padrão do @node-rs/argon2) com parâmetros da recomendação OWASP:
 * m=19 MiB, t=2, p=1.
 */
const OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

// Hash fixo usado quando o usuário não existe, para equalizar o tempo de resposta do login
// e não revelar quais e-mails estão cadastrados.
let dummyHash: Promise<string> | undefined;
export async function verifyAgainstDummy(password: string): Promise<void> {
  dummyHash ??= hashPassword("dummy-password-for-timing-equalization");
  await verifyPassword(await dummyHash, password);
}

/** Política mínima de senha. Retorna mensagem de erro ou null. */
export function passwordPolicyError(password: string, email?: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return `A senha deve ter ao menos ${PASSWORD_MIN_LENGTH} caracteres`;
  if (password.length > PASSWORD_MAX_LENGTH) return "Senha longa demais";
  if (email && password.toLowerCase().includes(email.split("@")[0]!.toLowerCase()))
    return "A senha não pode conter o e-mail";
  if (new Set(password).size < 5) return "A senha é muito repetitiva";
  return null;
}
