# StudyBridge launch audit (December 2026)

## What was already built

| Area | State before this branch |
|---|---|
| **Website** (`web/`, static, Cloudflare Pages) | One-page app in `index.html` (~780 lines of inline JS): sign-up/log-in with Supabase Auth (Turnstile, breach-checked passwords), dashboard with streaks/XP, timetable planner, subjects/units, lecture translation in 7 languages (formulas kept), key terms, explain/ask, assignment helper, worked math, quizzes, flashcards, mock exams, oral defense, cheat sheets, notes, Anki/PDF export, cloud sync to a `user_state` row, Telegram Mini App sign-in. `writing-tools.js` adds paraphrase/grammar/AI-detector/plagiarism/humanizer/summarizer. Legal pages: Terms, Privacy, Refunds. |
| **Telegram bot** (`bot/`, Cloudflare Worker) | Webhook with secret header, Cloudflare Queue for slow jobs, lecture translation (text/photo/PDF/Word), worked math, writing tools, `/oral` with audio, `/quiz` polls, free-plan limits in Postgres (atomic RPCs), Telegram Stars payments (idempotent by charge id), Mini App auto-login and web-account linking with plan merge. 52 end-to-end tests with mocked Telegram/Supabase/AI. |
| **Database** | `bot/sql/telegram.sql` (links, daily usage, payments, RPCs, RLS). `user_state.sql` and `plans.sql` are referenced but are **not in the repo**. |

## What was broken or incomplete (and what this branch does)

| # | Finding | Fix |
|---|---|---|
| 1 | **Direct visits to `/writing-tools` (and any add-on route) could open the dashboard instead**: sign-in finished before the add-on scripts registered their routes. | `boot()` now starts at `DOMContentLoaded`. Covered by the browser test. |
| 2 | No local **polling mode**; the bot only worked behind a public webhook. | `npm run poll` (long polling, same handler as the webhook via `src/updates.js`). |
| 3 | Webhook secret compared with `!==` (not constant-time). An unset secret answered 403 with no hint. | Constant-time compare; missing secrets fail closed with 503 and a log line; `/health` endpoint (no secret values). |
| 4 | **No rate limiting** on the webhook or the Mini App API. No body size limits. | Per-user / per-IP limits (Cloudflare Rate Limiting bindings, in-memory fallback), 1 MB / 16 KB body caps, `initData` type/size checks, future-dated `auth_date` refused. |
| 5 | `/help` was a copy of `/start`; no `/cancel`; no way to link accounts from the chat. | Real `/help`, `/cancel`, `/link`. |
| 6 | Without `AI_API_KEY`, PDFs were sent to Workers AI as a placeholder string, producing a fake "translation". | Clear `PDF_UNSUPPORTED` message. Added **Groq** and **Gemini** free-tier providers; `AI_PROVIDER` switch; 90 s AI timeouts. |
| 7 | Nothing flowed from Telegram to the website (only plans). No reminders. | `/save` + **Save button** → `study_inbox` → website imports into Notes. `/deadlines` reads the website timetable. `/alerts` + daily **Cron** reminders 7/3/1/0 days before exams. |
| 8 | Setup script hard-coded the command list (out of sync with the code). | `npm run setup:telegram` (Node) reads `COMMANDS` from `src/config.js` and validates the secret. |
| 9 | SEO: no `og:image`, Twitter card, JSON-LD, manifest, or touch icon; sitemap without `lastmod`; no About or 404 page. | All added; `og-image.png` and icons generated; About + 404 pages; sitemap/robots updated. |
| 10 | Accessibility: no skip link, no `aria-current`, dialogs did not take or return focus, no visible focus style, blank screen while booting, motion not reduced. | Skip links, `aria-current`, focus trap/restore in dialogs, `:focus-visible`, boot skeleton, loading shimmer on AI actions, `prefers-reduced-motion`. |
| 11 | Mobile bottom nav squeezed 7+ items into 11 px labels. | Scrollable nav with 64 px minimum targets; no horizontal page overflow (tested at 390 px). |
| 12 | Legal pages contained `[payment provider]` placeholders and did not mention the Telegram bot, Stars payments or the research services. | Updated Privacy, Terms and Refunds. Governing law set to **Kenya**. |
| 13 | `.gitignore` ignored `.env*` (so an `.env.example` could never be committed) and did not ignore `bot/.dev.vars`. | Fixed. |
| 14 | No lint, typecheck, build or CI; no website tests. | ESLint, `tsc --checkJs`, site checks (links, SEO, secrets, headers), web unit tests, Playwright E2E, `npm run build`, GitHub Actions. |

### Still open (needs the owner)
- The website AI relay Worker (`studybridge-ai2`) is **not in this repo**, so its validation could not be audited. Now that everything is free, make sure it does not still return 402 "upgrade" errors or enforce the old 1-lecture-a-week limit; it should only rate-limit for abuse.
- `user_state.sql` and `plans.sql` are not in the repo. Add them so the database can be rebuilt from git.
- Set `CFG.telegramBot` in `web/index.html` to the bot's username to show the Telegram call-to-action.

## Free APIs: recommendations

| API | Cost | Use in StudyBridge | Status |
|---|---|---|---|
| **OpenAlex** | Free, no key, CC0 data (~100k requests/day; add `mailto` for the polite pool) | Paper search with citations and open-access PDF links | **Integrated** (web Library + `/papers`) |
| **Wikipedia REST** | Free, no key | Topic summaries in the student's language (7 Wikipedias) | **Integrated** (web Library + `/wiki`) |
| **Open Library** | Free, no key | Textbook search, covers | **Integrated** (web Library + `/book`) |
| **Groq** | Generous free tier (rate-limited) | Fast Llama models for translation, quizzes and summaries | **Integrated** as a bot AI provider |
| **Google Gemini** (AI Studio) | Free tier | Multimodal (photos of slides) via the OpenAI-compatible endpoint | **Integrated** as a bot AI provider |
| **Cloudflare Workers AI** | Free daily allowance | Default AI with no key | Already used; kept |
| **Cloudflare Rate Limiting, Cron Triggers, Queues** | Free on Workers | Abuse protection, reminders, background jobs | **Integrated** |
| **Telegram Bot API** (webhooks) | Free | Bot, Mini App | Already used; hardened |
| Crossref REST | Free, no key | DOI metadata and reference formatting (APA/MLA) for citations | Recommended next |
| Semantic Scholar Graph API | Free (key optional, rate-limited) | Paper recommendations and TL;DR summaries | Recommended next |
| arXiv API | Free | Preprints in maths, CS and physics | Recommended next |
| Hipolabs University Domains List | Free | University autocomplete at sign-up; detecting `.edu` emails | Recommended next |
| Hugging Face Inference (free tier) | Free, rate-limited | Fallback models (e.g. NLLB translation) | Optional |
| Free Dictionary API (dictionaryapi.dev) | Free | Word definitions and pronunciation in Key terms | Optional |

## Update: StudyBridge is 100% free (for now)
- **Web:** removed the pricing tiers, upgrade modal and pill, `?plan=` checkout intent, the 1-lecture-per-week limit and every
  "Pro feature" gate (Oral Defense, audio, PDF/Anki export). The account panel shows "Free · all features unlocked".
  The landing page, FAQ, JSON-LD (`isAccessibleForFree`), Terms §9, Privacy and the Refund Policy now say it is free.
- **Bot:** removed the Stars plans, `/upgrade` invoices, the weekly lecture and daily tool-run limits and the `/oral` Pro gate.
  `/plan`, `/upgrade`, `/paysupport` and old "buy" buttons now explain that everything is free. A stray pre-checkout is
  refused; an unexpected payment is logged and the user is offered a refund. Only the anti-abuse rate limits remain.
- **Terms:** governing law is Kenya.
