import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    // Em desenvolvimento a API roda em :3000; mesma origem evita CORS e mantém cookies.
    proxy: { "/api": { target: "http://localhost:3000", changeOrigin: false } },
  },
  build: {
    sourcemap: false,
    // A CSP só aceita fontes do próprio domínio (sem data:).
    assetsInlineLimit: 0,
    target: "es2022",
  },
});
