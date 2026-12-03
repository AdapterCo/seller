#!/usr/bin/env bash
# Instala o backup diário (03:00, hora do servidor) como timer do systemd e faz o primeiro agora.
# Pode ser executado de novo para mudar as opções; a senha existente nunca é trocada.
#
# Uso (como root):  bash infra/scripts/install-backup.sh
# Opções:  BACKUP_DIR (padrão /srv/backups/adapter-seller), BACKUP_KEEP (14),
#          BACKUP_PASSPHRASE_FILE (/root/.adapter-seller-backup-pass)
set -euo pipefail
umask 077

if [[ $EUID -ne 0 ]]; then
  echo "execute como root" >&2
  exit 2
fi
for cmd in docker gpg openssl systemctl; do
  command -v "$cmd" >/dev/null || { echo "instale antes: $cmd" >&2; exit 2; }
done

repo=$(cd "$(dirname "$0")/../.." && pwd)
dest=${BACKUP_DIR:-/srv/backups/adapter-seller}
keep=${BACKUP_KEEP:-14}
pass=${BACKUP_PASSPHRASE_FILE:-/root/.adapter-seller-backup-pass}
unit=/etc/systemd/system/adapter-seller-backup

if ! [[ $keep =~ ^[1-9][0-9]*$ ]]; then
  echo "BACKUP_KEEP deve ser um número inteiro a partir de 1" >&2
  exit 2
fi
for v in "$repo" "$dest" "$pass"; do
  if ! [[ $v =~ ^/[A-Za-z0-9._/-]+$ ]]; then
    echo "caminho não aceito (use só letras, números e . _ - /): $v" >&2
    exit 2
  fi
done

mkdir -p "$dest"
new_pass=
if [[ ! -s $pass ]]; then
  openssl rand -hex 32 >"$pass"
  new_pass=1
fi
chmod 600 "$pass"

cat >"$unit.service" <<UNIT
[Unit]
Description=Backup do Adapter Seller
Requires=docker.service
After=docker.service

[Service]
Type=oneshot
WorkingDirectory=$repo
Environment=HOME=/root
Environment=BACKUP_PASSPHRASE_FILE=$pass
Environment=BACKUP_KEEP=$keep
${COMPOSE_FILE:+Environment=COMPOSE_FILE=$COMPOSE_FILE}
ExecStart=/usr/bin/env bash $repo/infra/scripts/backup-daily.sh $dest
UNIT
cat >"$unit.timer" <<UNIT
[Unit]
Description=Backup diário do Adapter Seller

[Timer]
OnCalendar=*-*-* 03:00:00
Persistent=true

[Install]
WantedBy=timers.target
UNIT
chmod 644 "$unit.service" "$unit.timer"
systemctl daemon-reload

echo "→ primeiro backup (pode demorar)"
if ! systemctl start adapter-seller-backup.service; then
  journalctl -u adapter-seller-backup.service -n 20 --no-pager >&2
  exit 1
fi
systemctl enable --now adapter-seller-backup.timer

echo "backup diário instalado em $dest (mantém $keep cópias)"
if [[ -n $new_pass ]]; then
  echo "IMPORTANTE: a senha dos backups está em $pass. Guarde uma cópia fora desta máquina; sem ela as cópias não abrem."
fi
echo "IMPORTANTE: copie os backups para fora desta máquina."
