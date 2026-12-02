#!/usr/bin/env bash
# Backup do Adapter Seller: banco (pg_dump, formato custom) + arquivos privados (volume "storage").
#
# - Executar na raiz do repositório, no host do Docker, com a pilha no ar.
# - A saída é sempre cifrada com gpg; o conteúdo em texto claro nunca é gravado em disco.
# - NÃO inclui o .env (TOKEN_ENCRYPTION_KEY, SESSION_SECRET, senhas): guarde-o separadamente num
#   cofre. Sem a TOKEN_ENCRYPTION_KEY original as contas do Mercado Livre precisarão ser reconectadas.
# - Redis não entra no backup: filas são reconstruídas pelo worker (agendamentos e recuperação de
#   lotes); a fila do WhatsApp é a outbox no Postgres.
#
# Uso (escolha uma forma de cifra):
#   BACKUP_GPG_RECIPIENT=<id da chave pública> infra/scripts/backup.sh /srv/backups/adapter-seller
#   BACKUP_PASSPHRASE_FILE=/root/.adapter-seller-backup-pass infra/scripts/backup.sh /srv/backups/adapter-seller
#
# Resultado: <destino>/adapter-seller-AAAAMMDD-HHMMSSZ/{db.dump.gpg, storage.tgz.gpg, manifest.txt, SHA256SUMS}
# Arquivos extras do compose (ex.: CI) via variável padrão COMPOSE_FILE.
set -euo pipefail
umask 077

dest_root=${1:-}
if [[ -z $dest_root ]]; then
  echo "uso: $0 <diretório de destino>" >&2
  exit 2
fi

STORAGE_DIR=/var/lib/adapter-seller/storage

if [[ -n ${BACKUP_GPG_RECIPIENT:-} ]]; then
  encrypt() { gpg --batch --yes --trust-model always --encrypt --recipient "$BACKUP_GPG_RECIPIENT" -o "$1"; }
elif [[ -n ${BACKUP_PASSPHRASE_FILE:-} ]]; then
  if [[ ! -r $BACKUP_PASSPHRASE_FILE ]]; then
    echo "BACKUP_PASSPHRASE_FILE não pode ser lido" >&2
    exit 2
  fi
  encrypt() { gpg --batch --yes --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --symmetric --cipher-algo AES256 -o "$1"; }
else
  echo "defina BACKUP_GPG_RECIPIENT ou BACKUP_PASSPHRASE_FILE (backup sem cifra não é permitido)" >&2
  exit 2
fi

if [[ -z $(docker compose ps --status running -q postgres) ]]; then
  echo "o serviço postgres não está em execução" >&2
  exit 1
fi

name="adapter-seller-$(date -u +%Y%m%d-%H%M%SZ)"
mkdir -p "$dest_root"
work="$dest_root/.$name.partial"
mkdir "$work"
# Backup incompleto nunca fica com cara de completo.
trap 'rm -rf "$work"' EXIT

echo "→ banco de dados"
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' | encrypt "$work/db.dump.gpg"

echo "→ arquivos privados"
docker compose run --rm --no-deps -T --entrypoint tar api -C "$STORAGE_DIR" -czf - . | encrypt "$work/storage.tgz.gpg"

migration=$(docker compose exec -T postgres sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select migration_name from _prisma_migrations where finished_at is not null order by migration_name desc limit 1"')
{
  echo "created_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "git_commit=$(git rev-parse HEAD 2>/dev/null || echo desconhecido)"
  echo "app_version=${APP_VERSION:-local}"
  echo "last_migration=$migration"
  echo "db_dump_bytes=$(stat -c %s "$work/db.dump.gpg")"
  echo "storage_bytes=$(stat -c %s "$work/storage.tgz.gpg")"
} >"$work/manifest.txt"
(cd "$work" && sha256sum db.dump.gpg storage.tgz.gpg manifest.txt >SHA256SUMS)

mv "$work" "$dest_root/$name"
trap - EXIT
echo "backup concluído: $dest_root/$name"
