/* StudyBridge · Telegram Mini App support.
   Does nothing in a normal browser. Inside Telegram it:
   - matches the Telegram theme colours,
   - shows Telegram's native Back button on sub-pages,
   - signs the user in automatically (no password), and
   - links an existing StudyBridge web account when the user signs in to one.
   Load AFTER the main script and writing-tools.js. Needs https://telegram.org/js/telegram-web-app.js in <head>. */
(function () {
  "use strict";
  const BOT_URL = "https://studybridge-bot.mosesadera777.workers.dev"; // your bot Worker address
  const tg = window.Telegram && window.Telegram.WebApp;
  if (!tg || !tg.initData) return; // not opened inside Telegram

  document.documentElement.classList.add("in-telegram");
  try { tg.ready(); tg.expand(); if (tg.disableVerticalSwipes) tg.disableVerticalSwipes(); } catch (e) {}

  /* ---- 1. Theme ---- */
  function theme() {
    const p = tg.themeParams || {}, r = document.documentElement.style;
    const set = (k, v) => { if (v) r.setProperty(k, v); };
    const accent = p.button_color || p.link_color;
    set("--bg", p.secondary_bg_color || p.bg_color);
    set("--sf", p.section_bg_color || p.bg_color);
    set("--tx", p.text_color);
    set("--mu", p.hint_color);
    set("--ac", accent);
    set("--on", p.button_text_color);
    set("--bd", p.section_separator_color || (p.hint_color ? `color-mix(in srgb, ${p.hint_color} 30%, transparent)` : ""));
    if (accent) set("--ac2", `color-mix(in srgb, ${accent} 18%, ${p.section_bg_color || p.bg_color || "transparent"})`);
    if (tg.colorScheme) r.colorScheme = tg.colorScheme;
    try { tg.setHeaderColor("secondary_bg_color"); tg.setBackgroundColor("secondary_bg_color"); } catch (e) {}
  }
  theme();
  tg.onEvent("themeChanged", theme);

  /* ---- 2. Native Back button on sub-pages ---- */
  const hasBack = () => { try { return tg.isVersionAtLeast("6.1") && !!tg.BackButton; } catch (e) { return false; } };
  function syncBack() {
    if (!hasBack()) return;
    const signedIn = typeof U !== "undefined" && !!U;
    const sub = typeof view !== "undefined" && view !== "dash";
    if (signedIn && sub) tg.BackButton.show(); else tg.BackButton.hide();
  }
  if (hasBack()) {
    tg.BackButton.onClick(() => { if (typeof go === "function") go("dash"); });
    const baseRender = window.render;
    window.render = function () {
      const out = baseRender.apply(this, arguments);
      syncBack();
      return out;
    };
  }

  /* ---- 3. Sign-in and account linking ---- */
  const say = (t) => { try { if (typeof toast === "function") return toast(t); tg.showAlert(t); } catch (e) {} };

  async function post(path, body, token) {
    const r = await fetch(BOT_URL + path, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
      body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.error || "Request failed"); e.status = r.status; throw e; }
    return d;
  }

  async function linkAccount(session) {
    const u = session && session.user;
    if (!u || (u.user_metadata && u.user_metadata.source === "telegram")) return; // hidden Telegram account: nothing to link
    const key = "tg_linked_" + u.id;
    try { if (sessionStorage.getItem(key)) return; } catch (e) {}
    try {
      const r = await post("/api/telegram/link", { initData: tg.initData }, session.access_token);
      try { sessionStorage.setItem(key, "1"); } catch (e) {}
      if (typeof loadPlan === "function") loadPlan();
      say(r.merged_plan ? "Telegram linked. Your plan was added to this account." : "Telegram linked to this account.");
    } catch (e) {
      if (e.status === 409) { try { sessionStorage.setItem(key, "1"); } catch (x) {} say(e.message); }
      // other errors: stay quiet, it will try again next time the app opens
    }
  }

  const waitFor = (fn, ms) => new Promise((res) => {
    const t0 = Date.now();
    (function tick() { const v = fn(); if (v) return res(v); if (Date.now() - t0 > ms) return res(null); setTimeout(tick, 100); })();
  });

  (async function start() {
    const client = await waitFor(() => (typeof sb !== "undefined" ? sb : null), 10000);
    if (!client) return;
    client.auth.onAuthStateChange((ev, s) => { if (s && ev === "SIGNED_IN") linkAccount(s); syncBack(); });
    const { data } = await client.auth.getSession();
    if (data && data.session) return linkAccount(data.session);          // already signed in: just make sure it is linked
    try {
      const r = await post("/api/telegram/auth", { initData: tg.initData });
      const { error } = await client.auth.verifyOtp({ token_hash: r.token_hash, type: r.type || "magiclink" });
      if (error) throw error;                                            // the app's own listener now shows the dashboard
    } catch (e) {
      say("Automatic sign-in did not work. Please sign in with your email.");
    }
  })();
})();
