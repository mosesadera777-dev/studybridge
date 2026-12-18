#!/usr/bin/env node
// Run the bot on your own computer with long polling:   npm run poll
// Reads secrets from bot/.dev.vars (same file `wrangler dev` uses) or from the environment.
// Background jobs run inline (no Cloudflare Queue) and Workers AI is not available locally,
// so set GROQ_API_KEY or GEMINI_API_KEY (both have free tiers) or AI_API_KEY.
//
//   npm run poll                      start polling (refuses if a webhook is set)
//   npm run poll -- --delete-webhook  remove the webhook first (production stops receiving updates!)

import { readFileSync, existsSync } from "node:fs";
import { Tg } from "../src/telegram.js";
import { pollOnce, webhookInUse } from "../src/poller.js";

function loadDevVars(path) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().startsWith("#")) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

const env = { ...loadDevVars(new URL("../.dev.vars", import.meta.url)), ...process.env };
env.SUPABASE_URL ||= "https://cxaddfnoiopjkkllpjfy.supabase.co";
env.WEB_APP_URL ||= "https://studybridge-6bd.pages.dev";
for (const k of ["TELEGRAM_BOT_TOKEN", "SUPABASE_SERVICE_ROLE_KEY"]) {
  if (!env[k]) {
    console.error(`Missing ${k}. Copy bot/.dev.vars.example to bot/.dev.vars and fill it in.`);
    process.exit(1);
  }
}

const tg = new Tg(env.TELEGRAM_BOT_TOKEN);
const hook = await webhookInUse(tg);
if (hook) {
  if (!process.argv.includes("--delete-webhook")) {
    console.error(`A webhook is set (${hook}), so Telegram will not deliver updates to polling.\nUse a separate test bot, or run: npm run poll -- --delete-webhook  (then re-run the setup script to restore production).`);
    process.exit(1);
  }
  await tg.call("deleteWebhook", { drop_pending_updates: false });
  console.log("Webhook removed.");
}

const me = await tg.call("getMe", {});
console.log(`Polling as @${me.username}. Press Ctrl+C to stop.`);
let offset = 0, stop = false;
process.on("SIGINT", () => { stop = true; console.log("\nStopping after the current request…"); });
while (!stop) {
  try {
    offset = await pollOnce(env, tg, offset, 25);
  } catch (e) {
    console.error("poll error:", e.message);
    await new Promise((r) => setTimeout(r, 3000));
  }
}
