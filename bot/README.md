# StudyBridge Telegram bot and Mini App

A Telegram bot that translates lectures (formulas unchanged), solves maths step by step, runs oral-defense
practice with audio and quizzes, searches free academic sources (OpenAlex, Wikipedia, Open Library), saves
answers to the website's notes, sends daily deadline reminders, sells Pro plans with Telegram Stars, and opens
the StudyBridge website as a Telegram Mini App with automatic sign-in.

**Two ways to run it:**
- **Webhook (production):** a Cloudflare Worker at `/telegram`. Telegram signs each call with `TELEGRAM_WEBHOOK_SECRET`.
- **Polling (local testing):** `npm run poll` on your computer. No public URL needed. It uses the same code path (`src/updates.js`).

It runs on one Cloudflare Worker and uses your existing Supabase project.
It re-uses your `entitlements` and `lecture_usage` tables, so a plan bought in Telegram also works on the website.

```
Telegram ──► Worker (/telegram webhook) ──► Queue ──► AI + Supabase ──► reply
Mini App page ──► Worker (/api/telegram/auth, /link) ──► Supabase sign-in
Cron (daily) ──► Worker (scheduled) ──► user_state deadlines ──► reminders
/save in Telegram ──► study_inbox ──► website copies it into Notes
```

## What each file does
| File | Job |
|---|---|
| `src/index.js` | Webhook (secret check, size limit), Mini App API routing, queue consumer, Cron reminders, `/health` |
| `src/updates.js` | Handles one update. Shared by the webhook and polling |
| `src/handlers.js` | All commands, buttons, free-plan limits, Stars payments |
| `src/resources.js` | Free research lookups (OpenAlex, Wikipedia, Open Library) with caching |
| `src/alerts.js` | Deadline maths and the daily reminder job |
| `src/security.js` | Constant-time compare, rate limiting, body limits |
| `src/db.js` | The Supabase adapter (plans, usage counters, accounts, payments, inbox) |
| `src/auth.js` | Checks Telegram's signed `initData` |
| `src/api.js` | Mini App auto-login and account linking |
| `src/ai.js` | Translation, maths, writing tools, oral questions, quizzes. **Pick the AI provider here** |
| `src/files.js` | Reads photos, PDF, Word (.docx) and text files |
| `src/tts.js` | Audio pronunciation |
| `src/config.js` | Prices, limits, rate limits, languages and the command menu |
| `src/poller.js`, `scripts/poll.mjs` | Local long-polling mode |
| `scripts/telegram-setup.mjs` | Sets the webhook, command menu and Mini App button |
| `sql/telegram.sql` | The database changes (safe to run again) |
| `../web/telegram-miniapp.js` | The Mini App helper on the website |

## Commands
`/start` `/help` `/translate` `/math` `/write` `/quiz` `/oral` (Pro) · `/papers <topic>` `/wiki <topic>` `/book <topic>` ·
`/save` `/deadlines` `/alerts` `/link` · `/language` `/plan` `/upgrade` `/cancel` `/paysupport` `/terms`.
You can also send a lecture as text, a photo, a PDF or a Word file. Every answer has a **📌 Save to StudyBridge** button.

## Setup, step by step

### A. Make the bot in Telegram
1. In Telegram, open **@BotFather** and send `/newbot`. Choose a name and a username ending in `bot`.
2. Copy the **token** it gives you. Keep it secret.
3. Make up a long random **webhook secret**: 16 to 256 letters, numbers, `_` or `-`. For example, `openssl rand -hex 32` makes one. Write it down.

### B. Supabase
1. Open Supabase, then **SQL Editor**, then **New query**. Paste all of `sql/telegram.sql` and press **Run**.
   (`user_state.sql` and `plans.sql` must already be run.)
2. Open **Project Settings, then API Keys** and copy the **Secret key** (starts with `sb_secret_`). Never put it on the website.
3. Telegram-only users get a hidden account with the email `tg-<number>@telegram.invalid`.
   If Supabase ever refuses that address, change `SHADOW_EMAIL_DOMAIN` in `wrangler.toml` to a domain you own.

### C. Deploy the Worker
In a terminal, inside this folder:
```
npm install
npx wrangler login
npx wrangler queues create studybridge-bot-jobs
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put GROQ_API_KEY       # optional, free tier (or GEMINI_API_KEY, or AI_API_KEY for Anthropic)
npx wrangler secret put TTS_API_KEY        # optional: turns on audio
npx wrangler deploy
```
Each `secret put` asks you to paste the value. Wrangler prints your Worker address, for example
`https://studybridge-bot.mosesadera777.workers.dev`. If yours is different, also change `BOT_URL` at the top of
`web/telegram-miniapp.js` and the address in `web/_headers`. Check `https://<worker>/health`: it must say `"ok": true`.
With no AI key at all, the bot uses the free Cloudflare Workers AI (no PDFs in that mode).

Optional: set `SUPPORT_CONTACT` in `wrangler.toml`. It is shown by `/paysupport`, which Telegram requires for paid bots.

### D. Connect Telegram to the Worker
```
TELEGRAM_BOT_TOKEN="..." TELEGRAM_WEBHOOK_SECRET="..." \
WORKER_URL="https://studybridge-bot.mosesadera777.workers.dev" \
npm run setup:telegram
```
It sets the webhook, the command menu (from `src/config.js`) and the Mini App button. The last answer must show
your Worker address and `"last_error_message": null`.

### D2. Test locally with polling (optional)
Make a second bot in @BotFather for testing. Then copy `.dev.vars.example` to `.dev.vars`, fill it in, and run `npm run poll`.
Background jobs run inline. Workers AI is not available locally, so set `GROQ_API_KEY` or `GEMINI_API_KEY` (both free).

### E. Deploy the website
From the repository root run `npm run build`. Then upload **`dist/web`** in Cloudflare (Workers & Pages, studybridge,
Create deployment, Production). Always upload the whole folder. It adds the Telegram script, the Mini App helper, and updates `_headers`
(Telegram Web needs the old `X-Frame-Options: DENY` removed).

### F. Test
1. Open your bot, send `/start`. You should see the welcome and two buttons.
2. Tap **Open StudyBridge**. You should be signed in with no password.
3. Send a paragraph (40+ characters). It comes back translated. Send a second different one. It should offer the plans.
4. `/upgrade`, then buy **Pro**. Check `entitlements` in Supabase. Then `/oral` should work.
5. Open the website in a normal browser, sign in with your email, then open the Mini App and sign in with the same email
   there. You should see "Telegram linked".

## Decisions I made (change them in `src/config.js` if you disagree)
- **Plans:** `plan_type` and `plan_expires_at` are your existing `entitlements.plan` and `pro_until`. `cram` is `cram_pass`
  in the `telegram_accounts` view. Buying again adds 30 days to what is left.
- **Free plan:** 1 lecture per week (same lecture again is free), 5 tool runs per day. Writing tools, worked maths and
  quizzes each count as a tool run. Set `FREE.countsAsToolRun` to `false` for any you want free.
- **Pro vs one-time:** both are bought with `sendInvoice`, so both are 30-day one-time purchases the user renews by hand.
  Auto-renewing Stars subscriptions need `createInvoiceLink` with `subscription_period`; ask if you want that.
- **Math or lecture:** short text with maths symbols or a command word is treated as maths, long text as a lecture.
  `/math` and `/translate` force the choice.
- **AI:** the provider is picked from the keys you set: Anthropic (`AI_API_KEY`), then Groq (`GROQ_API_KEY`, free), then Gemini
  (`GEMINI_API_KEY`, free), then Workers AI (free, no key). Force one with `AI_PROVIDER`. The bot does not call your `studybridge-ai2` Worker.
- **Rate limits:** 30 updates a minute per Telegram user, 10 searches a minute, and 20 Mini App calls a minute per IP. Change them in
  `config.js` and `wrangler.toml`.
- **Reminders:** off until the student sends `/alerts`. They go out at 06:17 UTC, 7, 3 and 1 days before each exam or deadline, and on the day.
- **Audio:** needs `TTS_API_KEY` (OpenAI-style). Without it, `/oral` sends text only and says so.

## Not covered
- The 5-runs-a-day limit applies in Telegram. The website's writing tools are limited only if your `studybridge-ai2` Worker enforces it.
- Refunds are not automatic. Use `refundStarPayment` in the Bot API, then lower `pro_until` by hand.
- If a payment is saved but the plan fails to grant (very rare), it shows as `status = 'received'` in `telegram_payments`.
  Telegram re-sends are safe, and you can also grant it by hand.
- Run the tests any time with `npm test` (no network needed): an end-to-end suite with fake Telegram, Supabase and AI, plus unit tests.
