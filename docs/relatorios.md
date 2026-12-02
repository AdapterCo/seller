# Dashboard, relatórios, auditoria e retenção

## Definições (valem para dashboard, relatório e CSV)

| Métrica | Definição |
|---|---|
| Período | Dias locais no fuso da organização, intervalo `[início, fim)`; gravado/consultado em UTC. Pela **data de criação** do pedido. Máximo 366 dias. |
| Pedido válido | Status diferente de `cancelled` e `invalid`. O filtro de status substitui esta regra (ex.: "Somente: Cancelado"). |
| Aguardando pagamento | Pedidos válidos com status `payment_required` ou `payment_in_process` (já incluídos nos válidos). |
| Unidades | Soma das quantidades dos itens dos pedidos válidos. |
| Produtos distintos | Agrupamento por **SKU + variação**; sem SKU, por **anúncio + variação** (nunca só pelo título). |
| Faturamento bruto | Soma de `total_amount` dos pedidos válidos, **por moeda**. **Não é lucro nem receita líquida**: não desconta tarifas, frete, impostos ou devoluções. Taxas/líquido não são exibidos porque não há dado oficial importado para isso. |
| Cancelamentos | Pedidos criados no período com status `cancelled`. |
| Pedidos Full | Pedidos válidos com envio `logistic_type = fulfillment` (entram no relatório; não geram etiqueta). |
| Etiquetas (relatório) | Situação dos envios ligados aos pedidos válidos do período: disponíveis, pendentes (aguardando liberação), geradas, impressas (confirmadas), sem etiqueta (Full etc.). Um envio com vários pedidos conta uma vez. |
| Etiquetas (dashboard, "agora") | Situação **atual** de todos os envios, independente do período. |

Valores monetários são somados em decimal exato (nunca float) e trafegam como string.

**Relatório de vendas ≠ lista de separação**: o relatório inclui todos os pedidos válidos do período
(inclusive Full); a lista de separação contém só os envios de um lote.

## API

| Rota | Permissão | Descrição |
|---|---|---|
| `GET /dashboard/summary?accountId&from&to&status` | todos os papéis | Vendas do período (padrão: hoje), série diária, top 5 produtos, pendências atuais de etiquetas, contas e última sincronização, lotes que exigem atenção (7 dias), fila do WhatsApp. |
| `GET /reports/sales?accountId&from&to&status` | todos os papéis | Relatório completo (até 1000 produtos na resposta; CSV traz todos). |
| `POST /reports/export` `{type: products\|orders, ...filtros}` | todos os papéis | Gera CSV privado (201 + `fileId`); download por `GET /files/:id/download`. Rate limit 10/min. Auditado (`report.export`). |
| `GET /reports/exports` | todos os papéis | Últimas 20 exportações da organização. |
| `GET /audit?action&actorUserId&targetType&targetId&from&to` | OWNER | `action` exata ou prefixo terminado em `.` (ex.: `batch.`). |
| `GET /audit/facets` | OWNER | Ações, autores e tipos presentes na trilha (somente da organização). |

### CSV

- Excel pt-BR: separador `;`, BOM UTF-8, CRLF, decimais com vírgula (`1234,50`), datas `dd/mm/aaaa HH:MM` no fuso da organização.
- Células que começam com `= + - @ TAB CR` recebem `'` (injeção de fórmulas).
- **Por produto**: SKU, produto, variação, anúncio, moeda, unidades, pedidos, faturamento bruto + linha TOTAL.
- **Por pedido**: uma linha por item; o total do pedido aparece só na primeira linha do pedido (somar a coluna não duplica). Sem dados de compradores (não são armazenados).
- Síncrono, limitado a 200 mil linhas; arquivo expira em `FILE_RETENTION_DAYS` e é removido pelo job de retenção.

## Retenção (worker, job horário `purge-expired` / `purge-files`)

| Dado | Padrão | Variável |
|---|---|---|
| PDFs/CSVs de lotes e exportações | 7 dias (arquivo removido; metadados ficam) | `FILE_RETENTION_DAYS` |
| Logs operacionais: `sync_runs`, `delivery_attempts` | 30 dias | `OPERATIONAL_LOG_RETENTION_DAYS` (7–365) |
| Trilha de auditoria | 365 dias | `AUDIT_RETENTION_DAYS` (30–3650) |
| Sessões vencidas/revogadas | 7 dias | — |
| Convites finalizados | 30 dias | — |
| Estados OAuth | ao expirar/usar | — |
| Histórico comercial (pedidos, envios, lotes, mensagens da outbox) | enquanto a conta existir | — (decisão do lojista; ver §14 da especificação) |

Logs de contêiner: rotação json-file 10 MB × 5 por serviço (compose).

## Testes de segurança e E2E (`apps/api/test`)

- `security.test.ts` — **varredura da OpenAPI** (toda rota nova entra automaticamente; o teste falha
  se uma mutação nova não for classificada):
  - sem sessão → 401 em toda rota não pública;
  - mutação sem CSRF ou com `Origin` externa → 403 (e nada muda no banco);
  - IDs de outra organização em **todos** os parâmetros de caminho → 404, sem alterar dados nem gerar
    auditoria; IDs estrangeiros em filtros e corpos (conta, envios, destinatários) → 4xx;
  - listagens nunca contêm IDs de outra organização; cabeçalhos CSP/nosniff/referrer; CORS restrito.
- `e2e.test.ts` — fluxo §16 completo pela API com o simulador do Mercado Livre e provedor WhatsApp
  mock: conectar (OAuth + PKCE) → importar → selecionar envios → gerar lote (idempotente) → baixar PDF
  e separação → enviar (sem duplicar) → confirmar impressão → histórico/relatório/auditoria. Com log
  de produção em nível `trace`, verifica que **nenhum segredo** aparece nos logs (senha, token de
  sessão, CSRF, tokens OAuth, client secret, state, segredos do servidor, telefone).
- `reports.test.ts` — métricas no fuso (bordas 23:30/23:59), Full, cancelados, decimais exatos,
  agrupamento por SKU, CSV (fórmulas, decimais, total na 1ª linha), isolamento de exportações,
  dashboard e filtros de auditoria.
- `apps/worker/test/maintenance.test.ts` — retenção de logs operacionais e auditoria.
- CI (`.github/workflows/ci.yml`): lint, typecheck, testes (Postgres 18 como serviço) e build a cada push/PR.

## Correção de fuso horário no banco (encontrada nesta etapa)

O driver (`@prisma/adapter-pg`) envia datas como horário UTC **sem fuso**; com o fuso da sessão do
Postgres diferente de UTC, os instantes eram gravados deslocados (aqui, +3 h) — invisível para a
aplicação, mas errado para `now()`, SQL bruto, backups e ferramentas externas. Correção: toda conexão
usa `TimeZone=UTC` (`packages/db/src/index.ts`) e o SQL bruto passa instantes em ISO UTC explícito.
Teste de regressão em `reports.test.ts`. A imagem oficial do Postgres usa UTC por padrão, então a
produção não seria afetada; o banco de desenvolvimento local tinha registros antigos deslocados
(apenas dados fictícios do simulador).
