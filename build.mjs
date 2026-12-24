// Bundles the extension into dist/extension, which is what you load in Chrome.
import { cp, mkdir, rm } from "node:fs/promises";
import * as esbuild from "esbuild";

const out = "dist/extension";
const watch = process.argv.includes("--watch");

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const file of ["manifest.json", "sidepanel.html", "sidepanel.css"]) {
  await cp(`extension/${file}`, `${out}/${file}`);
}
await cp("extension/icons", `${out}/icons`, { recursive: true });

const options = {
  entryPoints: {
    background: "extension/src/background.ts",
    content: "extension/src/content.ts",
    sidepanel: "extension/src/sidepanel.ts",
  },
  outdir: out,
  bundle: true,
  format: "iife",
  target: "chrome116",
  // Minified for loading in the browser; `npm run watch` keeps it readable.
  minify: !watch,
  logLevel: "info",
};

if (watch) {
  const context = await esbuild.context(options);
  await context.watch();
  console.log("Watching. Reload the extension on chrome://extensions after each change.");
} else {
  await esbuild.build(options);
}
