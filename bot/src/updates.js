// One place that processes a Telegram update. Used by the webhook (Cloudflare Worker) and by the
// local long-polling runner (scripts/poll.mjs), so both modes behave exactly the same.

import { route, checkPreCheckout, friendly } from "./handlers.js";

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
    const kind = update.callback_query ? `button ${update.callback_query.data}` : update.message && update.message.text && update.message.text.startsWith("/") ? update.message.text.split(/\s/)[0] : "message";
    console.error(`update ${update.update_id} (${kind}) failed:`, (e && e.stack) || e);
    const chat = chatOf(update);
    if (update.callback_query) await tg.answerCallback(update.callback_query.id);
    if (chat) await tg.send(chat, friendly(e)).catch((e2) => console.error("could not send the error message", (e2 && e2.message) || e2));
  }
}
