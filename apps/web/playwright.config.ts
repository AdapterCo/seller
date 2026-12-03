import { defineConfig } from "@playwright/test";

// Roda sobre o build de produção. Sem Chromium do Playwright: E2E_CHANNEL=msedge (ou chrome).
export default defineConfig({
  testDir: "e2e",
  outputDir: "../../.tmp/e2e",
  forbidOnly: !!process.env.CI,
  reporter: "list",
  use: { baseURL: "http://127.0.0.1:4173", channel: process.env.E2E_CHANNEL, locale: "pt-BR", timezoneId: "America/Sao_Paulo", screenshot: "only-on-failure" },
  webServer: { command: "pnpm exec vite preview --host 127.0.0.1 --port 4173 --strictPort", url: "http://127.0.0.1:4173", reuseExistingServer: false },
});
