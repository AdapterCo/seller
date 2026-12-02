# Etapas de implementação e status

Ordem definida em `instrucao.md` §17. Cada etapa só é marcada concluída com lint, typecheck,
testes e build passando.

| # | Etapa | Status |
|---|---|---|
| 1 | Inspeção, ADRs, monorepo, Docker, banco, autenticação e isolamento | **Concluída** |
| 2 | OAuth + cliente Mercado Livre, polling/reconciliação, telas Contas/Vendas | **Concluída** (não homologada com conta real) |
| 3 | Elegibilidade, lotes, união de PDF, storage, lista de separação, Expedição | **Concluída** (não homologada com conta real/impressora) |
| 4 | WhatsApp provider, outbox, destinatários, agendamentos | **Concluída** (envio real bloqueado: contrato do Adapter Connect pendente) |
| 5 | Dashboard, relatórios, auditoria ampliada, retenção, testes de segurança e E2E | **Concluída** |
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

## Etapa 4 — entregue

- `@adapter/whatsapp`: interface de provedor, provedor simulado (só dev/teste), bloqueio explícito do
  Adapter Connect até o contrato existir, normalização E.164.
- `@adapter/notifications`: outbox idempotente com lease e SKIP LOCKED, retries só quando o envio não
  ocorreu, UNKNOWN para resultado incerto, reconciliação manual; envio de lote com permissões por tipo;
  resumo do lote e do dia a partir de dados reais; agendamentos com ocorrência única, tolerância de 60 min,
  MISSED, vigência a partir da ativação e execução idempotente (lote não é duplicado nem regenerado).
- Migration 4: vigência de agendamento, lease/provedor da outbox, autor da verificação do destinatário.
- API: `/whatsapp/status`, CRUD `/recipients` + `/verify`, `POST /batches/:id/send`, `GET /deliveries`,
  `POST /deliveries/:id/resolve`, CRUD `/schedules`, `/schedules/:id/run`, `/schedules/:id/runs`.
- Worker: ticks do agendador (1 min) e da outbox (15 s); CLI `pnpm notifications:once`.
- Web: telas **WhatsApp** (provedor, destinatários, verificação, histórico e reconciliação) e
  **Agendamentos**; envio de lote pelo detalhe do lote.
- E2E no navegador com provedor simulado: cadastrar/verificar destinatário → enviar lote → fila →
  histórico; criar/ativar/disparar agendamento → execução → resumo enviado.

## Etapa 5 — entregue

- API: `GET /dashboard/summary`, `GET /reports/sales`, `POST /reports/export` (CSV por produto ou por
  item de pedido, arquivo privado com retenção), `GET /reports/exports`, filtros de auditoria
  (ação/prefixo, autor, alvo, período) e `GET /audit/facets`. Definições em [relatorios.md](relatorios.md).
- Web: **Dashboard** (página inicial: vendas do período, pedidos por dia, mais vendidos, etiquetas
  agora, contas/sincronização, lotes recentes, alertas) e **Relatórios** (filtros, métricas, por conta,
  por dia, produtos, exportação CSV); Auditoria com filtros e detalhes. Navegação na ordem do §13.
- Retenção: logs operacionais (30 dias) e auditoria (365 dias), configuráveis; arquivos de exportação
  entram na retenção de arquivos existente.
- Testes: varredura de segurança de todas as rotas (401/403 CSRF-Origin/404 entre organizações,
  sem alteração de dados), E2E do fluxo §16 com verificação de segredos ausentes nos logs, relatório
  (fuso, decimais, Full, CSV) e retenção. CI no GitHub Actions com Postgres 18.
- **Bug corrigido**: instantes gravados deslocados quando o fuso da sessão do Postgres não é UTC
  (driver envia Date sem fuso). Conexões agora fixam `TimeZone=UTC`; a outbox (claim/backoff) e o
  relatório usam instantes ISO explícitos. Detalhes em relatorios.md.
- Validado no navegador com o simulador: dashboard (30 dias, tooltip do gráfico), relatório,
  exportação e download do CSV, filtros da auditoria.
- Testes: 182 no total (api 62, mercadolivre 38, expedition 18, shared 19, notifications 15,
  whatsapp 12, storage 9, worker 5, web 4).

## Pendências reais e limitações conhecidas

- **WhatsApp real bloqueado**: falta o contrato do Adapter Connect (ver whatsapp-agendamentos.md). Sem ele,
  produção roda com `WHATSAPP_PROVIDER=disabled` e as mensagens aguardam na fila.
- Verificação de destinatário é por atestação do OWNER; verificação por código depende do provedor real.

- **Etiquetas não homologadas**: falta conferir PDF real, leitura do código na impressora e presença de
  nota fiscal no PDF (roteiro em expedicao.md). Modo `chunk` deve permanecer desligado até lá.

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

- Relatório e exportação são síncronos (até 366 dias / 200 mil linhas); volumes maiores exigiriam
  exportação em fila. Taxas e valor líquido não são exibidos (sem dado oficial importado).
- O E2E automatizado roda pela API (mesmos serviços do worker); a interface foi validada manualmente
  no navegador. Não há E2E de navegador automatizado (Playwright) no CI.
- Banco de desenvolvimento local criado antes da correção de fuso tem registros antigos deslocados
  em 3 h (dados fictícios); recriar `.data/postgres` se incomodar.

## Próxima etapa (6) — escopo

- Validar `docker compose build/up` (produção e dev), Redis/BullMQ de ponta a ponta, healthchecks.
- Backup e restauração testados (Postgres + arquivos + chave de criptografia), procedimento documentado.
- Coleção Postman sem segredos, checklist e relatório de homologação (Mercado Livre real, impressora,
  Adapter Connect) — homologação real depende das credenciais/contrato do usuário.
