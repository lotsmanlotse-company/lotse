// Bundles Lotse Core into one file so the extension needs no node_modules.
import { build } from "esbuild";

await build({
  entryPoints: ["src/index.ts"],
  outfile: "server/index.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  minify: false,
  sourcemap: false,
  legalComments: "eof",
  banner: { js: "import { createRequire as __lotseCreateRequire } from 'module'; const require = __lotseCreateRequire(import.meta.url);" },
  logLevel: "info",
});
