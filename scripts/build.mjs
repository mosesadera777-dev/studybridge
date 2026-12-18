// Production build: validates and copies the website to dist/web, and bundles the bot Worker to dist/bot.
//   npm run build            both
//   npm run build -- --web   website only
import { cpSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { checkSite } from "./site-check.mjs";

const onlyWeb = process.argv.includes("--web");
const errors = checkSite("web");
if (errors.length) {
  console.error("Website checks failed:\n  " + errors.join("\n  "));
  process.exit(1);
}
rmSync("dist/web", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });
cpSync("web", "dist/web", { recursive: true });
let sha = "dev";
try { sha = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch (e) {}
writeFileSync("dist/web/version.json", JSON.stringify({ version: process.env.npm_package_version || "1.1.0", commit: sha, built: new Date().toISOString() }) + "\n");
console.log("✓ website checked and copied to dist/web (deploy this folder to Cloudflare Pages)");

if (!onlyWeb) {
  execSync("npm --prefix bot run build", { stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
  console.log("✓ bot Worker bundled to dist/bot (deploy with: npm --prefix bot run deploy)");
}
