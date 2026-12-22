// StudyBridge Telegram bot: webhook + Mini App sign-in API + background jobs (Cloudflare Queue) + daily alerts (Cron).

import { Tg } from "./telegram.js";
import { processJob } from "./handlers.js";
import { handleUpdate } from "./updates.js";
import { handleApi } from "./api.js";
import { runDailyAlerts } from "./alerts.js";
import { safeEqual, readJson, missingSecrets, validWebhookSecret, rateLimit } from "./security.js";
import { pickProvider } from "./ai.js";
import { makeDb } from "./db.js";

export const REQUIRED_SECRETS = ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"];

const text = (body, status = 200) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });

async function webhook(request, env, ctx) {
  const missing = missingSecrets(env, REQUIRED_SECRETS);
  if (missing.length) {
    console.error("bot is not configured, missing:", missing.join(", "));
    return text("Not configured", 503);
  }
  // Telegram sends our secret in this header. Anything else is not Telegram.
  if (!safeEqual(request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "", env.TELEGRAM_WEBHOOK_SECRET)) {
    return text("Forbidden", 403);
  }
  let update;
  try {
    update = await readJson(request, 1024 * 1024);
  } catch (e) {
    return text(e.message, e.status || 400);
  }
  const tg = new Tg(env.TELEGRAM_BOT_TOKEN);

  // Payments: answer inside the request (Telegram waits only 10 seconds, and no database calls are made).
  if (update && update.pre_checkout_query) {
    await handleUpdate(update, env, tg);
    return text("ok");
  }
  // Everything else runs after we reply 200, so Telegram never retries a slow update.
  ctx.waitUntil(handleUpdate(update, env, tg));
  return text("ok");
}

// GET /health          -> quick config check (no outside calls)
// GET /health?deep=1   -> also checks the database tables and columns (rate limited)
// Shows names of problems only, never secret values.
async function health(request, env) {
  const missing = missingSecrets(env, REQUIRED_SECRETS);
  const problems = missing.map((m) => `secret ${m} is not set (npx wrangler secret put ${m})`);
  if (env.TELEGRAM_WEBHOOK_SECRET && !validWebhookSecret(env.TELEGRAM_WEBHOOK_SECRET)) {
    problems.push("TELEGRAM_WEBHOOK_SECRET must be 16-256 characters of A-Z a-z 0-9 _ - (Telegram rejects others)");
  }
  if (env.TELEGRAM_BOT_TOKEN && !/^\d+:[A-Za-z0-9_-]{30,}$/.test(env.TELEGRAM_BOT_TOKEN)) problems.push("TELEGRAM_BOT_TOKEN does not look like a BotFather token");
  const ai = pickProvider(env);
  if (ai === "none") problems.push("no AI provider: set GROQ_API_KEY or GEMINI_API_KEY, or keep the [ai] binding");
  const report = { ok: false, version: "1.2.0", ai, queue: !!env.JOBS, rate_limit_binding: !!env.RATE_LIMITER, problems, database: "not checked" };
  if (!env.JOBS) report.note = "No queue bound: long jobs run inline and may be cut off after 30 seconds.";
  const deep = new URL(request.url).searchParams.get("deep") === "1";
  if (deep && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
    const ip = request.headers.get("cf-connecting-ip") || "anon";
    if (!(await rateLimit(env, `health:${ip}`, { limit: 6, windowSec: 60, binding: "API_LIMITER" }))) {
      report.database = "skipped (rate limited, try again in a minute)";
    } else {
      const dbProblems = await makeDb(env).checkSchema().catch((e) => [`database unreachable: ${(e && e.message) || e}`]);
      report.database = dbProblems.length ? "problems" : "ok";
      problems.push(...dbProblems);
    }
  }
  report.ok = problems.length === 0;
  return new Response(JSON.stringify(report, null, 2), {
    status: missing.length ? 503 : 200,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/telegram") {
      if (request.method !== "POST") return text("POST only", 405);
      return webhook(request, env, ctx);
    }
    if (pathname.startsWith("/api/telegram/")) return handleApi(request, env);
    if (pathname === "/health") return health(request, env);
    return text("StudyBridge bot is running.");
  },

  // Slow work (translation, maths, audio) runs here, away from the webhook.
  async queue(batch, env) {
    for (const m of batch.messages) {
      try {
        await processJob(m.body, env);
      } catch (e) {
        console.error("queue job failed", (e && e.stack) || e);
      }
      m.ack();
    }
  },

  // Daily deadline reminders (Cron Trigger in wrangler.toml).
  async scheduled(event, env, ctx) {
    if (missingSecrets(env, REQUIRED_SECRETS).length) return;
    ctx.waitUntil(runDailyAlerts(env).then((r) => console.log("alerts sent", r.sent)).catch((e) => console.error("alerts failed", e)));
  },
};
