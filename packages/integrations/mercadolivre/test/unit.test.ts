import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { evaluateShipment } from "../src/eligibility";
import { MlApiError, MlHttpClient, parseRetryAfter } from "../src/http";
import { parseJsonPreservingNumbers } from "../src/json";
import { mapOrder, mapShipment, toMoney } from "../src/mappers";
import { buildAuthorizationUrl, generatePkce } from "../src/oauth";
import { FakeMercadoLivre, orderJson } from "./fake-ml";

describe("JSON com precisão", () => {
  it("preserva IDs acima de 2^53 e decimais como texto", () => {
    const v = parseJsonPreservingNumbers('{"id":20000035088971961234,"amount":14.290000000000001,"n":[1,2]}') as Record<string, unknown>;
    expect(v.id).toBe("20000035088971961234");
    expect(v.amount).toBe("14.290000000000001");
    expect(v.n).toEqual(["1", "2"]);
  });

  it("arredonda dinheiro sem float", () => {
    expect(toMoney("14.290000000000001")).toBe("14.29");
    expect(toMoney("0.005")).toBe("0.01");
    expect(toMoney("129.95")).toBe("129.95");
    expect(toMoney("50")).toBe("50.00");
    expect(toMoney(null)).toBeNull();
    expect(() => toMoney("abc")).toThrow();
  });
});

describe("mapeadores", () => {
  it("normaliza pedido, descarta comprador e gera chaves estáveis", () => {
    const raw = parseJsonPreservingNumbers(
      JSON.stringify(
        orderJson({
          id: "2000003508897196",
          shipmentId: "40000000001",
          packId: "2000003508553677",
          lastUpdated: "2026-11-30T10:00:00.000-03:00",
          items: [
            { itemId: "MLB1", variationId: "174390848694", sku: "SKU-001", qty: 2, price: "25.50", attrs: [{ name: "Cor", value: "Preto" }] },
            { itemId: "MLB1", variationId: "174390848694", qty: 1, price: "25.50" },
            { itemId: "MLB2", qty: 1, price: "10" },
          ],
        }),
      ).replace(/"__num:([-0-9.]+)"/g, "$1"),
    );
    const o = mapOrder(raw);
    expect(o.externalId).toBe("2000003508897196");
    expect(o.shipmentExternalId).toBe("40000000001");
    expect(o.items.map((i) => i.lineKey)).toEqual(["MLB1|174390848694", "MLB1|174390848694#2", "MLB2|-"]);
    expect(o.items[0]).toMatchObject({ sku: "SKU-001", quantity: 2, unitPrice: "25.50", variationLabel: "Cor: Preto" });
    expect(JSON.stringify(o)).not.toContain("Fulano");
  });

  it("lê logística do formato novo de /shipments", () => {
    const s = mapShipment({ id: "1", status: "ready_to_ship", substatus: "ready_to_print", logistic: { mode: "me2", type: "fulfillment" } });
    expect(s).toMatchObject({ externalId: "1", logisticType: "fulfillment", mode: "me2" });
  });
});

describe("elegibilidade preliminar", () => {
  const base = { externalId: "1", dateCreated: null, lastUpdated: null, mode: "me2", logisticType: "drop_off" };
  it.each([
    [{ status: "ready_to_ship", substatus: "ready_to_print" }, ["paid"], true, "ELIGIBLE"],
    [{ status: "ready_to_ship", substatus: "printed" }, ["paid", "paid"], true, "ELIGIBLE"],
    [{ status: "ready_to_ship", substatus: "ready_to_print" }, ["payment_in_process"], true, "WAITING"],
    [{ status: "ready_to_ship", substatus: "invoice_pending" }, ["paid"], true, "WAITING"],
    [{ status: "pending", substatus: null }, ["paid"], true, "WAITING"],
    [{ status: "cancelled", substatus: null }, ["paid"], true, "INVALIDATED"],
    [{ status: "ready_to_ship", substatus: "ready_to_print" }, ["cancelled"], true, "INVALIDATED"],
    [{ status: "shipped", substatus: null }, ["paid"], false, "WAITING"],
  ] as const)("%o + %o → aplicável=%s %s", (s, orders, applicable, state) => {
    const ev = evaluateShipment({ ...base, ...s }, [...orders]);
    expect(ev.applicable).toBe(applicable);
    expect(ev.state).toBe(state);
  });

  it("Full e modos sem etiqueta do vendedor ficam fora", () => {
    expect(evaluateShipment({ ...base, logisticType: "fulfillment", status: "ready_to_ship", substatus: "ready_to_print" }, ["paid"]).applicable).toBe(false);
    expect(evaluateShipment({ ...base, mode: "me1", status: "ready_to_ship", substatus: "ready_to_print" }, ["paid"]).applicable).toBe(false);
  });
});

describe("OAuth", () => {
  it("monta URL com state e PKCE S256", () => {
    const { verifier, challenge } = generatePkce();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    const url = new URL(
      buildAuthorizationUrl(
        { clientId: "app", clientSecret: "x", redirectUri: "https://app.test/cb", authUrl: "https://auth.mercadolivre.com.br/authorization", usePkce: true },
        "estado",
        challenge,
      ),
    );
    expect(url.origin + url.pathname).toBe("https://auth.mercadolivre.com.br/authorization");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "app",
      redirect_uri: "https://app.test/cb",
      state: "estado",
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
  });
});

describe("cliente HTTP", () => {
  const sleeps: number[] = [];
  const make = (fake: FakeMercadoLivre, extra = {}) =>
    new MlHttpClient({
      baseUrl: "https://api.fixture.test",
      fetchImpl: fake.fetch,
      sleep: async (ms) => void sleeps.push(ms),
      ...extra,
    });

  it("respeita Retry-After em 429 e conclui", async () => {
    sleeps.length = 0;
    const fake = new FakeMercadoLivre();
    fake.failNext(/users\/me/, { status: 429, retryAfter: "2" });
    const res = await make(fake).request("GET", "/users/me", { token: fake.accessToken });
    expect(res).toMatchObject({ id: fake.sellerId });
    expect(sleeps).toEqual([2000]);
  });

  it("5xx persistente esgota tentativas e gera erro sanitizado", async () => {
    const fake = new FakeMercadoLivre();
    fake.failNext(/users\/me/, { status: 503, times: 10 });
    const err = await make(fake, { maxRetries: 2 })
      .request("GET", "/users/me", { token: fake.accessToken, query: { secret: "nao-vazar" } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MlApiError);
    expect((err as MlApiError).retryable).toBe(true);
    expect((err as MlApiError).message).not.toContain("nao-vazar");
    expect(fake.count(/users\/me/)).toBe(3);
  });

  it("timeout aborta a requisição", async () => {
    const fake = new FakeMercadoLivre();
    fake.failNext(/users\/me/, { hang: true, times: 5 });
    const err = await make(fake, { timeoutMs: 50, maxRetries: 1 })
      .request("GET", "/users/me", { token: fake.accessToken })
      .catch((e: unknown) => e);
    expect((err as MlApiError).code).toBe("TIMEOUT");
  });

  it("404 não é repetido", async () => {
    const fake = new FakeMercadoLivre();
    const err = await make(fake).request("GET", "/orders/999", { token: fake.accessToken }).catch((e: unknown) => e);
    expect((err as MlApiError).status).toBe(404);
    expect(fake.count(/orders\/999/)).toBe(1);
  });

  it("interpreta Retry-After em segundos e data", () => {
    expect(parseRetryAfter("3")).toBe(3000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4000)).toBe(6000);
    expect(parseRetryAfter("lixo")).toBeNull();
  });
});
