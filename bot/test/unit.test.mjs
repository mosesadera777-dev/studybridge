// Unit tests for pure helpers. Run: node --test test/unit.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { safeEqual, validWebhookSecret, rateLimit, _resetRateLimits, readJson, missingSecrets } from "../src/security.js";
import { cleanQuery, mapWork, formatPapers, formatBooks } from "../src/resources.js";
import { daysUntil, upcoming, reminderText, formatDeadlines } from "../src/alerts.js";
import { pickProvider } from "../src/ai.js";
import { pollOnce, webhookInUse } from "../src/poller.js";
import { chatOf, handleUpdate } from "../src/updates.js";
import { splitText } from "../src/telegram.js";
import { COMMANDS } from "../src/config.js";

test("safeEqual compares exactly", () => {
  assert.equal(safeEqual("abc", "abc"), true);
  assert.equal(safeEqual("abc", "abd"), false);
  assert.equal(safeEqual("abc", "abcd"), false);
  assert.equal(safeEqual("", undefined), true);
  assert.equal(safeEqual("x", null), false);
});

test("webhook secret format follows Telegram's rules", () => {
  assert.equal(validWebhookSecret("sbw_abcdefghijklmnop"), true);
  assert.equal(validWebhookSecret("short"), false);
  assert.equal(validWebhookSecret("has spaces in it here!"), false);
});

test("rate limiter: memory fallback and binding", async () => {
  _resetRateLimits();
  const env = {};
  const results = [];
  for (let i = 0; i < 4; i++) results.push(await rateLimit(env, "k", { limit: 3, windowSec: 60 }));
  assert.deepEqual(results, [true, true, true, false]);
  assert.equal(await rateLimit(env, "other", { limit: 3, windowSec: 60 }), true, "keys are independent");
  const bound = { RATE_LIMITER: { limit: async ({ key }) => ({ success: key !== "blocked" }) } };
  assert.equal(await rateLimit(bound, "ok", { limit: 1, windowSec: 60 }), true);
  assert.equal(await rateLimit(bound, "blocked", { limit: 1, windowSec: 60 }), false);
});

test("readJson enforces size and syntax", async () => {
  const req = (body, len) => new Request("https://x", { method: "POST", body, headers: len ? { "content-length": String(len) } : {} });
  assert.deepEqual(await readJson(req('{"a":1}')), { a: 1 });
  await assert.rejects(readJson(req("{")), (e) => e.status === 400);
  await assert.rejects(readJson(req("x".repeat(100)), 10), (e) => e.status === 413);
  await assert.rejects(readJson(req("{}", 999999), 10), (e) => e.status === 413);
});

test("missingSecrets lists blank or absent values", () => {
  assert.deepEqual(missingSecrets({ A: "1", B: " " }, ["A", "B", "C"]), ["B", "C"]);
});

test("cleanQuery strips control characters and bounds length", () => {
  assert.equal(cleanQuery("  hello\n\tworld\u0000 "), "hello world");
  assert.equal(cleanQuery("x".repeat(500)).length, 200);
  assert.equal(cleanQuery(null), "");
});

test("OpenAlex works are mapped safely", () => {
  const w = mapWork({ display_name: "T", authorships: [1, 2, 3, 4].map((i) => ({ author: { display_name: `A${i}` } })), cited_by_count: 3, id: "https://openalex.org/W1" });
  assert.equal(w.authors, "A1, A2, A3 et al.");
  assert.equal(w.url, "https://openalex.org/W1");
  assert.equal(w.oa, null);
  assert.equal(mapWork(null).title, "");
  assert.match(formatPapers("q", []), /No papers found/);
  assert.match(formatBooks("q", [{ title: "B", authors: "", year: null, editions: 1, url: "u" }]), /Unknown author/);
});

test("deadline maths and reminders", () => {
  assert.equal(daysUntil("2026-12-20", "2026-12-18"), 2);
  assert.equal(daysUntil("bad", "2026-12-18"), null);
  const items = [
    { name: "A", type: "exam", date: "2026-12-18" },
    { name: "B", type: "assignment", date: "2026-12-21" },
    { name: "C", type: "exam", date: "2026-12-20" },
    { name: "D", type: "exam", date: "2027-02-01" },
    { name: "", date: "2026-12-19" },
  ];
  assert.deepEqual(upcoming(items, "2026-12-18").map((i) => i.name), ["A", "C", "B"]);
  const r = reminderText(items, "2026-12-18");
  assert.match(r, /Exam: A – today/);
  assert.match(r, /Deadline: B – in 3 days/);
  assert.doesNotMatch(r, /C –/); // 2 days is not a reminder day
  assert.equal(reminderText([], "2026-12-18"), "");
  assert.match(formatDeadlines([]), /No exams/);
  assert.equal(upcoming("not an array").length, 0);
});

test("AI provider is chosen from configured keys", () => {
  assert.equal(pickProvider({ AI_API_KEY: "a", GROQ_API_KEY: "g" }), "anthropic");
  assert.equal(pickProvider({ GROQ_API_KEY: "g" }), "groq");
  assert.equal(pickProvider({ GEMINI_API_KEY: "g" }), "gemini");
  assert.equal(pickProvider({ AI: {} }), "workers");
  assert.equal(pickProvider({}), "none");
  assert.equal(pickProvider({ AI_PROVIDER: "Gemini", AI_API_KEY: "a" }), "gemini");
});

test("polling: handles updates in order and advances the offset", async () => {
  const seen = [];
  const tg = {
    call: async (method, body) => {
      if (method === "getUpdates") {
        assert.equal(body.offset, 7);
        return [
          { update_id: 7, pre_checkout_query: { id: "p1", from: { id: 1 }, currency: "XTR", total_amount: 1, invoice_payload: "bad" } },
          { update_id: 8, pre_checkout_query: { id: "p2", from: { id: 1 }, currency: "XTR", total_amount: 1, invoice_payload: "bad" } },
        ];
      }
      if (method === "getWebhookInfo") return { url: "" };
      throw new Error(method);
    },
    answerPreCheckout: async (id, ok) => { seen.push([id, ok]); },
  };
  assert.equal(await pollOnce({}, tg, 7, 0), 9);
  assert.deepEqual(seen, [["p1", false], ["p2", false]]);
  assert.equal(await webhookInUse(tg), "");
});

test("handleUpdate ignores junk and reports errors to the chat", async () => {
  await handleUpdate(null, {}, {});
  assert.equal(chatOf({ callback_query: { message: { chat: { id: 5 } } } }), 5);
  assert.equal(chatOf({}), null);
});

test("splitText keeps every message under Telegram's limit", () => {
  const parts = splitText("word ".repeat(3000));
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 3900));
});

test("command menu is valid for setMyCommands", () => {
  const names = COMMANDS.map((c) => c[0]);
  assert.equal(new Set(names).size, names.length);
  for (const [c, d] of COMMANDS) {
    assert.match(c, /^[a-z0-9_]{1,32}$/);
    assert.ok(d.length >= 3 && d.length <= 256);
  }
});

test("sendPoll refuses a quiz Telegram would reject, before calling Telegram", async () => {
  const { Tg } = await import("../src/telegram.js");
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, init) => { calls.push(JSON.parse(init.body)); return new Response(JSON.stringify({ ok: true, result: {} })); };
  try {
    const t = new Tg("1:x");
    await assert.rejects(t.sendPoll(1, { question: "Q", options: ["a", ""], correct: 0 }), /BAD_QUIZ/);
    await assert.rejects(t.sendPoll(1, { question: "Q", options: ["a", "b"], correct: 5 }), /BAD_QUIZ/);
    await t.sendPoll(1, { question: "Q", options: [" a ", "b", "", "c"], correct: "1" });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].options.map((o) => o.text), ["a", "b", "c"]);
    assert.equal(calls[0].correct_option_id, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Workers AI: images use the main model, daily limit becomes a clear error", async () => {
  const { complete } = await import("../src/ai.js");
  const runs = [];
  const env = { AI: { run: async (model, input) => { runs.push({ model, input }); return { response: "ok" }; } } };
  const img = [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } }, { type: "text", text: "read" }];
  assert.equal(await complete(env, { system: "s", content: img }), "ok");
  assert.equal(runs[0].model, "@cf/mistralai/mistral-small-3.1-24b-instruct");
  assert.ok(JSON.stringify(runs[0].input).includes("data:image/jpeg;base64,AAAA"));
  const capped = { AI: { run: async () => { throw new Error("4006: you have used up your daily free allocation of 10,000 neurons"); } } };
  await assert.rejects(complete(capped, { system: "s", content: "hi" }), /AI_DAILY_LIMIT/);
  const { friendly } = await import("../src/handlers.js");
  assert.match(friendly(new Error("AI_DAILY_LIMIT")), /free AI allowance/);
});
