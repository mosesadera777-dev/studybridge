#!/usr/bin/env node
// Takes design review screenshots of the website (landing, sign-in, dashboard; desktop and phone)
// into dist/screens. The Supabase client is faked so no account or network is needed.
//   node scripts/screens.mjs [outDir]
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { startServer } from "./serve.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const out = process.argv[2] || "dist/screens";
mkdirSync(out, { recursive: true });

const FAKE = (signedIn) => `
window.supabase = { createClient() {
  const user = { id: "u1", email: "student@example.com", email_confirmed_at: "2026-01-01", user_metadata: {} };
  const session = { user, access_token: "t" };
  const from = () => { const c = { select() { return c; }, eq() { return c; }, order() { return c; },
    limit() { return Promise.resolve({ data: [], error: null }); }, maybeSingle() { return Promise.resolve({ data: null, error: null }); },
    upsert() { return Promise.resolve({ error: null }); }, delete() { return { in() { return Promise.resolve({ error: null }); } }; } }; return c; };
  return { from, auth: { getSession: async () => ({ data: { session: ${signedIn} ? session : null } }),
    onAuthStateChange(cb) { if (${signedIn}) setTimeout(() => cb("SIGNED_IN", session), 0); return { data: { subscription: { unsubscribe() {} } } }; },
    signOut: async () => {}, updateUser: async () => ({ data: { user } }) } };
} };` + (signedIn ? `try{localStorage.setItem("sb-x-auth-token","1")}catch(e){}` : "");

const server = await startServer("web", 8797);
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const errors = [];
async function shot(name, { path, signedIn = false, viewport, scale = 1, before, full = false }) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: scale, hasTouch: viewport.width < 600, isMobile: viewport.width < 600 });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  p.on("console", (m) => { if (m.type() === "error" && !/integrity/.test(m.text())) errors.push(`${name} console: ${m.text()}`); });
  await p.addInitScript(FAKE(signedIn));
  await p.route(/cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|telegram\.org|challenges\.cloudflare\.com/, (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
  await p.goto(`http://localhost:8797${path}`);
  await p.waitForTimeout(3200);
  if (before) await before(p);
  await p.screenshot({ path: `${out}/${name}.png`, fullPage: full });
  const info = await p.evaluate(() => ({ screen: document.body.dataset.screen, motion: window.__motion && window.__motion.screen, three: !!document.querySelector(".is-3d") }));
  console.log(`  ${name.padEnd(22)} ${JSON.stringify(info)}`);
  await ctx.close();
}
const desk = { width: 1440, height: 900 }, phone = { width: 390, height: 844 };
await shot("landing-desktop", { path: "/", viewport: desk });
await shot("landing-features", { path: "/", viewport: desk, before: async (p) => { await p.evaluate(() => document.querySelector("#features").scrollIntoView()); await p.waitForTimeout(1600); } });
await shot("landing-story", { path: "/", viewport: desk, before: async (p) => { await p.evaluate(() => scrollTo(0, document.querySelector("#how").getBoundingClientRect().top + scrollY + innerHeight * 0.95)); await p.waitForTimeout(1600); } });
await shot("landing-full", { path: "/", viewport: desk, full: true, before: async (p) => { for (let y = 0; y < 12000; y += 600) { await p.evaluate((v) => scrollTo(0, v), y); await p.waitForTimeout(120); } await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(600); } });
await shot("landing-phone", { path: "/", viewport: phone });
await shot("login-desktop", { path: "/login", viewport: desk });
await shot("dash-desktop", { path: "/dashboard", signedIn: true, viewport: desk });
await shot("dash-phone", { path: "/dashboard", signedIn: true, viewport: phone });
await browser.close();
server.close();
if (errors.length) { console.log("Errors:\n " + errors.join("\n ")); process.exitCode = 1; }
