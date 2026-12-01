import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Criptografia de segredos (tokens OAuth) com AES-256-GCM.
 *
 * Formato da chave (variável TOKEN_ENCRYPTION_KEY, externa ao banco):
 *   "v2:<base64 32 bytes>,v1:<base64 32 bytes>"
 * A primeira entrada é a chave ativa para cifrar; as demais apenas decifram (rotação).
 *
 * Formato do texto cifrado: "<versao>.<nonce b64url>.<tag b64url>.<ciphertext b64url>".
 * O AAD (dados associados) vincula o segredo ao registro dono (ex.: id da conta),
 * impedindo que um valor cifrado seja copiado para outra linha.
 */
export interface KeyRing {
  activeVersion: string;
  keys: Map<string, Buffer>;
}

const VERSION_RE = /^v\d+$/;

export function parseKeyRing(raw: string): KeyRing {
  const keys = new Map<string, Buffer>();
  let activeVersion: string | undefined;
  for (const part of raw.split(",").map((p) => p.trim()).filter(Boolean)) {
    const idx = part.indexOf(":");
    if (idx < 0) throw new Error("TOKEN_ENCRYPTION_KEY inválida: use o formato v1:<base64>");
    const version = part.slice(0, idx);
    const key = Buffer.from(part.slice(idx + 1), "base64");
    if (!VERSION_RE.test(version)) throw new Error("TOKEN_ENCRYPTION_KEY inválida: versão deve ser v<número>");
    if (key.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY inválida: cada chave deve ter 32 bytes em base64");
    if (keys.has(version)) throw new Error("TOKEN_ENCRYPTION_KEY inválida: versão duplicada");
    keys.set(version, key);
    activeVersion ??= version;
  }
  if (!activeVersion) throw new Error("TOKEN_ENCRYPTION_KEY ausente");
  return { activeVersion, keys };
}

export function encryptSecret(ring: KeyRing, plaintext: string, aad: string): string {
  const key = ring.keys.get(ring.activeVersion);
  if (!key) throw new Error("Chave ativa indisponível");
  const nonce = randomBytes(12); // nonce único por operação
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [ring.activeVersion, nonce.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

export function decryptSecret(ring: KeyRing, payload: string, aad: string): string {
  const [version, nonceB64, tagB64, ctB64] = payload.split(".");
  if (!version || !nonceB64 || !tagB64 || ctB64 === undefined) throw new Error("Segredo cifrado malformado");
  const key = ring.keys.get(version);
  if (!key) throw new Error(`Chave de criptografia ${version} indisponível`);
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonceB64, "base64url"));
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64url")), decipher.final()]).toString("utf8");
}

/** Indica se o segredo foi cifrado com uma chave que não é a ativa (candidato a recifrar). */
export function needsReencrypt(ring: KeyRing, payload: string): boolean {
  return payload.split(".")[0] !== ring.activeVersion;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function hmacSha256Hex(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
