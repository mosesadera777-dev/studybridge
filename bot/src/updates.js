// One place that processes a Telegram update. Used by the webhook (Cloudflare Worker) and by the
// local long-polling runner (scripts/poll.mjs), so both modes behave exactly the same.

import { route, checkPreCheckout } from "./handlers.js";

/** Chat id an error message should go to, if any. */
export function chatOf(update) {
  return (update && update.message && update.message.chat && update.message.chat.id) ||
    (update && update.callback_query && update.callback_query.message && update.callback_query.message.chat.id) ||
    null;
}

/**
 * Payment checks are answered right away (Telegram waits only 10 seconds).
 * Everything else is returned as a promise the caller may run in the background.
 * @returns {Promise<void>}
 */
export async function handleUpdate(update, env, tg) {
  if (!update || typeof update !== "object") return;
  if (update.pre_checkout_query) {
    const pre = update.pre_checkout_query;
    const problem = checkPreCheckout(pre);
    await tg.answerPreCheckout(pre.id, !problem, problem).catch((e) => console.error("pre_checkout", e));
    return;
  }
  try {
    await route(update, env, tg);
  } catch (e) {
    console.error("update failed", (e && e.stack) || e);
    const chat = chatOf(update);
    if (chat) await tg.send(chat, "Something went wrong on my side. Please try again in a minute.").catch(() => {});
  }
}
