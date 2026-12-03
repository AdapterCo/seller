import { defineConfig } from "@playwright/test";

// Pilha já no ar em STACK_ORIGIN. STACK_RESOLVE leva o domínio de teste ao proxy local.
export default defineConfig({
  testDir: "e2e-stack",
  outputDir: "../../.tmp/e2e-stack",
  forbidOnly: !!process.env.CI,
  reporter: "list",
  use: {
    baseURL: process.env.STACK_ORIGIN,
    channel: process.env.E2E_CHANNEL,
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
    viewport: { width: 1440, height: 900 },
    ignoreHTTPSErrors: true,
    // Sem rastros, vídeos ou capturas: a tela tem senhas de teste e links.
    launchOptions: { args: process.env.STACK_RESOLVE ? [`--host-resolver-rules=MAP ${process.env.STACK_RESOLVE}`] : [] },
  },
});
