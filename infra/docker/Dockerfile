# syntax=docker/dockerfile:1.7
# Imagens: api, worker, migrate (execução única) e web (nginx sem root).
# Build: docker compose build   (contexto = raiz do repositório)

ARG NODE_IMAGE=node:24.23.0-alpine3.24
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:1.31.7-alpine3.24

# ───────── build: instala dependências (lockfile congelado) e compila tudo ─────────
FROM ${NODE_IMAGE} AS build
RUN npm install -g pnpm@10.13.1
WORKDIR /app
COPY . .
# umask restritivo no host (ex.: 077) deixaria migrations e favicon ilegíveis para usuários sem root.
RUN chmod -R a+rX .
ARG VITE_APP_NAME="Adapter Seller"
ENV VITE_APP_NAME=${VITE_APP_NAME} \
    PRISMA_HIDE_UPDATE_MESSAGE=1
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @adapter/db run generate \
 && pnpm --filter @adapter/api --filter @adapter/worker --filter @adapter/web run build
# node_modules de produção enxutos por app (dependências externas dos bundles).
RUN pnpm deploy --legacy --filter @adapter/api --prod --ignore-scripts /out/api \
 && pnpm deploy --legacy --filter @adapter/worker --prod --ignore-scripts /out/worker

# ───────── migrate: aplica migrations e termina ─────────
FROM build AS migrate
WORKDIR /app/packages/db
USER node
CMD ["node", "node_modules/prisma/build/index.js", "migrate", "deploy"]

# ───────── api ─────────
FROM ${NODE_IMAGE} AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/api/package.json ./package.json
COPY --from=build --chown=node:node /out/api/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/api/dist ./dist
RUN mkdir -p /var/lib/adapter-seller/storage && chown node:node /var/lib/adapter-seller/storage
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||3000)+'/api/v1/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "dist/server.js"]

# ───────── worker ─────────
FROM ${NODE_IMAGE} AS worker
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/worker/package.json ./package.json
COPY --from=build --chown=node:node /out/worker/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/worker/dist ./dist
RUN mkdir -p /var/lib/adapter-seller/storage && chown node:node /var/lib/adapter-seller/storage
USER node
# Heartbeat gravado pelo worker a cada 30 s em /tmp.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "const s=require('fs').statSync('/tmp/adapter-seller-worker.heartbeat');process.exit(Date.now()-s.mtimeMs<90000?0:1)"
CMD ["node", "--enable-source-maps", "dist/index.js"]

# ───────── web: SPA estática + proxy /api → api ─────────
FROM ${NGINX_IMAGE} AS web
COPY --from=build /app/infra/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
