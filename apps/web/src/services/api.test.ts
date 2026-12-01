import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, setCsrfToken, setUnauthorizedHandler } from "./api";

type Call = [string, RequestInit];

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
  setUnauthorizedHandler(null);
});

describe("cliente da API", () => {
  it("envia CSRF apenas em mutações e usa credenciais same-origin", async () => {
    const fetchMock = mockFetch(200, { ok: true });
    setCsrfToken("tok");
    await api("GET", "/tenant");
    await api("PATCH", "/tenant", { body: { name: "X" } });
    const [getCall, patchCall] = fetchMock.mock.calls as unknown as Call[];
    expect(getCall![0]).toBe("/api/v1/tenant");
    expect((getCall![1].headers as Record<string, string>)["X-CSRF-Token"]).toBeUndefined();
    expect((patchCall![1].headers as Record<string, string>)["X-CSRF-Token"]).toBe("tok");
    expect(patchCall![1].credentials).toBe("same-origin");
    expect(patchCall![1].body).toBe(JSON.stringify({ name: "X" }));
  });

  it("converte erro estruturado em ApiError e aciona handler de 401", async () => {
    mockFetch(401, { error: { code: "UNAUTHORIZED", message: "Autenticação necessária" } });
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    const err = await api("GET", "/auth/me").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("UNAUTHORIZED");
    expect(handler).toHaveBeenCalledOnce();
  });

  it("não aciona o handler de 401 em chamadas silenciosas", async () => {
    mockFetch(401, { error: { code: "UNAUTHORIZED", message: "x" } });
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    await api("GET", "/auth/me", { silent401: true }).catch(() => undefined);
    expect(handler).not.toHaveBeenCalled();
  });

  it("204 retorna undefined e falha de rede vira NETWORK_ERROR", async () => {
    mockFetch(204, undefined);
    expect(await api("DELETE", "/invites/x")).toBeUndefined();
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    const err = await api("GET", "/tenant").catch((e: unknown) => e);
    expect((err as ApiError).code).toBe("NETWORK_ERROR");
  });
});
