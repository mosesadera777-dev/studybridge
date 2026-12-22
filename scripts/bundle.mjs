#!/usr/bin/env node
// Bundles the motion layer (web-src/) into self-hosted ES modules in web/js/.
//   npm run bundle          build
//   npm run bundle -- --check   fail if web/js is out of date with web-src (used in CI)
// GSAP and Three.js are bundled from npm, so the site loads no third-party CDN for them.
// bridge3d (Three.js) becomes a separate chunk that motion.js loads only when WebGL is allowed.

import { build } from "esbuild";
import { rmSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const check = process.argv.includes("--check");
const out = check ? join(tmpdir(), `sb-bundle-${process.pid}`) : "web/js";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const res = await build({
  entryPoints: ["web-src/motion.js"],
  outdir: out,
  bundle: true,
  splitting: true,
  format: "esm",
  minify: true,
  target: ["es2020", "safari15"],
  entryNames: "[name]",
  chunkNames: "chunks/[name]-[hash]",
  legalComments: "eof",
  metafile: true,
  logLevel: "warning",
});

const list = (d) => readdirSync(d, { recursive: true }).filter((f) => statSync(join(d, String(f))).isFile()).map(String).sort();
for (const f of list(out)) console.log(`  ${f.padEnd(34)} ${(statSync(join(out, f)).size / 1024).toFixed(1)} KiB`);

if (check) {
  const a = list(out), b = list("web/js");
  const same = a.length === b.length && a.every((f, i) => f === b[i] && readFileSync(join(out, f)).equals(readFileSync(join("web/js", f))));
  rmSync(out, { recursive: true, force: true });
  if (!same) {
    console.error("web/js is out of date. Run `npm run bundle` and commit the result.");
    process.exit(1);
  }
  console.log("✓ web/js matches web-src");
} else {
  console.log(`✓ bundled ${Object.keys(res.metafile.outputs).length} files into web/js`);
}
