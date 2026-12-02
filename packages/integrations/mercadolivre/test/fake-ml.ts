/**
 * FIXTURE DE TESTE — simulador em memória da API do Mercado Livre.
 * Dados 100% fictícios. Reproduz apenas o contrato documentado usado pela integração
 * (oauth/token, users/me, orders/search, orders/{id}, shipments/{id}); não substitui
 * homologação com conta real.
 */
import type { FetchLike } from "../src/http";

/** Marca um número para ser serializado sem aspas (preserva dígitos além de 2^53). */
export const num = (v: string | number) => `__num:${v}`;
const serialize = (v: unknown) => JSON.stringify(v).replace(/"__num:([-0-9.eE]+)"/g, "$1");

export interface FixtureItem {
  itemId: string;
  variationId?: string;
  sku?: string | null;
  title?: string;
  qty: number;
  price: string;
  attrs?: { name: string; value: string }[];
}

export interface FixtureOrder {
  id: string;
  shipmentId?: string;
  packId?: string;
  status?: string;
  lastUpdated: string;
  dateCreated?: string;
  total?: string;
  items: FixtureItem[];
}

export function orderJson(o: FixtureOrder) {
  return {
    id: num(o.id),
    status: o.status ?? "paid",
    pack_id: o.packId ? num(o.packId) : null,
    date_created: o.dateCreated ?? o.lastUpdated,
    date_closed: o.dateCreated ?? o.lastUpdated,
    last_updated: o.lastUpdated,
    currency_id: "BRL",
    total_amount: num(o.total ?? "10.00"),
    paid_amount: num(o.total ?? "10.00"),
    tags: ["paid"],
    shipping: { id: o.shipmentId ? num(o.shipmentId) : null },
    payments: [{ status: o.status === "paid" || !o.status ? "approved" : "pending" }],
    // Campos de comprador presentes na API real são deliberadamente fictícios e devem ser descartados.
    buyer: { id: num(1), nickname: "COMPRADOR_FICTICIO", first_name: "Fulano", last_name: "Teste" },
    order_items: o.items.map((i) => ({
      item: {
        id: i.itemId,
        title: i.title ?? `Produto ${i.itemId}`,
        variation_id: i.variationId ? num(i.variationId) : null,
        seller_sku: i.sku ?? null,
        variation_attributes: (i.attrs ?? []).map((a) => ({ name: a.name, value_name: a.value })),
      },
      quantity: num(i.qty),
      unit_price: num(i.price),
    })),
  };
}

export function shipmentJson(id: string, s: { status?: string; substatus?: string | null; type?: string; mode?: string }) {
  return {
    id: num(id),
    status: s.status ?? "ready_to_ship",
    substatus: s.substatus === undefined ? "ready_to_print" : s.substatus,
    logistic: { mode: s.mode ?? "me2", type: s.type ?? "drop_off", direction: "forward" },
    date_created: "2026-11-30T10:00:00.000-03:00",
    last_updated: "2026-11-30T12:00:00.000-03:00",
  };
}

interface Failure {
  match: RegExp;
  status?: number;
  retryAfter?: string;
  hang?: boolean;
  times: number;
}

export class FakeMercadoLivre {
  sellerId = "123456789";
  orders = new Map<string, ReturnType<typeof orderJson>>();
  shipments = new Map<string, ReturnType<typeof shipmentJson>>();
  calls: { method: string; path: string; query: URLSearchParams; headers: Record<string, string> }[] = [];
  accessToken = "APP_USR-fixture-1";
  refreshToken = "TG-fixture-1";
  refreshCount = 0;
  refreshDelayMs = 0;
  revoked = false;
  /** Latência artificial por requisição (para testes de concorrência). */
  latencyMs = 0;
  /** Trava opcional: requisições aguardam esta promise (testes de concorrência determinísticos). */
  gate: Promise<void> | null = null;
  private failures: Failure[] = [];

  addOrder(o: FixtureOrder) {
    this.orders.set(o.id, orderJson(o));
  }

  addShipment(id: string, s: Parameters<typeof shipmentJson>[1] = {}) {
    this.shipments.set(id, shipmentJson(id, s));
  }

  failNext(match: RegExp, f: Omit<Failure, "match" | "times"> & { times?: number }) {
    this.failures.push({ match, times: f.times ?? 1, ...f });
  }

  count(path: RegExp) {
    return this.calls.filter((c) => path.test(c.path)).length;
  }

  private reply(status: number, body: unknown, headers: Record<string, string> = {}) {
    return new Response(serialize(body), { status, headers: { "content-type": "application/json", ...headers } });
  }

  fetch: FetchLike = async (input, init) => {
    const url = new URL(input);
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    this.calls.push({ method: init.method ?? "GET", path: url.pathname, query: url.searchParams, headers });
    if (this.latencyMs) await new Promise((r) => setTimeout(r, this.latencyMs));
    if (this.gate) await this.gate;

    const failure = this.failures.find((f) => f.times > 0 && f.match.test(url.pathname + url.search));
    if (failure) {
      failure.times--;
      if (failure.hang) {
        return new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal!.reason));
        });
      }
      return this.reply(failure.status ?? 500, { error: "fixture_failure" }, failure.retryAfter ? { "retry-after": failure.retryAfter } : {});
    }

    if (url.pathname === "/oauth/token") return this.token(new URLSearchParams(String(init.body)));

    if (headers.authorization !== `Bearer ${this.accessToken}` || this.revoked) {
      return this.reply(401, { error: "invalid_token", message: "invalid access token" });
    }

    if (url.pathname === "/users/me") return this.reply(200, { id: num(this.sellerId), nickname: "LOJA_FICTICIA", site_id: "MLB" });

    if (url.pathname === "/orders/search") {
      if (url.searchParams.get("seller") !== this.sellerId) return this.reply(403, { error: "forbidden" });
      // A API real considera somente a hora nos filtros de data.
      const hourFloor = (v: string) => Math.floor(Date.parse(v) / 3600_000) * 3600_000;
      const from = hourFloor(url.searchParams.get("order.date_last_updated.from")!);
      const to = Date.parse(url.searchParams.get("order.date_last_updated.to")!);
      const matching = [...this.orders.values()]
        .filter((o) => {
          const t = Date.parse(o.last_updated);
          return t >= from && t <= to;
        })
        .sort((a, b) => Date.parse(a.date_closed) - Date.parse(b.date_closed) || a.id.localeCompare(b.id));
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? 50);
      return this.reply(200, { results: matching.slice(offset, offset + limit), paging: { total: num(matching.length), offset, limit } });
    }

    const orderMatch = /^\/orders\/(\d+)$/.exec(url.pathname);
    if (orderMatch) {
      const o = this.orders.get(orderMatch[1]!);
      return o ? this.reply(200, o) : this.reply(404, { error: "not_found" });
    }

    const shipMatch = /^\/shipments\/(\d+)$/.exec(url.pathname);
    if (shipMatch) {
      if (headers["x-format-new"] !== "true") return this.reply(400, { error: "x_format_new_required" });
      const s = this.shipments.get(shipMatch[1]!);
      return s ? this.reply(200, s) : this.reply(404, { error: "not_found" });
    }

    return this.reply(404, { error: "not_found" });
  };

  private async token(form: URLSearchParams) {
    const grant = form.get("grant_type");
    if (grant === "refresh_token") {
      if (this.revoked || form.get("refresh_token") !== this.refreshToken) {
        return this.reply(400, { error: "invalid_grant", error_description: "Error validating grant." });
      }
      if (this.refreshDelayMs) await new Promise((r) => setTimeout(r, this.refreshDelayMs));
      this.refreshCount++;
      this.accessToken = `APP_USR-fixture-${this.refreshCount + 1}`;
      this.refreshToken = `TG-fixture-${this.refreshCount + 1}`;
    } else if (grant === "authorization_code") {
      if (form.get("code") !== "fixture-code") return this.reply(400, { error: "invalid_grant" });
    } else {
      return this.reply(400, { error: "unsupported_grant_type" });
    }
    return this.reply(200, {
      access_token: this.accessToken,
      token_type: "bearer",
      expires_in: num(21600),
      scope: "offline_access read write",
      user_id: num(this.sellerId),
      refresh_token: this.refreshToken,
    });
  }
}
