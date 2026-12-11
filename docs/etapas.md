# Etapas de implementação e status

Ordem definida em `instrucao.md` §17. Cada etapa só é marcada concluída com lint, typecheck,
testes e build passando.

| # | Etapa | Status |
|---|---|---|
| 1 | Inspeção, ADRs, monorepo, Docker, banco, autenticação e isolamento | **Concluída** |
| 2 | OAuth + cliente Mercado Livre, polling/reconciliação, telas Contas/Vendas | **Concluída** (não homologada com conta real) |
| 3 | Elegibilidade, lotes, união de PDF, storage, lista de separação, Expedição | **Concluída** (não homologada com conta real/impressora) |
| 4 | WhatsApp provider, outbox, destinatários, agendamentos | **Concluída** (Baileys por QR Code pronto; conexão real confirmada; mensagem de teste recebida; lotes e agendamentos não homologados) |
| 5 | Dashboard, relatórios, auditoria ampliada, retenção, testes de segurança e E2E | **Concluída** |
| 6 | Compose produção, documentação, backup/restore testado, checklist de homologação | **Concluída** (homologação real pendente) |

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

## Etapa 6 — entregue

- CI `stack`: compose de desenvolvimento, imagens e compose de produção, healthchecks, OAuth simulado,
  importação e lote via Redis/BullMQ, downloads, logs sem segredos.
- `infra/scripts/backup.sh`, `restore.sh`, `wait-healthy.sh`; perda total e restauração testadas no CI.
- Coleção Postman gerada do OpenAPI ([postman/](postman/README.md)), com teste contra desatualização.
- [homologacao.md](homologacao.md): relatório da validação automatizada e checklist real.
- **Bug corrigido**: a regra `storage/` do `.gitignore` excluía `packages/storage` do Git; clones dos
  commits até `47bac96` não compilam.

## Interface nova (frontend.md) — entregue

- Todas as telas refeitas e ligadas à API: visão geral, pedidos e detalhe, expedição, lotes e detalhe,
  separação, relatórios, WhatsApp, agendamentos, integrações, configurações, usuários, auditoria e
  acesso. Decisões em [ADR 0004](adr/0004-interface-web.md).
- API: filtros e buscas de pedidos, envios e lotes, totais da fila, detalhe do pedido, vendas por hora,
  comparação com o período anterior e próxima execução dos agendamentos.
- **Bugs corrigidos**: ativar um agendamento apagava destinatários e opções (os padrões do zod eram
  reaplicados no PATCH); trocar de página deixava a tela branca em navegadores novos (`scrollTo`
  devolve Promise; regressão da interface nova, pega antes da publicação).
- E2E de navegador (`pnpm --filter @adapter/web build && pnpm --filter @adapter/web e2e`): build de
  produção com a CSP do nginx e **API simulada**. Verifica 14 telas em 360–1920 px, claro e escuro, sem rolagem
  lateral nem erro no console, e o fluxo login → seleção → lote. Roda no CI.

## Senha, backup diário, operação e teste completo — entregue

- **Senha**: troca em Minha conta (encerra as outras sessões) e link de uso único criado no servidor. Sem
  tabela nova: a assinatura do link inclui o hash da senha atual, e trocá-la invalida todos os links.
- **Backup diário**: `install-backup.sh` (timer do systemd) e limpeza das cópias antigas.
- **Operação**: intervalo de sincronização, guarda de arquivos e primeira importação por organização, com
  limites no servidor (`tenants.settings`). O worker verifica a cada minuto quais contas estão no horário.
- **Navegador na pilha completa**: `pnpm --filter @adapter/web e2e:stack`, no job `stack`. Rodou localmente com
  API, banco e telas reais, mas sem Redis (filas acionadas por comando) e com servidor de desenvolvimento.
  O timer de backup e a versão Docker deste teste só rodam no GitHub Actions.

## Cadastro de empresas, termos e privacidade — entregue

- `POST /signup` (público, desligado por padrão, 5 por hora por IP): cria organização + OWNER, já conectado,
  e grava a versão dos termos aceita. E-mail já cadastrado é recusado (para outra empresa, convite).
- `GET /public/info`: cadastro aberto, versão dos termos e empresa responsável (`LEGAL_*` no `.env`).
- Telas `/cadastro`, `/termos`, `/privacidade`; links no rodapé das telas de entrada e "Criar conta" no login.
- Migração aditiva `20261206000000_terms_acceptance` (`users.terms_version`, `users.terms_accepted_at`).
- Página de apresentação pública em `/apresentacao` (link de demonstração do DevCenter), com capturas das telas
  reais com dados de exemplo (`apps/web/public/apresentacao/`). Para refazê-las, rode as telas com a API simulada
  de `e2e/mock-api.ts` em 1280×800 (celular: 390×844).
- Pendente: revisão dos textos por advogado; confirmação de e-mail (não há envio de e-mail); planos e cobrança.

## Pendências reais e limitações conhecidas

- **WhatsApp não homologado**: em 2026-12-03 o usuário confirmou
  a leitura do QR Code, a reconexão após reiniciar o worker e o recebimento da mensagem de teste.
  Resumos e lotes exigem conta do Mercado Livre ativa ([homologacao.md](homologacao.md)).
- Verificação de destinatário é por atestação do OWNER; verificação por código depende do provedor real.

- **Etiquetas não homologadas**: falta conferir PDF real, leitura do código na impressora e presença de
  nota fiscal no PDF (roteiro em expedicao.md). Modo `chunk` deve permanecer desligado até lá.

- **Mercado Livre não homologado**: sem credenciais do DevCenter e conta vendedora autorizada, tudo foi
  validado contra o simulador. Roteiro de homologação em integracao-mercadolivre.md.
- Limites de paginação e de taxa da API não estão documentados; adotados valores conservadores.
- "Desconectar" não revoga o grant no Mercado Livre (endpoint não confirmado); o vendedor revoga no painel.
- Docker, Redis e backup/restauração validados só no GitHub Actions; VPS, Cloudflare/TLS e carga real não testados.
- Sem envio de e-mail: convites são links copiados pelo OWNER. Senha esquecida: link criado por
  comando no servidor ([operacao.md](operacao.md)).
- Isolamento é aplicado na aplicação (todas as consultas filtram `tenant_id`) e reforçado por FKs compostas;
  Row Level Security do Postgres fica como endurecimento futuro (ADR 0002).
- Dados fictícios de desenvolvimento vêm do simulador (`pnpm fake:ml`), que alimenta o fluxo real de
  OAuth e sincronização; não há seed SQL direto (evita dados inconsistentes e usuários com senha padrão).
- Rate limit falha aberto se o Redis cair (`/health/ready` acusa); o bloqueio por tentativas no banco continua.

- Relatório e exportação são síncronos (até 366 dias / 200 mil linhas); volumes maiores exigiriam
  exportação em fila. Taxas e valor líquido não são exibidos (sem dado oficial importado).
- O E2E de navegador usa API simulada; o fluxo com banco e filas reais é testado pela API e no job
  `stack`. O job `stack` também roda um navegador contra a pilha completa
  (só o Mercado Livre é simulado).
- Banco de desenvolvimento local criado antes da correção de fuso tem registros antigos deslocados
  em 3 h (dados fictícios); recriar `.data/postgres` se incomodar.
