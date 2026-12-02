#!/usr/bin/env bash
# SOMENTE CI: testa infra/nginx/seller-gateway.conf num nginx em contêiner, numa rede compartilhada
# com um "vizinho" que usa os nomes genéricos api/web (como acontece na VPS).
set -euo pipefail
h=seller.adapterco.com.br
certs=$RUNNER_TEMP/certs
mkdir -p "$certs"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$h" -keyout "$certs/seller.key" -out "$certs/seller.pem" 2>/dev/null

# Mesmas regras do gateway real; aqui a "Cloudflare" é a faixa privada do runner.
cat >"$RUNNER_TEMP/00-cloudflare.conf" <<CONF
real_ip_header CF-Connecting-IP;
set_real_ip_from 172.16.0.0/12;
geo \$realip_remote_addr \$cloudflare_origin { default 0; 172.16.0.0/12 1; }
CONF

echo "→ o gateway inicia mesmo com o Adapter Seller parado"
docker compose stop adapter-seller-web
docker run -d --name gateway --network proxy_network -p 127.0.0.1:80:80 -p 127.0.0.1:443:443 \
  -v "$PWD/infra/nginx/seller-gateway.conf:/etc/nginx/conf.d/seller.conf:ro" \
  -v "$RUNNER_TEMP/00-cloudflare.conf:/etc/nginx/conf.d/00-cloudflare.conf:ro" \
  -v "$certs:/etc/nginx/certs:ro" nginx:1.26-alpine
sleep 3
docker exec gateway nginx -t
curl -fsS http://127.0.0.1/ >/dev/null
docker compose up -d adapter-seller-web
infra/scripts/wait-healthy.sh 120 api adapter-seller-web
sleep 12

r=(--resolve "$h:443:127.0.0.1" --resolve "$h:80:127.0.0.1")
echo "→ redirecionamento, site e API"
test "$(curl -s -o /dev/null -w '%{http_code}' "${r[@]}" "http://$h/")" = 301
curl -fsSk "${r[@]}" "https://$h/" | grep '<div id="root"' >/dev/null
for _ in 1 2 3 4 5 6 7 8 9 10; do curl -fsSk "${r[@]}" "https://$h/api/v1/health/ready" >/dev/null; done

echo "→ a api recriada continua acessível"
docker compose up -d --force-recreate api
infra/scripts/wait-healthy.sh 120 api
sleep 12
curl -fsSk "${r[@]}" "https://$h/api/v1/health/ready"
echo

echo "→ IP forjado pelo visitante é ignorado"
code=$(curl -sk -o /dev/null -w '%{http_code}' "${r[@]}" -H 'X-Forwarded-For: 203.0.113.7' -H "Origin: $SMOKE_ORIGIN" \
  -H 'content-type: application/json' -d "{\"email\":\"$SMOKE_EMAIL\",\"password\":\"$SMOKE_PASSWORD\"}" "https://$h/api/v1/auth/login")
test "$code" = 200
n=$(echo "select count(*) from audit_logs where ip like '203.0.113.7%'" | docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At')
test "$n" = 0

echo "→ IP real vindo da Cloudflare é registrado; acesso direto é recusado"
curl -fsSk -o /dev/null "${r[@]}" -H 'CF-Connecting-IP: 203.0.113.9' -H "Origin: $SMOKE_ORIGIN" \
  -H 'content-type: application/json' -d "{\"email\":\"$SMOKE_EMAIL\",\"password\":\"$SMOKE_PASSWORD\"}" "https://$h/api/v1/auth/login"
n=$(echo "select count(*) from audit_logs where ip like '203.0.113.9%'" | docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At')
test "$n" -ge 1
docker exec gateway curl --version >/dev/null
if docker exec gateway curl -sk -o /dev/null --resolve "$h:443:127.0.0.1" "https://$h/"; then
  echo "acesso direto aceito"
  exit 1
fi

echo "→ código OAuth fora dos logs do gateway"
curl -sk -o /dev/null "${r[@]}" "https://$h/api/v1/oauth/mercadolivre/callback?code=NAOLOGAR"
docker logs gateway >"$RUNNER_TEMP/gateway.log" 2>&1
if grep -q NAOLOGAR "$RUNNER_TEMP/gateway.log"; then
  echo "query string no log do gateway"
  exit 1
fi

echo "→ nomes genéricos continuam só do vizinho, que não recebeu nosso tráfego"
ip=$(docker inspect vizinho --format '{{(index .NetworkSettings.Networks "proxy_network").IPAddress}}')
for name in api web; do
  test "$(docker exec gateway getent ahostsv4 "$name" | awk '{print $1}' | sort -u)" = "$ip"
done
docker logs vizinho >"$RUNNER_TEMP/vizinho.log" 2>&1
if grep -qE '"(GET|POST) ' "$RUNNER_TEMP/vizinho.log"; then
  echo "tráfego desviado para outro projeto"
  exit 1
fi
docker rm -f gateway
echo "gateway ok"
