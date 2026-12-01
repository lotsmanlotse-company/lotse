// Bundles the app into dist/: index.html + app.js — the two files published as the artifact.
import { build } from "esbuild";
import { copyFileSync, mkdirSync, statSync } from "node:fs";

mkdirSync("dist", { recursive: true });
await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  platform: "browser",
  minify: true,
  legalComments: "none",
  outfile: "dist/app.js",
  banner: { js: "// Lotse Desktop — https://github.com/lotsmanlotse-company/lotse (MIT)" },
});
copyFileSync("index.html", "dist/index.html");
// MapLibre's stylesheet ships as one of the page's own files (only Google Fonts may be loaded as CSS).
copyFileSync("node_modules/maplibre-gl/dist/maplibre-gl.css", "dist/maplibre-gl.css");
console.log(`dist/app.js ${(statSync("dist/app.js").size / 1024).toFixed(1)} KB, dist/index.html ${(statSync("dist/index.html").size / 1024).toFixed(1)} KB`);
