import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { Readable } from "node:stream";

/**
 * Armazenamento privado de arquivos (etiquetas, listas, exportações).
 * Abstração para migração futura a S3: o restante do sistema usa apenas esta interface.
 * Chaves são aleatórias e geradas aqui — nunca derivadas de entrada do usuário.
 */
export interface StoredObject {
  key: string;
  bytes: number;
  sha256: string;
}

export interface Storage {
  put(data: Uint8Array, opts: { prefix: string }): Promise<StoredObject>;
  read(key: string): Promise<Buffer>;
  stream(key: string): Readable;
  size(key: string): Promise<number | null>;
  delete(key: string): Promise<void>;
}

const PREFIX_RE = /^[a-z0-9-]{1,32}$/;
const KEY_RE = /^[a-z0-9-]{1,32}\/\d{4}\/\d{2}\/[a-f0-9]{32}$/;

export class InvalidStorageKeyError extends Error {
  constructor() {
    super("Chave de armazenamento inválida");
    this.name = "InvalidStorageKeyError";
  }
}

export class LocalStorage implements Storage {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  /** Resolve a chave para um caminho dentro da raiz; rejeita qualquer tentativa de path traversal. */
  private pathOf(key: string): string {
    if (!KEY_RE.test(key)) throw new InvalidStorageKeyError();
    const full = resolve(this.root, ...key.split("/"));
    if (!full.startsWith(this.root + sep)) throw new InvalidStorageKeyError();
    return full;
  }

  async put(data: Uint8Array, { prefix }: { prefix: string }): Promise<StoredObject> {
    if (!PREFIX_RE.test(prefix)) throw new InvalidStorageKeyError();
    const now = new Date();
    const key = `${prefix}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${randomBytes(16).toString("hex")}`;
    const target = this.pathOf(key);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    // Escrita atômica: arquivo temporário exclusivo + fsync + rename.
    const tmp = join(dirname(target), `.tmp-${randomBytes(8).toString("hex")}`);
    const fh = await open(tmp, "wx", 0o600);
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, target);
    return { key, bytes: data.byteLength, sha256: createHash("sha256").update(data).digest("hex") };
  }

  async read(key: string): Promise<Buffer> {
    return readFile(this.pathOf(key));
  }

  stream(key: string): Readable {
    return createReadStream(this.pathOf(key));
  }

  async size(key: string): Promise<number | null> {
    try {
      return (await stat(this.pathOf(key))).size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathOf(key), { force: true });
  }
}
