// Free study-resource lookups. No API keys and no bills:
//   OpenAlex     (250M+ scholarly works, CC0)          https://docs.openalex.org
//   Wikipedia    (REST API, CC BY-SA)                  https://en.wikipedia.org/api/rest_v1/
//   Open Library (books, Internet Archive)             https://openlibrary.org/developers/api
// Results are cached (memory + Cloudflare edge cache) so repeated searches cost nothing and stay fast.

const TIMEOUT_MS = 8000;
const TTL_SEC = 6 * 3600;
const mem = new Map();
export const _clearResourceCache = () => mem.clear();

const ua = (env) => `StudyBridgeBot/1.1 (+${(env && env.WEB_APP_URL) || "https://studybridge-6bd.pages.dev"})`;

/** Trims and bounds a user query. Returns "" when nothing usable is left. */
export function cleanQuery(q, max = 200) {
  return String(q || "")
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

async function cachedJson(env, url, ttl = TTL_SEC) {
  const hit = mem.get(url);
  if (hit && hit.exp > Date.now()) return hit.data;

  const edge = globalThis.caches && /** @type {any} */ (globalThis.caches).default;
  if (edge) {
    try {
      const r = await edge.match(url);
      if (r) {
        const data = await r.json();
        mem.set(url, { data, exp: Date.now() + ttl * 1000 });
        return data;
      }
    } catch (e) { /* cache miss */ }
  }

  const r = await fetch(url, {
    headers: { accept: "application/json", "user-agent": ua(env), "api-user-agent": ua(env) },
    signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined,
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`RESOURCE_HTTP_${r.status}`);
  const data = await r.json();
  mem.set(url, { data, exp: Date.now() + ttl * 1000 });
  if (mem.size > 500) mem.delete(mem.keys().next().value);
  if (edge) {
    try {
      await edge.put(url, new Response(JSON.stringify(data), { headers: { "content-type": "application/json", "cache-control": `public, max-age=${ttl}` } }));
    } catch (e) { /* best effort */ }
  }
  return data;
}

// ---------------------------------------------------------------- OpenAlex
/** @returns {Promise<Array<{title:string, year:number|null, authors:string, venue:string, cited:number, url:string, oa:string|null}>>} */
export async function searchPapers(env, query, limit = 5) {
  const q = cleanQuery(query);
  if (!q) return [];
  const u = new URL("https://api.openalex.org/works");
  u.searchParams.set("search", q);
  u.searchParams.set("per-page", String(Math.min(Math.max(limit, 1), 10)));
  u.searchParams.set("select", "id,display_name,publication_year,doi,cited_by_count,authorships,open_access,primary_location");
  if (env && env.CONTACT_EMAIL) u.searchParams.set("mailto", env.CONTACT_EMAIL); // OpenAlex "polite pool", set by the operator
  const d = await cachedJson(env, u.toString());
  return ((d && d.results) || []).map(mapWork).filter((w) => w.title);
}

export function mapWork(w) {
  const names = ((w && w.authorships) || []).map((a) => a && a.author && a.author.display_name).filter(Boolean);
  const authors = names.length > 3 ? `${names.slice(0, 3).join(", ")} et al.` : names.join(", ");
  const src = w && w.primary_location && w.primary_location.source;
  return {
    title: String((w && w.display_name) || "").trim(),
    year: (w && w.publication_year) || null,
    authors,
    venue: (src && src.display_name) || "",
    cited: (w && w.cited_by_count) || 0,
    url: (w && w.doi) || (w && w.id) || "",
    oa: (w && w.open_access && w.open_access.is_oa && w.open_access.oa_url) || null,
  };
}

// ---------------------------------------------------------------- Wikipedia
const WIKI_LANGS = new Set(["en", "ru", "zh", "fr", "es", "ar", "pt"]);

/** @returns {Promise<{title:string, summary:string, url:string, lang:string}|null>} */
export async function wikiSummary(env, query, lang = "en") {
  const q = cleanQuery(query, 120);
  if (!q) return null;
  const l = WIKI_LANGS.has(lang) ? lang : "en";
  const s = await cachedJson(env, `https://${l}.wikipedia.org/w/rest.php/v1/search/title?q=${encodeURIComponent(q)}&limit=1`);
  const page = s && s.pages && s.pages[0];
  if (!page || !page.key) return l === "en" ? null : wikiSummary(env, q, "en");
  const d = await cachedJson(env, `https://${l}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(page.key)}`);
  if (!d || !d.extract) return null;
  return {
    title: d.title || page.title,
    summary: String(d.extract).slice(0, 1500),
    url: (d.content_urls && d.content_urls.desktop && d.content_urls.desktop.page) || `https://${l}.wikipedia.org/wiki/${encodeURIComponent(page.key)}`,
    lang: l,
  };
}

// ---------------------------------------------------------------- Open Library
/** @returns {Promise<Array<{title:string, authors:string, year:number|null, editions:number, url:string}>>} */
export async function searchBooks(env, query, limit = 5) {
  const q = cleanQuery(query);
  if (!q) return [];
  const u = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=${Math.min(Math.max(limit, 1), 10)}&fields=key,title,author_name,first_publish_year,edition_count`;
  const d = await cachedJson(env, u);
  return ((d && d.docs) || [])
    .filter((b) => b && b.title && b.key)
    .map((b) => ({
      title: b.title,
      authors: (b.author_name || []).slice(0, 3).join(", "),
      year: b.first_publish_year || null,
      editions: b.edition_count || 0,
      url: `https://openlibrary.org${b.key}`,
    }));
}

// ---------------------------------------------------------------- formatting (plain text for Telegram)
export function formatPapers(q, list) {
  if (!list.length) return `No papers found for "${q}". Try fewer or more general words.`;
  return (
    `📄 Papers for "${q}" (OpenAlex)\n\n` +
    list
      .map((p, i) => `${i + 1}. ${p.title}${p.year ? ` (${p.year})` : ""}\n${p.authors || "Unknown authors"}${p.venue ? ` · ${p.venue}` : ""} · cited ${p.cited}×\n${p.oa ? `Free PDF: ${p.oa}` : p.url}`)
      .join("\n\n")
  );
}
export function formatWiki(w) {
  return `📚 ${w.title}\n\n${w.summary}\n\nRead more: ${w.url}`;
}
export function formatBooks(q, list) {
  if (!list.length) return `No books found for "${q}".`;
  return (
    `📖 Books for "${q}" (Open Library)\n\n` +
    list.map((b, i) => `${i + 1}. ${b.title}${b.year ? ` (${b.year})` : ""}\n${b.authors || "Unknown author"}${b.editions > 1 ? ` · ${b.editions} editions` : ""}\n${b.url}`).join("\n\n")
  );
}
