import { describe, expect, it } from "vitest";
import type { MockWhatsAppProvider} from "../src/index";
import { createWhatsAppProvider, maskPhone, normalizePhone } from "../src/index";

describe("telefones", () => {
  it.each([
    ["+55 11 99999-1234", "+5511999991234"],
    ["(11) 99999-1234", "+5511999991234"],
    ["11 3333-4444", "+551133334444"],
    ["5511999991234", "+5511999991234"],
    ["+1 415 555 0100", "+14155550100"],
  ])("normaliza %s", (input, out) => expect(normalizePhone(input)).toBe(out));

  it.each(["123", "abc", "+0 11 9999", ""])("rejeita %s", (input) => expect(normalizePhone(input)).toBeNull());

  it("mascara", () => expect(maskPhone("+5511999991234")).toBe("+5511****1234"));
});

describe("provedores", () => {
  it("mock é idempotente por chave e recusado em produção", async () => {
    const mock = createWhatsAppProvider({ NODE_ENV: "development", WHATSAPP_PROVIDER: "mock" }) as MockWhatsAppProvider;
    const a = await mock.sendText({ to: "+5511999991234", text: "oi", idempotencyKey: "k1" });
    const b = await mock.sendText({ to: "+5511999991234", text: "oi", idempotencyKey: "k1" });
    expect(a.providerMessageId).toBe(b.providerMessageId);
    expect(mock.sent).toHaveLength(1);
    const prod = createWhatsAppProvider({ NODE_ENV: "production", WHATSAPP_PROVIDER: "mock" });
    expect(prod.enabled).toBe(false);
  });

  it("adapter_connect fica bloqueado até o contrato ser validado (sem endpoint inventado)", async () => {
    const p = createWhatsAppProvider({ NODE_ENV: "production", WHATSAPP_PROVIDER: "adapter_connect" });
    expect(p.enabled).toBe(false);
    expect(p.disabledReason).toContain("contrato");
    await expect(p.sendText({ to: "+5511999991234", text: "x", idempotencyKey: "k" })).rejects.toMatchObject({ kind: "retryable", code: "PROVIDER_DISABLED" });
    expect((await p.healthCheck()).ok).toBe(false);
  });
});
