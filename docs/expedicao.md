# Expedição: lotes de etiquetas e lista de separação

Estado: **implementado e testado com simulador; NÃO homologado** com conta real nem impressora.

## Contrato de etiquetas (documentação oficial, consultada em 01/12/2026)

Fonte: developers.mercadolivre.com.br/pt_br/mercado-envios-2 (Imprimir etiquetas de envio).

- `GET /shipment_labels?shipment_ids=ID1,ID2&response_type=pdf` (ou `zpl2`).
- **No máximo 50 IDs** por chamada (acima: 400 `shipment_ids`).
- Imprimível: `mode=me2`, `logistic_type` ∈ {drop_off, xd_drop_off, cross_docking, self_service};
  `ready_to_ship` + `ready_to_print` (reimpressão também em `printed`).
- Erros: `not_printable_status`, `invalid_shipment_ff_public` (Full), `invalid_shipment_mode`,
  `invalid_shipment_caller`, 404 envio inexistente.
- Tamanho padrão 10 × 15 cm. **No Brasil a nota fiscal tem as mesmas dimensões** e pode vir no PDF.
- **Associação página ↔ envio não é documentada.**

## Decisões

- **Download individual por padrão** (`LABEL_FETCH_MODE=individual`): uma chamada por envio garante
  rastreabilidade (nota fiscal extra não desalinha páginas) e isola falhas (um ID inválido derruba a
  chamada inteira). Modo `chunk` (blocos de até `LABEL_BATCH_MAX_IDS`, máx. 50) disponível: só aceita o
  bloco se o PDF tiver exatamente 1 página por envio; caso contrário refaz individualmente. Ativar
  `chunk` somente após homologação com PDFs reais.
- Etiqueta de cada envio é armazenada (chave aleatória, SHA-256, páginas); o PDF do lote é a união
  delas via pdf-lib (`copyPages`): sem rasterizar, recortar ou redimensionar — dimensões e orientação
  originais preservadas (verificado em teste).
- Lote acima de `LABEL_PDF_VOLUME_MAX_MB` (padrão 15 MB) é dividido em volumes `_volNdeM`; nunca divide
  uma etiqueta.
- Nome: `etiquetas_<conta>_<AAAA-MM-DD>_lote<N>.pdf`; separação `separacao_…pdf/csv`.

## Fluxo

1. **Reserva** (`POST /batches`, `Idempotency-Key` obrigatório): envios `ELIGIBLE`, aplicáveis, da conta,
   sem reserva ativa; ordem determinística (data de criação, ID). Lock por organização + índice único
   parcial `reservation_active` → concorrência não coloca o mesmo envio em dois lotes. Seleção
   explícita rejeita (409) envios não elegíveis, de outra conta/organização ou já reservados.
2. **Processamento** (worker, lease de 10 min): revalida cada envio em `/shipments` antes de gerar;
   cancelado → item `INVALIDATED` e reserva liberada; não imprimível → `FAILED` com motivo.
3. **Persistência**: etiquetas individuais → PDF unido → lista de separação (PDF + CSV) do mesmo snapshot.
   O lote só vira `READY`/`PARTIAL` após todos os arquivos gravados; falhas preservam os sucessos.
4. **Retry** (`POST /batches/:id/retry`): reprocessa somente itens `FAILED`; arquivos anteriores são
   substituídos; nenhum envio já gerado é baixado de novo.
5. **Reimpressão** (`POST /batches/:id/reprint`, motivo obrigatório, auditada): novo lote `REPRINT`, sem
   reserva, reutilizando etiquetas armazenadas válidas (sem nova chamada à API); expiradas são
   revalidadas e baixadas novamente. Nunca entra no fluxo normal.
6. **Impressão**: `POST /batches/:id/confirm-print` marca `CONFIRMED` (PDF gerado ≠ impresso ≠ despachado).
7. **Cancelamento posterior** (detectado na sincronização): item invalidado, reserva liberada, lote
   sinalizado "revisar antes de imprimir/enviar" e evento de auditoria.
8. **Recuperação**: a cada 2 min o worker reenfileira lotes pendentes sem job e lotes com lease expirado.

Estados do lote: PENDING → PROCESSING → READY | PARTIAL | FAILED (INVALIDATED reservado para revisão).
Estados do envio: WAITING, ELIGIBLE, RESERVED, GENERATED, FAILED, INVALIDATED; impressão separada.

## Lista de separação

- Agrupa por **SKU + variação**; sem SKU, por **item_id + variation_id** — nunca só pelo título.
- Colunas: unidades, SKU, produto, variação, referências de pedidos e envios; totais de unidades,
  produtos, pedidos e envios. Ordenação por SKU e depois nome.
- Sem endereço, telefone ou nome de comprador. CSV com BOM, separador `;` e neutralização de fórmulas.

## Arquivos e retenção

- Storage privado (`STORAGE_PATH`, fora da raiz web), chaves aleatórias validadas contra path traversal,
  escrita atômica. Interface `Storage` pronta para S3.
- Download só autenticado (`GET /files/:id/download`): autorização por organização; etiquetas exigem
  `labels:read` (VIEWER não baixa); `Content-Disposition`, `Cache-Control: no-store`; auditoria.
- Retenção `FILE_RETENTION_DAYS` (padrão 7): job horário apaga os arquivos e mantém metadados;
  download de expirado → 410.

## Operação

- `pnpm batches:once [-- --batch <uuid>]`: processa lotes pendentes sem fila (respeita o lease).

## Homologação real (pendente)

1. Gerar lote com envios reais `ready_to_print`; conferir PDF contra a etiqueta do painel do Mercado Livre.
2. Imprimir em impressora térmica 10×15 e A4; ler o código de barras com leitor.
3. Verificar se o PDF contém nota fiscal e quantas páginas por envio; só então avaliar `LABEL_FETCH_MODE=chunk`.
4. Cancelar uma venda após gerar o lote e confirmar a invalidação/alerta.
