# Adapter Seller — Instruções de desenvolvimento para Codex

## 1. Missão e escopo
Construir uma central SaaS de monitoramento de vendas e expedição do Mercado Livre, com relatórios, listas de separação e etiquetas oficiais agrupadas em PDF, entregues automaticamente pelo WhatsApp. Nome Adapter Seller é provisório; manter branding configurável. Idioma pt-BR, moeda BRL, fuso padrão America/Sao_Paulo. Não implementar outros marketplaces, cobrança ou impressão automática local no MVP.

## 2. Regras para o agente
- Inspecionar o repositório antes de alterar arquivos; preservar código e configurações existentes. Se vazio, criar monorepo conforme abaixo.
- Implementar fluxos completos, não apenas telas simuladas. Não inventar respostas de APIs externas; usar fixtures explicitamente marcadas em testes.
- Validar contratos atuais em https://developers.mercadolivre.com.br/ e documentar divergências. Não presumir permissões, limites ou status não confirmados.
- Nunca incluir tokens, senhas, dados de compradores ou arquivos reais de etiquetas no Git, logs ou frontend.
- Não executar deploy, migrations destrutivas ou alterações em outros serviços da VPS sem autorização. Entregar comandos e documentação de operação.
- A cada etapa executar lint, typecheck, testes e build; registrar pendências reais em README. Não declarar integração homologada sem teste real autorizado.

## 3. Arquitetura
Node.js 24 LTS, TypeScript, Fastify, Prisma, PostgreSQL, Redis e BullMQ; frontend React + Vite. Monorepo pnpm workspaces. PDF-lib para união de PDFs sem rasterização. Docker Compose com serviços web, api, worker, postgres, redis e migrate (execução única). Worker independente do processo HTTP. API e worker compartilham volume privado de arquivos no MVP; abstrair Storage para futura migração S3. Usar versões fixadas e lockfile.

```text
apps/api/src/{auth,tenants,marketplace,orders,shipments,batches,reports,whatsapp,schedules,audit}
apps/worker/src/{jobs,processors,scheduler}
apps/web/src/{pages,components,services}
packages/db/prisma/
packages/shared/
packages/integrations/{mercadolivre,whatsapp}/
packages/storage/
infra/
docs/
.env.example
compose.yaml
README.md
```

## 4. Multiempresa e autenticação
Cada organização possui usuários, contas Mercado Livre, destinatários e configurações independentes. Papéis OWNER (administração), OPERATOR (expedição e reimpressão), VIEWER (consulta sem acesso a etiquetas pessoais). Autenticação local com Argon2id, sessão em cookie HttpOnly/Secure/SameSite, proteção CSRF nas mutações, rate limiting e expiração. Convites com token de uso único e validade. Primeiro OWNER via comando bootstrap protegido, sem senha padrão. Todas as consultas e jobs devem aplicar tenant_id; verificar pertencimento dos IDs recebidos. Testar isolamento inclusive downloads, exportações e filas.

## 5. Integração Mercado Livre
Criar interface MarketplaceProvider para futura expansão. OAuth Authorization Code no servidor: state aleatório, de uso único, associado ao tenant e sessão, expiração curta; PKCE quando suportado/exigido. Callback com redirect URI cadastrada. Trocar código em POST https://api.mercadolibre.com/oauth/token; consultar GET /users/me para identificar seller. Armazenar access/refresh tokens criptografados com AES-256-GCM e chave externa ao banco, nonce único e versão da chave. Renovar antes de expirar com lock por conta; persistir atomicamente tokens rotacionados. Em invalid_grant marcar reconexão necessária, alertar operador e parar retries infinitos. Nunca solicitar senha do Mercado Livre.

Endpoints de referência (confirmar contratos antes de implementar):
- GET /orders/search?seller={seller_id} — paginação, filtros de período e ordenação conforme documentação.
- GET /orders/{order_id} — detalhes e atualização.
- GET /shipments/{shipment_id} — situação logística, cabeçalhos exigidos pela versão vigente.
- GET /shipment_labels?shipment_ids={ids}&response_type=pdf — etiquetas oficiais.

Base https://api.mercadolibre.com; Authorization Bearer no backend. IDs externos como strings (evitar perda de precisão). Timeouts, retries com backoff e jitter para falhas transitórias, respeitar Retry-After e limites. 401: renovar uma vez; 403: registrar permissão; 404: tratar recurso indisponível; 429/5xx: reagendar. Não registrar corpos sensíveis.

## 6. Sincronização por polling
MVP sem webhook. Polling padrão a cada 2 minutos por conta (configurável, sujeito aos limites da API). Primeira importação de 7 dias configurável, sem disparar notificações históricas automaticamente. Paginar até completar janela; cursor persistido por conta, com sobreposição de 15 minutos e upsert idempotente. Usar filtros de atualização quando suportados; caso contrário reconciliar pedidos recentes e pedidos abertos por ID. Não avançar cursor se página falhar. Reconciliar diariamente últimos 7 dias e envios ainda abertos. Lock por conta evita execução concorrente; recuperar jobs interrompidos. Registrar última sincronização bem-sucedida e atraso. Tratar cancelamentos, mudanças de status e pedidos com múltiplos itens ou compartilhando envio. Distinguir pedido, pacote, envio e unidade vendida. Valores monetários Decimal, nunca float.

## 7. Etiquetas e expedição
Elegibilidade: pagamento confirmado conforme regras oficiais, pedido não cancelado, envio do vendedor, etiqueta liberada segundo status/substatus oficiais. Excluir Full e outros fluxos sem etiqueta imprimível pelo vendedor. Não presumir que todo pedido pago tem etiqueta. Manter estados internos WAITING, ELIGIBLE, RESERVED, GENERATED, FAILED, INVALIDATED; estado de impressão separado (NOT_CONFIRMED, CONFIRMED). PDF gerado não significa impresso nem despachado.

Fluxo:
1. Selecionar conta e envios elegíveis ainda não incluídos em lote normal; deduplicar shipment_id por conta. Revalidar status antes de gerar.
2. Reservar envios em transação com restrição única e lock; criar lote com chave idempotente e ordem determinística.
3. Solicitar etiquetas em blocos de até 50 IDs como limite inicial conservador, validar limite vigente. Usar PDF oficial, conferir tipo de conteúdo, tamanho máximo e integridade. Não assumir que páginas equivalem a envios; validar associação pelo contrato da API. Se associação for incerta, baixar individualmente para rastreabilidade.
4. Unir páginas via pdf-lib preservando dimensões, orientação, códigos e conteúdo. Não redesenhar, recortar ou reduzir etiquetas. Formato padrão original; 10x15 cm quando retornado/suportado. A4 somente se formato oficial ou imposição validada sem alterar escala; ZPL opcional futuro.
5. Persistir arquivo privado, SHA-256, tamanho, contagem de páginas e manifesto de envios. Finalizar lote somente após persistência bem-sucedida. Se houver falha parcial, preservar sucessos e marcar lote PARTIAL, listar falhas, permitir retry apenas dos pendentes. Não marcar falhas como geradas. Recuperar reservas abandonadas com lease e reconciliação.
6. Download autenticado com autorização por tenant; reimpressão explícita com motivo, usuário e auditoria, reutilizando PDF válido ou revalidando envio antes de regenerar. Nunca incluir reimpressão no fluxo normal automaticamente. Cancelamento posterior invalida envio e alerta operador; não enviar lote desatualizado sem revisão.

Estados lote: PENDING, PROCESSING, READY, PARTIAL, FAILED, INVALIDATED. Lote por conta por padrão; permitir seleção explícita de envios. Arquivo `etiquetas_<conta>_<data>_<lote>.pdf`. Limites de memória e tamanho; se ultrapassar limite WhatsApp, dividir em volumes identificados ou fornecer link autenticado (sem link público permanente). Não perder etiquetas silenciosamente.

## 8. Lista de separação e relatórios
Gerar PDF e CSV de separação a partir do mesmo snapshot de envios do lote, agrupando por SKU + variação; sem SKU usar item_id + variation_id, nunca agrupar apenas por título. Incluir produto, variação, SKU, unidades, referências de pedidos/envios e totais. Ordenação por SKU/nome. Não incluir endereço ou telefone de comprador na lista. Distinguir lista de expedição (apenas envios do lote) de relatório de vendas (todos os pedidos válidos do período, inclusive Full). Relatório inclui pedidos distintos, unidades, produtos, faturamento bruto, cancelamentos e etiquetas disponíveis/pendentes. Não apresentar bruto como lucro; taxas e líquido somente quando dados oficiais disponíveis, com definição explícita. Períodos em timezone da organização, limites [início,fim), UTC no banco. Escapar fórmulas perigosas em CSV.

## 9. WhatsApp
Criar interface WhatsAppProvider com sendText, sendDocument e healthCheck. Priorizar reaproveitamento do Adapter Connect, mas inspecionar contrato real antes de integrar: URL, autenticação, instância, formato de envio e resposta. Não inventar endpoint. Implementar adaptador mock somente em desenvolvimento/testes e deixar integração real bloqueada até contrato configurado. Preparar alternativa Meta Cloud API; templates aprovados e consentimento conforme regras aplicáveis. Integração não oficial tem risco de bloqueio/desconexão; documentar.

Destinatários cadastrados e verificados por organização, números E.164, permissões separadas para relatório e etiquetas (dados pessoais). Enviar resumo e documentos, registrar status por destinatário e arquivo. Usar outbox persistente, chave idempotente por lote/destinatário/tipo, retries limitados; se timeout após possível envio e provedor não suporta idempotência, marcar UNKNOWN e exigir reconciliação antes de reenviar. Não confundir aceitação do provedor com entrega. Alertar falhas sem expor dados de compradores. Nunca enviar etiquetas para grupo ou número não autorizado por padrão.

Exemplo de mensagem:
```text
📦 CENTRAL DE EXPEDIÇÃO — Loja A
01/12/2026 — 08:00
Pedidos confirmados: 32 | Unidades: 37
Etiquetas disponíveis: 30 | Aguardando: 2
Produtos para separação deste lote:
15x SKU-001 — Suporte preto
10x SKU-002 — Suporte branco
Arquivos: etiquetas.pdf e separacao.pdf
```
Números ilustrativos; em produção gerar a partir do snapshot real.

## 10. Agendamentos
Configurar por conta ou organização: horários locais (ex. 08:00, 12:00, 18:00), dias da semana, destinatários, tipo de relatório, geração de etiquetas e envio de documentos. Permitir disparo manual. Scheduler persistente com chave única schedule_id + ocorrência UTC, recuperação após reinício, lock e deduplicação. Definir política de atraso: executar uma ocorrência perdida dentro de 60 minutos; mais antigas ficam registradas como perdidas e podem ser executadas manualmente. Não enviar relatório vazio salvo opção explícita. Notificações em tempo real e por quantidade ficam para fase posterior. Horários de exemplo não devem ser ativados sem configuração do usuário.

## 11. Modelo de dados mínimo
Usar UUID internos, created_at/updated_at, índices tenant_id e FKs consistentes. Entidades:
- Tenant, User, Membership, Session, Invite.
- MarketplaceAccount: tenant, provider, seller_id, nickname, tokens criptografados, expires_at, status; unique(tenant,provider,seller_id).
- SyncState, SyncRun: cursor, status, métricas, erros sanitizados.
- Order: account, external_id, pack_id, status, payment_status, currency, total, date_created, date_updated; unique(account,external_id).
- OrderItem: order, external item/variation, SKU, título, quantidade, preço; chave estável ou substituição transacional dos itens.
- Shipment e OrderShipment: envio externo único por conta, status/substatus, logística, elegibilidade; relação com pedidos.
- LabelBatch, LabelBatchItem: snapshot, status, lease, tentativas, manifesto; reserva ativa única por envio para lote normal (índice parcial SQL se necessário).
- FileArtifact: storage_key aleatória, mime, checksum, bytes, pages, expires_at, tenant, batch.
- Recipient, Schedule, ScheduleRun, OutboxMessage, DeliveryAttempt, AuditLog.
Não armazenar payload bruto de comprador por padrão. Definir migrations e seed apenas de dados fictícios.

## 12. API interna REST /api/v1
Documentar OpenAPI, validação de entrada/saída, paginação, erros estruturados e autorização. Rotas mínimas:
- POST /auth/login, /auth/logout; GET /auth/me.
- GET /accounts; POST /accounts/mercadolivre/connect; GET /oauth/mercadolivre/callback; POST /accounts/:id/sync; DELETE /accounts/:id (desconectar, revogar se suportado, cancelar jobs).
- GET /orders, /shipments, /dashboard/summary (filtros conta/período/status).
- POST /batches (seleção de envios ou todos elegíveis, Idempotency-Key); GET /batches, /batches/:id; POST /batches/:id/retry, /reprint, /send, /confirm-print.
- GET /files/:id/download (autorização e auditoria).
- GET /reports/sales; POST /reports/export.
- CRUD /recipients e /schedules; POST /schedules/:id/run; GET /deliveries e /audit.
- GET /health/live e /health/ready (sem segredos).
Operações longas retornam 202 e job/lote ID; frontend consulta progresso. Retornar 409 para conflitos de reserva e 403/404 conforme política de acesso. Não permitir ID externo arbitrário sem verificar conta.

## 13. Frontend
Layout responsivo pt-BR, navegação: Dashboard, Vendas, Expedição, Lotes, Relatórios, Contas, WhatsApp, Agendamentos, Configurações. Dashboard com métricas reais e horário da última sincronização. Expedição com filtros, seleção, contagem de envios únicos, ação gerar lote e progresso. Mostrar pendências e motivos; download PDF/CSV, envio WhatsApp, confirmação manual de impressão e reimpressão auditada. Histórico com status e falhas por envio/destinatário. Contas com conectar/reconectar e sincronizar. Estados loading, vazio, erro e sem permissão. Não expor tokens. Sem botões falsos ou dados demonstrativos em produção.

## 14. Segurança e LGPD
TLS, secrets externos, CORS restrito, CSP, validação de entrada, limites de upload/download, rate limiting, backups criptografados, segregação de tenants, trilha de auditoria. Arquivos privados fora da raiz web, sem path traversal; download com Content-Disposition e Cache-Control: no-store. Retenção padrão proposta: PDFs 7 dias, logs operacionais 30 dias, histórico comercial configurável conforme finalidade/obrigações; excluir arquivos expirados por job e manter apenas metadados necessários. Permitir exclusão/desconexão conforme política. Não armazenar dados pessoais desnecessários. Documentar que documentos enviados ao WhatsApp não podem ser apagados remotamente de todos os dispositivos. Consentimento/autorização dos destinatários e responsabilidade do lojista.

## 15. Infraestrutura e deploy
Alvo Debian 13, Docker Compose, Traefik existente. Não instalar outro proxy, não publicar portas de postgres/redis/api/web no host. Rede privada interna para serviços; somente web conectado à rede externa Traefik configurável (ex. traefik9), proxy /api para api internamente. Confirmar nome real da rede, entrypoint e certresolver antes do deploy; não assumir labels do EasyPanel. Domínio sugerido, não confirmado: seller.adapterco.com.br. Healthchecks, restart unless-stopped, volumes persistentes, usuário não-root, limites de recursos configuráveis, rotação de logs. migrate deve terminar com sucesso antes de api/worker. Redis com persistência adequada para filas. Não usar docker compose down -v em produção. Backups Postgres e arquivos com procedimento de restauração testado; proteger chaves de criptografia.

Variáveis em .env.example (sem valores secretos): APP_URL, API_PORT, DATABASE_URL, REDIS_URL, SESSION_SECRET, TOKEN_ENCRYPTION_KEY, ML_CLIENT_ID, ML_CLIENT_SECRET, ML_REDIRECT_URI, WHATSAPP_PROVIDER, ADAPTER_CONNECT_URL, ADAPTER_CONNECT_TOKEN, ADAPTER_CONNECT_INSTANCE, TZ, POLL_INTERVAL_SECONDS, LABEL_BATCH_MAX_IDS, FILE_RETENTION_DAYS, STORAGE_PATH, TRAEFIK_NETWORK, TRAEFIK_HOST, TRAEFIK_ENTRYPOINT, TRAEFIK_CERTRESOLVER. Variáveis Meta somente se adaptador implementado. Validar configuração no startup. Fornecer compose dev separado se precisar portas locais.

## 16. Testes e critérios de aceite
- OAuth state inválido/reutilizado, renovação concorrente, token revogado, reconexão.
- Polling paginado, 429, timeout, retomada, pedidos duplicados, atualização e cancelamento, cursor sem perdas.
- Dois pedidos no mesmo shipment geram uma etiqueta; Full e não liberados ficam fora; concorrência não duplica lote.
- 120 envios geram blocos 50/50/20 (se limite confirmado), PDF íntegro, manifesto completo; falha em bloco gera PARTIAL e retry não duplica sucessos.
- Lista de separação bate com snapshot, SKU/variação distintos, pedido com múltiplas unidades, valores decimais e timezone.
- Agendamento sobrevive a reinício, não duplica ocorrência, destinatários isolados, falha WhatsApp não regenera lote.
- Acesso cruzado entre tenants negado em todas as rotas e arquivos; segredos ausentes de logs; retenção remove arquivos.
- E2E: conectar conta (mock em CI), importar vendas, selecionar envios, gerar PDF, baixar, enviar via provedor mock, confirmar impressão, consultar histórico.
- Homologação real separada: conta autorizada Mercado Livre, conferir PDF com etiqueta oficial e leitura do código na impressora, testar Adapter Connect com destinatário autorizado. Sem credenciais, declarar pendência explicitamente.

## 17. Ordem de implementação
1. Inspeção, ADRs, monorepo, Docker dev, banco, autenticação e isolamento.
2. OAuth e cliente Mercado Livre, polling e reconciliação, telas contas/vendas.
3. Elegibilidade, lotes, união PDF, armazenamento, lista de separação e expedição.
4. WhatsApp provider, outbox, destinatários e agendamentos.
5. Dashboard, relatórios, auditoria, retenção, testes de segurança e E2E.
6. Compose produção, documentação, backup/restore e checklist de homologação.
Após cada etapa entregar código executável e testes. Se contrato externo estiver indisponível, implementar interface e testes com fixtures e prosseguir nas partes independentes, sem fingir integração funcional.

## 18. Entregáveis finais
Código fonte, migrations, lockfile, .env.example, Dockerfiles, compose dev/prod, OpenAPI, README com comandos de instalação/atualização/rollback, docs de configuração OAuth e WhatsApp, coleção Postman sem segredos, testes e relatório de homologação. Documentar decisões e limitações. Não sobrescrever configurações locais de produção durante git pull; manter segredos e overrides fora do versionamento.

## 19. Evolução futura (fora do MVP)
Agente Windows para impressão automática com confirmação e fila local; ZPL; webhook orders_v2 com polling de reconciliação; Shopee/Amazon/TikTok Shop; alertas de estoque e atrasos; assistente WhatsApp sob demanda; cobrança SaaS e planos. Não antecipar essas funcionalidades em detrimento do fluxo principal.

## 20. Comando inicial ao Codex
Leia integralmente este arquivo. Inspecione o repositório, apresente um plano curto com dependências e riscos, depois implemente as etapas na ordem indicada. Use defaults deste documento quando não houver decisão explícita, registre-os como propostas e não interrompa por detalhes não essenciais. Solicite somente credenciais/configurações indispensáveis à homologação real. Priorize o fluxo completo vendas → envios elegíveis → PDF único → lista de separação → WhatsApp, com segurança, idempotência e testes.
