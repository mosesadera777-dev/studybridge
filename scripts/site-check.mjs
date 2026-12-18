// Static checks for the website folder. Used by `npm run build` (fails the build) and by the tests.
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

export const SITE = "https://studybridge-6bd.pages.dev";

export function redirects(dir) {
  const f = join(dir, "_redirects");
  if (!existsSync(f)) return new Map();
  return new Map(readFileSync(f, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => l.split(/\s+/)).map(([from, to]) => [from, to]));
}

/** Does a site path resolve to a file, the same way Cloudflare Pages serves it? */
export function resolves(dir, path) {
  const p = decodeURIComponent(path.split(/[?#]/)[0]);
  if (p === "/" || p === "") return existsSync(join(dir, "index.html"));
  if (redirects(dir).has(p.replace(/\/$/, ""))) return true;
  const f = join(dir, p);
  if (existsSync(f) && statSync(f).isFile()) return true;
  if (existsSync(f + ".html")) return true;
  return existsSync(join(f, "index.html"));
}

const SECRET_PATTERNS = [
  [/sb_secret_[A-Za-z0-9_-]{8,}/, "Supabase secret key"],
  [/\b\d{8,10}:[A-Za-z0-9_-]{35}\b/, "Telegram bot token"],
  [/service_role/i, "Supabase service role reference"],
  [/sk-ant-[A-Za-z0-9_-]{10,}/, "Anthropic API key"],
  [/gsk_[A-Za-z0-9]{20,}/, "Groq API key"],
  [/AIza[0-9A-Za-z_-]{30,}/, "Google API key"],
];

export function checkSite(dir) {
  const errors = [];
  const err = (f, m) => errors.push(`${f}: ${m}`);
  const files = readdirSync(dir);
  const html = files.filter((f) => f.endsWith(".html"));

  for (const f of files.filter((x) => /\.(html|js|css|txt|xml|webmanifest)$|^_/.test(x))) {
    const s = readFileSync(join(dir, f), "utf8");
    for (const [re, name] of SECRET_PATTERNS) if (re.test(s)) err(f, `looks like it contains a ${name}`);
  }

  for (const f of html) {
    const s = readFileSync(join(dir, f), "utf8");
    if (!/^<!DOCTYPE html>/i.test(s)) err(f, "missing <!DOCTYPE html>");
    if (!/<html lang="[a-z]{2}/.test(s)) err(f, "missing <html lang>");
    if (!/<title>[^<]{10,70}<\/title>/.test(s)) err(f, "missing or badly sized <title> (10-70 chars)");
    const d = /name="description" content="([^"]*)"/.exec(s);
    if (!d || d[1].length < 50 || d[1].length > 200) err(f, "meta description missing or not 50-200 characters");
    if (!/name="viewport"/.test(s)) err(f, "missing viewport meta");
    if (f !== "404.html") {
      if (!/rel="canonical" href="https:\/\//.test(s)) err(f, "missing canonical link");
      if (!/property="og:image" content="https:\/\//.test(s)) err(f, "missing og:image");
      if (!/property="og:title"/.test(s)) err(f, "missing og:title");
    }
    if (/\[payment provider\]/.test(s)) err(f, "unfilled [payment provider] placeholder");
    for (const m of s.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
      try { JSON.parse(m[1]); } catch (e) { err(f, "invalid JSON-LD: " + e.message); }
    }
    for (const m of s.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      try { new vm.Script(m[1], { filename: f }); } catch (e) { err(f, "inline script syntax error: " + e.message); }
    }
    for (const m of s.matchAll(/\s(?:href|src)="(\/[^"]*)"/g)) {
      if (!resolves(dir, m[1])) err(f, `broken local link ${m[1]}`);
    }
    for (const m of s.matchAll(/<a [^>]*target="_blank"[^>]*>/g)) {
      if (!/rel="[^"]*noopener/.test(m[0])) err(f, `target=_blank without rel=noopener: ${m[0].slice(0, 80)}`);
    }
    for (const m of s.matchAll(/<img\b[^>]*>/g)) if (!/\balt=/.test(m[0])) err(f, "img without alt");
  }

  for (const f of files.filter((x) => x.endsWith(".js"))) {
    try { new vm.Script(readFileSync(join(dir, f), "utf8"), { filename: f }); } catch (e) { err(f, "syntax error: " + e.message); }
  }

  // sitemap + robots
  const sm = existsSync(join(dir, "sitemap.xml")) ? readFileSync(join(dir, "sitemap.xml"), "utf8") : "";
  if (!sm) err("sitemap.xml", "missing");
  for (const m of sm.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    if (!m[1].startsWith(SITE)) err("sitemap.xml", `URL not on ${SITE}: ${m[1]}`);
    else if (!resolves(dir, m[1].slice(SITE.length) || "/")) err("sitemap.xml", `URL does not resolve: ${m[1]}`);
  }
  const robots = existsSync(join(dir, "robots.txt")) ? readFileSync(join(dir, "robots.txt"), "utf8") : "";
  if (!robots.includes(`Sitemap: ${SITE}/sitemap.xml`)) err("robots.txt", "must point to the sitemap");

  // manifest
  try {
    const mf = JSON.parse(readFileSync(join(dir, "manifest.webmanifest"), "utf8"));
    if (!mf.name || !mf.start_url || !Array.isArray(mf.icons) || !mf.icons.length) err("manifest.webmanifest", "needs name, start_url and icons");
    for (const i of mf.icons || []) if (!resolves(dir, i.src)) err("manifest.webmanifest", `icon missing: ${i.src}`);
  } catch (e) { err("manifest.webmanifest", "missing or invalid JSON"); }

  // redirects point at real files
  for (const [from, to] of redirects(dir)) if (!resolves(dir, to)) err("_redirects", `${from} -> ${to} does not exist`);

  // security headers
  const h = existsSync(join(dir, "_headers")) ? readFileSync(join(dir, "_headers"), "utf8") : "";
  for (const need of ["X-Content-Type-Options: nosniff", "Strict-Transport-Security", "Referrer-Policy", "frame-ancestors"]) {
    if (!h.includes(need)) err("_headers", `missing ${need}`);
  }
  return errors;
}
