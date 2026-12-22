// Browser end-to-end test of the website with Playwright (Chromium).
// Supabase, the AI relay and the research APIs are faked, so it needs no network or accounts.
//   npm run test:e2e        (needs Playwright + Chromium installed: npx playwright install chromium)
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { startServer } from "../scripts/serve.mjs";

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); } catch (e) {
  console.log("Playwright is not installed; skipping browser tests. Install with: npm i -D playwright && npx playwright install chromium");
  process.exit(0);
}

const PORT = 8799, BASE = `http://localhost:${PORT}`;
let pass = 0, fail = 0;
const ok = (c, name) => { if (c) { pass++; console.log("  ok  ", name); } else { fail++; console.log("  FAIL", name); } };

const FAKE_SUPABASE = `
window.__inbox = [{ id: 1, kind: "paper", title: "Papers: graphs", body: "1. Graph theory", url: "https://openalex.org/W1", created_at: "2026-12-18T00:00:00Z" }];
window.__deleted = null;
window.supabase = { createClient() {
  const user = { id: "u1", email: "student@example.com", email_confirmed_at: "2026-01-01", user_metadata: {} };
  const session = { user, access_token: "t" };
  const from = (table) => { const c = {
    select() { return c; }, eq() { return c; }, order() { return c; },
    limit() { return Promise.resolve({ data: table === "study_inbox" ? window.__inbox.splice(0) : [], error: null }); },
    maybeSingle() { return Promise.resolve({ data: null, error: null }); },
    upsert() { return Promise.resolve({ error: null }); },
    delete() { return { in(col, ids) { window.__deleted = ids; return Promise.resolve({ error: null }); } }; },
  }; return c; };
  return { from, auth: {
    getSession: async () => ({ data: { session: window.__signedIn ? session : null } }),
    onAuthStateChange(cb) { if (window.__signedIn) setTimeout(() => cb("SIGNED_IN", session), 0); return { data: { subscription: { unsubscribe() {} } } }; },
    signOut: async () => {}, updateUser: async () => ({ data: { user } }),
  } };
} };`;

const OPENALEX = { results: [{ id: "https://openalex.org/W2", display_name: "Graph Neural Networks: A Review", publication_year: 2020, doi: "https://doi.org/10.1/gnn", cited_by_count: 4200, authorships: [{ author: { display_name: "J. Zhou" } }], open_access: { is_oa: true, oa_url: "https://arxiv.org/pdf/1812.08434" }, primary_location: { source: { display_name: "AI Open" } } }] };

const server = await startServer("web", PORT);
const browser = await chromium.launch();
const errors = [];

async function newPage(signedIn, viewport = { width: 1280, height: 860 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(`window.__signedIn = ${signedIn};` + FAKE_SUPABASE + (signedIn ? `try{localStorage.setItem("sb-x-auth-token","1")}catch(e){}` : ""));
  await page.route(/cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|telegram\.org|challenges\.cloudflare\.com|pwnedpasswords/, (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
  await page.route(/api\.openalex\.org/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(OPENALEX) }));
  await page.route(/wikipedia\.org|openlibrary\.org/, (r) => r.fulfill({ status: 503, body: "down" }));
  return page;
}

try {
  // 1. Landing page (signed out)
  {
    const p = await newPage(false);
    await p.goto(BASE + "/");
    ok(await p.locator("#landing").isVisible(), "landing visible for visitors");
    ok((await p.title()).includes("StudyBridge"), "title set");
    ok((await p.locator(".lp-card").count()) >= 9, "feature cards rendered");
    {
      const t = await p.textContent("#landing");
      ok(t.includes("100% free for every student") && !/\$7|\$15|Pro Student|Exam Cram|Upgrade/.test(t), "landing says everything is free, no paid tiers");
      ok(await p.locator('a[href*="plan="]').count() === 0, "no plan checkout links");
      const hdr = await p.evaluate(() => ({ dir: getComputedStyle(document.querySelector(".lp-links")).flexDirection, h: document.querySelector(".lp-nav").getBoundingClientRect().height }));
      ok(hdr.dir === "row" && hdr.h < 120, "landing header is one compact row (app sidebar styles do not leak into it)");
    }
    await p.keyboard.press("Tab");
    ok(await p.locator("#skip:focus").count() === 1, "first Tab focuses the skip link");
    await p.keyboard.press("Enter");
    ok(await p.evaluate(() => document.activeElement && document.activeElement.id === "lp-main"), "skip link moves focus to content");
    mkdirSync("dist/screens", { recursive: true });
    await p.screenshot({ path: "dist/screens/landing.png", fullPage: false });
    await p.goto(BASE + "/library");
    ok(await p.locator("#auth").isVisible(), "app routes ask visitors to log in");
    await p.close();
  }

  // 1b. Motion layer (GSAP + lazy Three.js) and its reduced-motion fallback
  {
    const p = await newPage(false);
    await p.goto(BASE + "/");
    await p.waitForFunction(() => window.__motion && window.__motion.screen === "landing", null, { timeout: 8000 });
    ok(true, "motion layer loads and follows the landing screen");
    await p.waitForTimeout(2800);
    ok(!(await p.evaluate(() => document.documentElement.classList.contains("motion-pending"))), "hero is revealed after the entrance");
    ok(await p.locator(".lp-hero h1").isVisible(), "hero headline visible with motion");
    ok((await p.locator(".lp-stage canvas.bridge-canvas").count()) === 1, "3D stage has its canvas");
    await p.goto(BASE + "/login");
    await p.waitForFunction(() => window.__motion.screen === "auth", null, { timeout: 5000 });
    ok(true, "motion follows the switch to the sign-in screen");
    await p.close();

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: "reduce" });
    const r = await ctx.newPage();
    r.on("pageerror", (e) => errors.push(e.message));
    await r.addInitScript(`window.__signedIn = false;` + FAKE_SUPABASE);
    await r.route(/cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|telegram\.org|challenges\.cloudflare\.com/, (x) => x.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
    await r.goto(BASE + "/");
    await r.waitForFunction(() => window.__motion && window.__motion.screen === "landing", null, { timeout: 8000 });
    const st = await r.evaluate(() => ({
      pending: document.documentElement.classList.contains("motion-pending"),
      three: !!document.querySelector(".is-3d"),
      can: window.__motion.canRun3D(),
      fallback: getComputedStyle(document.querySelector(".bridge-fallback")).opacity,
      card: getComputedStyle(document.querySelector(".lp-card")).opacity,
    }));
    ok(!st.pending && !st.three && !st.can && Number(st.fallback) > 0.5 && st.card === "1", "reduced motion: content shown at once, static bridge, no WebGL");
    await ctx.close();
  }

  // 2. Library (signed in): search, save, saved tab, Telegram inbox
  {
    const p = await newPage(true);
    await p.goto(BASE + "/library");
    await p.waitForSelector("h2:text('Library')");
    ok(await p.locator('#nav [data-v="lib"][aria-current="page"]').count() === 1, "Library nav item is current");
    await p.waitForFunction(() => window.__deleted !== null, null, { timeout: 8000 }).catch(() => {});
    ok(JSON.stringify(await p.evaluate(() => window.__deleted)) === "[1]", "Telegram inbox rows are deleted after import");
    ok(await p.evaluate(() => S.notes.some((n) => n.title === "📱 Papers: graphs")), "Telegram inbox item added to Notes");
    await p.fill("#rs-q", "graph neural networks");
    await p.click("#rs-form button:not([type])");
    await p.waitForSelector(".rs-r");
    ok((await p.textContent(".rs-r")).includes("Graph Neural Networks: A Review"), "paper search shows results");
    ok(await p.locator('.rs-r a[href="https://arxiv.org/pdf/1812.08434"][rel*="noopener"]').count() === 1, "free PDF link is safe");
    await p.click("[data-bm='0']");
    ok(await p.evaluate(() => S.saved.length === 1 && S.saved[0].kind === "paper"), "bookmark saved to synced state");
    await p.click("[data-tab='saved']");
    ok((await p.textContent("#main")).includes("Graph Neural Networks"), "Saved tab lists the bookmark");
    await p.click("[data-tab='wiki']");
    await p.fill("#rs-q", "fourier");
    await p.click("#rs-form button:not([type])");
    await p.waitForSelector(".rs-err");
    ok((await p.textContent(".rs-err")).includes("Try again"), "API failure shows a friendly error with retry");
    await p.screenshot({ path: "dist/screens/library.png" });
    await p.close();
  }

  // 3. Mobile layout + modal focus
  {
    const p = await newPage(true, { width: 390, height: 844 });
    await p.goto(BASE + "/dashboard");
    await p.waitForSelector("h2:text('Dashboard')");
    const nav = await p.locator("#nav").boundingBox();
    ok(nav && nav.y > 700, "mobile navigation is pinned to the bottom");
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no horizontal page overflow on mobile");
    {
      const n = await p.evaluate(() => { const b = [...document.querySelectorAll("#nav button")]; return { all: b.length, fit: b.every((x) => { const r = x.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1; }) }; });
      ok(n.all >= 8 && n.fit, "every section fits in the mobile navigation without scrolling");
      ok(await p.evaluate(() => document.querySelector("#main").dataset.view === "dash" && window.render.__motion === true), "app views run through the motion layer");
    }
    ok(await p.locator("#up").count() === 0 && await p.evaluate(() => typeof window.upgradeModal === "undefined" && typeof window.needPro === "undefined"), "no upgrade pill or paywall code");
    await p.click("#acc");
    ok(await p.evaluate(() => !!document.activeElement.closest(".dlg")), "dialog receives focus");
    ok((await p.textContent(".dlg")).includes("all features unlocked"), "account shows every feature unlocked");
    await p.keyboard.press("Escape");
    ok(await p.locator(".ov").count() === 0, "Escape closes the dialog");
    await p.screenshot({ path: "dist/screens/dashboard-mobile.png" });
    await p.close();
  }

  // 4. Trust pages and 404
  {
    const p = await newPage(false);
    for (const path of ["/about", "/privacy", "/terms", "/refund"]) {
      const r = await p.goto(BASE + path);
      ok(r.status() === 200 && (await p.locator("h1").count()) === 1, `${path} renders`);
    }
    await p.goto(BASE + "/terms");
    { const t = await p.textContent("main"); ok(t.includes("governed by the law of the Republic of Kenya") && !t.includes("[country") && t.includes("100% free"), "terms: governing law is Kenya, service is free"); }
    const r = await p.goto(BASE + "/no-such-page");
    ok(r.status() === 404 && (await p.textContent("h1")).includes("not found"), "unknown URL shows the 404 page");
    await p.close();
  }
  ok(errors.length === 0, "no JavaScript errors" + (errors.length ? ": " + errors.join(" | ") : ""));
} finally {
  await browser.close();
  server.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
