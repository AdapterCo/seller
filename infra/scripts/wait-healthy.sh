#!/usr/bin/env bash
# Espera os serviços informados ficarem "healthy" e confere que "migrate" terminou com código 0.
# Uso: infra/scripts/wait-healthy.sh [timeout_segundos] servico...   (padrão: 180 s)
set -euo pipefail
timeout=180
if [[ ${1:-} =~ ^[0-9]+$ ]]; then
  timeout=$1
  shift
fi
services=("$@")
[[ ${#services[@]} -gt 0 ]] || services=(postgres redis api worker adapter-seller-web)
deadline=$((SECONDS + timeout))

migrate=$(docker compose ps -a -q migrate)
if [[ -n $migrate ]]; then
  while [[ $(docker inspect -f '{{.State.Status}}' "$migrate") != exited ]]; do
    ((SECONDS < deadline)) || { echo "migrate não terminou em ${timeout}s" >&2; exit 1; }
    sleep 2
  done
  code=$(docker inspect -f '{{.State.ExitCode}}' "$migrate")
  [[ $code == 0 ]] || { echo "migrate falhou (código $code)" >&2; docker compose logs migrate >&2; exit 1; }
fi

for svc in "${services[@]}"; do
  while true; do
    id=$(docker compose ps -q "$svc")
    status=$([[ -n $id ]] && docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" || echo ausente)
    [[ $status == healthy ]] && break
    if ((SECONDS >= deadline)); then
      echo "$svc não ficou healthy em ${timeout}s (estado: $status)" >&2
      docker compose logs --tail=50 "$svc" >&2 || true
      exit 1
    fi
    sleep 2
  done
  echo "$svc: healthy"
done
