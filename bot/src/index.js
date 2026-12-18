// StudyBridge Telegram bot: webhook + Mini App sign-in API + background jobs (Cloudflare Queue).

import { Tg } from "./telegram.js";
import { route, processJob, checkPreCheckout } from "./handlers.js";
import { handleApi } from "./api.js";

async function webhook(request, env, ctx) {
  // Telegram sends our secret in this header. Anything else is not Telegram.
  if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET) {
    return new Response("Forbidden", { status: 403 });
  }
  let update;
  try {
    update = await request.json();
  } catch (e) {
    return new Response("Bad request", { status: 400 });
  }
  const tg = new Tg(env.TELEGRAM_BOT_TOKEN);

  // Payments: Telegram waits only 10 seconds, so answer first, with no database calls.
  if (update.pre_checkout_query) {
    const pre = update.pre_checkout_query;
    const problem = checkPreCheckout(pre);
    await tg.answerPreCheckout(pre.id, !problem, problem).catch((e) => console.error("pre_checkout", e));
    return new Response("ok");
  }

  // Everything else runs after we reply 200, so Telegram never retries a slow update.
  ctx.waitUntil(
    route(update, env, tg).catch(async (e) => {
      console.error("update failed", e && e.stack || e);
      const chat = (update.message && update.message.chat.id) || (update.callback_query && update.callback_query.message && update.callback_query.message.chat.id);
      if (chat) await tg.send(chat, "Something went wrong on my side. Please try again in a minute.").catch(() => {});
    })
  );
  return new Response("ok");
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/telegram" && request.method === "POST") return webhook(request, env, ctx);
    if (pathname.startsWith("/api/telegram/")) return handleApi(request, env);
    return new Response("StudyBridge bot is running.", { headers: { "content-type": "text/plain" } });
  },

  // Slow work (translation, maths, audio) runs here, away from the webhook.
  async queue(batch, env) {
    for (const m of batch.messages) {
      try {
        await processJob(m.body, env);
      } catch (e) {
        console.error("queue job failed", e && e.stack || e);
      }
      m.ack();
    }
  },
};
