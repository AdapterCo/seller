# Integração Mercado Livre

Estado: **implementada e testada com simulador; NÃO homologada com conta real** (pendente de
credenciais do DevCenter e de uma conta vendedora autorizada).

## Configuração do aplicativo (DevCenter)

1. Criar o aplicativo em https://developers.mercadolivre.com.br/devcenter.
2. Redirect URI: **exatamente** `<APP_URL>/api/v1/oauth/mercadolivre/callback` (HTTPS; sem
   parâmetros variáveis). A API recusa iniciar se `ML_REDIRECT_URI` divergir disso.
3. Habilitar PKCE no aplicativo (recomendado). Se o app não tiver PKCE, defina `ML_USE_PKCE=false`.
4. Preencher no `.env`: `ML_CLIENT_ID`, `ML_CLIENT_SECRET`, `ML_REDIRECT_URI` e reiniciar API e worker.
   Sem elas, "Conectar conta" não aparece e a API responde 503 explicando a pendência.

Nenhuma senha do Mercado Livre é solicitada; tokens ficam cifrados (AES-256-GCM, chave
`TOKEN_ENCRYPTION_KEY`, AAD por conta) e nunca são devolvidos pela API ou registrados em log.

## Contratos validados (documentação oficial, consultada em 01/12/2026)

| Tema | Contrato confirmado | Implementação |
|---|---|---|
| Autorização | `https://auth.mercadolivre.com.br/authorization?response_type=code&client_id&redirect_uri&state`; PKCE opcional, **obrigatório se habilitado no app** (`code_challenge`, `S256`) | state aleatório de uso único (HMAC no banco), vinculado a organização, sessão e usuário, validade 10 min; PKCE S256 com verifier cifrado |
| Token | `POST https://api.mercadolibre.com/oauth/token` (form-urlencoded); `authorization_code` e `refresh_token` | `exchangeCode`, `refreshAccessToken` |
| Validade | access_token 6 h; refresh_token **uso único**, rotacionado a cada renovação, 6 meses | renovação 5 min antes de expirar, serializada por conta (advisory lock no Postgres) e persistida na mesma transação |
| Falha de grant | `invalid_grant` (400) para expirado/revogado/já usado | conta → `RECONNECT_REQUIRED`, auditoria, sem retries; reconexão pelo mesmo fluxo OAuth |
| Vendedor | `GET /users/me` | identifica `seller_id`; conferido com `user_id` do token |
| Pedidos | `GET /orders/search?seller=…&order.date_last_updated.from/to`, `sort`, `offset/limit`, `{results, paging}` | polling por data de atualização, `sort=date_asc`, páginas de 50 |
| Envios | `GET /shipments/{id}` com header **`x-format-new: true` obrigatório**; `logistic.{mode,type}`; status/substatus | header sempre enviado; vínculo pedido→envio por `order.shipping.id` |
| Status de pedido | confirmed, payment_required, payment_in_process, partially_paid, paid, partially_refunded, pending_cancel, cancelled, invalid | elegibilidade exige `paid`/`partially_refunded` |
| Etiqueta liberada | `ready_to_ship` + substatus `ready_to_print`/`printed` | estado `ELIGIBLE` (preliminar; etapa 3 refina) |

## Divergências em relação ao `instrucao.md` e decisões

- **Filtros de data consideram só a hora** (a API descarta minutos/segundos). O início da janela é
  arredondado para baixo à hora cheia — sobreposição real ≥ 15 min, nunca menor.
- **`/shipments` não retorna mais `order_id`** (desde 12/10/2025): o vínculo vem do pedido.
- **Limites de paginação/offset e rate limit não estão documentados** nas páginas consultadas.
  Adotado: páginas de 50; janelas com mais de 1.000 resultados são divididas ao meio (não depende
  de offsets altos); 429/5xx com backoff exponencial + jitter e `Retry-After`.
- **Revogação do grant pela API** não foi confirmada: "Desconectar" descarta os tokens localmente
  e para a sincronização; a revogação definitiva é feita pelo vendedor no Mercado Livre
  (Minha conta → Segurança → Aplicativos). Histórico importado é mantido.
- **`/shipment_labels`** (etiquetas) será validado na etapa 3 — a página consultada não estava
  disponível no endereço previsto.
- Full (`logistic.type=fulfillment`), modos ≠ `me2` e envios já despachados ficam com
  `label_applicable=false` (fora das pendências de etiqueta).

## Sincronização

- Incremental a cada `POLL_INTERVAL_SECONDS` (padrão 120 s) por conta ativa; reconciliação
  diária às 03:30 (fuso `TZ`) dos últimos 7 dias + envios e pedidos abertos consultados por ID.
- Importação inicial de `INITIAL_IMPORT_DAYS` (padrão 7) — não dispara notificações.
- Cursor por conta só avança após a janela inteira; falha de página mantém o cursor.
- Lease por conta (`sync_states.locked_until`) impede execução concorrente entre processos e é
  recuperado automaticamente se um job morrer.
- Upsert idempotente por (conta, id externo); itens por chave estável `item|variação`.
- IDs externos como texto (parse JSON preserva números > 2^53); valores monetários Decimal.
- Dados pessoais do comprador são descartados no mapeamento e não são persistidos.

Operação: `pnpm sync:once -- --account <uuid> [--kind RECONCILE]` executa uma sincronização
imediata sem fila (respeita o lease).

## Desenvolvimento com simulador (dados fictícios)

`pnpm fake:ml` sobe em `127.0.0.1:4010` um simulador do contrato acima, com página de autorização
que devolve um código fictício. Configure no `.env` local:

```
ML_CLIENT_ID=fixture-app
ML_CLIENT_SECRET=fixture-secret
ML_REDIRECT_URI=http://localhost:5173/api/v1/oauth/mercadolivre/callback
ML_API_URL=http://127.0.0.1:4010
ML_AUTH_URL=http://127.0.0.1:4010/authorization
```

Fluxo validado no navegador em 01/12/2026: conectar conta → callback → `sync:once` → Vendas.

## Homologação real (pendente)

1. App no DevCenter com redirect HTTPS da instalação.
2. Conectar uma conta vendedora autorizada; conferir `/users/me`, importação de 7 dias e contagens
   contra o painel do Mercado Livre.
3. Confirmar estados de envio (ready_to_print/printed) em pedidos reais, inclusive pack e Full.
4. Forçar expiração do token (ajustar `token_expires_at`) e confirmar renovação.
5. Revogar o app no Mercado Livre e confirmar `RECONNECT_REQUIRED` + reconexão.
