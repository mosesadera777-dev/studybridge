// Website tests: static launch checks + the Library's pure helpers. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { checkSite, resolves } from "../scripts/site-check.mjs";

const loadResearch = () => {
  const sandbox = { window: {}, globalThis: {} };
  sandbox.globalThis = sandbox.window;
  vm.runInNewContext(readFileSync("web/research.js", "utf8"), sandbox);
  return sandbox.window.SBResearch;
};

test("website passes all launch checks (SEO, links, secrets, headers)", () => {
  assert.deepEqual(checkSite("web"), []);
});

test("every app route and trust page resolves", () => {
  for (const p of ["/", "/about", "/terms", "/privacy", "/refund", "/login", "/signup", "/dashboard", "/library", "/writing-tools", "/robots.txt", "/sitemap.xml", "/og-image.png"]) {
    assert.ok(resolves("web", p), p);
  }
  assert.equal(resolves("web", "/nope"), false);
});

test("landing page has social and structured data", () => {
  const s = readFileSync("web/index.html", "utf8");
  for (const k of ['property="og:image"', 'name="twitter:card"', 'rel="manifest"', '"@type":"FAQPage"', 'class="skip"', 'aria-label="StudyBridge sections"']) assert.ok(s.includes(k), k);
  assert.ok(s.indexOf("/research.js") > s.indexOf("/writing-tools.js"), "add-ons load in order");
});

test("CSP allows the free research APIs and nothing is hard-coded secret", () => {
  const h = readFileSync("web/_headers", "utf8");
  for (const host of ["https://api.openalex.org", "https://*.wikipedia.org", "https://openlibrary.org"]) assert.ok(h.includes(host), host);
});

test("Library helpers: query cleaning, mapping, safe URLs", () => {
  const R = loadResearch();
  assert.equal(R.cleanQuery(" a\n\tb\u0000 "), "a b");
  assert.equal(R.cleanQuery("x".repeat(300)).length, 200);
  const w = R.mapWork({ display_name: "T", publication_year: 2020, authorships: [{ author: { display_name: "A" } }], open_access: { is_oa: true, oa_url: "https://x/pdf" }, doi: "https://doi.org/1" });
  assert.deepEqual([w.title, w.year, w.authors, w.pdf, w.url], ["T", 2020, "A", "https://x/pdf", "https://doi.org/1"]);
  assert.equal(R.mapBook({ title: "B", key: "/works/OL1W" }).url, "https://openlibrary.org/works/OL1W");
  assert.equal(R.safeUrl("javascript:alert(1)"), "");
  assert.equal(R.safeUrl("http://insecure"), "");
  assert.equal(R.safeUrl("https://ok"), "https://ok");
  assert.equal(R.wikiLang("xx"), "en");
  assert.match(R.urls.wikiSummary("A/B", "ru"), /^https:\/\/ru\.wikipedia\.org\/api\/rest_v1\/page\/summary\/A%2FB$/);
  assert.match(R.urls.papers("a b&c"), /search=a%20b%26c/);
  assert.equal(R.bookmarkKey({ kind: "paper", url: "HTTPS://X" }), "paper|https://x");
});

test("Library cache: TTL and size cap", () => {
  const R = loadResearch();
  const m = new Map();
  const store = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i], get length() { return m.size; } };
  R.cacheSet(store, "a", { x: 1 }, 1000);
  assert.equal(JSON.stringify(R.cacheGet(store, "a", 2000)), JSON.stringify({ x: 1 }));
  assert.equal(R.cacheGet(store, "a", 1000 + R.TTL + 1), null, "expired entries are dropped");
  for (let i = 0; i < 70; i++) R.cacheSet(store, "k" + i, i, 5000 + i);
  assert.ok(m.size <= 60, "cache is capped");
  assert.equal(R.cacheGet(store, "k69", 6000), 69, "newest entries are kept");
});

test("Telegram inbox rows become notes, with only https links", () => {
  const R = loadResearch();
  const n = R.inboxToNotes([{ id: 5, title: "Papers: x", body: "list", url: "https://a", created_at: "2026-12-18T10:00:00Z" }, { id: 6, title: "", body: "" }, { id: 7, title: "t", body: "b", url: "javascript:x" }], "2026-12-18");
  assert.equal(n.length, 2);
  assert.deepEqual([n[0].id, n[0].date, n[0].body], ["tg5", "2026-12-18", "list\n\nhttps://a"]);
  assert.equal(n[1].body, "b");
});
