import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { responses } from "./mock-api";

// A mesma política de segurança do nginx de produção.
const csp = /Content-Security-Policy "([^"]+)"/.exec(readFileSync(new URL("../../../infra/docker/nginx.conf", import.meta.url), "utf8"))![1]!;
const PAGES = ["/", "/pedidos", "/pedidos/o1", "/expedicao", "/lotes", "/lotes/b1", "/separacao", "/whatsapp", "/agendamentos", "/relatorios", "/integracoes", "/configuracoes", "/configuracoes/usuarios", "/configuracoes/auditoria", "/conta"];

/** API simulada: rota sem resposta definida vira erro e reprova o teste. */
async function setup(page: Page, signedIn = true) {
  const problems: string[] = [];
  const state = { signedIn };
  const posts: { path: string; body: unknown; key: string | undefined }[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().includes("401")) problems.push(m.text());
  });
  page.on("pageerror", (e) => problems.push(e.message));
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() !== "document") return route.fallback();
    const res = await route.fetch();
    await route.fulfill({ response: res, headers: { ...res.headers(), "content-security-policy": csp } });
  });
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace("/api/v1", "");
    if (path === "/auth/login") state.signedIn = true;
    if (!state.signedIn && !path.startsWith("/public/")) return route.fulfill({ status: 401, json: { error: { code: "UNAUTHENTICATED", message: "Sem sessão" } } });
    if (req.method() === "POST" && path !== "/auth/login") posts.push({ path, body: req.postDataJSON(), key: req.headers()["idempotency-key"] });
    if (req.method() === "POST" && path === "/batches") return route.fulfill({ status: 202, json: { batchId: "b1", created: true, queued: true } });
    const body = path === "/auth/login" ? responses["/auth/me"] : responses[path];
    if (body === undefined) {
      problems.push(`sem simulação: ${req.method()} ${path}`);
      return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND", message: "Não encontrado" } } });
    }
    return route.fulfill({ json: body });
  });
  return { problems, posts };
}

for (const width of [360, 390, 768, 1024, 1440, 1920])
  for (const colorScheme of ["light", "dark"] as const)
    test(`telas em ${width}px, tema ${colorScheme}`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme });
      const { problems } = await setup(page);
      for (const path of PAGES) {
        await page.goto(path);
        await expect(page.locator("main h1").first(), path).toBeVisible();
        await expect(page.locator("main [aria-busy=true]"), path).toHaveCount(0);
        await page.waitForLoadState("networkidle");
        const wide = await page.evaluate(() => {
          if (document.documentElement.scrollWidth <= window.innerWidth) return [];
          return [...document.body.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).map((e) => `${e.tagName}.${e.getAttribute("class")}`);
        });
        expect.soft(wide, `rolagem horizontal em ${path}`).toEqual([]);
        await expect(page.locator("main [role=alert]").filter({ hasText: "Tentar novamente" }), path).toHaveCount(0);
        if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${width}-${colorScheme}${path.replaceAll("/", "_")}.png`, fullPage: true });
      }
      expect(problems).toEqual([]);
    });

for (const width of [360, 1440])
  for (const colorScheme of ["light", "dark"] as const)
    test(`páginas públicas em ${width}px, tema ${colorScheme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme });
      const { problems } = await setup(page, false);
      const legal = { companyName: "Empresa de Teste Ltda", document: "00.000.000/0000-00", contactEmail: "privacidade@exemplo.test" };
      await page.route("**/api/v1/public/info", (route) => route.fulfill({ json: { signupEnabled: true, termsVersion: "2026-12-11", legal } }));
      for (const path of ["/apresentacao", "/login", "/cadastro", "/termos", "/privacidade"]) {
        await page.goto(path);
        await expect(page.locator("h1").first(), path).toBeVisible();
        await page.waitForLoadState("networkidle");
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
        expect.soft(overflow, `rolagem horizontal em ${path}`).toBe(false);
        if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/publico-${width}-${colorScheme}${path.replaceAll("/", "_")}.png`, fullPage: true });
      }
      await page.goto("/login");
      await page.getByRole("link", { name: "Criar conta" }).click();
      await expect(page.getByRole("heading", { name: "Criar conta da empresa" })).toBeVisible();
      expect(problems).toEqual([]);
    });

test("entra, seleciona pelo teclado e gera um lote com uma chave de repetição", async ({ page }) => {
  const { problems, posts } = await setup(page, false);
  await page.goto("/expedicao");
  await page.getByLabel("E-mail").fill("pessoa@exemplo.test");
  await page.getByLabel("Senha", { exact: true }).fill("senha-de-teste");
  await page.getByRole("button", { name: "Entrar" }).click();
  await page.goto("/expedicao");
  const row = page.getByRole("checkbox", { name: "Selecionar envio 45000000001" });
  await row.focus();
  await page.keyboard.press("Space");
  await expect(row).toBeChecked();
  await expect(row).toBeFocused();
  await page.getByRole("button", { name: "Gerar lote PDF" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Gerar lote" }).click();
  await expect(page).toHaveURL(/\/lotes\/b1$/);
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body).toEqual({ accountId: "a1", shipmentIds: ["s1"] });
  expect(posts[0]!.key).toBeTruthy();
  await expect(page.locator('a[href="/api/v1/files/f0/download"]').first()).toBeVisible();
  await page.goto("/whatsapp");
  await page.getByRole("button", { name: "Enviar teste" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Enviar teste" }).click();
  await expect(page.getByText("Teste na fila. Acompanhe no histórico.")).toBeVisible();
  expect(posts.at(-1)!.path).toBe("/recipients/r1/test");
  // Trocar de página pelo menu, sem recarregar.
  for (const name of ["Visão geral", "Pedidos", "Expedição", "Lotes", "Separação", "Relatórios", "WhatsApp", "Agendamentos", "Integrações", "Configurações"]) {
    await page.getByRole("navigation", { name: "Navegação principal" }).getByRole("link", { name, exact: true }).click();
    await expect(page.locator("main h1").first()).toBeVisible();
  }
  expect(problems).toEqual([]);
});
