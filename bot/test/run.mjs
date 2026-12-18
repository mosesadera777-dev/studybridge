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
const TOKEN = "123456:TESTTOKEN", SECRET = "whsec_test";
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
    if (m === "GET") {
      if (q.get("alerts")) return J(db.links.filter((l) => l.alerts && l.user_id));
      if (q.get("telegram_id")) return J(db.links.filter((l) => String(l.telegram_id) === eq("telegram_id")));
      return J(db.links.filter((l) => l.user_id === eq("user_id")).map((l) => ({ telegram_id: l.telegram_id })));
    }
    if (m === "POST") { let l = db.links.find((x) => x.telegram_id === body.telegram_id); if (!l) { l = { native_lang: "en", target_lang: "ru", pending: null, last_material: null }; db.links.push(l); } Object.assign(l, body); return J([l]); }
    if (m === "PATCH") { const l = db.links.find((x) => String(x.telegram_id) === eq("telegram_id")); Object.assign(l, body); return J([l]); }
  }
  if (p === "/rest/v1/study_inbox") {
    if (m === "POST") { db.inbox.push({ ...body }); return J(null, 201); }
    if (m === "PATCH") { db.inbox.filter((x) => x.user_id === decodeURIComponent(eq("user_id"))).forEach((x) => (x.user_id = body.user_id)); return J(null, 204); }
  }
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
const PRO = new Date(Date.now() + 5 * 86400000).toISOString();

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
  ok(kbd.includes('"callback_data":"plans"'), "/start has plans button");
}

// ---------- 3. /language ----------
reset();
await say(A, "/language");
ok(sent(/Step 1 of 2/).length === 1, "language step 1");
await press(A, "nl:fr"); ok(sent(/Step 2 of 2/).length === 1, "language step 2");
await press(A, "sl:fr"); ok(sent(/Pick a different/).length === 0 && tgCalls.some((c) => c.method === "answerCallbackQuery" && /different/.test(c.body.text || "")), "same language rejected");
await press(A, "sl:ar"); ok(sent(/Native language: French/).length === 1 && db.links.find((l) => l.telegram_id === 1001).target_lang === "ar", "languages saved");
await press(A, "nl:en"); await press(A, "sl:ru");

// ---------- 4. free plan: 1 lecture per week ----------
reset();
await say(A, LONG(1));
ok(sent(/TRANSLATED TEXT/).length === 1, "first lecture translated");
ok(sent(/free lecture for this week/).length === 1, "free-lecture note shown");
ok(aiCalls.some((c) => /Translate into English/.test(c) && /Russian/.test(c)), "uses native/study languages");
reset();
await say(A, LONG(2));
ok(sent(/used your 1 free lecture/).length === 1 && aiCalls.length === 0, "second lecture blocked, no AI cost");
reset();
await say(A, LONG(1));
ok(sent(/TRANSLATED TEXT/).length === 1, "same lecture again is free");
// failed AI run does not use the allowance
const B = U(1002);
globalThis.AI_FAIL = true; reset();
await say(B, LONG(9));
ok(sent(/Something went wrong/).length === 1, "AI failure is reported");
globalThis.AI_FAIL = false; reset();
await say(B, LONG(10));
ok(sent(/TRANSLATED TEXT/).length === 1, "failed run did not use the free lecture");

// ---------- 5. free plan: 5 tool runs per day ----------
reset();
for (let i = 1; i <= 5; i++) await say(A, `solve x+${i}=5`);
ok(sent(/Step 1: x=2/).length === 5, "5 maths runs allowed");
await say(A, "solve x+9=5");
ok(sent(/used your 5 free tool runs/).length === 1, "6th run blocked");
ok(aiCalls.some((c) => /Keep every formula|LaTeX/.test(c)), "maths prompt keeps LaTeX");

// ---------- 6. Word upload ----------
reset();
const C = U(1003);
await say(C, "", { text: undefined, document: { file_id: "f1", file_unique_id: "uq1", file_name: "lecture.docx", mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", file_size: 100 } });
ok(sent(/TRANSLATED TEXT/).length === 1 && aiCalls.some((c) => c.includes("Lecture on limits & series") && c.includes("$f(x)=x^2$")), "Word file read, formulas passed through unchanged");

// ---------- 7. /oral and /quiz gating ----------
reset();
await say(A, "/oral");
ok(sent(/part of the Pro Student Plan/).length === 1, "/oral locked on Free");

// ---------- 8. payments ----------
reset();
await press(A, "buy:pro");
{
  const inv = tgCalls.find((c) => c.method === "sendInvoice").body;
  ok(inv.currency === "XTR" && inv.prices.length === 1 && inv.prices[0].amount === 380 && !("provider_token" in inv), "Pro invoice: XTR, 380 Stars, no provider token");
  ok(inv.payload === "pro:1001" && inv.title.length <= 32, "payload and title valid");
}
reset();
await press(A, "buy:cram");
ok(tgCalls.find((c) => c.method === "sendInvoice").body.prices[0].amount === 800, "Cram invoice is 800 Stars");

const pre = (o) => send({ update_id: ++mid, pre_checkout_query: { id: "pc1", from: A, currency: "XTR", total_amount: 380, invoice_payload: "pro:1001", ...o } });
reset(); await pre({});
ok(tgCalls.find((c) => c.method === "answerPreCheckoutQuery").body.ok === true, "pre_checkout ok");
reset(); await pre({ total_amount: 1 });
ok(tgCalls.find((c) => c.method === "answerPreCheckoutQuery").body.ok === false, "pre_checkout wrong amount refused");
reset(); await pre({ invoice_payload: "pro:999" });
ok(tgCalls.find((c) => c.method === "answerPreCheckoutQuery").body.ok === false, "pre_checkout other user refused");

const pay = (charge, tier = "pro", amount = 380) => say(A, undefined, { text: undefined, successful_payment: { currency: "XTR", total_amount: amount, invoice_payload: `${tier}:1001`, telegram_payment_charge_id: charge } });
reset(); await pay("ch1");
{
  const link = db.links.find((l) => l.telegram_id === 1001);
  const ent = db.ents.find((e) => e.user_id === link.user_id);
  const days = (Date.parse(ent.pro_until) - Date.now()) / 86400000;
  ok(ent.plan === "pro" && days > 29.9 && days < 30.1, "Pro granted for 30 days");
  ok(sent(/is active until/).length === 1, "payment confirmation sent");
  ok(db.pay[0].status === "granted", "payment marked granted");
}
reset(); await pay("ch1");
{
  const ent = db.ents.find((e) => e.user_id === db.links.find((l) => l.telegram_id === 1001).user_id);
  ok(Math.round((Date.parse(ent.pro_until) - Date.now()) / 86400000) === 30 && db.pay.length === 1, "repeated payment update does not grant twice");
}
reset(); await pay("ch2", "pro", 380);
{
  const ent = db.ents.find((e) => e.user_id === db.links.find((l) => l.telegram_id === 1001).user_id);
  ok(Math.round((Date.parse(ent.pro_until) - Date.now()) / 86400000) === 60, "second purchase adds 30 more days");
}
reset(); await pay("ch3", "pro", 5);
ok(sent(/could not match/).length === 1 && db.pay.length === 2, "wrong amount is not granted");

// ---------- 9. paid user: unlimited + /oral + /quiz ----------
reset();
await say(A, LONG(3)); await say(A, LONG(4));
ok(sent(/TRANSLATED TEXT/).length === 2 && sent(/free lecture/).length === 0, "paid user: unlimited lectures");
reset(); await say(A, "/oral");
ok(sent(/Oral Defense practice/).length === 1 && sent(/Audio pronunciation is not switched on/).length === 1, "/oral works; no audio key -> text + notice");
reset(); await say(A, "/oral", {}); // with audio key
const withTts = { ...env, TTS_API_KEY: "t" };
reset();
await send({ update_id: ++mid, message: { message_id: ++mid, from: A, chat: { id: 1001, type: "private" }, text: "/oral" } }, withTts);
ok(tgCalls.filter((c) => c.method === "sendAudio").length === 3, "3 audio files sent when audio key is set");
reset(); await say(A, "/quiz");
{
  const polls = tgCalls.filter((c) => c.method === "sendPoll");
  ok(polls.length === 3 && polls[0].body.type === "quiz" && polls[0].body.correct_option_id === 1 && polls[0].body.options.length === 4, "/quiz sends 3 quiz polls");
}
reset(); await press(A, "plans");
ok(sent(/Your plan: Pro Student Plan/).length === 1, "plans screen shows current plan");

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
  // linking: Telegram user 2001 has a hidden account; buy Pro there, then link to a web account
  const shadow = db.links.find((l) => l.telegram_id === 2001).user_id;
  db.ents.push({ user_id: shadow, plan: "pro", pro_until: PRO });
  db.users.push({ id: "web1", email: "me@example.com", user_metadata: {} });
  const noTok = await api("/api/telegram/link", { initData: mkInit(U(2001)) }); ok(noTok.status === 401, "link needs a web session");
  const l = await api("/api/telegram/link", { initData: mkInit(U(2001)) }, { authorization: "Bearer tok_web1" }); const ld = await l.json();
  ok(l.status === 200 && ld.merged_plan === "pro" && db.links.find((x) => x.telegram_id === 2001).user_id === "web1", "web account linked, plan merged");
  ok(db.ents.find((e) => e.user_id === "web1").plan === "pro", "plan now on the web account");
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
ok(sent(/Free plan/).length === 30, "more than 30 updates a minute from one user are dropped");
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

// ---------- 13. docx parser ----------
ok((await docxToText(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))).includes("Lecture on limits & series"), "docx text extracted");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
