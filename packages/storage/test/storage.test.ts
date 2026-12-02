import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { InvalidStorageKeyError, LocalStorage } from "../src/index";

const root = mkdtempSync(join(tmpdir(), "as-storage-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("LocalStorage", () => {
  const storage = new LocalStorage(root);

  it("grava atomicamente com chave aleatória e checksum", async () => {
    const data = Buffer.from("%PDF-1.7 conteúdo fictício");
    const obj = await storage.put(data, { prefix: "labels" });
    expect(obj.key).toMatch(/^labels\/\d{4}\/\d{2}\/[a-f0-9]{32}$/);
    expect(obj.sha256).toBe(createHash("sha256").update(data).digest("hex"));
    expect(await storage.read(obj.key)).toEqual(data);
    expect(await storage.size(obj.key)).toBe(data.length);
    const dir = join(root, ...obj.key.split("/").slice(0, 3));
    expect(readdirSync(dir).some((f) => f.startsWith(".tmp-"))).toBe(false);
  });

  it("chaves distintas para o mesmo conteúdo", async () => {
    const a = await storage.put(Buffer.from("x"), { prefix: "labels" });
    const b = await storage.put(Buffer.from("x"), { prefix: "labels" });
    expect(a.key).not.toBe(b.key);
  });

  it.each(["../etc/passwd", "labels/2026/12/../../../x", "labels/2026/12/ABC", "/abs/path", "labels\\2026\\12\\" + "a".repeat(32), ""])(
    "rejeita chave maliciosa %s",
    async (key) => {
      await expect(storage.read(key)).rejects.toBeInstanceOf(InvalidStorageKeyError);
      await expect(storage.delete(key)).rejects.toBeInstanceOf(InvalidStorageKeyError);
    },
  );

  it("rejeita prefixo inválido e exclusão é idempotente", async () => {
    await expect(storage.put(Buffer.from("x"), { prefix: "../x" })).rejects.toBeInstanceOf(InvalidStorageKeyError);
    const obj = await storage.put(Buffer.from("y"), { prefix: "picking" });
    await storage.delete(obj.key);
    await storage.delete(obj.key);
    expect(await storage.size(obj.key)).toBeNull();
  });
});
