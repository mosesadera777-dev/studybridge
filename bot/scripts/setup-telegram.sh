#!/usr/bin/env bash
# Connects Telegram to your Worker. Run it once after `wrangler deploy`.
#
#   TELEGRAM_BOT_TOKEN="123:ABC" \
#   TELEGRAM_WEBHOOK_SECRET="the-same-secret-you-gave-wrangler" \
#   WORKER_URL="https://studybridge-bot.mosesadera777.workers.dev" \
#   bash scripts/setup-telegram.sh
set -euo pipefail
: "${TELEGRAM_BOT_TOKEN:?Set TELEGRAM_BOT_TOKEN}"
: "${TELEGRAM_WEBHOOK_SECRET:?Set TELEGRAM_WEBHOOK_SECRET}"
: "${WORKER_URL:?Set WORKER_URL}"
WEB_APP_URL="${WEB_APP_URL:-https://studybridge-6bd.pages.dev}"

api() { curl -sS "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/$1" -H 'content-type: application/json' -d "$2"; echo; }

echo "1/4 Webhook";   api setWebhook "{\"url\":\"${WORKER_URL%/}/telegram\",\"secret_token\":\"${TELEGRAM_WEBHOOK_SECRET}\",\"allowed_updates\":[\"message\",\"callback_query\",\"pre_checkout_query\"],\"drop_pending_updates\":true}"
echo "2/4 Commands";  api setMyCommands '{"commands":[
 {"command":"start","description":"Start and open StudyBridge"},
 {"command":"language","description":"Choose your languages"},
 {"command":"translate","description":"Translate a lecture"},
 {"command":"math","description":"Solve a maths problem step by step"},
 {"command":"write","description":"Paraphrase, grammar, summarize, humanize"},
 {"command":"oral","description":"Oral defense practice (Pro)"},
 {"command":"quiz","description":"Quick quiz from your last material"},
 {"command":"plan","description":"See your plan"},
 {"command":"upgrade","description":"Pro Student Plan and Exam Cram Pass"},
 {"command":"paysupport","description":"Payment help"},
 {"command":"terms","description":"Terms, privacy and refunds"},
 {"command":"help","description":"What I can do"}]}'
echo "3/4 Menu button"; api setChatMenuButton "{\"menu_button\":{\"type\":\"web_app\",\"text\":\"StudyBridge\",\"web_app\":{\"url\":\"${WEB_APP_URL}\"}}}"
echo "4/4 Check";     api getWebhookInfo '{}'
echo "Done. In the last answer, \"url\" must be your Worker address and there must be no \"last_error_message\"."
