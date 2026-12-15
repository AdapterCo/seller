// Copia as capturas reais (dados de exemplo), o logotipo e a fonte do app para public/.
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const out = join(here, "..", "public");
mkdirSync(out, { recursive: true });

const shots = join(root, "apps", "web", "public", "apresentacao");
for (const f of readdirSync(shots)) copyFileSync(join(shots, f), join(out, f));
copyFileSync(join(root, "apps", "web", "public", "favicon.svg"), join(out, "logo.svg"));
// Telas no celular (390×844) para a versão vertical.
const own = join(here, "..", "assets");
for (const f of readdirSync(own)) copyFileSync(join(own, f), join(out, f));

const require = createRequire(join(root, "apps", "web", "package.json"));
const font = join(dirname(require.resolve("@fontsource-variable/inter/package.json")), "files", "inter-latin-wght-normal.woff2");
copyFileSync(font, join(out, "inter.woff2"));
console.log("assets copiados para public/");
