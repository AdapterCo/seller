# Homologação — relatório e checklist

Dois níveis separados, que não se substituem:

- **Validação automatizada**: simulador do Mercado Livre e WhatsApp mock, dados fictícios.
- **Homologação real**: conta, impressora e número autorizados. **Nenhum item foi executado.**

## 1. Relatório da validação automatizada

Executada a cada push/PR em `.github/workflows/ci.yml` (o resultado vale para o commit do CI).

| Área | Como é verificada | Onde |
|---|---|---|
| OAuth: state, PKCE, renovação concorrente, revogação, reconexão | testes com simulador | `check` |
| Polling, 429, timeout, retomada, duplicados, cancelamento | testes com simulador | `check` |
| Elegibilidade, reserva concorrente, 50/50/20, PARTIAL/retry, separação | testes | `check` |
| Agendamento, outbox e destinatários isolados | testes com provedor mock | `check` |
| Isolamento entre organizações, CSRF, Origin, cabeçalhos | varredura de todas as rotas do OpenAPI | `check` |
| Imagens de produção, migrations, healthchecks, compose de desenvolvimento | `docker compose build/up` | `stack` |
| API → Redis/BullMQ → worker (importação e lote) | `infra/ci/smoke.mjs seed` pelo nginx | `stack` |
| Segredos ausentes dos logs dos contêineres | busca pelos valores reais gerados no job | `stack` |
| Backup cifrado; backup adulterado ou senha errada recusados | `backup.sh` / `restore.sh` | `stack` |
| Perda total dos volumes → restauração | dados, arquivos (sha256) e tokens conferidos por `smoke.mjs verify` | `stack` |

Não coberto: Cloudflare e TLS reais, volume de produção, comportamento da API real, impressora, WhatsApp
real (nos contêineres `WHATSAPP_PROVIDER=disabled`) e E2E automatizado de navegador.

## 2. Pré-requisitos (responsável: cliente)

- [ ] App no DevCenter: `ML_CLIENT_ID`, `ML_CLIENT_SECRET` e redirect
      `https://seller.adapterco.com.br/api/v1/oauth/mercadolivre/callback`
- [ ] Conta vendedora autorizada para o teste
- [x] Domínio: `seller.adapterco.com.br`
- [ ] Destino do DNS e SSL na Cloudflare; inclusão do site no gateway VitDoor ([operacao.md](operacao.md))
- [ ] Autorização explícita para o deploy na VPS
- [ ] Chip separado para o Baileys ([whatsapp-agendamentos.md](whatsapp-agendamentos.md)) e destinatário autorizado
- [ ] Impressora térmica 10 × 15 cm e leitor de código

Segredos vão direto para o `.env` da VPS; nunca para Git, chat ou este documento.

## 3. Checklist real

Preencher data, responsável e resultado. Não anexar etiquetas, dados de compradores nem tokens.

### Instalação
| # | Verificação | Esperado | Data / responsável | Resultado |
|---|---|---|---|---|
| I1 | `docker compose ps` na VPS | migrate `exited (0)`; demais `healthy` | | pendente |
| I2 | Portas do host | nenhuma publicada pelo projeto | | pendente |
| I3 | HTTPS no domínio e cabeçalhos | certificado válido, HSTS e CSP | | pendente |
| I4 | IP na auditoria após login | IP real do cliente (`TRUST_PROXY` correto) | | pendente |
| I5 | Backup na VPS e restauração em ambiente **separado** | dados e arquivos conferem | | pendente |
| I6 | Outros serviços da VPS | sem alteração | | pendente |

### Mercado Livre
| # | Verificação | Esperado | Data / responsável | Resultado |
|---|---|---|---|---|
| M1 | Conectar conta | conta ativa, seller correto | | pendente |
| M2 | Importação inicial comparada ao painel | mesmas vendas e totais | | pendente |
| M3 | Pack, Full, cancelado, aguardando liberação | estados corretos | | pendente |
| M4 | Expirar o token | renovação automática | | pendente |
| M5 | Revogar o app no Mercado Livre | `RECONNECT_REQUIRED`; reconexão funciona | | pendente |

### Etiquetas e impressora
| # | Verificação | Esperado | Data / responsável | Resultado |
|---|---|---|---|---|
| E1 | Lote pequeno com envios reais | uma etiqueta por envio; manifesto completo | | pendente |
| E2 | Conteúdo do PDF | etiqueta oficial, 10 × 15 cm, sem corte (nota fiscal, se houver) | | pendente |
| E3 | Impressão e leitura do código | código lido | | pendente |
| E4 | Lista de separação × pacotes | quantidades iguais | | pendente |
| E5 | Cancelamento após gerar lote | item invalidado e alerta | | pendente |
| E6 | Reimpressão | motivo auditado, sem duplicar envio | | pendente |

### WhatsApp (Baileys, chip separado)
| # | Verificação | Esperado | Data / responsável | Resultado |
|---|---|---|---|---|
| W0 | Ler o QR Code, reiniciar o worker e desconectar | reconecta sozinho; ao desconectar, some do celular | 2026-12-03 / usuário | parcial: QR Code e reconexão ok; falta desconectar |
| W0b | Botão **Enviar teste** na tela WhatsApp | mensagem recebida uma vez; histórico "Aceita pelo WhatsApp" | 2026-12-03 / usuário | parcial: mensagem chegou ao celular; falta conferir o histórico |
| W1 | Envio a destinatário autorizado | resumo, separação e etiquetas recebidos uma vez | | pendente |
| W2 | Destinatário não verificado ou grupo | recusado | | pendente |
| W3 | Provedor fora do ar | nova tentativa sem duplicar nem regenerar lote | | pendente |

## 4. Aceite

Só declarar cada integração homologada com todos os itens da sua seção aprovados em teste real autorizado.
