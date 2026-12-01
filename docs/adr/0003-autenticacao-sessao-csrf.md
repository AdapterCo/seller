# ADR 0003 — Autenticação, sessão e CSRF

**Status:** aceito (etapa 1) · **Data:** 2026-12-01

## Decisões

1. **Senhas:** Argon2id (m=19 MiB, t=2, p=1), mínimo de 12 caracteres, não pode conter o e-mail.
   Login com usuário inexistente executa verificação contra hash fictício (tempo equalizado) e retorna a
   mesma mensagem genérica.
2. **Bloqueio:** 10 falhas seguidas bloqueiam a conta por 15 min (registrado na auditoria) + rate limit
   por IP no login (`LOGIN_RATE_LIMIT_PER_MINUTE`) e global (300/min).
3. **Sessões opacas no banco:** token aleatório de 256 bits no cookie; banco guarda
   `HMAC-SHA256(SESSION_SECRET, token)`. Expiração absoluta (`SESSION_TTL_HOURS`) e por inatividade
   (`SESSION_IDLE_MINUTES`); revogação em logout, remoção de membro e desativação do usuário.
4. **Cookie:** `HttpOnly`, `SameSite=Lax`, `Secure` e prefixo `__Host-` quando HTTPS. *Lax* (e não
   *Strict*) para que o cookie acompanhe o redirecionamento de topo do callback OAuth do Mercado Livre.
5. **CSRF:** token = `HMAC(SESSION_SECRET, "csrf:" + token_da_sessão)`, enviado em `X-CSRF-Token` em toda
   mutação autenticada. É estável na sessão (várias abas), não precisa ser armazenado e não pode ser
   calculado sem o cookie HttpOnly. Complementado por verificação de `Origin`/`Referer` em todas as
   mutações (inclusive login) e CORS restrito à `APP_URL`.
6. **Convites:** token de 256 bits exibido uma única vez; banco guarda HMAC; validade
   `INVITE_TTL_HOURS`; uso único garantido por `UPDATE … WHERE accepted_at IS NULL` atômico (teste com
   aceites concorrentes); link com fragmento `#token=` para não aparecer em logs.
7. **Primeiro OWNER:** CLI `bootstrap:owner` com acesso direto ao banco, executa apenas se não houver
   OWNER (verificação repetida sob advisory lock), senha digitada sem eco.
8. **Logs:** cookies, `Authorization` e `X-CSRF-Token` redigidos; URLs registradas sem query string.

## Pendências

- Recuperação de senha por e-mail e 2FA (TOTP) — fora do escopo da etapa 1.
