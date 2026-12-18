# StudyBridge Telegram bot and Mini App

A Telegram bot that translates lectures (formulas unchanged), solves maths step by step, runs oral-defense
practice with audio and quizzes, sells Pro plans with Telegram Stars, and opens the StudyBridge website
as a Telegram Mini App with automatic sign-in.

It runs on one Cloudflare Worker and uses your existing Supabase project.
It re-uses your `entitlements` and `lecture_usage` tables, so a plan bought in Telegram also works on the website.

```
Telegram ──► Worker (/telegram webhook) ──► Queue ──► AI + Supabase ──► reply
Mini App page ──► Worker (/api/telegram/auth, /link) ──► Supabase sign-in
```

## What each file does
| File | Job |
|---|---|
| `src/index.js` | Receives Telegram updates, answers payment checks fast, runs slow jobs from the queue |
| `src/handlers.js` | All commands, buttons, free-plan limits, Stars payments |
| `src/db.js` | The Supabase adapter (plans, usage counters, accounts, payments) |
| `src/auth.js` | Checks Telegram's signed `initData` |
| `src/api.js` | Mini App auto-login and account linking |
| `src/ai.js` | Translation, maths, writing tools, oral questions, quizzes. **Change the AI provider here** |
| `src/files.js` | Reads photos, PDF, Word (.docx) and text files |
| `src/tts.js` | Audio pronunciation |
| `src/config.js` | Prices, limits and languages |
| `sql/telegram.sql` | The database changes |
| `frontend/telegram-miniapp.js` | Goes on the website (already inside `studybridge-site-v4.zip`) |

## Setup, step by step

### A. Make the bot in Telegram
1. In Telegram, open **@BotFather** and send `/newbot`. Choose a name and a username ending in `bot`.
2. Copy the **token** it gives you. Keep it secret.
3. Make up a long random **webhook secret** (letters, numbers, `_` and `-` only, for example `sbw_9fK2x...`). Write it down.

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
npx wrangler secret put AI_API_KEY
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put TTS_API_KEY        # optional: turns on audio
npx wrangler deploy
```
Each `secret put` asks you to paste the value. Wrangler prints your Worker address, for example
`https://studybridge-bot.mosesadera777.workers.dev`. If yours is different, also change `BOT_URL` at the top of
`telegram-miniapp.js` and the address in `_headers`.

Optional: set `SUPPORT_CONTACT` in `wrangler.toml`. It is shown by `/paysupport`, which Telegram requires for paid bots.

### D. Connect Telegram to the Worker
```
TELEGRAM_BOT_TOKEN="..." TELEGRAM_WEBHOOK_SECRET="..." \
WORKER_URL="https://studybridge-bot.mosesadera777.workers.dev" \
bash scripts/setup-telegram.sh
```
The last answer must show your Worker address and no `last_error_message`.

### E. Deploy the website
Upload **`studybridge-site-v4.zip`** in Cloudflare (Workers & Pages, studybridge, Create deployment, Production).
Always upload the whole folder. It adds the Telegram script, the Mini App helper, and updates `_headers`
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
- **AI:** Anthropic by default (`AI_API_KEY`, `AI_MODEL`). The bot does not call your `studybridge-ai2` Worker.
- **Audio:** needs `TTS_API_KEY` (OpenAI-style). Without it, `/oral` sends text only and says so.

## Not covered
- The 5-runs-a-day limit applies in Telegram. The website's writing tools are limited only if your `studybridge-ai2` Worker enforces it.
- Refunds are not automatic. Use `refundStarPayment` in the Bot API, then lower `pro_until` by hand.
- If a payment is saved but the plan fails to grant (very rare), it shows as `status = 'received'` in `telegram_payments`.
  Telegram re-sends are safe, and you can also grant it by hand.
- Run the tests any time with `npm test` (no network needed).
