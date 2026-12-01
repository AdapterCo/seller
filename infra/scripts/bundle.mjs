// Empacota um app Node (api/worker) com esbuild: o código dos pacotes do workspace
// (@adapter/*, inclusive o client Prisma gerado) entra no bundle; dependências de
// node_modules permanecem externas e são instaladas na imagem com `pnpm deploy --prod`.
// Uso: node ../../infra/scripts/bundle.mjs src/server.ts [outros entrypoints...]
import { build } from "esbuild";

const entryPoints = process.argv.slice(2);
if (entryPoints.length === 0) {
  console.error("Informe ao menos um entrypoint.");
  process.exit(2);
}

/** @type {import('esbuild').Plugin} */
const externalizeNodeModules = {
  name: "externalize-node-modules",
  setup(b) {
    b.onResolve({ filter: /^[^./]|^\.[^./]|^\.\.[^/]/ }, (args) => {
      if (args.path.startsWith("@adapter/")) return undefined; // empacotar workspace
      if (args.path.startsWith("node:")) return { path: args.path, external: true };
      return { path: args.path, external: true };
    });
  },
};

await build({
  entryPoints,
  outdir: "dist",
  outbase: "src",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  sourcemap: true,
  legalComments: "none",
  logLevel: "info",
  plugins: [externalizeNodeModules],
});
