# WhatsApp e agendamentos

Estado: **fila, destinatários, lotes, agendamentos e conexão por QR Code (Baileys) implementados e
testados com simulador. Envio real ainda não homologado** (em 2026-12-03
o usuário confirmou o QR Code e a reconexão; o envio pelo sistema ainda não foi comprovado).

## Provedor

Interface `WhatsAppProvider` (`packages/integrations/whatsapp`): `sendText`, `sendDocument`,
`healthCheck`, mais `enabled`, `supportsIdempotency` e `maxDocumentBytes`.

| `WHATSAPP_PROVIDER` | Comportamento |
|---|---|
| `disabled` (padrão) | Nada é enviado; mensagens ficam na fila sem consumir tentativas. |
| `mock` | Simulado, **apenas desenvolvimento/testes** (recusado em produção). Nenhuma mensagem sai do servidor. |
| `baileys` | Conexão por QR Code, uma por organização, mantida pelo worker. Não oficial. |
| `adapter_connect` | **Bloqueado**: nenhum endpoint foi inventado. Ativação exige o contrato real. |

### Baileys (QR Code)

- **Não oficial: o WhatsApp pode bloquear o número.** Use um chip separado, nunca o número da loja.
- Ativar: `WHATSAPP_PROVIDER=baileys` no `.env`, recriar `api` e `worker`, abrir a tela WhatsApp como
  administrador e ler o QR Code no celular do chip.
- A API só grava o pedido; o worker conecta (lease no banco: um worker por organização).
- QR e chaves ficam no banco, cifrados com `TOKEN_ENCRYPTION_KEY`. Mensagens recebidas não são guardadas.
- Os logs do Baileys e da libsignal são desligados, porque contêm chaves.
- Envio um a um, com pausa de 3 a 6 s. Só conta como aceito após a confirmação do servidor do WhatsApp;
  sem confirmação vira UNKNOWN e não é reenviado sozinho.
- Queda de rede: tenta de novo sozinho (5 s até 5 min). Aparelho desconectado, número recusado ou conexão
  aberta em outro lugar: para e mostra o motivo na tela.
- Depois de restaurar um backup, desconecte e leia o QR Code de novo: as chaves antigas podem falhar.
- **Enviar teste** (só OWNER, destinatário verificado, WhatsApp conectado): usa a mesma fila e não precisa de
  conta do Mercado Livre. No máximo um por destinatário por minuto.
- `pnpm notifications:once` não envia pelo Baileys (só o worker tem a conexão).

### Necessário para integrar o Adapter Connect

URL base; autenticação (token/cabeçalho); identificação da instância; formato de envio de texto e de
documento (multipart ou URL; limite de tamanho); formato da resposta (ID da mensagem, status);
suporte a chave idempotente; códigos de erro; limites de taxa; webhook de status (opcional).
Integrações não oficiais de WhatsApp têm **risco de bloqueio/desconexão do número**.

Alternativa oficial: Meta WhatsApp Cloud API (conta Business, número verificado, **templates
aprovados** para mensagens iniciadas pela empresa e consentimento dos destinatários). Não implementada.

## Destinatários

- Cadastrados por organização, números normalizados em E.164, únicos por organização.
- Permissões separadas: **relatórios** (padrão ligado) e **etiquetas** (padrão desligado — dados pessoais).
- Recebem mensagens somente após **verificação**: no MVP é uma atestação do OWNER (como o número foi
  confirmado e a autorização obtida), registrada com autor, data e auditoria. Verificação por código
  enviado via WhatsApp depende do provedor real.
- Desativar/reativar; reativação exige nova verificação. Telefones mascarados em logs, auditoria e histórico.
- Documentos enviados pelo WhatsApp **não podem ser apagados remotamente** dos aparelhos; o lojista é
  responsável pela autorização dos destinatários. Nunca há envio a grupos.

## Outbox

- Mensagens persistidas com chave idempotente `batch:<lote>:<destinatário>:<tipo>:<arquivo>` — repetir
  o envio não duplica.
- Worker a cada 15 s: claim com `FOR UPDATE SKIP LOCKED` + lease (sem envio duplo entre workers).
- Classificação de falhas: *transitória* → nova tentativa com backoff (máx. 5); *permanente* → FAILED;
  *ambígua* (timeout após envio) com provedor sem idempotência → **UNKNOWN**, nunca reenviada sozinha.
  Envio interrompido (lease expirado) → UNKNOWN.
- Reconciliação manual (OWNER): "Chegou" (marca enviada), "Reenviar" (mesma chave), cancelar.
- Permissões do destinatário revalidadas no momento do envio; arquivo expirado → FAILED com motivo.
- `SENT` = **aceita pelo provedor**, não entregue/lida. Cada tentativa fica em `delivery_attempts`.
- Falha de WhatsApp nunca regenera o lote (outbox separada da geração).

## Envio de lotes

`POST /batches/:id/send` (OWNER/OPERATOR): resumo do snapshot real + lista de separação para quem recebe
relatórios; etiquetas (todos os volumes) só para quem tem permissão. Lote com venda cancelada após a
geração exige confirmação explícita de revisão (`acknowledgeReview`).

Mensagem (gerada dos dados reais):

```
📦 CENTRAL DE EXPEDIÇÃO — <conta>
<dd/mm/aaaa> — <HH:MM>
Lote <n>: <envios> envios
Pedidos confirmados: <n> | Unidades: <n>
Etiquetas disponíveis: <n> | Aguardando: <n>
Produtos para separação deste lote:
<un>x <SKU> — <produto> (<variação>)
Arquivos: etiquetas_….pdf e separacao_….pdf
```

## Agendamentos

- Por organização ou conta: horários locais (`HH:MM`, fuso da organização), dias da semana,
  destinatários, gerar lote, enviar PDFs, enviar mesmo vazio. **Nascem desativados.**
- Scheduler (worker, a cada minuto): ocorrência única por (agendamento, instante UTC); ocorrência atrasada
  até 60 min executa; mais antiga fica **MISSED** (pode ser disparada manualmente); ocorrências anteriores
  à ativação não contam. Recupera após reinício.
- Execução: cria lote com chave `schedule:<execução>:<conta>` (retry não duplica), processa, enfileira
  documentos; sem lote envia o resumo do dia; resumo vazio só com `sendWhenEmpty`.
- Disparo manual: `POST /schedules/:id/run` (processado em até 1 minuto). Histórico em `/schedules/:id/runs`.
- Agendamento com histórico não é excluído — apenas desativado.

## Operação

- `pnpm notifications:once`: uma rodada do agendador + despacho da outbox, sem fila.
