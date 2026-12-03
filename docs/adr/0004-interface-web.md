# ADR 0004 — Interface web

**Status:** aceito · **Data:** 2026-12-02 · Especificação visual: [frontend.md](../../frontend.md)

1. **Cores:** azul-marinho e azul, com tema claro e escuro. Substitui o amarelo anterior. Tons de
   texto secundário, aviso e sucesso foram escurecidos para o contraste AA.
2. **Sem Radix e sem sonner:** a CSP de produção (`style-src 'self'`) bloqueia estilos injetados. Os
   componentes seguem o modelo do shadcn/ui (cva + tailwind-merge) sobre `<dialog>`, `<select>` e
   `<details>` nativos; os avisos usam `aria-live`.
3. **Dados:** TanStack Query com chave `[organização, caminho]`. O cache é apagado ao trocar de usuário
   ou organização. Listas usam cursor do servidor; nada é ordenado só na página visível.
4. **Células da tabela são funções, não componentes** (`flexRender` não é usado): recriá-las a cada
   render tirava o foco do teclado.
5. **Geração de lote:** a `Idempotency-Key` é reaproveitada sem resposta ou em erro 5xx. Em 409, a tela
   explica, atualiza a fila e desfaz a seleção.
6. **Endereços:** `/dashboard`, `/vendas`, `/contas` e `/auditoria` redirecionam para os novos,
   mantendo a query (o retorno do OAuth usa `/contas`).
7. **Papéis:** Consulta vê só vendas e relatórios. O servidor continua sendo quem decide o acesso.
8. **Definido no servidor:** intervalo de sincronização, retenção e importação inicial vêm do ambiente;
   a tela informa, não edita.
