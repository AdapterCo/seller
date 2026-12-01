# Etapas de implementação e status

Ordem definida em `instrucao.md` §17. Cada etapa só é marcada concluída com lint, typecheck,
testes e build passando.

| # | Etapa | Status |
|---|---|---|
| 1 | Inspeção, ADRs, monorepo, Docker, banco, autenticação e isolamento | **Concluída** |
| 2 | OAuth + cliente Mercado Livre, polling/reconciliação, telas Contas/Vendas | Pendente |
| 3 | Elegibilidade, lotes, união de PDF, storage, lista de separação, Expedição | Pendente |
| 4 | WhatsApp provider, outbox, destinatários, agendamentos | Pendente |
| 5 | Dashboard, relatórios, auditoria ampliada, retenção, testes de segurança e E2E | Pendente |
| 6 | Compose produção final, documentação, backup/restore testado, homologação | Pendente |

## Etapa 1 — entregue

- Monorepo pnpm (`apps/api`, `apps/worker`, `apps/web`, `packages/db`, `packages/shared`), versões fixadas e lockfile.
- Modelo de dados completo do §11 com migration inicial: UUID v7, timestamptz, Decimal, IDs externos texto,
  **FKs compostas `(id, tenant_id)`** e índice único parcial de reserva ativa por envio.
- API Fastify: login/logout/me/troca de organização, sessões opacas, CSRF, checagem de Origin, rate limit,
  bloqueio por tentativas, convites de uso único, gestão de membros com proteção do último OWNER,
  auditoria paginada, health live/ready, OpenAPI, erros estruturados.
- CLI de bootstrap do primeiro OWNER (sem senha padrão; bootstrap único com lock).
- Worker BullMQ independente com job agendado de limpeza (sessões, estados OAuth, convites) e heartbeat.
- Web: login, aceite de convite, Configurações (organização, membros, convites), Auditoria; estados de
  carregamento/vazio/erro/sem permissão. Navegação mostra **apenas** módulos implementados.
- Docker: Dockerfile multi-stage (api, worker, migrate, web/nginx sem root), `compose.yaml` (produção,
  Traefik, sem portas no host, hardening) e `compose.dev.yaml`.
- Testes: 30 de integração da API (Postgres real), 1 do worker, 11 de `shared`, 4 do cliente web;
  smoke do bundle de produção (bootstrap + servidor + health + login).

## Pendências reais e limitações conhecidas

- **Docker não foi executado** neste ambiente (indisponível na máquina de desenvolvimento): Dockerfile e
  compose estão escritos e revisados, mas `docker compose build/up` ainda precisa ser validado.
- **Redis não testado de ponta a ponta**: o worker BullMQ e o rate limit com store Redis não rodaram contra
  um Redis real (o processador de limpeza é testado diretamente contra o Postgres). Validar com
  `compose.dev.yaml`.
- Sem envio de e-mail: convites são links copiados pelo OWNER. Não há recuperação de senha por e-mail;
  enquanto isso, um OWNER pode remover e reconvidar o usuário.
- Isolamento é aplicado na aplicação (todas as consultas filtram `tenant_id`) e reforçado por FKs compostas;
  Row Level Security do Postgres fica como endurecimento futuro (ADR 0002).
- Seed de dados fictícios será criado na etapa 2 (pedidos/envios); hoje não há o que semear sem criar
  usuário com senha padrão, o que é proibido.
- Rate limit falha aberto se o Redis cair (`/health/ready` acusa); o bloqueio por tentativas no banco continua.

## Próxima etapa (2) — dependências e riscos

- Necessário para homologação real: app no DevCenter do Mercado Livre (`ML_CLIENT_ID`, `ML_CLIENT_SECRET`,
  redirect URI HTTPS cadastrada) e uma conta vendedora autorizada para testes.
- Contratos `/orders/search`, `/orders/{id}`, `/shipments/{id}`, `/shipment_labels` e regras de
  PKCE/refresh token serão validados na documentação oficial antes da implementação; divergências serão
  registradas aqui. Sem credenciais, a integração será testada apenas com fixtures marcadas e declarada
  **não homologada**.
