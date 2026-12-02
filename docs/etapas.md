# Etapas de implementação e status

Ordem definida em `instrucao.md` §17. Cada etapa só é marcada concluída com lint, typecheck,
testes e build passando.

| # | Etapa | Status |
|---|---|---|
| 1 | Inspeção, ADRs, monorepo, Docker, banco, autenticação e isolamento | **Concluída** |
| 2 | OAuth + cliente Mercado Livre, polling/reconciliação, telas Contas/Vendas | **Concluída** (não homologada com conta real) |
| 3 | Elegibilidade, lotes, união de PDF, storage, lista de separação, Expedição | **Concluída** (não homologada com conta real/impressora) |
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

## Etapa 2 — entregue

- Pacote `@adapter/mercadolivre`: cliente HTTP (timeout, retry com backoff+jitter, Retry-After,
  erros sanitizados, JSON com precisão), OAuth com state de uso único + PKCE, serviço de tokens com
  renovação serializada por conta e tratamento de `invalid_grant`, mapeadores, elegibilidade
  preliminar e motor de sincronização (cursor, sobreposição, divisão de janelas, lease, reconciliação).
- Contratos validados na documentação oficial e divergências registradas em
  [integracao-mercadolivre.md](integracao-mercadolivre.md).
- Migration 2: `shipments.label_applicable` (Full e fluxos sem etiqueta ficam fora das pendências).
- API: `GET /accounts`, `POST /accounts/mercadolivre/connect`, `GET /oauth/mercadolivre/callback`,
  `POST /accounts/:id/sync` (202), `DELETE /accounts/:id`, `GET /orders`, `GET /shipments`.
- Worker: polling periódico por conta ativa, reconciliação diária, retries do BullMQ só para falhas
  transitórias; CLI `pnpm sync:once`.
- Web: telas **Contas** (conectar/reconectar/sincronizar/desconectar, atraso e erros) e **Vendas**
  (filtros por conta, período no fuso da organização, status e busca; paginação).
- Simulador local (`pnpm fake:ml`, dados fictícios) e E2E manual no navegador: conectar → callback →
  sincronizar → vendas.
- Testes: 37 no pacote de integração, 40 na API, 3 no worker, 16 em shared, 4 na web.

## Etapa 3 — entregue

- Contrato de `/shipment_labels` validado (máx. 50 IDs, 10×15 cm, nota fiscal no mesmo PDF no Brasil,
  associação página↔envio não documentada) — decisões em [expedicao.md](expedicao.md).
- `@adapter/storage`: storage privado local (chaves aleatórias, escrita atômica, anti path traversal).
- `@adapter/expedition`: reserva concorrente-segura com idempotência, geração com revalidação, download
  individual (padrão) ou em blocos validados, união via pdf-lib sem rasterizar, volumes, lista de
  separação PDF/CSV do mesmo snapshot, retry só de pendentes, reimpressão auditada reutilizando etiquetas,
  confirmação de impressão, recuperação de lotes abandonados e retenção de arquivos.
- Elegibilidade refinada: somente `logistic_type` com etiqueta do vendedor (doc oficial).
- Sincronização invalida itens de lote quando a venda é cancelada depois e sinaliza o lote.
- Migration 3: etiqueta individual por item e número sequencial de lote.
- API: `POST /batches` (202, Idempotency-Key), `GET /batches`, `GET /batches/:id`, `/retry`, `/reprint`,
  `/confirm-print`, `GET /files/:id/download`, `GET /shipments/summary`.
- Worker: fila de lotes, recuperação a cada 2 min, retenção horária; CLI `pnpm batches:once`.
- Web: telas **Expedição** (contagens, seleção, envios únicos, pendências com motivo) e **Lotes**
  (progresso, falhas por envio, downloads, refazer falhas, reimprimir com motivo, confirmar impressão).
- E2E no navegador com simulador: expedição → lote → processamento → downloads → confirmação.
- Bugs encontrados e corrigidos no E2E: PDF corrompido derrubava o lote inteiro (agora só o item falha,
  com teste de regressão); manifesto registrava 1 página para etiquetas com nota fiscal.

## Pendências reais e limitações conhecidas

- **Etiquetas não homologadas**: falta conferir PDF real, leitura do código na impressora e presença de
  nota fiscal no PDF (roteiro em expedicao.md). Modo `chunk` deve permanecer desligado até lá.
- Envio de lotes pelo WhatsApp (`POST /batches/:id/send`) é da etapa 4.

- **Mercado Livre não homologado**: sem credenciais do DevCenter e conta vendedora autorizada, tudo foi
  validado contra o simulador. Roteiro de homologação em integracao-mercadolivre.md.
- Limites de paginação e de taxa da API não estão documentados; adotados valores conservadores.
- "Desconectar" não revoga o grant no Mercado Livre (endpoint não confirmado); o vendedor revoga no painel.
- **Docker não foi executado** neste ambiente (indisponível na máquina de desenvolvimento): Dockerfile e
  compose estão escritos e revisados, mas `docker compose build/up` ainda precisa ser validado.
- **Redis não testado de ponta a ponta**: o worker BullMQ e o rate limit com store Redis não rodaram contra
  um Redis real (o processador de limpeza é testado diretamente contra o Postgres). Validar com
  `compose.dev.yaml`.
- Sem envio de e-mail: convites são links copiados pelo OWNER. Não há recuperação de senha por e-mail;
  enquanto isso, um OWNER pode remover e reconvidar o usuário.
- Isolamento é aplicado na aplicação (todas as consultas filtram `tenant_id`) e reforçado por FKs compostas;
  Row Level Security do Postgres fica como endurecimento futuro (ADR 0002).
- Dados fictícios de desenvolvimento vêm do simulador (`pnpm fake:ml`), que alimenta o fluxo real de
  OAuth e sincronização; não há seed SQL direto (evita dados inconsistentes e usuários com senha padrão).
- Rate limit falha aberto se o Redis cair (`/health/ready` acusa); o bloqueio por tentativas no banco continua.

## Próxima etapa (4) — dependências e riscos

- WhatsApp: inspecionar o contrato real do Adapter Connect (URL, autenticação, instância, formato de envio
  de texto/documento e resposta) — **necessário acesso/documentação do serviço**. Sem isso, apenas o
  provedor mock (dev/testes) e a interface ficam prontos; integração real bloqueada.
- Alternativa Meta Cloud API exige conta Business, número verificado e templates aprovados.
