// Long-polling mode for local testing (no public URL, no webhook needed).
// Production uses the webhook in index.js. Both call the same handleUpdate().

import { handleUpdate } from "./updates.js";

export const ALLOWED_UPDATES = ["message", "callback_query", "pre_checkout_query"];

/**
 * Fetches one batch of updates and handles them in order.
 * @returns {Promise<number>} the next offset to ask for
 */
export async function pollOnce(env, tg, offset = 0, timeoutSec = 30) {
  const updates = await tg.call("getUpdates", { offset, timeout: timeoutSec, allowed_updates: ALLOWED_UPDATES });
  let next = offset;
  for (const u of updates || []) {
    next = Math.max(next, u.update_id + 1);
    await handleUpdate(u, env, tg);
  }
  return next;
}

/** Telegram refuses getUpdates while a webhook is set. Returns the webhook URL, or "" when polling can start. */
export async function webhookInUse(tg) {
  const info = await tg.call("getWebhookInfo", {});
  return (info && info.url) || "";
}
