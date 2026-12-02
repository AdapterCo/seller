#!/usr/bin/env bash
# Restauração do Adapter Seller a partir de um backup gerado por infra/scripts/backup.sh.
#
# SUBSTITUI TODO o banco e TODOS os arquivos privados pelo conteúdo do backup e limpa as filas do
# Redis (os jobs pendentes se referem ao estado anterior; o worker recria agendamentos e recupera
# lotes ao iniciar). Em produção, só execute com autorização e depois de um backup do estado atual.
#
# Pré-requisitos: executar na raiz do repositório, com o MESMO .env do ambiente de origem
# (TOKEN_ENCRYPTION_KEY, SESSION_SECRET) e a mesma forma de cifra usada no backup:
#   BACKUP_PASSPHRASE_FILE=/root/.adapter-seller-backup-pass  (cifra simétrica), ou
#   chave privada do destinatário importada no gpg do usuário  (BACKUP_GPG_RECIPIENT).
#
# Uso: infra/scripts/restore.sh [--yes] <diretório do backup>
# Antes de alterar qualquer coisa, valida checksums, decifra os dois arquivos e confere o dump e o tar.
set -euo pipefail
umask 077

yes=false
if [[ ${1:-} == --yes ]]; then
  yes=true
  shift
fi
dir=${1:-}
if [[ -z $dir || ! -f $dir/SHA256SUMS ]]; then
  echo "uso: $0 [--yes] <diretório do backup (com SHA256SUMS)>" >&2
  exit 2
fi

STORAGE_DIR=/var/lib/adapter-seller/storage

decrypt() {
  if [[ -n ${BACKUP_PASSPHRASE_FILE:-} ]]; then
    gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$1"
  else
    gpg --batch --quiet --decrypt "$1"
  fi
}

echo "→ verificando integridade"
(cd "$dir" && sha256sum --check --strict --quiet SHA256SUMS) || {
  echo "checksum inválido: backup corrompido ou alterado — nada foi modificado" >&2
  exit 1
}
docker compose up -d --wait postgres redis >/dev/null
decrypt "$dir/db.dump.gpg" | docker compose exec -T postgres pg_restore --list >/dev/null || {
  echo "dump do banco ilegível (cifra ou formato) — nada foi modificado" >&2
  exit 1
}
decrypt "$dir/storage.tgz.gpg" | tar -tzf - >/dev/null || {
  echo "arquivo de storage ilegível (cifra ou formato) — nada foi modificado" >&2
  exit 1
}

echo "Backup válido:"
sed 's/^/  /' "$dir/manifest.txt"
if [[ $yes != true ]]; then
  read -r -p "Isto substitui o banco, os arquivos e as filas atuais. Digite RESTAURAR para continuar: " answer
  [[ $answer == RESTAURAR ]] || { echo "cancelado"; exit 1; }
fi

echo "→ parando aplicação"
docker compose stop adapter-seller-web api worker

echo "→ banco de dados"
docker compose exec -T postgres sh -c \
  'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "DROP DATABASE IF EXISTS \"$POSTGRES_DB\" WITH (FORCE)" -c "CREATE DATABASE \"$POSTGRES_DB\" OWNER \"$POSTGRES_USER\""' >/dev/null
decrypt "$dir/db.dump.gpg" | docker compose exec -T postgres sh -c \
  'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --exit-on-error --single-transaction'

echo "→ arquivos privados"
decrypt "$dir/storage.tgz.gpg" | docker compose run --rm --no-deps -T --entrypoint sh api -c \
  "find '$STORAGE_DIR' -mindepth 1 -delete && tar -C '$STORAGE_DIR' -xzf -"

echo "→ filas (Redis)"
docker compose exec -T redis redis-cli FLUSHALL >/dev/null

echo "→ subindo aplicação (migrate aplica migrations mais novas que o backup, se houver)"
docker compose up -d adapter-seller-web api worker
"$(dirname "$0")/wait-healthy.sh" 240 api worker adapter-seller-web
echo "restauração concluída a partir de $dir"
