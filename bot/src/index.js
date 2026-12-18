// StudyBridge Telegram bot: webhook + Mini App sign-in API + background jobs (Cloudflare Queue) + daily alerts (Cron).

import { Tg } from "./telegram.js";
import { processJob } from "./handlers.js";
import { handleUpdate } from "./updates.js";
import { handleApi } from "./api.js";
import { runDailyAlerts } from "./alerts.js";
import { safeEqual, readJson, missingSecrets } from "./security.js";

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

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/telegram") {
      if (request.method !== "POST") return text("POST only", 405);
      return webhook(request, env, ctx);
    }
    if (pathname.startsWith("/api/telegram/")) return handleApi(request, env);
    if (pathname === "/health") {
      const missing = missingSecrets(env, REQUIRED_SECRETS);
      return new Response(JSON.stringify({ ok: missing.length === 0, missing, queue: !!env.JOBS, ai: !!(env.AI || env.AI_API_KEY || env.GROQ_API_KEY || env.GEMINI_API_KEY) }), {
        status: missing.length ? 503 : 200,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }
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
