#!/usr/bin/env bash
# Backup do dia + limpeza: mantém as BACKUP_KEEP cópias mais novas (padrão 14).
# Chamado pelo timer criado por install-backup.sh. Só apaga depois de um backup bem-sucedido e só
# pastas com o nome exato gerado por backup.sh.
set -euo pipefail
cd "$(dirname "$0")/../.."

dest=${1:?uso: $0 <diretório de destino>}
keep=${BACKUP_KEEP:-14}
if ! [[ $keep =~ ^[1-9][0-9]*$ ]]; then
  echo "BACKUP_KEEP deve ser um número inteiro a partir de 1" >&2
  exit 2
fi

infra/scripts/backup.sh "$dest"

# O nome traz a data em UTC: a ordem alfabética é a ordem de criação.
mapfile -t copies < <(find "$dest" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | grep -E '^adapter-seller-[0-9]{8}-[0-9]{6}Z$' | sort -r)
for name in "${copies[@]:keep}"; do
  rm -rf -- "${dest:?}/$name"
  echo "cópia antiga apagada: $name"
done
