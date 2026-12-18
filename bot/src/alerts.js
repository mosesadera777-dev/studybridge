// Daily deadline reminders in Telegram, built from the exams and deadlines the student adds on the website.
// Runs from the Worker's free Cron Trigger (see wrangler.toml). Students opt in with /alerts.

import { Tg, kb } from "./telegram.js";
import { makeDb } from "./db.js";

export const REMIND_DAYS = [0, 1, 3, 7];

/** "YYYY-MM-DD" in UTC. */
export const dayKey = (d = new Date()) => new Date(d).toISOString().slice(0, 10);

/** Whole days from `today` to `date` (both YYYY-MM-DD). */
export function daysUntil(date, today = dayKey()) {
  const a = Date.parse(`${today}T00:00:00Z`), b = Date.parse(`${String(date).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

/** Items due within `horizon` days, soonest first. */
export function upcoming(items, today = dayKey(), horizon = 14) {
  return (Array.isArray(items) ? items : [])
    .filter((i) => i && i.name && i.date)
    .map((i) => ({ name: String(i.name).slice(0, 120), type: i.type === "exam" ? "exam" : "assignment", date: String(i.date).slice(0, 10), left: daysUntil(i.date, today) }))
    .filter((i) => i.left !== null && i.left >= 0 && i.left <= horizon)
    .sort((a, b) => a.left - b.left || a.name.localeCompare(b.name));
}

const when = (n) => (n === 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`);

export function formatDeadlines(list) {
  if (!list.length) return "No exams or deadlines in the next 14 days. 🎉\nAdd them in StudyBridge → Dashboard → Timetable.";
  return "🗓 Coming up\n\n" + list.map((i) => `${i.type === "exam" ? "📝" : "📌"} ${i.name} – ${when(i.left)} (${i.date})`).join("\n");
}

/** The reminder text for today, or "" when nothing needs a reminder. */
export function reminderText(items, today = dayKey()) {
  const due = upcoming(items, today, 7).filter((i) => REMIND_DAYS.includes(i.left));
  if (!due.length) return "";
  return "⏰ Study reminder\n\n" + due.map((i) => `${i.type === "exam" ? "📝 Exam" : "📌 Deadline"}: ${i.name} – ${when(i.left)}`).join("\n") + "\n\nTurn these off any time with /alerts.";
}

export async function runDailyAlerts(env, now = new Date()) {
  const db = makeDb(env), tg = new Tg(env.TELEGRAM_BOT_TOKEN), today = dayKey(now);
  const people = (await db.alertRecipients()).filter((p) => p.last_alert_on !== today);
  if (!people.length) return { sent: 0 };
  const items = await db.deadlinesFor(people.map((p) => p.user_id));
  const web = env.WEB_APP_URL || "https://studybridge-6bd.pages.dev";
  let sent = 0;
  for (const p of people) {
    const text = reminderText(items.get(p.user_id) || [], today);
    try {
      if (text) {
        await tg.send(p.telegram_id, text, kb([[{ text: "📱 Open StudyBridge", web_app: { url: `${web}/dashboard` } }]]));
        sent++;
      }
      await db.saveLink(p.telegram_id, { last_alert_on: today });
    } catch (e) {
      // 403 = the user blocked the bot: stop alerting them.
      if (/blocked|deactivated|chat not found/i.test(String(e && e.message))) await db.saveLink(p.telegram_id, { alerts: false }).catch(() => {});
      else console.error("alert failed", p.telegram_id, e && e.message);
    }
  }
  return { sent };
}
