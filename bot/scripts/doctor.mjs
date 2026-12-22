#!/usr/bin/env node
// Finds out why the bot is not answering. Run it on your computer:
//
//   TELEGRAM_BOT_TOKEN="123:ABC" WORKER_URL="https://studybridge-bot.<you>.workers.dev" npm run doctor
//
// It checks, in order: the token (getMe), where Telegram sends updates (getWebhookInfo) and the last
// delivery error, and the Worker's own health report (secrets, AI provider, queue, database tables).
// It changes nothing. It prints each problem with the command that fixes it.

const { TELEGRAM_BOT_TOKEN: token, WORKER_URL: workerRaw } = process.env;
if (!token || !workerRaw) {
  console.error("Set TELEGRAM_BOT_TOKEN and WORKER_URL, for example:\n  TELEGRAM_BOT_TOKEN=123:ABC WORKER_URL=https://studybridge-bot.you.workers.dev npm run doctor");
  process.exit(1);
}
const worker = workerRaw.replace(/\/$/, "");
const problems = [];
const ok = (m) => console.log("  ✓ " + m);
const bad = (m, fix) => { console.log("  ✗ " + m); problems.push(fix ? `${m}\n      fix: ${fix}` : m); };

async function tg(method) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { signal: AbortSignal.timeout(15000) });
  return r.json();
}

console.log("1/3 Bot token");
const me = await tg("getMe").catch((e) => ({ ok: false, description: e.message }));
if (!me.ok) {
  bad(`Telegram rejected the token: ${me.description}`, "copy the token again from @BotFather, then: npx wrangler secret put TELEGRAM_BOT_TOKEN");
} else ok(`token works for @${me.result.username}`);

console.log("2/3 Webhook");
if (me.ok) {
  const info = (await tg("getWebhookInfo")).result || {};
  const want = `${worker}/telegram`;
  if (!info.url) {
    bad("no webhook is set, so Telegram is not sending messages to the Worker", "npm run setup:telegram (with TELEGRAM_WEBHOOK_SECRET and WORKER_URL)");
  } else if (info.url !== want) {
    bad(`webhook points to ${info.url}, not ${want}`, "npm run setup:telegram with the right WORKER_URL");
  } else ok(`webhook is ${info.url}`);
  if (info.last_error_message) {
    const when = info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : "recently";
    const m = info.last_error_message;
    let fix = "check the Worker logs: npx wrangler tail";
    if (/403/.test(m)) fix = "the webhook secret does not match. Use the SAME value in `npx wrangler secret put TELEGRAM_WEBHOOK_SECRET` and in `npm run setup:telegram`";
    else if (/503/.test(m)) fix = "the Worker is missing secrets; see step 3 below";
    else if (/404|resolve|SSL|certificate|Connection refused/i.test(m)) fix = "the Worker is not deployed at that address: npm run deploy, then npm run setup:telegram";
    else if (/5\d\d/.test(m)) fix = "the Worker crashed; run `npx wrangler tail` and send /start to see the error";
    bad(`last delivery failed (${when}): ${m}`, fix);
  } else if (info.url) ok("no recent delivery errors");
  if (info.pending_update_count > 0) console.log(`  · ${info.pending_update_count} update(s) waiting to be delivered`);
}

console.log("3/3 Worker health");
try {
  const r = await fetch(`${worker}/health?deep=1`, { signal: AbortSignal.timeout(20000) });
  const h = await r.json().catch(() => null);
  if (!h) bad(`${worker}/health did not return JSON (status ${r.status}); is this the bot Worker?`, "npm run deploy");
  else {
    if (h.version) ok(`Worker version ${h.version}, AI provider: ${h.ai}, queue: ${h.queue ? "yes" : "no"}, database: ${h.database}`);
    else bad("the Worker runs an old version without the health report", "npm run deploy");
    for (const p of h.problems || []) bad(p);
    if (h.note) console.log("  · " + h.note);
  }
} catch (e) {
  bad(`could not reach ${worker}: ${e.message}`, "check WORKER_URL, then npm run deploy");
}

console.log("");
if (problems.length) {
  console.log(`Found ${problems.length} problem(s):\n`);
  problems.forEach((p, i) => console.log(`${i + 1}. ${p}`));
  process.exitCode = 1;
} else {
  console.log("Everything looks right. Send /start to the bot. If it still does not answer, run `npx wrangler tail` and watch the log while you send it.");
}
