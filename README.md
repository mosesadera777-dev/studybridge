# StudyBridge

**Study in any language. Understand in yours.** StudyBridge helps international students with university lectures. It translates whole lectures between 7 languages and keeps every formula unchanged. It also solves math step by step, searches free academic sources, and runs exam practice. Use it on the web or in Telegram.

| Folder | What it is | Hosting |
|---|---|---|
| `web/` | The website and app (static HTML + JS, Supabase Auth) | Cloudflare Pages |
| `bot/` | The Telegram bot, Mini App sign-in API, daily reminders | Cloudflare Worker (+ Queue, Cron) |
| `scripts/` | Build, local server, website checks | — |
| `tests/` | Website tests (unit + Playwright end-to-end) | — |
| `docs/AUDIT.md` | Launch audit and free-API recommendations | — |

## Quick start

```bash
npm run setup          # installs root and bot dependencies
```

```bash
npm run verify         # lint + typecheck + all tests + production build
```

```bash
npm run serve          # website on http://localhost:8788 (behaves like Cloudflare Pages)
```

```bash
npm run test:e2e       # browser tests (needs: npm i -D playwright && npx playwright install chromium)
```

### Run the Telegram bot locally (polling, no public URL)

```bash
cp bot/.dev.vars.example bot/.dev.vars    # fill in a TEST bot token, Supabase secret key, and a free GROQ_API_KEY or GEMINI_API_KEY
```

```bash
npm --prefix bot run poll
```

Use a separate test bot from @BotFather. Telegram does not deliver updates to polling while a webhook is set.

### Deploy

1. **Database:** run `bot/sql/telegram.sql` in the Supabase SQL editor. It is safe to run again, and it adds the v1.1 columns and the `study_inbox` table.
2. **Bot:** follow `bot/README.md`. In short: `npx wrangler secret put …`, then `npm --prefix bot run deploy`, then `npm --prefix bot run setup:telegram`.
3. **Website:** run `npm run build` and deploy `dist/web` to Cloudflare Pages. Optionally set `CFG.telegramBot` in `web/index.html` first.

**Automatic deploys (recommended).** `.github/workflows/deploy.yml` deploys the website and the bot every time CI
passes on `main`. Turn it on once in GitHub → Settings → Secrets and variables → Actions: add the secrets
`CLOUDFLARE_API_TOKEN` (permissions: Cloudflare Pages Edit, Workers Scripts Edit, Queues Edit) and
`CLOUDFLARE_ACCOUNT_ID`, and the variable `PAGES_PROJECT` if your Pages project is not called `studybridge`.
Without them the workflow skips deploying and leaves a warning. Run it by hand from the Actions tab
("Deploy" → "Run workflow"). If your Pages project is connected to Git in the Cloudflare dashboard instead,
set its build output directory to `web` (or the build command to `npm run build` with output `dist/web`).

**Is it live?** `curl https://<site>/telegram-miniapp.js` must return the script, and
`TELEGRAM_BOT_TOKEN=… WORKER_URL=… npm --prefix bot run doctor` must report no problems.

## Design system and motion

- **Styles:** `web/design.css` holds the design tokens (colour, type scale, 4-pt spacing, radii, tinted elevations, motion curves) for light and dark mode, plus every component style. It loads after the base styles inside `web/index.html`.
- **Motion:** `web-src/motion.js` uses GSAP (ScrollTrigger, SplitText). Each screen (landing, sign-in, app) builds its animations inside a `gsap.context()` / `gsap.matchMedia()` and reverts them when the screen changes, so nothing leaks.
- **3D:** `web-src/bridge3d.js` is the Three.js "bridge of light" in the hero and on the sign-in screen. Glyphs from the seven languages cross a bridge and change script, while maths symbols stay the same. It is one draw call with the pixel ratio capped. It loads lazily, pauses when off-screen or in a hidden tab, and is skipped entirely with reduced motion, Save-Data, low-end devices, inside Telegram, or `?no3d`; a static SVG shows instead.
- **Build:** both files are bundled (self-hosted, no CDN) into `web/js/` with `npm run bundle`. Commit the output; CI runs `npm run bundle:check` and fails if `web/js` is out of date.
- **Screenshots:** `node scripts/screens.mjs` saves design-review screenshots (desktop and phone) to `dist/screens`.

## Configuration and secrets

All secret names are listed in [`.env.example`](.env.example). Secrets are **never** stored in the repo:

- Bot secrets go in Cloudflare (`npx wrangler secret put NAME`), or in `bot/.dev.vars` (git-ignored) for local runs.
- The website holds only public values: the Supabase URL and its *publishable* key.
- `npm run build` fails if a file in `web/` looks like it contains a secret key or token.

## Security overview

- The Telegram webhook checks `X-Telegram-Bot-Api-Secret-Token` in constant time and fails closed if the secret is missing.
- Bot updates are rate-limited per Telegram user. The Mini App API is rate-limited per IP, uses Cloudflare Rate Limiting bindings, and caps request bodies.
- Mini App sign-in verifies Telegram's signed `initData` (HMAC-SHA256) and refuses expired or future-dated proofs.
- Supabase row-level security applies to every table. The website can only read and delete its own `study_inbox` rows.
- Strict security headers are set in `web/_headers`, with a CSP in report-only mode.

## Free services used

OpenAlex, Wikipedia, Open Library, Cloudflare Workers AI, plus Groq and Gemini on their free tiers. Telegram Bot API. See `docs/AUDIT.md` for the full list and what to add next.
