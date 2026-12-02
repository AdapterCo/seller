# Operação (produção)

Alvo: Debian 13, Docker Compose, Traefik já existente. **Nada aqui foi executado na VPS** — exige
autorização explícita. Comandos a partir da raiz do repositório na VPS.

## Antes do primeiro deploy (confirmar na VPS)

```bash
docker network ls                                   # nome real da rede do Traefik → TRAEFIK_NETWORK
docker inspect <container-traefik> | grep -i entrypoints   # → TRAEFIK_ENTRYPOINT (ex.: websecure)
# certresolver configurado no Traefik                → TRAEFIK_CERTRESOLVER
```

Domínio confirmado em 02/12/2026:

```dotenv
APP_URL=https://seller.adapterco.com.br
TRAEFIK_HOST=seller.adapterco.com.br
ML_REDIRECT_URI=https://seller.adapterco.com.br/api/v1/oauth/mercadolivre/callback
```

O DNS responde com IPs da Cloudflare (proxy ativo). Confirmar antes do deploy:

- O registro aponta para a VPS e o SSL da Cloudflare está em **Full (strict)**.
- IP real do cliente: se o Traefik confiar nos IPs da Cloudflare (`forwardedHeaders.trustedIPs`), usar
  `TRUST_PROXY=3`; senão manter `2` (a auditoria e o limite de tentativas verão o IP da Cloudflare).
- O Traefik é compartilhado: mudar essa configuração exige autorização.
Não use labels do EasyPanel; o `compose.yaml` define labels Traefik próprias.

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

## Backup

`infra/scripts/backup.sh` gera banco + arquivos privados cifrados (gpg), manifesto e checksums. Agende
diariamente e copie para **fora da VPS**; a retenção das cópias fica a cargo do operador.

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
- Retenção automática (worker): arquivos 7 dias, logs operacionais 30 dias, auditoria 365 dias —
  ajuste com `FILE_RETENTION_DAYS`, `OPERATIONAL_LOG_RETENTION_DAYS`, `AUDIT_RETENTION_DAYS`
  ([relatorios.md](relatorios.md)).
- Health: `GET /api/v1/health/ready` retorna 503 se banco ou Redis estiverem indisponíveis.
