# Adapter Seller

Central SaaS multiempresa de monitoramento de vendas e expedição do Mercado Livre: relatórios,
listas de separação e etiquetas oficiais agrupadas em PDF, entregues pelo WhatsApp.
"Adapter Seller" é nome provisório — o branding é configurável (`APP_NAME`).
pt-BR, BRL, fuso padrão `America/Sao_Paulo`.

> **Estado atual: Etapas 1 a 6 concluídas** (fundação e multiempresa; Mercado Livre via OAuth e
> sincronização; lotes de etiquetas, PDF único e separação; WhatsApp com fila, destinatários e
> agendamentos; dashboard, relatórios com CSV, auditoria ampliada, retenção e testes de segurança/E2E).
> Mercado Livre **não homologado** (aguardando credenciais) e **WhatsApp por QR Code não homologado**
> (QR Code e 1ª mensagem confirmados pelo usuário; faltam os demais itens do checklist). Docker/Redis e backup/restauração validados no CI; homologação real pendente ([checklist](docs/homologacao.md)).
> Veja [docs/etapas.md](docs/etapas.md) para o plano, o que está pronto e as pendências reais.

## Stack

Node.js 24 LTS · TypeScript · Fastify 5 · Prisma 7 (driver `pg`) · PostgreSQL 18 · Redis 8 + BullMQ 5 ·
React 19 + Vite 8 + Tailwind 4 + TanStack Query · pnpm workspaces · Docker Compose · nginx em contêiner (gateway da VPS) ou Traefik.
Decisões e justificativas em [docs/adr](docs/adr).

```text
apps/api        API REST /api/v1 (Fastify)          apps/worker   jobs BullMQ (processo independente)
apps/web        SPA React                           packages/db   schema Prisma, migrations, client
packages/shared config, papéis, erros, criptografia packages/integrations/mercadolivre  OAuth, cliente, sync
packages/storage arquivos privados               packages/expedition  lotes, PDF, separação
packages/integrations/whatsapp provedores        packages/notifications  outbox, envios, agendamentos
infra/          Dockerfile, nginx, scripts          docs/         ADRs, etapas, operação
```

Especificações: [instrucao.md](instrucao.md) (regras) e [frontend.md](frontend.md) (interface).

## Desenvolvimento local

Pré-requisitos: Node.js ≥ 24, pnpm 10 (`npm i -g pnpm@10.13.1`).

```bash
pnpm install                      # instala e gera o client Prisma
cp .env.example .env              # preencha SESSION_SECRET e TOKEN_ENCRYPTION_KEY (comandos no arquivo)
```

Banco e Redis — escolha uma opção:

- **Docker:** `docker compose -f compose.dev.yaml up -d` (Postgres e Redis em 127.0.0.1).
- **Sem Docker:** `pnpm dev:db` (PostgreSQL embutido, dados em `.data/postgres`). O worker precisa
  de Redis (Docker, WSL ou Memurai); sem `REDIS_URL` a API funciona, com rate limit em memória.

```bash
pnpm db:migrate:deploy            # aplica migrations
pnpm bootstrap:owner -- --email voce@empresa.com.br --name "Seu Nome" --org "Minha Loja"
pnpm dev:api                      # http://localhost:3000
pnpm dev:web                      # http://localhost:5173 (proxy /api → :3000)
pnpm dev:worker                   # requer REDIS_URL
pnpm fake:ml                      # simulador do Mercado Livre (dados fictícios), ver docs/integracao-mercadolivre.md
pnpm sync:once -- --account <id>  # sincronização imediata sem fila
pnpm batches:once                 # processa lotes pendentes sem fila (docs/expedicao.md)
pnpm notifications:once           # agendador + outbox WhatsApp sem fila (docs/whatsapp-agendamentos.md)
```

O bootstrap só funciona enquanto não houver nenhum OWNER e pede a senha sem eco (não existe senha
padrão). Demais usuários entram por **convite** (Configurações → Convites): o link é exibido uma
única vez e deve ser enviado pelo OWNER por canal seguro — o MVP não envia e-mails.

## Qualidade

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build    # ou: pnpm check
```

Os testes de integração usam **PostgreSQL real**: sobem um PostgreSQL 18 embutido em diretório
temporário (sem Docker) e aplicam as migrations com `prisma migrate deploy`. Para usar um servidor
existente (ex.: CI), defina `TEST_DATABASE_ADMIN_URL=postgresql://user:pass@host:5432/postgres`.
O CI (`.github/workflows/ci.yml`) roda tudo isso a cada push/PR. A suíte inclui varredura de
segurança de todas as rotas (autenticação, CSRF/Origin, isolamento entre organizações) e um E2E do
fluxo completo com simulador do Mercado Livre e WhatsApp mock, verificando ausência de segredos nos logs.

## API

- Base `/api/v1`; contrato OpenAPI 3.1 em `GET /api/v1/openapi.json`.
- Erros: `{ "error": { "code", "message", "details?", "requestId" } }`.
- Autenticação por cookie de sessão HttpOnly; mutações exigem `X-CSRF-Token` (retornado por
  `/auth/login` e `/auth/me`) e `Origin` da própria aplicação.

| Rota | Permissão |
|---|---|
| `POST /auth/login`, `POST /invites/preview`, `POST /invites/accept` | pública (rate limit) |
| `POST /auth/logout`, `GET /auth/me`, `POST /auth/tenant`, `GET /tenant` | autenticado |
| `PATCH /tenant` | OWNER |
| `GET/PATCH/DELETE /members…`, `GET/POST/DELETE /invites…` | OWNER |
| `GET /audit` | OWNER |
| `GET /accounts`, `GET /orders`, `GET /shipments` | todos os papéis |
| `POST /accounts/mercadolivre/connect`, `DELETE /accounts/:id` | OWNER |
| `GET /oauth/mercadolivre/callback` | sessão + state de uso único |
| `POST /accounts/:id/sync` (202) | OWNER, OPERATOR |
| `GET /batches`, `GET /batches/:id`, `GET /shipments/summary` | todos os papéis |
| `POST /batches` (202, `Idempotency-Key`), `/retry`, `/confirm-print` | OWNER, OPERATOR |
| `POST /batches/:id/reprint` (motivo, `Idempotency-Key`) | OWNER, OPERATOR |
| `GET /files/:id/download` | etiquetas: OWNER/OPERATOR; separação: todos |
| `GET /recipients`, `GET /deliveries`, `POST /batches/:id/send` | OWNER, OPERATOR |
| `POST/PATCH /recipients`, `/recipients/:id/verify`, `/deliveries/:id/resolve` | OWNER |
| `GET/POST/DELETE /whatsapp/connection` | OWNER |
| `GET /schedules`, `/schedules/:id/runs`, `GET /whatsapp/status` | todos os papéis |
| `POST/PATCH/DELETE /schedules` | OWNER; `POST /schedules/:id/run`: OWNER, OPERATOR |
| `GET /dashboard/summary`, `GET /reports/sales`, `POST /reports/export`, `GET /reports/exports` | todos os papéis |
| `GET /audit/facets` | OWNER |
| `GET /health/live`, `GET /health/ready` | pública, sem segredos |

Definições das métricas, CSV, retenção e testes de segurança: [docs/relatorios.md](docs/relatorios.md).

## Produção

Resumo (detalhes, backup/restore e rollback em [docs/operacao.md](docs/operacao.md)):

```bash
cp .env.example .env   # valores reais; veja o proxy em docs/operacao.md
docker compose build
docker compose up -d   # migrate roda antes de api/worker
docker compose run --rm api node dist/cli/bootstrap-owner.js --email ... --name ... --org ...
```

Coleção Postman: [docs/postman](docs/postman/README.md).

Nenhum deploy foi executado por este repositório. **Nunca** use `docker compose down -v` em produção.

## Segurança e LGPD (resumo)

Argon2id; sessões opacas (HMAC no banco) com expiração absoluta e por inatividade; CSRF; checagem
de Origin; rate limiting e bloqueio por tentativas; CSP/HSTS; FKs compostas por organização;
tokens OAuth cifrados com AES-256-GCM (chave externa, versionada, AAD por registro); logs sem
cookies, tokens nem query strings; trilha de auditoria. Detalhes em
[docs/adr/0002](docs/adr/0002-multiempresa-e-isolamento.md) e
[docs/adr/0003](docs/adr/0003-autenticacao-sessao-csrf.md).
