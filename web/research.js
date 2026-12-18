/* StudyBridge · Library add-on (free research search + bookmarks + Telegram inbox)
   Load AFTER the main inline script and writing-tools.js:  <script src="/research.js"></script>
   Free, keyless APIs called straight from the browser (all send CORS headers):
     OpenAlex      https://api.openalex.org        scholarly papers (CC0 data)
     Wikipedia     https://<lang>.wikipedia.org    encyclopedia summaries (CC BY-SA)
     Open Library  https://openlibrary.org         books
   Results are cached in localStorage for 24 hours, so repeat searches are instant and cost nothing.
   Reuses: $, esc, S, save, toast, newId, dstr, head, filt, statsHTML, go, render, ROUTES, NAV, IC, ic,
   LANGS, CFG, Sync, sb, U, view, match, mj, tipAll. Wraps render() and loadPlan() only. */
(function () {
  "use strict";
  const root = typeof window !== "undefined" ? window : globalThis;
  if (root.__rsLoaded) return;
  root.__rsLoaded = true;

  /* ---------- pure helpers (unit-tested in tests/web.test.mjs) ---------- */
  const TTL = 24 * 3600 * 1000, CK = "sb_rc:", MAXC = 60, TIMEOUT = 10000;
  const WIKI = ["en", "ru", "zh", "fr", "es", "ar", "pt"];

  function cleanQuery(q, max) {
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    return String(q == null ? "" : q).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max || 200);
  }
  function mapWork(w) {
    w = w || {};
    const names = (w.authorships || []).map((a) => a && a.author && a.author.display_name).filter(Boolean);
    const src = w.primary_location && w.primary_location.source;
    return {
      kind: "paper",
      title: String(w.display_name || "").trim(),
      year: w.publication_year || null,
      authors: names.length > 3 ? names.slice(0, 3).join(", ") + " et al." : names.join(", "),
      venue: (src && src.display_name) || "",
      cited: w.cited_by_count || 0,
      url: w.doi || w.id || "",
      pdf: (w.open_access && w.open_access.is_oa && w.open_access.oa_url) || "",
    };
  }
  function mapBook(b) {
    b = b || {};
    return {
      kind: "book",
      title: String(b.title || "").trim(),
      authors: (b.author_name || []).slice(0, 3).join(", "),
      year: b.first_publish_year || null,
      editions: b.edition_count || 0,
      url: b.key ? "https://openlibrary.org" + b.key : "",
      cover: b.cover_i ? "https://covers.openlibrary.org/b/id/" + b.cover_i + "-S.jpg" : "",
    };
  }
  const safeUrl = (u) => (/^https:\/\//i.test(String(u || "")) ? String(u) : "");
  const wikiLang = (code) => (WIKI.indexOf(code) >= 0 ? code : "en");
  const urls = {
    papers: (q) => "https://api.openalex.org/works?search=" + encodeURIComponent(q) + "&per-page=10&select=id,display_name,publication_year,doi,cited_by_count,authorships,open_access,primary_location",
    books: (q) => "https://openlibrary.org/search.json?q=" + encodeURIComponent(q) + "&limit=10&fields=key,title,author_name,first_publish_year,edition_count,cover_i",
    wikiSearch: (q, l) => "https://" + wikiLang(l) + ".wikipedia.org/w/rest.php/v1/search/title?q=" + encodeURIComponent(q) + "&limit=5",
    wikiSummary: (key, l) => "https://" + wikiLang(l) + ".wikipedia.org/api/rest_v1/page/summary/" + encodeURIComponent(key),
  };
  const bookmarkKey = (r) => (r.kind || "x") + "|" + (r.url || r.title || "").toLowerCase();

  /* Telegram inbox rows -> notes for the Notes page. */
  function inboxToNotes(rows, today) {
    return (rows || []).filter((r) => r && (r.title || r.body)).map((r) => ({
      id: "tg" + r.id,
      title: "📱 " + String(r.title || "Saved from Telegram").slice(0, 200),
      body: String(r.body || "") + (safeUrl(r.url) ? "\n\n" + r.url : ""),
      sid: "",
      uid: "",
      date: String(r.created_at || today || "").slice(0, 10),
    }));
  }

  function cacheGet(store, key, now) {
    try {
      const raw = store.getItem(CK + key);
      if (!raw) return null;
      const v = JSON.parse(raw);
      if (!v || (now || Date.now()) - v.t > TTL) { store.removeItem(CK + key); return null; }
      return v.d;
    } catch (e) { return null; }
  }
  function cacheSet(store, key, data, now) {
    try {
      store.setItem(CK + key, JSON.stringify({ t: now || Date.now(), d: data }));
      const keys = [];
      for (let i = 0; i < store.length; i++) { const k = store.key(i); if (k && k.indexOf(CK) === 0) keys.push(k); }
      if (keys.length > MAXC) {
        keys.map((k) => { try { return [k, JSON.parse(store.getItem(k)).t]; } catch (e) { return [k, 0]; } })
          .sort((a, b) => a[1] - b[1]).slice(0, keys.length - MAXC).forEach((x) => store.removeItem(x[0]));
      }
    } catch (e) { /* storage full or blocked: caching is optional */ }
  }

  const core = { cleanQuery, mapWork, mapBook, safeUrl, wikiLang, urls, bookmarkKey, inboxToNotes, cacheGet, cacheSet, TTL };
  root.SBResearch = core;

  // Outside the app (tests), stop here.
  if (typeof document === "undefined" || typeof NAV === "undefined" || typeof render !== "function") return;

  /* ---------- network with cache + timeout ---------- */
  const store = (() => { try { localStorage.setItem("sb_rc_t", "1"); localStorage.removeItem("sb_rc_t"); return localStorage; } catch (e) { return null; } })();
  async function getJson(url) {
    const hit = store && cacheGet(store, url);
    if (hit) return hit;
    if (navigator.onLine === false) throw Error("You are offline. Connect to the internet and try again.");
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const tm = ctl && setTimeout(() => ctl.abort(), TIMEOUT);
    let r;
    try {
      r = await fetch(url, { headers: { accept: "application/json" }, signal: ctl ? ctl.signal : undefined });
    } catch (e) {
      throw Error(e && e.name === "AbortError" ? "The library service took too long to answer. Please try again." : "Could not reach the library service. Check your connection and try again.");
    } finally { if (tm) clearTimeout(tm); }
    if (r.status === 404) return null;
    if (r.status === 429) throw Error("The library service is busy. Please wait a minute and try again.");
    if (!r.ok) throw Error("The library service had a problem (" + r.status + "). Please try again.");
    const d = await r.json();
    if (store) cacheSet(store, url, d);
    return d;
  }
  const SEARCH = {
    async papers(q) { const d = await getJson(urls.papers(q)); return ((d && d.results) || []).map(mapWork).filter((x) => x.title); },
    async books(q) { const d = await getJson(urls.books(q)); return ((d && d.docs) || []).map(mapBook).filter((x) => x.title && x.url); },
    async wiki(q) {
      const lang = wikiLang(S.tgt);
      const s = await getJson(urls.wikiSearch(q, lang));
      const pages = (s && s.pages) || [];
      const out = await Promise.all(pages.slice(0, 3).map(async (p) => {
        const d = await getJson(urls.wikiSummary(p.key, lang)).catch(() => null);
        if (!d || !d.extract || d.type === "disambiguation") return null;
        return { kind: "wiki", title: d.title || p.title, summary: String(d.extract).slice(0, 1200), url: (d.content_urls && d.content_urls.desktop && d.content_urls.desktop.page) || "", lang, thumb: (d.thumbnail && d.thumbnail.source) || "" };
      }));
      return out.filter(Boolean);
    },
  };

  /* ---------- state ---------- */
  const R = { tab: "papers", q: "", res: {}, err: "", busy: false, seq: 0 };
  const saved = () => (Array.isArray(S.saved) ? S.saved : (S.saved = []));
  const isSaved = (r) => saved().some((x) => x.key === bookmarkKey(r));
  const TABS = [["papers", "Papers"], ["wiki", "Encyclopedia"], ["books", "Books"], ["saved", "Saved"]];
  const HINT = { papers: "Search 250 million academic papers (OpenAlex)", wiki: "Look up a topic in Wikipedia", books: "Find textbooks and books (Open Library)" };

  async function doSearch() {
    const q = cleanQuery(R.q);
    if (!q) return;
    const tab = R.tab, my = ++R.seq;
    R.busy = true; R.err = ""; render();
    try {
      const list = await SEARCH[tab](q);
      if (my !== R.seq) return;
      R.res[tab] = { q, list };
    } catch (e) {
      if (my !== R.seq) return;
      R.err = e.message || "Something went wrong. Please try again.";
    }
    R.busy = false;
    if (view === "lib") render();
  }

  /* ---------- view ---------- */
  const skeleton = () => '<div aria-hidden="true">' + [1, 2, 3].map(() => '<div class="card rs-sk"><i class="sk" style="width:70%"></i><i class="sk" style="width:45%"></i><i class="sk" style="width:90%"></i></div>').join("") + "</div>";
  function resultHTML(r, i) {
    const link = safeUrl(r.url), on = isSaved(r);
    const title = link ? `<a class="rs-t" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a>` : `<b class="rs-t">${esc(r.title)}</b>`;
    let meta = "", body = "";
    if (r.kind === "paper") meta = [r.authors || "Unknown authors", r.venue, r.year, "cited " + r.cited + "×"].filter(Boolean).map(esc).join(" · ");
    if (r.kind === "book") meta = [r.authors || "Unknown author", r.year, r.editions > 1 ? r.editions + " editions" : ""].filter(Boolean).map(esc).join(" · ");
    if (r.kind === "wiki") body = `<p class="rs-sum">${esc(r.summary)}</p>`;
    const pdf = safeUrl(r.pdf) ? `<a class="b g" href="${esc(r.pdf)}" target="_blank" rel="noopener noreferrer">Free PDF</a>` : "";
    return `<article class="card rs-r">${title}${meta ? `<div class="mu small">${meta}</div>` : ""}${body}<div class="rs-a">${pdf}<button class="b ${on ? "" : "g"}" data-bm="${i}" aria-pressed="${on}">${on ? "★ Saved" : "☆ Save"}</button><button class="b g" data-nt="${i}">Save to Notes</button></div></article>`;
  }
  function savedHTML() {
    const list = saved().filter(match);
    if (!list.length) return `<div class="card rs-empty">${ic("bookmark")}<h3>Nothing saved yet</h3><p class="mu">Press ☆ Save on any paper, article or book. Saved items sync with your account, so they are here on every device.</p></div>`;
    return list.map((x) => `<article class="card rs-r"><span class="mu small">${esc({ paper: "Paper", wiki: "Encyclopedia", book: "Book" }[x.kind] || "Link")} · saved ${esc(x.date)}</span>${safeUrl(x.url) ? `<a class="rs-t" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.title)}</a>` : `<b class="rs-t">${esc(x.title)}</b>`}${x.meta ? `<div class="mu small">${esc(x.meta)}</div>` : ""}<div class="rs-a"><button class="b g" data-rm="${esc(x.id)}">Remove</button></div></article>`).join("");
  }
  function vLib(m) {
    head(m, "Library", "Find papers, encyclopedia articles and books for free. Save what you need: it syncs to your account and to the Telegram bot.");
    filt(m);
    const tabs = `<div class="tabs" role="tablist">${TABS.map((t) => `<button role="tab" aria-selected="${R.tab === t[0]}" class="${R.tab === t[0] ? "on" : ""}" data-tab="${t[0]}">${t[1]}${t[0] === "saved" && saved().length ? ` (${saved().length})` : ""}</button>`).join("")}</div>`;
    const wrap = document.createElement("div");
    let body;
    if (R.tab === "saved") body = savedHTML();
    else {
      const ex = (S.subjects.length ? S.subjects.map((s) => s.name) : ["Linear algebra", "Thermodynamics", "Machine learning", "Organic chemistry"]).slice(0, 4);
      const form = `<form class="card rs-f" role="search" id="rs-form"><label class="sr" for="rs-q">${HINT[R.tab]}</label><div class="row"><input id="rs-q" type="search" maxlength="200" autocomplete="off" placeholder="${esc(HINT[R.tab])}…" value="${esc(R.q)}"><button class="b" style="flex:none" ${R.busy ? "disabled" : ""}>${R.busy ? "Searching…" : "Search"}</button></div><div class="rs-chips" aria-label="Suggestions">${ex.map((x) => `<button type="button" class="wt-chip" data-ex="${esc(x)}">${esc(x)}</button>`).join("")}</div></form>`;
      const res = R.res[R.tab];
      let out;
      if (R.busy) out = skeleton();
      else if (R.err) out = `<div class="card rs-err" role="alert"><b>Search failed.</b> ${esc(R.err)} <button class="b g" data-retry>Try again</button></div>`;
      else if (!res) out = `<div class="card rs-empty">${ic("search")}<h3>Start with a topic from your course</h3><p class="mu">Results come from free, open scholarly sources. Lecture-level summaries are also available in Translate → Explain.</p></div>`;
      else if (!res.list.length) out = `<div class="card rs-empty">${ic("search")}<h3>No results for “${esc(res.q)}”</h3><p class="mu">Try fewer words, a broader topic or another spelling.</p></div>`;
      else out = `<p class="mu small" aria-live="polite">${res.list.length} result${res.list.length === 1 ? "" : "s"} for “${esc(res.q)}”</p>` + res.list.map(resultHTML).join("");
      body = form + `<div id="rs-out" aria-busy="${R.busy}">${out}</div>`;
    }
    const bot = CFG.telegramBot ? `<div class="card rs-tg">${ic("send")}<div><b>Study in Telegram too</b><div class="mu small">Use /papers, /wiki and /book in our bot, press “Save to StudyBridge”, and it appears in your Notes here.</div></div><a class="b g" href="https://t.me/${esc(CFG.telegramBot)}" target="_blank" rel="noopener">Open @${esc(CFG.telegramBot)}</a></div>` : "";
    wrap.innerHTML = tabs + body + bot;
    m.append(wrap);

    const form = $("#rs-form", wrap);
    if (form) form.onsubmit = (e) => { e.preventDefault(); R.q = $("#rs-q", wrap).value; doSearch(); };
    wrap.onclick = (e) => {
      const b = /** @type {HTMLElement} */ (e.target).closest("button");
      if (!b) return;
      if (b.dataset.tab) { R.tab = b.dataset.tab; R.err = ""; return render(); }
      if (b.dataset.ex) { R.q = b.dataset.ex; return doSearch(); }
      if (b.dataset.retry !== undefined) return doSearch();
      const list = (R.res[R.tab] && R.res[R.tab].list) || [];
      if (b.dataset.bm) {
        const r = list[+b.dataset.bm];
        if (!r) return;
        const k = bookmarkKey(r);
        if (isSaved(r)) S.saved = saved().filter((x) => x.key !== k);
        else saved().unshift({ id: newId(), key: k, kind: r.kind, title: r.title, url: safeUrl(r.url), meta: r.kind === "paper" ? [r.authors, r.year].filter(Boolean).join(" · ") : r.kind === "book" ? [r.authors, r.year].filter(Boolean).join(" · ") : String(r.summary || "").slice(0, 140), sid: S.f.s, uid: S.f.u, date: dstr(new Date()) });
        save(); return render();
      }
      if (b.dataset.nt) {
        const r = list[+b.dataset.nt];
        if (!r) return;
        const body = r.kind === "wiki" ? r.summary : [r.authors, r.venue, r.year].filter(Boolean).join(" · ");
        S.notes.unshift({ id: newId(), title: r.title, body: body + (safeUrl(r.url) ? "\n\n" + r.url : ""), sid: S.f.s, uid: S.f.u, date: dstr(new Date()) });
        save(); return toast("Saved to Notes");
      }
      if (b.dataset.rm) { S.saved = saved().filter((x) => x.id !== b.dataset.rm); save(); return render(); }
    };
  }

  /* ---------- Telegram -> web inbox (study_inbox table) ---------- */
  let draining = false;
  async function drainInbox() {
    if (draining || typeof sb === "undefined" || !sb || !U) return;
    draining = true;
    try {
      for (let i = 0; i < 60 && Sync.st === "saving"; i++) await new Promise((r) => setTimeout(r, 250)); // let the cloud pull finish first
      const { data, error } = await sb.from("study_inbox").select("id,kind,title,body,url,created_at").order("created_at", { ascending: true }).limit(50);
      if (error || !data || !data.length) return;
      const have = new Set(S.notes.map((n) => n.id));
      const notes = inboxToNotes(data, dstr(new Date())).filter((n) => !have.has(n.id));
      notes.reverse().forEach((n) => S.notes.unshift(n));
      save();
      await sb.from("study_inbox").delete().in("id", data.map((r) => r.id));
      if (notes.length) toast(notes.length + (notes.length === 1 ? " item" : " items") + " from Telegram added to Notes");
      if (view === "nt" || view === "dash") render();
    } catch (e) { /* table not set up yet or offline: try again next time */ }
    finally { draining = false; }
  }
  if (typeof loadPlan === "function") {
    const baseLoad = window.loadPlan;
    window.loadPlan = async function () { const r = await baseLoad.apply(this, arguments); drainInbox(); return r; };
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") drainInbox(); });

  /* ---------- styles ---------- */
  const st = document.createElement("style");
  st.textContent = `.rs-f .row{align-items:center}.rs-chips{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.rs-r{padding:16px 18px}.rs-t{display:block;font:600 17px/1.35 var(--serif);color:var(--tx);text-decoration:none;margin:2px 0 4px}a.rs-t:hover{color:var(--ac);text-decoration:underline}
.rs-sum{margin:6px 0 0}.rs-a{display:flex;flex-wrap:wrap;gap:4px;margin-top:10px}.rs-a .b{margin:0 6px 0 0;padding:7px 13px;font-size:14px}
.rs-empty{text-align:center;padding:28px 18px}.rs-empty .ic{width:40px;height:40px;color:var(--mu);stroke-width:1.4}.rs-err{border-color:var(--wa)}
.rs-sk{display:grid;gap:10px}.rs-tg{display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-top:20px}.rs-tg>div{flex:1;min-width:200px}.rs-tg .ic{width:28px;height:28px;color:var(--ac)}`;
  document.head.append(st);

  /* ---------- hook into the app ---------- */
  IC.search = '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>';
  IC.send = '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4 20-7z"/>';
  IC.lib = IC.book;
  ROUTES.lib = "/library";
  if (!NAV.some((n) => n[0] === "lib")) {
    NAV.push(["lib", "lib", "Library"]);
    const after = $('#nav [data-v="nt"]');
    if (after) after.insertAdjacentHTML("afterend", `<button data-v="lib">${ic("lib")}<span>Library</span></button>`);
  }
  const baseRender = window.render;
  window.render = function () {
    if (view !== "lib") return baseRender.apply(this, arguments);
    if (typeof navOn === "function") navOn();
    if (!location.hash && location.pathname !== ROUTES[view]) history.replaceState({ v: view }, "", ROUTES[view]);
    const m = $("#main");
    m.dataset.tgt = S.tgt;
    m.innerHTML = `<div class="stats" id="stats">${statsHTML()}</div>`;
    vLib(m);
    if (!R.busy) scrollTo(0, 0);
    if (typeof tipAll === "function") tipAll();
  };
  if (location.pathname.replace(/\/+$/, "") === ROUTES.lib) view = "lib";
})();
