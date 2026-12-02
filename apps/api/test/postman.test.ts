/**
 * Coleção Postman GERADA do OpenAPI (docs/postman/). Falha se ficar desatualizada.
 * Atualizar: pnpm --filter @adapter/api exec vitest run test/postman.test.ts -u
 * Sem segredos: senha e CSRF ficam vazios no arquivo de ambiente; a sessão usa o cookie jar do Postman.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, type TestContext } from "./helpers";

interface Schema {
  type?: string | string[];
  format?: string;
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  minItems?: number;
}
interface Param {
  in: string;
  name: string;
  required?: boolean;
  schema?: Schema;
}
interface Op {
  tags?: string[];
  parameters?: Param[];
  requestBody?: { content: Record<string, { schema: Schema }> };
}

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.close();
});

/** Exemplo mínimo: somente campos obrigatórios, com valores evidentemente de preenchimento. */
function example(s: Schema, name = ""): unknown {
  if (s.default !== undefined) return s.default;
  if (s.const !== undefined) return s.const;
  if (s.enum) return s.enum[0];
  if (s.anyOf) return example(s.anyOf[0]!, name);
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  if (type === "object") {
    return Object.fromEntries((s.required ?? []).filter((k) => s.properties?.[k]).map((k) => [k, example(s.properties![k]!, k)]));
  }
  if (type === "array") return s.minItems ? [example(s.items ?? {}, name)] : [];
  if (type === "boolean") return false;
  if (type === "number" || type === "integer") return 1;
  return name === "email" || name === "password" ? `{{${name}}}` : `<${name || "valor"}>`;
}

function item(method: string, path: string, op: Op) {
  const params = op.parameters ?? [];
  const body = op.requestBody?.content["application/json"]?.schema;
  const mutation = method !== "GET";
  const header = [
    ...(mutation ? [{ key: "Origin", value: "{{origin}}" }, { key: "X-CSRF-Token", value: "{{csrfToken}}" }] : []),
    ...(body ? [{ key: "Content-Type", value: "application/json" }] : []),
    ...params.filter((p) => p.in === "header").map((p) => ({ key: p.name, value: p.name.toLowerCase() === "idempotency-key" ? "{{$guid}}" : `<${p.name}>` })),
  ];
  const segments = path.replace(/\{(\w+)\}/g, ":$1").split("/").filter(Boolean);
  const query = params.filter((p) => p.in === "query").map((p) => ({ key: p.name, value: "", disabled: !p.required }));
  const variable = params.filter((p) => p.in === "path").map((p) => ({ key: p.name, value: "" }));
  return {
    name: `${method} ${path.replace("/api/v1", "")}`,
    ...(path === "/api/v1/auth/login"
      ? {
          event: [
            {
              listen: "test",
              script: { type: "text/javascript", exec: ['if (pm.response.code === 200) pm.environment.set("csrfToken", pm.response.json().csrfToken);'] },
            },
          ],
        }
      : {}),
    request: {
      method,
      header,
      url: { raw: `{{baseUrl}}/${segments.join("/")}`, host: ["{{baseUrl}}"], path: segments, ...(query.length ? { query } : {}), ...(variable.length ? { variable } : {}) },
      ...(body ? { body: { mode: "raw", raw: JSON.stringify(example(body), null, 2), options: { raw: { language: "json" } } } } : {}),
    },
  };
}

describe("coleção Postman", () => {
  it("corresponde ao OpenAPI e não contém segredos", async () => {
    const spec = ctx.app.swagger() as unknown as { paths: Record<string, Record<string, Op>> };
    const folders = new Map<string, ReturnType<typeof item>[]>();
    let total = 0;
    for (const [path, ops] of Object.entries(spec.paths)) {
      for (const [m, op] of Object.entries(ops)) {
        const method = m.toUpperCase();
        if (method === "HEAD") continue;
        const tag = op.tags?.[0] ?? "outros";
        folders.set(tag, [...(folders.get(tag) ?? []), item(method, path, op)]);
        total++;
      }
    }
    expect(total).toBeGreaterThan(40);
    const collection = {
      info: {
        name: "Adapter Seller API",
        description: "Gerada do OpenAPI por apps/api/test/postman.test.ts. Faça login primeiro: o cookie de sessão fica no Postman e o CSRF é salvo no ambiente.",
        schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
      },
      item: [...folders].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, items]) => ({ name, item: items })),
    };
    const environment = {
      name: "Adapter Seller (modelo)",
      values: [
        { key: "baseUrl", value: "http://localhost:3000", enabled: true },
        { key: "origin", value: "http://localhost:5173", enabled: true },
        { key: "email", value: "", enabled: true },
        { key: "password", value: "", type: "secret", enabled: true },
        { key: "csrfToken", value: "", type: "secret", enabled: true },
      ],
    };
    const text = JSON.stringify(collection, null, 2) + "\n";
    expect(text).not.toMatch(/APP_USR-|TG-|Bearer /);
    await expect(text).toMatchFileSnapshot("../../../docs/postman/adapter-seller.postman_collection.json");
    await expect(JSON.stringify(environment, null, 2) + "\n").toMatchFileSnapshot("../../../docs/postman/adapter-seller.postman_environment.json");
  });
});
