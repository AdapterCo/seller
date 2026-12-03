# Adapter Seller — Especificação de frontend para Codex

## 1. Objetivo e precedência

Implementar o frontend de produção da central de vendas e expedição Adapter Seller, em português brasileiro, seguindo a identidade visual e o fluxo definidos neste documento. Ler também `instrucao.md` integralmente antes de modificar o repositório. Este documento complementa a especificação principal: regras de negócio, segurança, estados e contratos de backend definidos nela prevalecem. Em caso de divergência, documentar e reconciliar antes de implementar. Não criar um segundo frontend se já existir `apps/web`.

O fluxo prioritário é: conectar Mercado Livre → sincronizar vendas → selecionar envios elegíveis → gerar PDF único → separar produtos → baixar/imprimir → enviar pelo WhatsApp. A experiência deve reduzir cliques e erros operacionais. Não implementar cobrança, outros marketplaces, ZPL ou agente de impressão automática no MVP.

## 2. Stack e organização

- React, TypeScript strict, Vite, pnpm workspaces.
- Tailwind CSS e shadcn/ui (componentes Radix quando aplicável); Lucide React para ícones; Recharts para gráficos.
- React Router para rotas; TanStack Query para estado remoto e invalidação; TanStack Table para tabelas; React Hook Form + Zod para formulários.
- Usar estado local para interações e contexto para sessão/tema; evitar duplicar cache remoto em store global. Fixar versões compatíveis com o repositório e manter lockfile.
- Vitest, Testing Library, MSW para testes de contrato simulados e Playwright para E2E. Fixtures somente em testes ou ambiente demonstrativo explicitamente identificado, nunca como fallback em produção.

```text
apps/web/
  src/
    app/              # providers, router, query-client
    assets/           # marca, fontes locais
    components/
      ui/             # primitives shadcn
      layout/         # AppShell, Sidebar, Header, MobileNav
      shared/         # StatusBadge, EmptyState, ErrorState, PageHeader
      tables/         # DataTable, Pagination, FilterBar
      charts/         # SalesChart, ProductRanking
    features/
      auth/ dashboard/ orders/ shipping/ batches/ picking/
      reports/ accounts/ whatsapp/ schedules/ settings/ users/ audit/
    services/         # cliente HTTP, contratos e download
    hooks/            # sessão, filtros, polling, permissões
    lib/              # moeda, datas, validação, erros
    styles/           # tokens e estilos globais
    main.tsx
  Dockerfile
  package.json
```

Reaproveitar tipos de `packages/shared` e/ou cliente gerado do OpenAPI real. Não criar contratos paralelos incompatíveis.

## 3. Identidade visual

Estética SaaS empresarial: limpa, densa o suficiente para operação, sem excesso de sombras, gradientes, ilustrações ou cartões decorativos. Não usar amarelo do Mercado Livre como cor principal; reservar sua marca para identificação da integração. Wordmark AdapterSeller, com Seller em azul; símbolo geométrico provisório, substituível pela marca definitiva sem alterar o layout.

| Token | Claro | Escuro |
|---|---|---|
| Sidebar | #101B30 | #0B1220 |
| Sidebar ativo | #263B60 | #263B60 |
| Primary | #2861E5 | #6495FF |
| Primary hover | #1D4ED8 | #8CB0FF |
| Background | #F5F7FB | #101827 |
| Surface | #FFFFFF | #172235 |
| Text | #172033 | #F1F5F9 |
| Muted text | #64748B | #AAB6CC |
| Border | #E1E6EE | #344258 |
| Success | #16835B | #4ADE80 |
| Warning | #9B6509 | #FBBF24 |
| Danger | #B91C1C | #FCA5A5 |
| Info | #1D4ED8 | #93C5FD |

Usar CSS custom properties semânticas integradas ao Tailwind/shadcn. Fundo de aviso claro #FFF4DA, sucesso #E8F7EF. Ajustar contraste quando necessário para WCAG AA; não usar cor como único indicador. Texto de botão deve ter contraste adequado inclusive no tema escuro.

Tipografia Inter (preferencialmente hospedada localmente), fallback system-ui. Corpo 14px, tabelas 13–14px, legenda 12px, título de página 26px/32px peso 700, título de seção 16px/24px peso 600, KPI 28–32px com números tabulares. Escala de espaçamento 4, 8, 12, 16, 20, 24, 32, 40px. Bordas de 1px, raios 8px em controles e 12px em cartões; sombra discreta apenas para overlays. Ícones 18–20px, sem emoji como substituto de ícones da interface. Animações 120–180ms, respeitando reduced motion.

## 4. AppShell e responsividade

Desktop: sidebar fixa de 248px, recolhível para 72px; header de 64px; área de conteúdo flexível com padding 24px e largura máxima sugerida de 1600px. Sidebar com marca no topo, grupos Operação e Gerenciamento, organização ativa e perfil no rodapé. Header com breadcrumb, seletor de organização (se houver mais de uma), seletor de conta, status de sincronização e menu do usuário. Não confundir status de uma conta com o status global.

```text
┌────────────────┬──────────────────────────────────────────────────────┐
│ AdapterSeller  │ Organização / Conta       Sincronização     Perfil  │
├────────────────┼──────────────────────────────────────────────────────┤
│ OPERAÇÃO       │ Título da página                    Ação principal  │
│ Visão geral    │ Descrição / contexto                                │
│ Pedidos        │ ┌──────────┬──────────┬──────────┬──────────┐        │
│ Expedição      │ │ KPI      │ KPI      │ KPI      │ KPI      │        │
│ Lotes          │ └──────────┴──────────┴──────────┴──────────┘        │
│ Separação      │ ┌───────────────────────────┬───────────────┐        │
│ Relatórios     │ │ Conteúdo principal        │ Resumo        │        │
│ GERENCIAMENTO  │ └───────────────────────────┴───────────────┘        │
│ WhatsApp       │ ┌───────────────────────────────────────────┐        │
│ Agendamentos   │ │ Tabela / filtros / paginação              │        │
│ Integrações    │ └───────────────────────────────────────────┘        │
│ Configurações  │                                                      │
└────────────────┴──────────────────────────────────────────────────────┘
```

- >=1280px: sidebar expandida por padrão, KPIs em quatro colunas, gráficos em proporção 60/40.
- 768–1279px: sidebar recolhível, KPIs em duas ou quatro colunas conforme espaço, gráficos empilháveis.
- <768px: header compacto, menu drawer, navegação inferior Início/Pedidos/Expedição/Mais, KPIs em duas colunas, padding 16px. Tabelas críticas viram cartões com seleção e detalhes; outras podem ter rolagem horizontal confinada. Barra de ação da expedição fixa abaixo do conteúdo, sem cobrir navegação ou teclado.
- Testar 360, 390, 768, 1024, 1440 e 1920px. Sem overflow horizontal da página. Alvos de toque de 44px. Preferência de tema e sidebar persistida localmente, sem dados pessoais.

## 5. Rotas e navegação

| Rota | Página | Acesso inicial |
|---|---|---|
| /login | Entrar | Público |
| /convite/:token | Aceitar convite | Público, se contrato implementado |
| / | Visão geral | Todos |
| /pedidos | Pedidos | Todos |
| /pedidos/:id | Detalhes | Todos, dados minimizados |
| /expedicao | Central de expedição | OWNER, OPERATOR |
| /lotes | Histórico de lotes | OWNER, OPERATOR |
| /lotes/:id | Detalhe do lote | OWNER, OPERATOR |
| /separacao | Listas de separação | OWNER, OPERATOR |
| /relatorios | Relatórios | Todos |
| /integracoes | Contas Mercado Livre | OWNER; demais somente leitura autorizada |
| /whatsapp | Destinatários e entregas | OWNER; operador pode enviar quando autorizado |
| /agendamentos | Automações | OWNER |
| /configuracoes | Preferências | OWNER |
| /configuracoes/usuarios | Usuários e convites | OWNER |
| /configuracoes/auditoria | Auditoria | OWNER |

Rotas protegidas com carregamento inicial de sessão, 403 e 404 dedicados. A tabela é proposta de UI; backend é autoridade final de acesso. VIEWER não acessa etiquetas com dados pessoais. Não expor menus ou ações sem permissão. Se endpoint ainda não existir, implementar em conjunto com backend ou registrar pendência e não disponibilizar ação falsa.

## 6. Login e onboarding

Tela de login centralizada, marca, e-mail, senha com opção de visualizar, botão Entrar, erros acessíveis e estado de envio. Sem cadastro público ou recuperação de senha fictícios. Primeiro OWNER via bootstrap do backend. Após login, se não houver conta conectada, mostrar onboarding com passos: conectar Mercado Livre, aguardar importação inicial, cadastrar destinatário opcional, criar agendamento opcional. Conectar conta é ação principal. Não obrigar WhatsApp para gerar etiquetas manualmente. Não disparar automações ou enviar vendas históricas sem autorização.

## 7. Visão geral

Header: título Visão geral, subtítulo Acompanhe suas vendas e sua operação, filtros Hoje/Ontem/7 dias/30 dias/Personalizado e conta. Datas no timezone da organização. Quatro KPIs: faturamento bruto, pedidos distintos, unidades vendidas, etiquetas disponíveis (snapshot atual, explicitamente rotulado). Variação percentual somente quando houver base comparável; mostrar indisponível se base zero ou ausente.

Linha seguinte: gráfico de faturamento por hora/dia com tooltip e eixos formatados em BRL; cartão Central de expedição com disponíveis, aguardando liberação, geradas e CTA Gerenciar expedição. Abaixo, últimos pedidos com link para detalhes, ranking de produtos opcional quando dados reais disponíveis e resumo da saúde das integrações. Exibir última sincronização bem-sucedida, aviso de dados desatualizados e sincronização manual conforme permissão. Não apresentar gráfico estático ou números inventados.

## 8. Pedidos

Tabela paginada no servidor com busca por pedido, produto, SKU (se suportado), filtros conta, período, pagamento, logística e status. Colunas: pedido, data, produto/variação (resumo e quantidade de itens), unidades, valor bruto, pagamento, envio, ações. Identificar Full sem sugerir impressão. Ordenação inicial mais recentes. Detalhe em drawer desktop ou página mobile com itens, valores, status, referências de envio e histórico disponível. Não carregar endereço/telefone do comprador por padrão. Filtros na URL, debounce de busca ~300ms, reset da página ao alterar filtro, botão Limpar filtros. Não usar filtro local sobre uma única página como se fosse o conjunto completo.

## 9. Central de expedição — tela prioritária

Título, conta selecionada, atualização e quatro KPIs: disponíveis, aguardando, geradas, lotes hoje. Abas/filtros para elegíveis, aguardando, geradas e problemas; mostrar motivos legíveis de indisponibilidade. A fila representa envios únicos, não pedidos. Uma linha por shipment, com pedidos associados, SKU/resumo dos itens, unidades, prazo de envio quando disponível, status e seleção.

```text
Central de expedição                         [Atualizar]
[32 Disponíveis] [2 Aguardando] [14 Geradas] [3 Lotes hoje]
[Conta: Loja A] [Status: Disponíveis] [Buscar envio/SKU]
[ ] Envio       Pedidos   Produtos / SKU      Un.  Situação
[✓] 123...      2         SUP-001 / preto     3    Disponível
[✓] 124...      1         ADP-003             2    Disponível
[ ] 125...      1         KIT-002             1    Aguardando
───────────────────────────────────────────────────────────
2 envios selecionados · 3 pedidos · 5 unidades
[Limpar seleção]                       [Gerar lote PDF]
```

Seleção por ID interno de envio; manter seleção entre páginas da mesma conta/filtro com contagem explícita. Limpar ao mudar conta/organização e avisar quando seleção for perdida. Checkbox do cabeçalho seleciona página atual, estado indeterminado quando parcial. Ação separada Selecionar todos elegíveis usa operação de backend com escopo explícito; não simular seleção global a partir da página. Confirmar quantidade e conta antes de gerar; revalidação no servidor. Não permitir selecionar Full, cancelados, aguardando ou reservados.

Modal de geração: conta, quantidade de envios, pedidos e unidades se conhecidos, formato PDF original, opção de lista de separação vinculada ao mesmo snapshot. Sem alteração de escala ou layout das etiquetas oficiais. Ao confirmar, POST /batches com Idempotency-Key; desabilitar botão durante envio. Em timeout ambíguo consultar lote ou repetir com mesma chave, não criar outro. Em 409 atualizar fila e explicar conflito. Navegar para detalhe do lote após 202. Não bloquear a página durante processamento; usuário pode sair e voltar.

## 10. Lotes, arquivos e impressão

Histórico com filtros por conta, data e status; colunas ID, criação, origem manual/agendada, quantidade de envios, status, autor e ações. Detalhe com manifesto, contagens de sucesso/falha, progresso real quando informado, arquivos, tentativas e histórico. Estados PENDING, PROCESSING, READY, PARTIAL, FAILED, INVALIDATED. Mostrar progresso indeterminado se backend não fornecer total processado. Polling enquanto ativo (proposta 3–5s, backoff e pausa quando aba oculta); parar em estado terminal.

Ações: Baixar PDF de etiquetas, Baixar lista PDF/CSV, Enviar WhatsApp, Confirmar impressão, Reimprimir, Tentar pendentes novamente. Mostrar somente ações permitidas pelo estado e backend. PARTIAL deve indicar exatamente o que foi gerado e falhou; confirmar antes de baixar/enviar lote parcial. Retry apenas dos pendentes. Reimpressão exige motivo e confirmação, nunca mistura com geração normal. INVALIDATED bloqueia envio de arquivo desatualizado. Arquivo expirado informa motivo e oferece regeneração/reimpressão somente se permitida. PDF gerado não significa impresso; confirmação manual é ação separada e auditada. Não afirmar despacho nem impressão física por download.

Downloads autenticados via /files/:id/download, sem URLs públicas permanentes, sem armazenar blob em cache persistente. Se usar object URL, revogar após uso. Não renderizar etiqueta em preview público; preview autenticado opcional com os mesmos controles. Instrução de impressão: tamanho real/100%, conferir dimensões originais e leitura do código; não redimensionar automaticamente. ZPL e impressão automática ficam fora do MVP.

## 11. Lista de separação

Selecionar lote existente; mostrar conta, data, ID, total de envios/pedidos/unidades. Agrupar por SKU + variação, fallback item_id + variation_id conforme backend. Colunas SKU, produto, variação, quantidade, referências de pedidos/envios. Busca e ordenação por SKU/nome. Exportar PDF e CSV oficiais do snapshot; nunca recalcular a partir de pedidos atuais. Sem dados pessoais. Não criar checkbox de separação persistente sem contrato de backend; controle operacional de picking por funcionário pode ser evolução futura.

## 12. Relatórios

Filtros conta, período e status conforme contrato. KPIs de pedidos, unidades, bruto, cancelamentos; gráfico temporal e ranking de produtos. Incluir Full nas vendas válidas, mas não na fila de etiquetas. Mostrar definição de cada indicador e período. Taxas e líquido apenas se disponíveis oficialmente; não chamar faturamento de lucro. Exportar usando job do backend quando necessário, com estado de geração, download e falhas. CSV protegido contra fórmulas pelo backend. Não calcular agregados globais com dados paginados no navegador.

## 13. Integrações

Cards por conta Mercado Livre com nickname, seller ID, status, última sincronização, próxima tentativa se disponível e ações. Conectar nova conta inicia OAuth pelo backend, sem pedir senha Mercado Livre. Reconectar em caso de token inválido. Sincronizar agora com feedback e consulta de execução. Desconectar exige confirmação explicando impacto em jobs e agendamentos; não prometer exclusão de histórico se não prevista. Tratar retorno OAuth sucesso, cancelamento, state inválido e falha. Não mostrar access token, refresh token, client secret ou respostas brutas. Não exibir outros marketplaces como integrações funcionais.

## 14. WhatsApp

Página com status real do Adapter Connect (ou provedor configurado), destinatários e histórico de entregas. Formulário: nome, telefone com DDI/E.164, autorização para relatório e autorização separada para etiquetas, estado de verificação. Mostrar aviso de dados pessoais para etiquetas. Não enviar para destinatário não autorizado ou não verificado. Envio manual a partir de lote: selecionar destinatários permitidos e documentos, prévia do resumo sem dados de comprador, confirmação. Histórico por destinatário/arquivo, data, tentativas, erro sanitizado. Distinguir pendente, aceito pelo provedor, entregue (somente se confirmado), falhou e resultado desconhecido. UNKNOWN exige reconciliação; não oferecer retry cego. Não inventar teste de conexão ou envio se API não suportar. Nunca expor credenciais do provedor.

## 15. Agendamentos

Tabela de automações com nome, conta/escopo, dias, horários locais, destinatários, tipos de conteúdo, ativo/pausado, próxima execução e última execução. Criar/editar em formulário com validação, timezone visível, horários múltiplos e opção de enviar relatório vazio (desativada por padrão). Opções: relatório de vendas, gerar etiquetas, lista de separação e enviar documentos conforme contrato. Mostrar dependências e bloquear configuração incompatível. Prévia textual da regra, ex. Segunda a sexta às 08:00, horário de Brasília. Salvar sem disparar automaticamente. Executar agora exige confirmação; histórico mostra atrasos, falhas e ocorrências perdidas. Não criar cron no navegador.

## 16. Configurações, usuários e auditoria

Preferências da organização: nome, timezone, intervalo de polling (default 2 min), retenção de PDFs (default 7 dias), importação inicial (default 7 dias) conforme API. Validar limites no servidor. Tema é preferência local do usuário. Usuários: listar membros, papel OWNER/OPERATOR/VIEWER, convite e revogação se implementados; impedir remoção do último OWNER no backend. Auditoria: filtros por ação, usuário e data, eventos de geração, download, reimpressão, envio e configuração; sem payload sensível. Não criar página de assinatura no MVP.

## 17. Componentes e comportamento global

- PageHeader: título, descrição, breadcrumb e ação principal; uma ação primária por contexto.
- MetricCard: label, valor, unidade, comparação opcional e tooltip de definição.
- StatusBadge: ícone + texto; mapear estados reais, fallback Estado desconhecido sem inferir sucesso.
- DataTable: cabeçalho, seleção, ordenação, paginação, filtros, colunas responsivas; sem carregamento infinito em expedição.
- EmptyState: explicar ausência e ação útil (conectar conta, sincronizar, limpar filtro); diferenciar zero real de erro.
- Skeleton: manter geometria da tela durante carregamento; atualização em background não apaga conteúdo anterior.
- ErrorState: mensagem legível, retry quando seguro, ID de correlação se disponível; não mostrar stack trace.
- ConfirmDialog: ação, impacto, contexto e cancelamento; foco inicial seguro para ações destrutivas.
- Toast: sucesso somente após resposta confirmada; erros persistentes também inline; aria-live para mensagens.
- FormField: label, ajuda, validação inline, required e associação acessível; não perder dados após erro.
- Drawer/Modal: foco contido, Escape, retorno de foco, rolagem interna; mobile usa sheet quando adequado.

## 18. Integração HTTP e segurança

Base relativa `/api/v1`, mesma origem via proxy web. Sessão HttpOnly/Secure/SameSite, credentials conforme contrato e CSRF em mutações. Nunca guardar token de autenticação em localStorage/sessionStorage; somente preferências não sensíveis. Variáveis VITE_* são públicas, não incluir segredos. Backend valida tenant, papel e pertencimento de todos os IDs. Chaves de cache incluem organização, conta e filtros; cancelar requisições e limpar cache ao trocar tenant ou sair. Não mostrar dados antigos de outra organização durante transição.

| Área | Contratos de referência (prefixo /api/v1) |
|---|---|
| Sessão | POST /auth/login, /auth/logout; GET /auth/me |
| Contas | GET /accounts; POST /accounts/mercadolivre/connect; POST /accounts/:id/sync; DELETE /accounts/:id |
| Dashboard | GET /dashboard/summary |
| Pedidos/envios | GET /orders, /shipments |
| Lotes | POST /batches; GET /batches, /batches/:id; POST /batches/:id/retry, /reprint, /send, /confirm-print |
| Arquivos | GET /files/:id/download |
| Relatórios | GET /reports/sales; POST /reports/export |
| WhatsApp | CRUD /recipients; GET /deliveries |
| Agendamentos | CRUD /schedules; POST /schedules/:id/run |
| Auditoria | GET /audit |

Validar métodos, payloads e respostas com OpenAPI real. Rotas de detalhes de pedido, preferências, membros, status de jobs e troca de organização que não constem no contrato devem ser acordadas/implementadas no backend antes de conectar a UI. Não inventar endpoints. IDs externos como strings; valores monetários decimais conforme contrato; formatar via Intl.NumberFormat pt-BR sem cálculos financeiros imprecisos. Datas UTC recebidas e formatadas no timezone da organização; filtros usam intervalo [início,fim). 401 encerra sessão ou segue fluxo previsto; 403 sem permissão; 409 conflito com atualização; 422 erros de campos; 429 respeita Retry-After; 5xx permite retry seguro. Não repetir mutações automaticamente sem idempotência. AbortController para consultas obsoletas. Sem logs de dados pessoais, tokens ou arquivos. CSP compatível com build; evitar HTML não sanitizado e scripts externos desnecessários.

## 19. Acessibilidade e desempenho

WCAG 2.2 AA como alvo: navegação por teclado, skip link, landmarks, foco visível, labels, contraste, texto alternativo, status anunciados e tabelas semânticas. Gráficos com resumo textual e dados acessíveis. Respeitar zoom 200% e reduced motion. Lazy loading de rotas e gráficos; paginação no servidor, evitar fetch em cascata e polling duplicado. Cache de consultas com staleTime adequado, invalidar após mutações. Não pré-carregar PDFs sensíveis. Medir build e desempenho em mobile; metas propostas LCP <=2,5s, CLS <=0,1 e INP <=200ms em ambiente representativo, sem declarar atingidas sem medir.

## 20. Deploy frontend

Build estático Vite em imagem multi-stage, servidor web não-root com fallback SPA e proxy interno de /api para serviço api. Não publicar portas do frontend, API, Redis ou Postgres diretamente no host em produção. Somente web na rede externa Traefik configurada, conforme instrucao.md. Domínio sugerido seller.adapterco.com.br; DNS pode apontar para a segunda VPS Hetzner. Confirmar rede, entrypoints e certresolver reais do novo servidor; se não houver Traefik, provisionar separadamente com autorização. Adapter Connect permanece acessado pelo backend via HTTPS autenticado ou rede privada autorizada, nunca diretamente pelo navegador. Assets com hash e cache longo; index.html sem cache longo; API e downloads sensíveis no-store. Não executar deploy sem autorização.

## 21. Ordem de implementação e critérios de aceite

1. Inspecionar repo, contratos e design existente; implementar tokens, AppShell, rotas, tema e componentes compartilhados.
2. Login, sessão, permissões, onboarding e contas/OAuth.
3. Pedidos e dashboard com dados reais e filtros.
4. Expedição, seleção, criação e acompanhamento de lote, downloads e lista de separação.
5. WhatsApp, agendamentos, relatórios, configurações e auditoria conforme backend disponível.
6. Responsividade, acessibilidade, testes, build e documentação.

Critérios obrigatórios:
- Fluxo E2E conectar conta (mock identificado em CI), sincronizar, selecionar envios, gerar PDF, baixar, enviar por provedor mock, confirmar impressão e consultar histórico.
- Dois pedidos no mesmo envio contam uma etiqueta; indisponíveis não selecionáveis; seleção global não confunde página com total.
- Duplo clique, timeout, conflito de reserva, falha parcial, arquivo expirado e cancelamento tratados sem duplicar lote.
- Troca de organização não exibe cache anterior; VIEWER não baixa etiquetas; acesso direto a rota proibida é negado pelo backend.
- Todos os botões visíveis executam ação real; nenhum dado demonstrativo em produção; estados vazio/loading/erro/sem permissão testados.
- Testar formulários, teclado, tema claro/escuro e resoluções previstas. Verificar visualmente dashboard, expedição, lote e mobile.
- Executar lint, typecheck, testes unitários, E2E e build; registrar comandos e resultados reais. Homologação Mercado Livre/WhatsApp depende de credenciais autorizadas; não declarar concluída sem teste.

## 22. Instrução final ao Codex

Leia `instrucao.md` e `frontend.md` integralmente. Preserve a arquitetura existente e implemente o frontend em `apps/web`. Use a identidade visual aqui definida como padrão, com foco na central de expedição. Não entregue apenas mockup, não crie botões fictícios e não altere regras de negócio para acomodar o layout. Integre cada tela aos contratos reais; quando faltar endpoint, implemente-o de forma consistente com a especificação principal ou documente o bloqueio. Use fixtures apenas em testes. Entregue código executável, responsivo, seguro, com testes e README atualizado. Registre decisões não previstas e solicite intervenção somente para credenciais, permissões ou decisões indispensáveis. Não executar operações em produção sem autorização.
