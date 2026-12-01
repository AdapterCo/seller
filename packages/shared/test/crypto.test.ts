import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, needsReencrypt, parseKeyRing, safeEqual } from "../src/crypto";

const k = () => randomBytes(32).toString("base64");

describe("crypto AES-256-GCM", () => {
  it("cifra e decifra com AAD", () => {
    const ring = parseKeyRing(`v1:${k()}`);
    const enc = encryptSecret(ring, "APP_USR-token", "account:1");
    expect(enc.startsWith("v1.")).toBe(true);
    expect(enc).not.toContain("APP_USR");
    expect(decryptSecret(ring, enc, "account:1")).toBe("APP_USR-token");
  });

  it("usa nonce único a cada operação", () => {
    const ring = parseKeyRing(`v1:${k()}`);
    expect(encryptSecret(ring, "x", "a")).not.toBe(encryptSecret(ring, "x", "a"));
  });

  it("rejeita AAD diferente (segredo copiado para outro registro)", () => {
    const ring = parseKeyRing(`v1:${k()}`);
    const enc = encryptSecret(ring, "segredo", "account:1");
    expect(() => decryptSecret(ring, enc, "account:2")).toThrow();
  });

  it("rejeita texto adulterado", () => {
    const ring = parseKeyRing(`v1:${k()}`);
    const enc = encryptSecret(ring, "segredo", "a");
    const parts = enc.split(".");
    const ct = Buffer.from(parts[3]!, "base64url");
    ct[0] = ct[0]! ^ 1;
    parts[3] = ct.toString("base64url");
    expect(() => decryptSecret(ring, parts.join("."), "a")).toThrow();
  });

  it("suporta rotação de chave", () => {
    const v1 = k();
    const old = parseKeyRing(`v1:${v1}`);
    const enc = encryptSecret(old, "segredo", "a");
    const rotated = parseKeyRing(`v2:${k()},v1:${v1}`);
    expect(rotated.activeVersion).toBe("v2");
    expect(decryptSecret(rotated, enc, "a")).toBe("segredo");
    expect(needsReencrypt(rotated, enc)).toBe(true);
    expect(needsReencrypt(rotated, encryptSecret(rotated, "s", "a"))).toBe(false);
  });

  it("valida formato da chave", () => {
    expect(() => parseKeyRing("")).toThrow();
    expect(() => parseKeyRing("v1:curta")).toThrow();
    expect(() => parseKeyRing(`x1:${k()}`)).toThrow();
    const dup = k();
    expect(() => parseKeyRing(`v1:${dup},v1:${dup}`)).toThrow();
  });

  it("compara em tempo constante", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "ab")).toBe(false);
  });
});
