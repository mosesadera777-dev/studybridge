// End-to-end test with fake Telegram, Supabase and AI servers. Run: node test/run.mjs
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import worker from "../src/index.js";
import { validateInitData } from "../src/auth.js";
import { docxToText } from "../src/files.js";
import { _resetRateLimits } from "../src/security.js";
import { _clearResourceCache } from "../src/resources.js";
import { runDailyAlerts } from "../src/alerts.js";

let pass = 0, fail = 0;
const ok = (c, name) => { if (c) pass++; else { fail++; console.log("  FAIL:", name); } };

// ---------- fake backends ----------
const TOKEN = "123456:AAHtest_token_value_abcdefghijklmnopq", SECRET = "whsec_test_secret_123";
const db = { links: [], ents: [], lec: [], tool: [], pay: [], users: [], inbox: [], state: [] };
let extCalls = [];
let tgCalls = [], aiCalls = [], uid = 0;
const bytes = readFileSync(new URL("./sample.docx", import.meta.url));
const J = (o, s = 200) => (s === 204 ? new Response(null, { status: 204 }) : new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } }));

globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  const body = init.body && typeof init.body === "string" ? JSON.parse(init.body) : init.body;
  if (url.includes("api.telegram.org/file/")) return new Response(bytes);
  if (url.includes("api.telegram.org/bot")) {
    const method = url.split("/").pop();
    tgCalls.push({ method, body });
    if (globalThis.TG_429 && method === "sendMessage") { globalThis.TG_429 = false; return J({ ok: false, error_code: 429, description: "Too Many Requests: retry after 1", parameters: { retry_after: 1 } }, 429); }
    if (method === "getFile") return J({ ok: true, result: { file_path: "docs/x", file_size: 100 } });
    return J({ ok: true, result: { message_id: 1 } });
  }
  if (url.includes("api.anthropic.com")) {
    const text = JSON.stringify([body.system, body.messages]);
    aiCalls.push(text);
    let out = "TRANSLATED TEXT";
    if (/oral defense/i.test(text)) out = JSON.stringify({ items: [1, 2, 3].map((i) => ({ q: `Q${i}?`, a: `A${i}.`, hint: `H${i}` })) });
    else if (/multiple-choice/i.test(text)) out = JSON.stringify({ questions: [1, 2, 3].map((i) => ({ question: `Quiz ${i}?`, options: ["a", "b", "c", "d"], correct: 1, explanation: "because" })) });
    else if (/Solve the problem/i.test(text)) out = "Step 1: x=2\nRule: ...\nAnswer: 2";
    if (globalThis.AI_FAIL) return J({ error: { message: "boom" } }, 500);
    return J({ content: [{ type: "text", text: out }] });
  }
  if (url.includes("api.openai.com")) return new Response(new Uint8Array([1, 2, 3]));
  // ----- free study APIs -----
  if (url.includes("api.openalex.org")) {
    extCalls.push(url);
    return J({ results: [{ id: "https://openalex.org/W1", display_name: "Attention Is All You Need", publication_year: 2017, doi: "https://doi.org/10.x/y", cited_by_count: 100000, authorships: [{ author: { display_name: "A. Vaswani" } }], open_access: { is_oa: true, oa_url: "https://arxiv.org/pdf/1706.03762" }, primary_location: { source: { display_name: "NeurIPS" } } }] });
  }
  if (url.includes("wikipedia.org/w/rest.php")) { extCalls.push(url); return J({ pages: /zzzz/.test(url) ? [] : [{ key: "Fourier_transform", title: "Fourier transform" }] }); }
  if (url.includes("wikipedia.org/api/rest_v1/page/summary")) { extCalls.push(url); return J({ title: "Fourier transform", extract: "A Fourier transform decomposes a function into frequencies.", content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Fourier_transform" } } }); }
  if (url.includes("openlibrary.org/search.json")) { extCalls.push(url); return J({ docs: [{ key: "/works/OL1W", title: "Linear Algebra Done Right", author_name: ["Sheldon Axler"], first_publish_year: 1995, edition_count: 12 }] }); }
  // ----- Supabase -----
  const u = new URL(url), p = u.pathname, q = u.searchParams, m = (init.method || "GET").toUpperCase();
  const eq = (k) => (q.get(k) || "").replace(/^eq\./, "");
  if (p === "/auth/v1/admin/users" && m === "POST") {
    if (db.users.find((x) => x.email === body.email)) return J({ msg: "exists" }, 422);
    const user = { id: `u${++uid}`, email: body.email, user_metadata: body.user_metadata }; db.users.push(user); return J(user);
  }
  if (p.startsWith("/auth/v1/admin/users/")) return J(db.users.find((x) => x.id === p.split("/").pop()) || {}, 200);
  if (p === "/auth/v1/admin/generate_link") return J({ hashed_token: "HASH_" + body.email });
  if (p === "/auth/v1/user") { const t = (init.headers.Authorization || "").replace("Bearer ", ""); const x = db.users.find((u2) => "tok_" + u2.id === t); return x ? J(x) : J({ msg: "bad" }, 401); }
  if (p === "/rest/v1/telegram_links") {
    // simulate a database where the v1.1 migration was never run
    if (globalThis.OLD_SCHEMA) {
      const sel = q.get("select") || "", keys = body ? Object.keys(body) : [];
      const missing = ["last_output", "last_output_title", "last_output_kind", "last_output_url", "alerts", "last_alert_on"].find((c) => keys.includes(c) || sel.split(",").includes(c));
      if (missing) return J({ code: "PGRST204", message: `Could not find the '${missing}' column of 'telegram_links' in the schema cache` }, 400);
    }
    if (m === "GET") {
      if (q.get("alerts")) return J(db.links.filter((l) => l.alerts && l.user_id));
      if (q.get("telegram_id")) return J(db.links.filter((l) => String(l.telegram_id) === eq("telegram_id")));
      return J(db.links.filter((l) => l.user_id === eq("user_id")).map((l) => ({ telegram_id: l.telegram_id })));
    }
    if (m === "POST") { let l = db.links.find((x) => x.telegram_id === body.telegram_id); if (!l) { l = { native_lang: "en", target_lang: "ru", pending: null, last_material: null }; db.links.push(l); } Object.assign(l, body); return J([l]); }
    if (m === "PATCH") { const l = db.links.find((x) => String(x.telegram_id) === eq("telegram_id")); Object.assign(l, body); return J([l]); }
  }
  if (p === "/rest/v1/study_inbox" && globalThis.NO_GRANT) return J({ code: "42501", message: "permission denied for table study_inbox" }, 401);
  if (p === "/rest/v1/study_inbox" && m === "GET") return globalThis.OLD_SCHEMA ? J({ code: "PGRST205", message: "Could not find the table 'public.study_inbox' in the schema cache" }, 404) : J([]);
  if (p === "/rest/v1/study_inbox") {
    if (m === "POST") { db.inbox.push({ ...body }); return J(null, 201); }
    if (m === "PATCH") { db.inbox.filter((x) => x.user_id === decodeURIComponent(eq("user_id"))).forEach((x) => (x.user_id = body.user_id)); return J(null, 204); }
  }
  if (p === "/rest/v1/user_state" && q.get("select") === "user_id") return J([]);
  if (p === "/rest/v1/user_state") {
    const one = eq("user_id");
    if (one && !one.startsWith("in.")) return J(db.state.filter((r) => r.user_id === decodeURIComponent(one)).map((r) => ({ items: r.data.items })));
    const ids = (q.get("user_id") || "").replace(/^in\.\(|\)$/g, "").split(",").map((x) => x.replace(/"/g, ""));
    return J(db.state.filter((r) => ids.includes(r.user_id)).map((r) => ({ user_id: r.user_id, items: r.data.items })));
  }
  if (p === "/rest/v1/entitlements") {
    if (m === "GET") return J(db.ents.filter((e) => e.user_id === eq("user_id")));
    let e = db.ents.find((x) => x.user_id === body.user_id); if (!e) { e = {}; db.ents.push(e); } Object.assign(e, body); return J([e]);
  }
  if (p === "/rest/v1/rpc/claim_lecture") {
    const { p_user, p_week, p_lecture, p_limit } = body;
    if (db.lec.find((x) => x.u === p_user && x.w === p_week && x.l === p_lecture)) return J(2);
    if (db.lec.filter((x) => x.u === p_user && x.w === p_week).length >= p_limit) return J(0);
    db.lec.push({ u: p_user, w: p_week, l: p_lecture }); return J(1);
  }
  if (p === "/rest/v1/lecture_usage" && m === "DELETE") { const l = decodeURIComponent(eq("lecture_id")); db.lec = db.lec.filter((x) => !(x.u === eq("user_id") && x.l === l)); return J(null, 204); }
  if (p === "/rest/v1/rpc/bump_tool_usage") { let t = db.tool.find((x) => x.u === body.p_user); if (!t) { t = { u: body.p_user, runs: 0 }; db.tool.push(t); } if (t.runs >= body.p_limit) return J(-1); return J(++t.runs); }
  if (p === "/rest/v1/rpc/refund_tool_usage") { const t = db.tool.find((x) => x.u === body.p_user); if (t) t.runs = Math.max(0, t.runs - 1); return J(null, 204); }
  if (p === "/rest/v1/telegram_payments") {
    if (m === "POST") { if (db.pay.find((x) => x.charge_id === body.charge_id)) return J([]); db.pay.push({ ...body }); return J([body]); }
    if (m === "GET") return J(db.pay.filter((x) => x.charge_id === eq("charge_id")));
    if (m === "PATCH") { db.pay.find((x) => x.charge_id === eq("charge_id")).status = body.status; return J(null, 204); }
  }
  throw new Error("Unmocked fetch: " + m + " " + url);
};

const env = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_WEBHOOK_SECRET: SECRET, AI_API_KEY: "k", SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_x", WEB_APP_URL: "https://studybridge-6bd.pages.dev" };
const jobs = [];
const ctx = { waitUntil: (p) => jobs.push(p) };
const send = async (update, e = env) => { const r = await worker.fetch(new Request("https://b/telegram", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": SECRET }, body: JSON.stringify(update) }), e, ctx); await Promise.all(jobs.splice(0)); return r; };
let mid = 0;
const U = (id, extra = {}) => ({ id, first_name: "Test" + id, language_code: "en", ...extra });
const say = (from, text, extra = {}) => send({ update_id: ++mid, message: { message_id: ++mid, from, chat: { id: from.id, type: "private" }, text, ...extra } });
const press = (from, data) => send({ update_id: ++mid, callback_query: { id: "cb" + mid, from, data, message: { message_id: 5, chat: { id: from.id, type: "private" } } } });
const sent = (re) => tgCalls.filter((c) => c.method === "sendMessage" && re.test(c.body.text));
const reset = () => { tgCalls = []; aiCalls = []; };
const LONG = (n) => `Lecture ${n}: ` + "The derivative measures change. ".repeat(10);

// ---------- 1. webhook security ----------
{
  const r = await worker.fetch(new Request("https://b/telegram", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "wrong" }, body: "{}" }), env, ctx);
  ok(r.status === 403, "webhook rejects a wrong secret");
}

// ---------- 2. /start ----------
const A = U(1001);
await say(A, "/start");
{
  const s = sent(/Welcome to StudyBridge/)[0];
  ok(!!s, "/start sends welcome");
  const kbd = JSON.stringify(s.body.reply_markup);
  ok(kbd.includes('"web_app":{"url":"https://studybridge-6bd.pages.dev"}'), "/start has Mini App button");
  ok(!kbd.includes('"callback_data":"plans"') && /free and unlimited/.test(s.body.text), "/start says everything is free, no plans button");
}

// ---------- 3. /language ----------
reset();
await say(A, "/language");
ok(sent(/Step 1 of 2/).length === 1, "language step 1");
await press(A, "nl:fr"); ok(sent(/Step 2 of 2/).length === 1, "language step 2");
await press(A, "sl:fr"); ok(sent(/Pick a different/).length === 0 && tgCalls.some((c) => c.method === "answerCallbackQuery" && /different/.test(c.body.text || "")), "same language rejected");
await press(A, "sl:ar"); ok(sent(/Native language: French/).length === 1 && db.links.find((l) => l.telegram_id === 1001).target_lang === "ar", "languages saved");
await press(A, "nl:en"); await press(A, "sl:ru");

// ---------- 4. everything free: unlimited lectures ----------
reset();
for (let i = 1; i <= 4; i++) await say(A, LONG(i));
ok(sent(/TRANSLATED TEXT/).length === 4, "4 different lectures in a row all translated (no weekly limit)");
ok(sent(/free lecture|upgrade|Pro Student/i).length === 0, "no limit notes or upgrade prompts");
ok(aiCalls.some((c) => /Translate into English/.test(c) && /Russian/.test(c)), "uses native/study languages");
const B = U(1002);
globalThis.AI_FAIL = true; reset();
await say(B, LONG(9));
ok(sent(/Something went wrong/).length === 1, "AI failure is reported");
globalThis.AI_FAIL = false; reset();
await say(B, LONG(10));
ok(sent(/TRANSLATED TEXT/).length === 1, "works again after a failed run");

// ---------- 5. everything free: unlimited tool runs ----------
reset();
for (let i = 1; i <= 8; i++) await say(A, `solve x+${i}=5`);
ok(sent(/Step 1: x=2/).length === 8, "8 maths runs in a row allowed (no daily limit)");
ok(aiCalls.some((c) => /Keep every formula|LaTeX/.test(c)), "maths prompt keeps LaTeX");
ok(db.lec.length === 0 && db.tool.length === 0, "no usage counters are written");

// ---------- 6. Word upload ----------
reset();
const C = U(1003);
await say(C, "", { text: undefined, document: { file_id: "f1", file_unique_id: "uq1", file_name: "lecture.docx", mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", file_size: 100 } });
ok(sent(/TRANSLATED TEXT/).length === 1 && aiCalls.some((c) => c.includes("Lecture on limits & series") && c.includes("$f(x)=x^2$")), "Word file read, formulas passed through unchanged");

// ---------- 7. /oral, /quiz and audio for everyone ----------
reset(); await say(A, "/oral");
ok(sent(/Oral Defense practice/).length === 1 && sent(/Audio pronunciation is not switched on/).length === 1, "/oral works for every student; no audio key -> text + notice");
const withTts = { ...env, TTS_API_KEY: "t" };
reset();
await send({ update_id: ++mid, message: { message_id: ++mid, from: A, chat: { id: 1001, type: "private" }, text: "/oral" } }, withTts);
ok(tgCalls.filter((c) => c.method === "sendAudio").length === 3, "3 audio files sent when audio key is set");
reset(); await say(A, "/quiz");
{
  const polls = tgCalls.filter((c) => c.method === "sendPoll");
  ok(polls.length === 3 && polls[0].body.type === "quiz" && polls[0].body.correct_option_id === 1 && polls[0].body.options.length === 4, "/quiz sends 3 quiz polls");
}

// ---------- 8. no payments while StudyBridge is free ----------
reset(); await say(A, "/upgrade");
ok(sent(/100% free/).length === 1 && !tgCalls.some((c) => c.method === "sendInvoice"), "/upgrade explains it is free, no invoice");
reset(); await say(A, "/plan");
ok(sent(/100% free/).length === 1, "/plan explains it is free");
reset(); await press(A, "buy:pro");
ok(sent(/100% free/).length === 1 && !tgCalls.some((c) => c.method === "sendInvoice"), "old buy button sends no invoice");
reset(); await press(A, "plans");
ok(sent(/100% free/).length === 1, "old plans button explains it is free");
reset(); await send({ update_id: ++mid, pre_checkout_query: { id: "pc1", from: A, currency: "XTR", total_amount: 380, invoice_payload: "pro:1001" } });
ok(tgCalls.find((c) => c.method === "answerPreCheckoutQuery").body.ok === false, "stray pre_checkout is refused, nothing charged");
reset(); await say(A, undefined, { text: undefined, successful_payment: { currency: "XTR", total_amount: 380, invoice_payload: "pro:1001", telegram_payment_charge_id: "ch1" } });
ok(sent(/did not need to pay/).length === 1 && db.ents.length === 0, "unexpected payment gets a refund offer, grants nothing");

// ---------- 10. writing tools ----------
reset();
const D = U(1004);
await press(D, "wt:humanize"); await say(D, "This is some text that sounds very robotic indeed and needs help.");
ok(sent(/TRANSLATED TEXT/).length === 1 && aiCalls.some((c) => /sounds natural and human/.test(c)), "writing tool runs on next message");

// ---------- 11. initData + Mini App API ----------
const mkInit = (user, age = 0, tok = TOKEN) => {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000) - age), query_id: "AAH", user: JSON.stringify(user) });
  const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(tok).digest();
  p.set("hash", createHmac("sha256", secret).update(dcs).digest("hex"));
  return p.toString();
};
ok((await validateInitData(mkInit(U(7)), TOKEN)).user.id === 7, "valid initData accepted");
for (const [name, init] of [["tampered", mkInit(U(7)).replace("Test7", "Evil")], ["wrong bot token", mkInit(U(7), 0, "999:OTHER")], ["expired", mkInit(U(7), 7200)], ["empty", ""]]) {
  let bad = false; try { await validateInitData(init, TOKEN); } catch (e) { bad = e.status === 401 || e.status === 400; }
  ok(bad, `initData ${name} rejected`);
}
const api = (path, body, headers = {}) => worker.fetch(new Request("https://b" + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), env, ctx);
{
  const r = await api("/api/telegram/auth", { initData: mkInit(U(2001)) }); const d = await r.json();
  ok(r.status === 200 && d.token_hash && d.type === "magiclink", "Mini App auto-login returns sign-in token");
  ok(r.headers.get("access-control-allow-origin") === "https://studybridge-6bd.pages.dev", "CORS limited to the site");
  const bad = await api("/api/telegram/auth", { initData: mkInit(U(2001)).replace("Test2001", "Evil") }); ok(bad.status === 401, "forged login rejected");
  // linking: Telegram user 2001 has a hidden account; link it to a web account
  db.users.push({ id: "web1", email: "me@example.com", user_metadata: {} });
  const noTok = await api("/api/telegram/link", { initData: mkInit(U(2001)) }); ok(noTok.status === 401, "link needs a web session");
  const l = await api("/api/telegram/link", { initData: mkInit(U(2001)) }, { authorization: "Bearer tok_web1" }); const ld = await l.json();
  ok(l.status === 200 && ld.linked === true && db.links.find((x) => x.telegram_id === 2001).user_id === "web1", "web account linked");
  const again = await api("/api/telegram/auth", { initData: mkInit(U(2001)) }); const ad = await again.json();
  ok(ad.email === "me@example.com", "after linking, Telegram signs into the web account");
  db.users.push({ id: "web2", email: "other@example.com", user_metadata: {} });
  const twice = await api("/api/telegram/link", { initData: mkInit(U(2002)) }, { authorization: "Bearer tok_web1" });
  ok(twice.status === 409, "one web account cannot link to two Telegram accounts");
}

// ---------- 12. v1.1: help, research lookups, /save sync, deadlines, alerts ----------
_resetRateLimits(); _clearResourceCache();
const E = U(3001);
reset(); await say(E, "/help");
ok(sent(/StudyBridge commands/).length === 1 && sent(/\/papers/).length === 1, "/help lists all commands");
reset(); await say(E, "/papers transformers attention");
ok(sent(/Attention Is All You Need \(2017\)/).length === 1 && sent(/Free PDF: https:\/\/arxiv/).length === 1, "/papers returns OpenAlex results");
ok(JSON.stringify(tgCalls.at(-1).body.reply_markup).includes('"callback_data":"save"'), "results have a Save button");
reset(); await say(E, "/papers transformers attention");
ok(extCalls.filter((u) => u.includes("openalex")).length === 1, "repeat search served from cache");
reset(); await say(E, "/wiki");
ok(sent(/Which topic/).length === 1, "/wiki without a topic asks for one");
await say(E, "fourier transform");
ok(sent(/decomposes a function/).length === 1, "pending /wiki answered by next message");
reset(); await say(E, "/wiki zzzz");
ok(sent(/could not find an article/).length === 1, "/wiki not found handled");
reset(); await say(E, "/book linear algebra");
ok(sent(/Linear Algebra Done Right \(1995\)/).length === 1, "/book returns Open Library results");
reset(); await press(E, "save");
{
  const link = db.links.find((l) => l.telegram_id === 3001);
  ok(db.inbox.length === 1 && db.inbox[0].user_id === link.user_id && db.inbox[0].kind === "book" && db.inbox[0].body.includes("Axler"), "Save button stores the last answer in study_inbox");
  ok(sent(/Saved/).length === 1, "save confirmed");
}
reset(); await say(U(3002), "/save");
ok(sent(/nothing to save yet/).length === 1, "/save with nothing to save");
// /deadlines and alerts read the website's timetable
{
  const link = db.links.find((l) => l.telegram_id === 3001);
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  db.state.push({ user_id: link.user_id, data: { items: [{ name: "Physics", type: "exam", date: day(1) }, { name: "Essay", type: "assignment", date: day(5) }, { name: "Old", type: "exam", date: day(-2) }] } });
  reset(); await say(E, "/deadlines");
  ok(sent(/Physics – tomorrow/).length === 1 && sent(/Essay – in 5 days/).length === 1 && sent(/Old/).length === 0, "/deadlines shows upcoming web deadlines");
  reset(); await say(E, "/alerts");
  ok(link.alerts === true && sent(/reminders are ON/).length === 1, "/alerts turns reminders on");
  reset(); const r1 = await runDailyAlerts(env);
  ok(r1.sent === 1 && sent(/Exam: Physics – tomorrow/).length === 1 && sent(/Essay/).length === 0, "daily alert sent for tomorrow, not for day 5");
  reset(); const r2 = await runDailyAlerts(env);
  ok(r2.sent === 0 && tgCalls.length === 0, "alert not sent twice on the same day");
  reset(); await say(E, "/alerts off");
  ok(link.alerts === false, "/alerts off");
}
reset(); await say(E, "/cancel");
ok(sent(/cancelled/).length === 1, "/cancel");
// rate limiting: a flood from one user is dropped
_resetRateLimits(); reset();
const F = U(3003);
for (let i = 0; i < 35; i++) await say(F, "/plan");
ok(sent(/100% free/).length === 30, "more than 30 updates a minute from one user are dropped");
_resetRateLimits();
// webhook hardening
{
  const r = await worker.fetch(new Request("https://b/telegram", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": SECRET }, body: "{" }), env, ctx);
  ok(r.status === 400, "malformed JSON rejected");
  const r2 = await worker.fetch(new Request("https://b/telegram", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "" }, body: "{}" }), { ...env, TELEGRAM_WEBHOOK_SECRET: "" }, ctx);
  ok(r2.status === 503, "missing webhook secret fails closed");
  const r3 = await worker.fetch(new Request("https://b/telegram", { method: "GET" }), env, ctx);
  ok(r3.status === 405, "GET on webhook refused");
  const big = await worker.fetch(new Request("https://b/telegram", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": SECRET, "content-length": String(2 * 1024 * 1024) }, body: "{}" }), env, ctx);
  ok(big.status === 413, "oversized update refused");
  const h = await worker.fetch(new Request("https://b/health"), env, ctx); const hd = await h.json();
  ok(h.status === 200 && hd.ok === true && !JSON.stringify(hd).includes(TOKEN), "health check reports config without secrets");
  const nf = await api("/api/telegram/nope", {});
  ok(nf.status === 404, "unknown API path is 404");
  const noInit = await api("/api/telegram/auth", { initData: 5 });
  ok(noInit.status === 400, "API validates initData type");
}

// ---------- 12b. v1.2 reliability ----------
{
  _resetRateLimits();
  // a database without the v1.1 columns: answers are still delivered
  globalThis.OLD_SCHEMA = true; reset();
  const G = U(4004);
  await say(G, LONG(77));
  ok(sent(/TRANSLATED TEXT/).length === 1 && sent(/Something went wrong|being set up/).length === 0, "old database schema: lecture translation still delivered");
  reset(); await say(G, "/papers transformers");
  ok(sent(/Attention Is All You Need/).length === 1, "old database schema: /papers still answers");
  const h = await worker.fetch(new Request("https://b/health?deep=1"), env, ctx); const hd = await h.json();
  ok(hd.ok === false && hd.problems.some((x) => /v1.1 columns/.test(x)) && hd.problems.some((x) => /study_inbox/.test(x)) && hd.problems.every((x) => !x.includes(TOKEN)), "deep health names the missing migration");
  globalThis.OLD_SCHEMA = false;
  const h2 = await worker.fetch(new Request("https://b/health?deep=1"), env, ctx); const hd2 = await h2.json();
  ok(hd2.ok === true && hd2.database === "ok", "deep health ok when the schema is complete");
  globalThis.NO_GRANT = true;
  const h3 = await worker.fetch(new Request("https://b/health?deep=1"), env, ctx); const hd3 = await h3.json();
  globalThis.NO_GRANT = false;
  ok(hd3.ok === false && hd3.problems.some((x) => /study_inbox/.test(x) && /service_role has no access/.test(x) && !/SUPABASE_SERVICE_ROLE_KEY/.test(x)), "deep health: missing table grants point to the SQL file, not the key");
  const hb = await worker.fetch(new Request("https://b/health"), { ...env, TELEGRAM_WEBHOOK_SECRET: "short" }, ctx); const hbd = await hb.json();
  ok(hbd.problems.some((x) => /TELEGRAM_WEBHOOK_SECRET must be/.test(x)), "health flags a webhook secret Telegram would reject");
  // Telegram 429: retried once, message still arrives
  globalThis.TG_429 = true; reset();
  await say(G, "/help");
  ok(sent(/StudyBridge commands/).length === 2, "Telegram 429 is retried after retry_after (first try refused, second delivered)");
  // CORS: an extra allowed origin is reflected, an unknown one is not
  const envO = { ...env, ALLOWED_ORIGINS: "https://study.example.com" };
  const pre1 = await worker.fetch(new Request("https://b/api/telegram/auth", { method: "OPTIONS", headers: { origin: "https://study.example.com" } }), envO, ctx);
  const pre2 = await worker.fetch(new Request("https://b/api/telegram/auth", { method: "OPTIONS", headers: { origin: "https://evil.example" } }), envO, ctx);
  ok(pre1.headers.get("access-control-allow-origin") === "https://study.example.com" && pre2.headers.get("access-control-allow-origin") === "https://studybridge-6bd.pages.dev", "CORS allows only configured origins");
}

// ---------- 13. docx parser ----------
ok((await docxToText(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))).includes("Lecture on limits & series"), "docx text extracted");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
