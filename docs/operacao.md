# Operação (produção)

Alvo: Debian 13, Docker Compose, Traefik já existente. **Nada aqui foi executado na VPS** — exige
autorização explícita. Comandos a partir da raiz do repositório na VPS.

## Antes do primeiro deploy (confirmar na VPS)

```bash
docker network ls                                   # nome real da rede do Traefik → TRAEFIK_NETWORK
docker inspect <container-traefik> | grep -i entrypoints   # → TRAEFIK_ENTRYPOINT (ex.: websecure)
# certresolver configurado no Traefik                → TRAEFIK_CERTRESOLVER
```

Domínio sugerido (não confirmado): `seller.adapterco.com.br` → `TRAEFIK_HOST` e `APP_URL=https://…`.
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

Postgres (diário, cifrado; manter fora da VPS):

```bash
docker compose exec -T postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc \
  | gpg --symmetric --cipher-algo AES256 -o "backup-$(date +%F).dump.gpg"
```

Arquivos privados (etapa 3 em diante) — volume `storage`:

```bash
docker run --rm -v adapter-seller_storage:/data:ro alpine tar -C /data -czf - . \
  | gpg --symmetric --cipher-algo AES256 -o "storage-$(date +%F).tgz.gpg"
```

A chave de criptografia de tokens **não** vai junto do backup do banco.

## Restauração (testar periodicamente em ambiente separado)

```bash
docker compose stop api worker
gpg -d backup-AAAA-MM-DD.dump.gpg | docker compose exec -T postgres \
  pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner
docker compose up -d
```

O procedimento de restauração ainda **não foi testado** (pendência da etapa 6).

## Cuidados

- **Nunca** `docker compose down -v` (apaga banco, filas e arquivos).
- Redis usa AOF e `noeviction` (exigido pelo BullMQ); monitore memória.
- Logs: driver json-file com rotação (10 MB × 5 por serviço).
- Retenção automática (worker): arquivos 7 dias, logs operacionais 30 dias, auditoria 365 dias —
  ajuste com `FILE_RETENTION_DAYS`, `OPERATIONAL_LOG_RETENTION_DAYS`, `AUDIT_RETENTION_DAYS`
  ([relatorios.md](relatorios.md)).
- Health: `GET /api/v1/health/ready` retorna 503 se banco ou Redis estiverem indisponíveis.
