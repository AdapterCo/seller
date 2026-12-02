/**
 * SIMULADOR LOCAL DO MERCADO LIVRE — SOMENTE DESENVOLVIMENTO/E2E. DADOS FICTÍCIOS.
 * Expõe o FakeMercadoLivre via HTTP (127.0.0.1) e uma página de autorização que devolve
 * imediatamente `code=fixture-code` para a redirect_uri informada.
 * Não representa homologação: a integração real exige conta e app autorizados.
 *
 * Uso: pnpm --filter @adapter/mercadolivre fake:server   (porta FAKE_ML_PORT, padrão 4010)
 * .env de desenvolvimento:
 *   ML_CLIENT_ID=fixture-app  ML_CLIENT_SECRET=fixture-secret
 *   ML_API_URL=http://127.0.0.1:4010  ML_AUTH_URL=http://127.0.0.1:4010/authorization
 *   ML_REDIRECT_URI=<APP_URL>/api/v1/oauth/mercadolivre/callback
 */
import { createServer } from "node:http";
import { FakeMercadoLivre } from "./fake-ml";

const port = Number(process.env.FAKE_ML_PORT ?? 4010);
// 127.0.0.1 por padrão; 0.0.0.0 só dentro da rede Docker isolada do CI.
const host = process.env.FAKE_ML_HOST ?? "127.0.0.1";
const fake = new FakeMercadoLivre();
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

// Cenário fictício: pack com envio compartilhado, Full, aguardando, cancelado e multi-itens.
fake.addOrder({ id: "2000010000000001", packId: "2000020000000001", shipmentId: "45000000001", lastUpdated: ago(90), total: "59.80", items: [{ itemId: "MLB100", sku: "SKU-001", title: "Suporte de parede preto", qty: 2, price: "29.90" }] });
fake.addOrder({ id: "2000010000000002", packId: "2000020000000001", shipmentId: "45000000001", lastUpdated: ago(89), total: "34.90", items: [{ itemId: "MLB200", sku: "SKU-002", title: "Suporte de parede branco", qty: 1, price: "34.90" }] });
fake.addShipment("45000000001");
fake.addOrder({ id: "2000010000000003", shipmentId: "45000000002", lastUpdated: ago(60), total: "129.95", items: [{ itemId: "MLB300", variationId: "174390848694", sku: "SKU-003", title: "Camiseta básica", qty: 1, price: "129.95", attrs: [{ name: "Cor", value: "Preto" }, { name: "Tamanho", value: "M" }] }] });
fake.addShipment("45000000002", { type: "fulfillment" });
fake.addOrder({ id: "2000010000000004", shipmentId: "45000000003", lastUpdated: ago(30), total: "15.00", items: [{ itemId: "MLB400", title: "Produto sem SKU", qty: 3, price: "5.00" }] });
fake.addShipment("45000000003", { status: "pending", substatus: null });
fake.addOrder({ id: "2000010000000005", shipmentId: "45000000004", status: "cancelled", lastUpdated: ago(10), total: "20.00", items: [{ itemId: "MLB100", sku: "SKU-001", title: "Suporte de parede preto", qty: 1, price: "20.00" }] });
fake.addShipment("45000000004", { status: "cancelled", substatus: null });

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
  if (url.pathname === "/authorization") {
    const redirect = url.searchParams.get("redirect_uri");
    if (!redirect || url.searchParams.get("client_id") !== "fixture-app") {
      res.writeHead(400).end("simulador: client_id/redirect_uri inválidos");
      return;
    }
    const back = new URL(redirect);
    back.searchParams.set("code", "fixture-code");
    back.searchParams.set("state", url.searchParams.get("state") ?? "");
    res.writeHead(302, { location: back.toString() }).end();
    return;
  }
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
  const response = await fake.fetch(url.toString(), {
    method: req.method,
    headers,
    body: chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined,
  });
  res.writeHead(response.status, Object.fromEntries(response.headers));
  // Binário (PDF) não pode passar por decodificação de texto.
  res.end(Buffer.from(await response.arrayBuffer()));
});

server.listen(port, host, () => {
  console.warn(`SIMULADOR Mercado Livre (dados fictícios) em http://${host}:${port} — não usar em produção`);
});
