import { parseJsonPreservingNumbers } from "./json";

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface MlHttpOptions {
  baseUrl: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  /** Tentativas extras para falhas transitórias (429, 5xx, rede, timeout). */
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Erro sanitizado: contém apenas status, código e caminho (sem query, sem corpo da
 * resposta), seguro para logs e para persistir em sync_runs.
 */
export class MlApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly path: string;

  constructor(status: number, code: string, path: string, retryable: boolean) {
    super(`Mercado Livre ${status || ""} ${code} em ${path}`.replace(/\s+/g, " ").trim());
    this.name = "MlApiError";
    this.status = status;
    this.code = code;
    this.path = path;
    this.retryable = retryable;
  }
}

export interface RequestOptions {
  token?: string;
  query?: Record<string, string | number | undefined>;
  form?: Record<string, string | undefined>;
  headers?: Record<string, string>;
  /** Resposta binária (ex.: PDF): valida Content-Type e tamanho máximo. */
  binary?: { contentType: string; maxBytes: number };
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

export class MlHttpClient {
  private readonly opts: Required<Omit<MlHttpOptions, "fetchImpl">> & { fetchImpl: FetchLike };

  constructor(opts: MlHttpOptions) {
    this.opts = {
      timeoutMs: 15_000,
      maxRetries: 3,
      baseDelayMs: 500,
      maxDelayMs: 30_000,
      sleep: realSleep,
      fetchImpl: (input, init) => fetch(input, init),
      ...opts,
    };
  }

  /** Backoff exponencial com jitter total. */
  private backoff(attempt: number): number {
    const cap = Math.min(this.opts.maxDelayMs, this.opts.baseDelayMs * 2 ** attempt);
    return Math.floor(Math.random() * cap);
  }

  async request(method: "GET" | "POST", path: string, req: RequestOptions = {}): Promise<unknown> {
    const url = new URL(path, this.opts.baseUrl);
    for (const [k, v] of Object.entries(req.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { Accept: "application/json", ...req.headers };
    if (req.token) headers.Authorization = `Bearer ${req.token}`;
    let body: string | undefined;
    if (req.form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(req.form)) if (v !== undefined) params.set(k, v);
      body = params.toString();
    }
    const safePath = url.pathname;

    for (let attempt = 0; ; attempt++) {
      const canRetry = attempt < this.opts.maxRetries;
      let res: Response;
      try {
        res = await this.opts.fetchImpl(url.toString(), {
          method,
          headers,
          body,
          signal: AbortSignal.timeout(this.opts.timeoutMs),
        });
      } catch (err) {
        const code = (err as Error).name === "TimeoutError" ? "TIMEOUT" : "NETWORK_ERROR";
        // POST de token não é repetido após possível processamento (refresh é de uso único).
        if (canRetry && method === "GET") {
          await this.opts.sleep(this.backoff(attempt));
          continue;
        }
        throw new MlApiError(0, code, safePath, true);
      }

      if (res.ok && req.binary) {
        const type = (res.headers.get("content-type") ?? "").toLowerCase();
        if (!type.startsWith(req.binary.contentType)) {
          await res.body?.cancel();
          throw new MlApiError(res.status, "INVALID_CONTENT_TYPE", safePath, false);
        }
        const declared = Number(res.headers.get("content-length") ?? 0);
        if (declared > req.binary.maxBytes) {
          await res.body?.cancel();
          throw new MlApiError(res.status, "RESPONSE_TOO_LARGE", safePath, false);
        }
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength > req.binary.maxBytes) throw new MlApiError(res.status, "RESPONSE_TOO_LARGE", safePath, false);
        return buf;
      }

      const text = await res.text();
      if (res.ok) {
        if (!text) return null;
        try {
          return parseJsonPreservingNumbers(text);
        } catch {
          throw new MlApiError(res.status, "INVALID_JSON", safePath, false);
        }
      }

      let code = `HTTP_${res.status}`;
      try {
        const parsed = parseJsonPreservingNumbers(text) as { error?: unknown } | null;
        if (parsed && typeof parsed.error === "string" && /^[a-z_]{1,64}$/i.test(parsed.error)) code = parsed.error;
      } catch {
        /* corpo não-JSON: mantém código HTTP */
      }

      const transient = res.status === 429 || res.status >= 500;
      if (transient && canRetry && (method === "GET" || res.status === 429)) {
        const retryAfter = parseRetryAfter(res.headers.get("retry-after"));
        await this.opts.sleep(Math.min(this.opts.maxDelayMs, retryAfter ?? this.backoff(attempt)));
        continue;
      }
      throw new MlApiError(res.status, code, safePath, transient);
    }
  }
}
