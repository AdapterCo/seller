# ADR 0002 — Multiempresa e isolamento

**Status:** aceito (etapa 1) · **Data:** 2026-12-01

## Decisões

1. **Banco compartilhado, coluna `tenant_id`** em todas as entidades de negócio.
2. **Contexto de organização vem da sessão**, nunca do cliente: a sessão guarda a organização ativa e,
   a cada requisição, o vínculo (`memberships`) é revalidado — remoção ou mudança de papel vale na hora.
3. **Toda consulta filtra por `tenant_id`** e todo ID recebido é buscado com `{ id, tenantId }`.
   Recurso de outra organização responde **404** (não revela existência).
4. **FKs compostas `(id, tenant_id)`** nas relações filhas (pedidos, envios, lotes, arquivos, outbox…):
   o próprio banco rejeita vínculos entre organizações diferentes, mesmo com bug na aplicação
   (coberto por teste).
5. **Jobs** carregam `tenantId` e devem reaplicar o filtro ao ler dados (etapas 2–4).
6. Papéis por organização: OWNER, OPERATOR, VIEWER (`packages/shared/src/roles.ts`). VIEWER não
   acessa etiquetas (dados pessoais).

## Alternativas consideradas

- *Schema/banco por organização:* isolamento maior, mas migrations e operação muito mais caras para o MVP.
- *Row Level Security:* endurecimento desejável; exige `SET LOCAL app.tenant_id` por transação com o pool
  do Prisma. Fica como evolução após a etapa 5, com testes dedicados.

## Testes

`apps/api/test/isolation.test.ts`: listagens, alterações por ID alheio, troca de organização sem vínculo,
usuário em duas organizações e rejeição de FK cruzada no banco.
