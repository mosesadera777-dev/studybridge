#!/usr/bin/env node
// Connects Telegram to your deployed Worker. Run once after `npm run deploy`:
//
//   TELEGRAM_BOT_TOKEN="123:ABC" TELEGRAM_WEBHOOK_SECRET="same-secret-as-wrangler" \
//   WORKER_URL="https://studybridge-bot.<you>.workers.dev" npm run setup:telegram
//
// Sets the webhook (with the secret header), the command menu and the Mini App menu button.

import { COMMANDS } from "../src/config.js";
import { validWebhookSecret } from "../src/security.js";
import { ALLOWED_UPDATES } from "../src/poller.js";

const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret, WORKER_URL: worker } = process.env;
const web = process.env.WEB_APP_URL || "https://studybridge-6bd.pages.dev";
if (!token || !secret || !worker) {
  console.error("Set TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and WORKER_URL.");
  process.exit(1);
}
if (!validWebhookSecret(secret)) {
  console.error("TELEGRAM_WEBHOOK_SECRET must be 16-256 characters of A-Z, a-z, 0-9, _ or -.");
  process.exit(1);
}
if (!/^https:\/\//.test(worker)) {
  console.error("WORKER_URL must start with https://");
  process.exit(1);
}

async function api(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json();
  if (!d.ok) throw new Error(`${method}: ${d.description}`);
  return d.result;
}

console.log("1/4 Webhook");
await api("setWebhook", { url: `${worker.replace(/\/$/, "")}/telegram`, secret_token: secret, allowed_updates: ALLOWED_UPDATES, drop_pending_updates: true });
console.log("2/4 Commands");
await api("setMyCommands", { commands: COMMANDS.map(([command, description]) => ({ command, description })) });
console.log("3/4 Menu button");
await api("setChatMenuButton", { menu_button: { type: "web_app", text: "StudyBridge", web_app: { url: web } } });
console.log("4/4 Check");
const info = await api("getWebhookInfo", {});
console.log(JSON.stringify({ url: info.url, pending_update_count: info.pending_update_count, last_error_message: info.last_error_message || null }, null, 2));
if (info.last_error_message) process.exitCode = 1;
else console.log("Done. Telegram now sends updates to your Worker.");
