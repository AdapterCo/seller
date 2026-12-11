# Operação (produção)

Alvo: Debian 13, Docker Compose, proxy nginx em contêiner. **Nada aqui foi executado na VPS** — exige
autorização explícita. Comandos a partir da raiz do repositório na VPS.

## Configuração do `.env` para esta instalação

Conferido em 02/12/2026: as portas 80/443 são do contêiner `vitdoor-gateway-1` (projeto VitDoor), ligado
à rede `proxy_network`. Os certificados vêm de `/opt/vitdoor/secrets/cloudflare-origin` (`/etc/nginx/certs`).

```dotenv
COMPOSE_FILE=compose.yaml:compose.gateway.yaml
GATEWAY_NETWORK=proxy_network
TRUST_PROXY=2
APP_URL=https://seller.adapterco.com.br
ML_REDIRECT_URI=https://seller.adapterco.com.br/api/v1/oauth/mercadolivre/callback
```

Só `adapter-seller-web` entra na rede compartilhada. Não renomeie para `web`/`api`: nomes repetidos nessa
rede desviam tráfego entre projetos.

## Ligação ao gateway (exige autorização: altera o projeto VitDoor)

1. Cloudflare: registro `seller` apontando para a VPS, SSL **Full (strict)**, certificado de origem que
   cubra `seller.adapterco.com.br`.
2. Colocar o certificado como `seller.pem`/`seller.key` na pasta de certificados do gateway.
3. Copiar [infra/nginx/seller-gateway.conf](../infra/nginx/seller-gateway.conf) para
   `/opt/vitdoor/gateway/adapter-seller.conf` e acrescentar o `COPY` no `Dockerfile` do gateway, como em
   `pixelvec.conf`.
4. Reconstruir o gateway, rodar `nginx -t` na imagem nova e só então recriar o contêiner (poucos segundos
   fora do ar para todos os sites).

Conferido em 02/12/2026: `origin.pem` só cobre `vitdoor.com.br` (por isso o certificado próprio); o gateway
reconhece o IP real e recusa acessos fora da Cloudflare (`$cloudflare_origin`), regra replicada no nosso site.

## Instalação

```bash
git clone <repo> adapter-seller && cd adapter-seller
cp .env.example .env && chmod 600 .env     # preencha segredos (comandos de geração no arquivo)
docker compose build
docker compose up -d
docker compose ps                          # migrate: exited (0); demais: healthy
docker compose run --rm api node dist/cli/bootstrap-owner.js --email voce@empresa.com.br --name "Nome" --org "Loja"
```

`TOKEN_ENCRYPTION_KEY` deve ser guardada também **fora** da VPS (cofre de senhas): sem ela os tokens
do Mercado Livre não podem ser decifrados e as contas precisarão ser reconectadas.

## Atualização

```bash
git fetch && git checkout <tag-ou-commit>
APP_VERSION=<tag> docker compose build
APP_VERSION=<tag> docker compose up -d     # migrate aplica migrations novas antes de api/worker
docker compose logs -f --tail=100 api worker
```

`.env` e `compose.override.yaml` não são versionados — `git pull` não os sobrescreve.

## Rollback

1. Voltar o código: `git checkout <tag-anterior>` e `APP_VERSION=<tag-anterior> docker compose up -d`.
2. Migrations são somente aditivas por política; se uma versão nova tiver alterado o schema de forma
   incompatível, restaure o backup feito antes do deploy (abaixo). Nunca rode migrations destrutivas
   sem backup verificado e autorização.

## Senha esquecida

Cria um link válido por 60 minutos e uma única vez. A senha atual vale até o link ser usado; depois, todas
as sessões da pessoa são encerradas. A criação e o uso ficam na auditoria.

```bash
docker compose run --rm api node dist/cli/password-reset-link.js --email voce@empresa.com.br
```

Quem lembra a senha usa **Minha conta** no menu do usuário.

## Cadastro de empresas e páginas legais

`/termos` e `/privacidade` são públicas. A empresa responsável aparece nelas a partir do `.env`:

```bash
LEGAL_COMPANY_NAME=Razão social
LEGAL_COMPANY_DOCUMENT=CNPJ
LEGAL_CONTACT_EMAIL=contato para privacidade
```

Para abrir o cadastro de novas empresas em `/cadastro`, acrescente `SIGNUP_ENABLED=true`. A API não sobe com o
cadastro aberto sem os três dados acima. Cada cadastro cria uma organização separada, com a pessoa como
administradora, e grava a versão dos termos aceita (`users.terms_version`). Limite: 5 cadastros por hora
por IP (`SIGNUP_RATE_LIMIT_PER_HOUR`). Depois de mudar o `.env`: `docker compose up -d`.

Ao alterar o texto dos termos ou da política, mude `TERMS_VERSION` em `packages/shared/src/legal.ts`.

## Backup

`infra/scripts/backup.sh` gera banco + arquivos privados cifrados (gpg), manifesto e checksums.

**Diário, automático** (timer do systemd, 03:00; mantém 14 cópias; exige root):

```bash
sudo bash infra/scripts/install-backup.sh
systemctl list-timers adapter-seller-backup.timer        # próxima execução
journalctl -u adapter-seller-backup.service -n 20        # resultado da última
```

Opções: `BACKUP_DIR`, `BACKUP_KEEP`, `BACKUP_PASSPHRASE_FILE`. A senha é gerada em
`/root/.adapter-seller-backup-pass` na primeira vez: guarde uma cópia **fora da VPS**, junto com cópias
dos backups. O timer não avisa quando falha nem copia para fora da máquina.

**Manual:**

```bash
BACKUP_PASSPHRASE_FILE=/root/.adapter-seller-backup-pass infra/scripts/backup.sh /srv/backups/adapter-seller
# ou BACKUP_GPG_RECIPIENT=<chave pública>
```

O `.env` **não** entra no backup: guarde `TOKEN_ENCRYPTION_KEY`, `SESSION_SECRET` e a senha do backup
num cofre separado. Redis também não entra (filas são reconstruídas; a outbox está no Postgres).

## Restauração

Substitui banco, arquivos e filas. Em produção exige autorização e um backup prévio do estado atual.
Antes de alterar dados, o script confere checksums, decifra e lê os dois arquivos.

```bash
BACKUP_PASSPHRASE_FILE=/root/.adapter-seller-backup-pass infra/scripts/restore.sh /srv/backups/adapter-seller/adapter-seller-AAAAMMDD-HHMMSSZ
```

Testado no CI (job `stack`) com perda total dos volumes e o mesmo `.env`; **não** testado na VPS nem com
volume de produção. Mensagens enviadas após o backup voltam a constar como pendentes: antes de restaurar
com WhatsApp real ativo, revise as entregas para não reenviar.

## Cuidados

- **Nunca** `docker compose down -v` (apaga banco, filas e arquivos).
- Redis usa AOF e `noeviction` (exigido pelo BullMQ); monitore memória.
- Logs: driver json-file com rotação (10 MB × 5 por serviço).
- Intervalo de sincronização, guarda de arquivos e primeira importação: cada organização muda em
  Configurações; as variáveis do `.env` são só o padrão inicial.
- Retenção automática (worker): arquivos 7 dias, logs operacionais 30 dias, auditoria 365 dias —
  ajuste com `FILE_RETENTION_DAYS`, `OPERATIONAL_LOG_RETENTION_DAYS`, `AUDIT_RETENTION_DAYS`
  ([relatorios.md](relatorios.md)).
- Health: `GET /api/v1/health/ready` retorna 503 se banco ou Redis estiverem indisponíveis.
