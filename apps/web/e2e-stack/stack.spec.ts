import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

/**
 * Telas, API, banco, filas e worker juntos (CI). Só o Mercado Livre é simulado; não é homologação.
 * Começa de uma instalação vazia com o primeiro OWNER e um link de nova senha (STACK_RESET_LINK).
 */
const EMAIL = process.env.STACK_EMAIL!;
const RESET_LINK = process.env.STACK_RESET_LINK!;
const FIRST = "Primeira-Senha-Longa-1";
const SECOND = "Segunda-Senha-Longa-2";
const WAIT = { timeout: 120_000 };

test("da nova senha à etiqueta impressa", async ({ page, browser }) => {
  test.setTimeout(400_000);
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 500) problems.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  // O site de autorização do simulador não é exposto: devolve o código fixo, como ele faria.
  await page.route(/\/authorization\?/, (route) => {
    const q = new URL(route.request().url()).searchParams;
    const back = new URL(q.get("redirect_uri")!);
    back.searchParams.set("code", "fixture-code");
    back.searchParams.set("state", q.get("state")!);
    return route.fulfill({ contentType: "text/html", body: `<script>location.replace(${JSON.stringify(back.toString())})</script>` });
  });

  await test.step("define a senha pelo link, que só vale uma vez", async () => {
    await page.goto(RESET_LINK);
    const fill = async () => {
      await page.getByLabel(/^Nova senha/).fill(FIRST);
      await page.getByLabel(/^Repita a nova senha/).fill(FIRST);
      await page.getByRole("button", { name: "Salvar nova senha" }).click();
    };
    await fill();
    await expect(page.getByText("Senha salva. Entre com ela.")).toBeVisible();
    await page.goto("/login");
    await page.goto(RESET_LINK);
    await fill();
    await expect(page.getByText(/Link inválido, vencido ou já usado/)).toBeVisible();
  });

  const signIn = async (p: typeof page, password: string) => {
    await p.goto("/login");
    await p.getByLabel("E-mail").fill(EMAIL);
    await p.getByLabel("Senha", { exact: true }).fill(password);
    await p.getByRole("button", { name: "Entrar" }).click();
    // Depois de entrar, a pessoa volta para a página em que estava.
    await expect(p.locator("main h1", { hasText: /Visão geral|Pedidos/ })).toBeVisible();
  };

  await test.step("entra e conecta a conta", async () => {
    await signIn(page, FIRST);
    await page.getByRole("link", { name: "Conectar conta" }).click();
    await page.getByRole("button", { name: "Conectar conta" }).first().click();
    await expect(page.getByText(/Conta conectada\./)).toBeVisible(WAIT);
  });

  await test.step("a fila importa os pedidos", async () => {
    await expect(async () => {
      await page.goto("/pedidos");
      await expect(page.getByRole("button", { name: "2000010000000001" })).toBeVisible({ timeout: 5_000 });
    }).toPass(WAIT);
  });

  await test.step("gera o lote e baixa as etiquetas", async () => {
    await page.goto("/expedicao");
    await page.getByRole("checkbox", { name: "Selecionar envio 45000000001" }).check();
    await page.getByRole("button", { name: "Gerar lote PDF" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Gerar lote" }).click();
    await expect(page).toHaveURL(/\/lotes\/[0-9a-f-]{36}$/);
    const link = page.getByRole("link", { name: "Baixar Etiquetas (PDF)" });
    await expect(link).toBeVisible(WAIT);
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    expect(readFileSync(await download.path()).subarray(0, 5).toString()).toBe("%PDF-");
  });

  await test.step("confirma a impressão", async () => {
    await page.getByRole("button", { name: "Confirmar impressão" }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: /Confirmar/ }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
  });

  await test.step("muda as configurações e elas continuam após recarregar", async () => {
    await page.goto("/configuracoes");
    await page.getByLabel(/^Guardar arquivos por/).fill("30");
    await page.getByRole("button", { name: "Salvar operação" }).click();
    await expect(page.getByText("Operação salva.")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel(/^Guardar arquivos por/)).toHaveValue("30");
  });

  await test.step("troca a senha e derruba o outro aparelho", async () => {
    const other = await (await browser.newContext()).newPage();
    await signIn(other, FIRST);
    await page.goto("/conta");
    await page.getByLabel(/^Senha atual/).fill(FIRST);
    await page.getByLabel(/^Nova senha/).fill(SECOND);
    await page.getByLabel(/^Repita a nova senha/).fill(SECOND);
    await page.getByRole("button", { name: "Salvar nova senha" }).click();
    await expect(page.getByText("Senha alterada.")).toBeVisible();
    await other.goto("/pedidos");
    await expect(other).toHaveURL(/\/login$/);
    await signIn(other, SECOND);
    await page.goto("/configuracoes/auditoria");
    await expect(page.getByRole("cell", { name: "Senha alterada" }).first()).toBeVisible();
  });

  expect(problems).toEqual([]);
});
