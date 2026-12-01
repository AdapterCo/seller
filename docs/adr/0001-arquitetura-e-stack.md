# ADR 0001 — Arquitetura e stack

**Status:** aceito (etapa 1) · **Data:** 2026-12-01

## Contexto

`instrucao.md` define Node.js 24 LTS, TypeScript, Fastify, Prisma, PostgreSQL, Redis/BullMQ, React +
Vite, monorepo pnpm, worker independente e Docker Compose atrás de Traefik.

## Decisões

1. **Monorepo pnpm** com `apps/{api,worker,web}` e `packages/{db,shared,...}`; versões exatas
   (`save-exact`) e `pnpm-lock.yaml` versionado.
2. **Prisma 7.10** (não 8): o dist-tag `latest` do Prisma aponta para um RC da 8. Prisma 7 usa driver
   adapter `@prisma/adapter-pg` e client gerado em `packages/db/src/generated` (não versionado).
3. **TypeScript 5.9** (não 6/7): `typescript-eslint` suporta até `<6.1`.
4. **BullMQ 5.81 + ioredis 5** (não BullMQ 6): API estável e conhecida; a v6 alterou o modelo de conexão.
   Reavaliar quando houver necessidade.
5. **react-router 7** (não 8): mesma razão — major recente ainda não avaliado.
6. **PostgreSQL 18** em produção e testes (embedded-postgres 18.7).
7. **Build:** apps Node empacotados com esbuild (código do workspace dentro do bundle; dependências de
   `node_modules` externas, instaladas com `pnpm deploy --prod`). Web com Vite, servida por nginx sem root
   que também faz proxy de `/api` para a API na rede interna.
8. **Testes de integração com Postgres real** (sem mocks de banco): embutido localmente, ou
   `TEST_DATABASE_ADMIN_URL` no CI. Migrations aplicadas pelo mesmo `prisma migrate deploy` de produção.
9. **Argon2id via `@node-rs/argon2`** (binários pré-compilados, inclusive musl/Alpine), parâmetros OWASP.
10. **Validação com Zod 4** nas rotas (`fastify-type-provider-zod`), gerando OpenAPI 3.1.

## Consequências

- Upgrades de major (Prisma 8, BullMQ 6, react-router 8, TS 6) ficam como tarefas explícitas.
- Docker não pôde ser executado no ambiente de desenvolvimento desta etapa; validar compose antes do deploy.
