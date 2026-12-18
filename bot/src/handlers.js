import { Tg, kb } from "./telegram.js";
import { LANGS, PLANS, FREE, LIMITS, MAX_FILE_TEXT, RATE, isLang, langName, langDefaults } from "./config.js";
import { makeDb, planActive, isoWeek } from "./db.js";
import { readIncoming, sha } from "./files.js";
import { translateLecture, workedMath, writingTool, oralQuestions, makeQuiz, WRITE_TOOLS } from "./ai.js";
import { speak } from "./tts.js";
import { searchPapers, wikiSummary, searchBooks, formatPapers, formatWiki, formatBooks, cleanQuery } from "./resources.js";
import { upcoming, formatDeadlines } from "./alerts.js";
import { rateLimit } from "./security.js";

const WEB = (env) => env.WEB_APP_URL || "https://studybridge-6bd.pages.dev";
const openApp = (env, label = "📱 Open StudyBridge") => ({ text: label, web_app: { url: WEB(env) } });
const UPGRADE_ROW = [{ text: "⭐ View plans", callback_data: "plans" }];
const SAVE_BTN = { text: "📌 Save to StudyBridge", callback_data: "save" };
const dateOf = (iso) => new Date(iso).toISOString().slice(0, 10);

// ---------------------------------------------------------------- routing
export async function route(update, env, tg) {
  const db = makeDb(env);
  const who = (update.callback_query && update.callback_query.from) || (update.message && update.message.from);
  if (who && who.id && !(update.message && update.message.successful_payment)) {
    if (!(await rateLimit(env, `tg:${who.id}`, { limit: RATE.updatesPerMinute, windowSec: 60 }))) {
      if (update.callback_query) return tg.answerCallback(update.callback_query.id, "Slow down a little, please. 🙂");
      return; // silently drop floods
    }
  }
  if (update.callback_query) return onCallback(update.callback_query, env, tg, db);
  const msg = update.message;
  if (!msg || !msg.from || msg.from.is_bot) return;
  if (msg.chat.type !== "private") {
    if (msg.text && msg.text.startsWith("/")) await tg.send(msg.chat.id, "Please message me in a private chat. 🙂");
    return;
  }
  if (msg.successful_payment) return onPayment(msg, env, tg, db);
  const m = /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(msg.text || "");
  if (m) return onCommand(m[1].toLowerCase(), (m[2] || "").trim(), msg, env, tg, db);
  return onContent(msg, env, tg, db);
}

async function ensureLink(db, from) {
  let link = await db.getLink(from.id);
  if (!link) link = await db.saveLink(from.id, { first_name: from.first_name || null, username: from.username || null, ...langDefaults(from) });
  return link;
}

async function currentPlan(db, link) {
  if (!link || !link.user_id) return { paid: false, ent: null };
  const ent = await db.getEntitlement(link.user_id);
  return { paid: planActive(ent), ent };
}

async function enqueue(env, job) {
  if (env.JOBS) return env.JOBS.send(job);
  return processJob(job, env); // no queue configured: run it right here
}

// ---------------------------------------------------------------- commands
async function onCommand(cmd, args, msg, env, tg, db) {
  const chat = msg.chat.id, from = msg.from;
  const link = await ensureLink(db, from);

  switch (cmd) {
    case "help":
      return tg.send(chat, helpText(link), kb([[openApp(env)]]));

    case "cancel":
      await db.saveLink(from.id, { pending: null });
      return tg.send(chat, "OK, cancelled. Send /help to see what I can do.");

    case "papers":
    case "wiki":
    case "book":
      if (!cleanQuery(args)) {
        await db.saveLink(from.id, { pending: cmd });
        return tg.send(chat, cmd === "papers" ? "What topic should I search papers for? (e.g. graph neural networks)" : cmd === "wiki" ? "Which topic should I look up? (e.g. Fourier transform)" : "Which book or subject? (e.g. linear algebra)");
      }
      return lookup(cmd, args, chat, from, link, env, tg, db);

    case "save":
      return saveLast(chat, from, env, tg, db);

    case "deadlines": {
      if (!link.user_id) return tg.send(chat, "Add your exams on the website first, then link this chat with /link.", kb([[openApp(env)]]));
      const items = await db.getDeadlines(link.user_id);
      return tg.send(chat, formatDeadlines(upcoming(items)), kb([[openApp(env, "📱 Open timetable")]]));
    }

    case "alerts": {
      const on = args ? /^(on|yes|1|enable)$/i.test(args) : !link.alerts;
      await db.ensureUser(from, langDefaults(from));
      await db.saveLink(from.id, { alerts: on });
      return tg.send(chat, on
        ? "🔔 Daily reminders are ON. I will message you 7, 3 and 1 day before each exam or deadline you add in StudyBridge, and on the day.\nSend /alerts again to turn them off."
        : "🔕 Daily reminders are OFF. Send /alerts to turn them back on.");
    }

    case "link":
      return tg.send(chat,
        "🔗 Connect your StudyBridge web account\n\n1. Tap the button below to open StudyBridge inside Telegram.\n2. If you see the dashboard, you are already set up.\n3. To use an account you made with your email, sign out there, then log in with that email. I link it automatically and keep any plan you bought here.\n\nAfter linking, your notes, deadlines and plan are the same on the web and here.",
        kb([[openApp(env, "🔗 Open and link")]]));

    case "start":
      return tg.send(
        chat,
        `Welcome to StudyBridge, ${from.first_name || "student"}! 👋\n\n` +
          `I help you study university lectures in another language.\n\n` +
          `• Send me a lecture as text, a photo, a PDF or a Word file. I translate it and keep every formula unchanged.\n` +
          `• Send a maths problem. I solve it step by step.\n` +
          `• /oral – practise questions your professor may ask (with audio)\n` +
          `• /quiz – a quick quiz from your last material\n` +
          `• /write – paraphrase, check grammar, summarize or humanize text\n` +
          `• /papers, /wiki, /book – free research search\n` +
          `• /save – keep any answer in your StudyBridge notes, /alerts – deadline reminders\n` +
          `• /language – choose your languages (now: ${langName(link.native_lang)} → study in ${langName(link.target_lang)})\n\n` +
          `Free plan: 1 lecture translation per week and ${FREE.toolRunsPerDay} tool runs per day. Use /upgrade for unlimited. Send /help for every command.`,
        kb([[openApp(env)], UPGRADE_ROW])
      );

    case "language":
      return askNative(tg, chat);

    case "upgrade":
      return showPlans(tg, chat, env, db, link);

    case "plan": {
      const { paid, ent } = await currentPlan(db, link);
      return tg.send(
        chat,
        paid
          ? `✅ You have the ${ent.plan === "cram" ? "Exam Cram Pass" : "Pro Student Plan"}${ent.pro_until ? ` until ${dateOf(ent.pro_until)}` : ""}.`
          : `You are on the Free plan: ${FREE.lecturesPerWeek} lecture per week and ${FREE.toolRunsPerDay} tool runs per day.`,
        paid ? {} : kb([UPGRADE_ROW])
      );
    }

    case "math":
      await db.saveLink(from.id, { pending: "math" });
      return tg.send(chat, "Send me the maths problem now, as text or a photo. I will solve it step by step.");

    case "translate":
      await db.saveLink(from.id, { pending: "translate" });
      return tg.send(chat, "Send me the lecture now, as text, a photo, a PDF or a Word file.");

    case "write":
      return tg.send(chat, "Which writing tool do you want?", kb([
        [{ text: "Paraphrase", callback_data: "wt:paraphrase" }, { text: "Grammar check", callback_data: "wt:grammar" }],
        [{ text: "Summarize", callback_data: "wt:summarize" }, { text: "Humanize", callback_data: "wt:humanize" }],
      ]));

    case "oral": {
      const { paid } = await currentPlan(db, link);
      if (!paid) return tg.send(chat, "🎤 Oral Defense practice with audio is part of the Pro Student Plan and the Exam Cram Pass.", kb([UPGRADE_ROW]));
      if (!link.last_material) return tg.send(chat, "Send me your lecture or notes first (text, photo, PDF or Word). Then use /oral again.");
      await tg.send(chat, "⏳ Preparing your 3 professor questions… this can take up to a minute.");
      return enqueue(env, { type: "oral", chat_id: chat, from });
    }

    case "quiz":
      return startQuiz(tg, env, chat, from, link);

    case "paysupport":
      return tg.send(chat, `Payment help: tell us the date, the amount in Stars and what went wrong, and we will fix it.\nContact: ${env.SUPPORT_CONTACT || "see Help inside StudyBridge"}`);

    case "terms":
      return tg.send(chat, `Terms: ${WEB(env)}/terms\nPrivacy: ${WEB(env)}/privacy\nRefunds: ${WEB(env)}/refund`);

    default:
      return tg.send(chat, "I don't know that command. Send /help to see what I can do.");
  }
}

function helpText(link) {
  return (
    "📘 StudyBridge commands\n\n" +
    "Study\n/translate – translate a lecture (formulas kept)\n/math – solve a problem step by step\n/write – paraphrase, grammar, summarize, humanize\n/quiz – quiz from your last material\n/oral – oral defense practice (Pro)\n\n" +
    "Research (free, no limits)\n/papers <topic> – academic papers\n/wiki <topic> – short encyclopedia summary\n/book <topic> – textbooks\n\n" +
    "Sync with the website\n/save – save my last answer to your notes\n/deadlines – your upcoming exams\n/alerts – daily deadline reminders\n/link – connect your web account\n\n" +
    `Settings\n/language – now ${langName(link.native_lang)} → ${langName(link.target_lang)}\n/plan, /upgrade, /paysupport, /terms, /cancel\n\n` +
    "Tip: you can also just send me a lecture as text, a photo, a PDF or a Word file."
  );
}

// ---------------------------------------------------------------- free research lookups
async function lookup(kind, query, chat, from, link, env, tg, db) {
  const q = cleanQuery(query);
  if (!(await rateLimit(env, `look:${from.id}`, { limit: RATE.lookupsPerMinute, windowSec: 60, binding: "LOOKUP_LIMITER" }))) {
    return tg.send(chat, "That is a lot of searches in one minute. Please wait a moment and try again.");
  }
  await tg.typing(chat);
  let text, title, url = null;
  try {
    if (kind === "papers") {
      const list = await searchPapers(env, q, 5);
      text = formatPapers(q, list);
      title = `Papers: ${q}`;
    } else if (kind === "wiki") {
      const w = await wikiSummary(env, q, link.native_lang || "en");
      if (!w) return tg.send(chat, `I could not find an article for "${q}". Try another spelling or a broader topic.`);
      text = formatWiki(w);
      title = w.title;
      url = w.url;
    } else {
      const list = await searchBooks(env, q, 5);
      text = formatBooks(q, list);
      title = `Books: ${q}`;
    }
  } catch (e) {
    console.error("lookup failed", kind, e && e.message);
    return tg.send(chat, "The library service is not answering right now. Please try again in a minute.");
  }
  await db.saveLink(from.id, { last_output: text.slice(0, 20000), last_output_title: title.slice(0, 200), last_output_kind: kind === "papers" ? "paper" : kind, last_output_url: url });
  return tg.send(chat, text, kb([[SAVE_BTN], [openApp(env)]]));
}

async function saveLast(chat, from, env, tg, db) {
  const link = await db.ensureUser(from, langDefaults(from));
  if (!link.last_output) return tg.send(chat, "There is nothing to save yet. Translate, solve or search something first.");
  await db.saveToInbox(link.user_id, { kind: link.last_output_kind || "note", title: link.last_output_title || "Saved from Telegram", body: link.last_output, url: link.last_output_url });
  return tg.send(chat, "📌 Saved. It appears in StudyBridge → Notes the next time you open the website (or the app button below).", kb([[openApp(env)]]));
}

async function startQuiz(tg, env, chat, from, link) {
  if (!link.last_material) return tg.send(chat, "Send me your lecture or notes first (text, photo, PDF or Word). Then use /quiz.");
  await tg.send(chat, "⏳ Making your quiz…");
  return enqueue(env, { type: "quiz", chat_id: chat, from });
}

// ---------------------------------------------------------------- language picker
const langRows = (prefix) => {
  const codes = Object.keys(LANGS), rows = [];
  for (let i = 0; i < codes.length; i += 2) rows.push(codes.slice(i, i + 2).map((c) => ({ text: `${LANGS[c].flag} ${LANGS[c].name}`, callback_data: `${prefix}:${c}` })));
  return rows;
};
const askNative = (tg, chat) => tg.send(chat, "Step 1 of 2. Which language do you understand best (your native language)?", kb(langRows("nl")));
const askStudy = (tg, chat) => tg.send(chat, "Step 2 of 2. Which language are your lectures in (your study language)?", kb(langRows("sl")));

// ---------------------------------------------------------------- plans and payments
async function showPlans(tg, chat, env, db, link) {
  const { paid, ent } = await currentPlan(db, link);
  const now = paid ? `✅ Your plan: ${ent.plan === "cram" ? "Exam Cram Pass" : "Pro Student Plan"}${ent.pro_until ? ` (until ${dateOf(ent.pro_until)})` : ""}\n\n` : "";
  return tg.send(
    chat,
    `${now}⭐ StudyBridge plans\n\n` +
      `Free – ${FREE.lecturesPerWeek} lecture translation per week, ${FREE.toolRunsPerDay} tool runs per day.\n\n` +
      `${PLANS.pro.title} – ${PLANS.pro.stars} Stars\nUnlimited translations in 7 languages, Oral Defense prep, audio pronunciation and unlimited writing tools.\n\n` +
      `${PLANS.cram.title} – ${PLANS.cram.stars} Stars\nAll Pro features for 30 days. One payment, no renewal.\n\n` +
      `Buying again adds 30 more days to what you have left.`,
    kb([
      [{ text: `Pro – ${PLANS.pro.stars} ⭐`, callback_data: "buy:pro" }],
      [{ text: `Exam Cram Pass – ${PLANS.cram.stars} ⭐`, callback_data: "buy:cram" }],
    ])
  );
}

export function parsePayload(payload) {
  const m = /^(pro|cram):(\d+)$/.exec(String(payload || ""));
  return m ? { tier: m[1], telegramId: Number(m[2]) } : null;
}

// Must answer within 10 seconds, so this makes NO database calls.
export function checkPreCheckout(pre) {
  const p = parsePayload(pre.invoice_payload);
  if (!p || !PLANS[p.tier]) return "This item is not available.";
  if (pre.currency !== "XTR" || pre.total_amount !== PLANS[p.tier].stars) return "The price changed. Please start again from /upgrade.";
  if (p.telegramId !== pre.from.id) return "This invoice belongs to another account.";
  return null;
}

async function onPayment(msg, env, tg, db) {
  const sp = msg.successful_payment, from = msg.from, chat = msg.chat.id;
  const p = parsePayload(sp.invoice_payload);
  if (!p || !PLANS[p.tier] || sp.currency !== "XTR" || sp.total_amount !== PLANS[p.tier].stars || p.telegramId !== from.id) {
    console.error("Unexpected payment", JSON.stringify(sp));
    return tg.send(chat, "I received a payment I could not match to a plan. Please use /paysupport and we will sort it out.");
  }
  const link = await db.ensureUser(from, langDefaults(from));
  const rec = await db.recordPayment({ charge_id: sp.telegram_payment_charge_id, telegram_id: from.id, user_id: link.user_id, tier: p.tier, stars: sp.total_amount });
  if (!rec.isNew && rec.status === "granted") return; // Telegram re-sent it: already done
  const until = await db.grantPlan(link.user_id, PLANS[p.tier].plan, PLANS[p.tier].days);
  await db.markPayment(sp.telegram_payment_charge_id, "granted");
  return tg.send(chat, `✅ Thank you! Your ${PLANS[p.tier].title.replace(" (30 Days)", "")} is active until ${dateOf(until)}.\n\nIt also works on the website when you sign in with the same account.`, kb([[openApp(env)]]));
}

// ---------------------------------------------------------------- buttons
async function onCallback(cb, env, tg, db) {
  const from = cb.from, chat = cb.message && cb.message.chat.id, data = cb.data || "";
  if (!chat) return tg.answerCallback(cb.id);
  const link = await ensureLink(db, from);
  const [k, v] = data.split(":");

  if (k === "nl" && isLang(v)) {
    await db.saveLink(from.id, { native_lang: v });
    await tg.answerCallback(cb.id, `Native: ${langName(v)}`);
    return askStudy(tg, chat);
  }
  if (k === "sl" && isLang(v)) {
    const fresh = await db.getLink(from.id);
    if (fresh.native_lang === v) return tg.answerCallback(cb.id, "Pick a different language from your native one.");
    await db.saveLink(from.id, { target_lang: v });
    await tg.answerCallback(cb.id);
    return tg.send(chat, `Done ✅\nNative language: ${langName(fresh.native_lang)}\nStudy language: ${langName(v)}`);
  }
  if (k === "plans") {
    await tg.answerCallback(cb.id);
    return showPlans(tg, chat, env, db, link);
  }
  if (k === "buy" && PLANS[v]) {
    await tg.answerCallback(cb.id);
    return tg.sendInvoice(chat, { title: PLANS[v].title, description: PLANS[v].description, payload: `${v}:${from.id}`, stars: PLANS[v].stars });
  }
  if (k === "wt" && WRITE_TOOLS.includes(v)) {
    await db.saveLink(from.id, { pending: `write:${v}` });
    await tg.answerCallback(cb.id);
    return tg.send(chat, `OK – ${v}. Send me the text now (you can also send a Word file).`);
  }
  if (k === "save") {
    await tg.answerCallback(cb.id, "Saving…");
    return saveLast(chat, from, env, tg, db);
  }
  if (k === "quiz") {
    await tg.answerCallback(cb.id);
    return startQuiz(tg, env, chat, from, link);
  }
  return tg.answerCallback(cb.id);
}

// ---------------------------------------------------------------- incoming study material
// Guess: short text with a command word ("solve", "найти"...) or maths symbols is a problem; long text is a lecture.
// The user can always override with /math or /translate.
const MATH_SYMBOLS = /[=∫∑√∂≤≥≠±]|\\(?:frac|int|sum|sqrt|lim)|\d\s*[-+*/^]\s*\d/;
const MATH_COMMAND = /\b(?:solve|find|calculate|compute|simplify|prove|evaluate)\b|найд|реши|вычисл|упрост|докаж|求解|计算/i;
const MATH_TOPIC = /\b(?:integral|derivative|matrix|determinant|limit)\b|интеграл|производн|матриц|определител/i;
const looksLikeMath = (t) => {
  t = String(t || "").trim();
  if (!t || t.length > 300) return false;
  return MATH_SYMBOLS.test(t) || MATH_COMMAND.test(t) || (t.length <= 120 && MATH_TOPIC.test(t));
};

async function onContent(msg, env, tg, db) {
  const chat = msg.chat.id, from = msg.from;
  const link = await ensureLink(db, from);
  const text = msg.text || "";
  const caption = msg.caption || "";
  const hasFile = !!(msg.photo || msg.document);
  const pending = link.pending || "";
  if (pending) await db.saveLink(from.id, { pending: null });
  if ((pending === "papers" || pending === "wiki" || pending === "book") && text.trim()) return lookup(pending, text, chat, from, link, env, tg, db);

  let kind, tool = null;
  if (pending === "math") kind = "math";
  else if (pending.startsWith("write:")) { kind = "write"; tool = pending.slice(6); }
  else if (pending === "translate") kind = "lecture";
  else if (hasFile) kind = looksLikeMath(caption) ? "math" : "lecture";
  else if (looksLikeMath(text)) kind = "math";
  else if (text.trim().length < 40) return tg.send(chat, "Send me a lecture (text, photo, PDF or Word file) or a maths problem. Use /help to see everything I can do.");
  else kind = "lecture";

  if (!hasFile && text.length > LIMITS.maxTextChars) {
    return tg.send(chat, `That message is too long (${text.length} characters). Please send it as a Word, PDF or text file, or in parts of up to ${LIMITS.maxTextChars} characters.`);
  }
  await tg.send(chat, kind === "math" ? "⏳ Solving this as a maths problem, step by step… (If it is a lecture, send /translate first, then the lecture.)" : kind === "write" ? "⏳ Working on your text…" : "⏳ Translating… long lectures can take up to a minute.");
  const slim = { message_id: msg.message_id, text: msg.text, caption: msg.caption, photo: msg.photo, document: msg.document };
  return enqueue(env, { type: "content", kind, tool, chat_id: chat, from, msg: slim });
}

// ---------------------------------------------------------------- background jobs (queue consumer)
const friendly = (e) => {
  const m = String((e && e.message) || e);
  if (m === "FILE_TOO_BIG") return "That file is too big. Please send a file under 15 MB, or split it.";
  if (m === "UNSUPPORTED") return "I can read text, photos, PDF files and Word (.docx) files. Please send one of those.";
  if (m === "PDF_UNSUPPORTED") return "I cannot read PDF files with the current AI setup. Please send the lecture as a Word (.docx) or text file, or as photos of the pages.";
  if (m === "NO_AI_PROVIDER") return "The AI service is not set up yet. (Operator: set GROQ_API_KEY, GEMINI_API_KEY or AI_API_KEY, or enable Workers AI.)";
  return "Something went wrong on my side. Nothing was counted against your limits. Please try again in a minute.";
};

export async function processJob(job, env) {
  const tg = new Tg(env.TELEGRAM_BOT_TOKEN), db = makeDb(env);
  try {
    if (job.type === "content") return await runContent(job, env, tg, db);
    if (job.type === "oral") return await runOral(job, env, tg, db);
    if (job.type === "quiz") return await runQuiz(job, env, tg, db);
  } catch (e) {
    console.error("job failed", job.type, e && e.stack || e);
    await tg.send(job.chat_id, friendly(e)).catch(() => {});
  }
}

// Free-plan gate. Returns { stop: true } after telling the user, or { release() } to undo a charge if the AI fails.
async function gate(db, tg, link, paid, kind, lectureId, chat) {
  if (paid) return { release: async () => {}, note: "" };
  if (kind === "lecture") {
    const week = isoWeek();
    const r = await db.claimLecture(link.user_id, week, lectureId, FREE.lecturesPerWeek);
    if (r === 0) {
      await tg.send(chat, `You have used your ${FREE.lecturesPerWeek} free lecture translation for this week. 📚\nUpgrade for unlimited translations, or try again next week.`, kb([UPGRADE_ROW]));
      return { stop: true };
    }
    return { release: async () => { if (r === 1) await db.releaseLecture(link.user_id, week, lectureId); }, note: r === 1 ? "\n\n—\nThat was your free lecture for this week. /upgrade for unlimited." : "" };
  }
  if (FREE.countsAsToolRun[kind]) {
    const n = await db.bumpToolRun(link.user_id, FREE.toolRunsPerDay);
    if (n < 0) {
      await tg.send(chat, `You have used your ${FREE.toolRunsPerDay} free tool runs for today. Come back tomorrow, or upgrade for unlimited use.`, kb([UPGRADE_ROW]));
      return { stop: true };
    }
    return { release: () => db.refundToolRun(link.user_id), note: `\n\n—\nFree plan: ${FREE.toolRunsPerDay - n} tool run${FREE.toolRunsPerDay - n === 1 ? "" : "s"} left today.` };
  }
  return { release: async () => {}, note: "" };
}

async function runContent(job, env, tg, db) {
  const { chat_id: chat, from, kind } = job;
  const link = await db.ensureUser(from, langDefaults(from));
  const { paid } = await currentPlan(db, link);
  await tg.typing(chat);

  const input = job.msg.photo || job.msg.document ? await readIncoming(tg, job.msg) : { text: job.msg.text || "" };
  if (input.text !== undefined) {
    input.text = input.text.trim().slice(0, MAX_FILE_TEXT);
    if (!input.text) throw new Error("UNSUPPORTED");
  }
  if (kind === "write" && input.file) return tg.send(chat, "The writing tools work on text. Please send the text, or a Word (.docx) file.");
  if (kind === "write" && !WRITE_TOOLS.includes(job.tool)) return tg.send(chat, "Use /write to choose a tool first.");

  const g = await gate(db, tg, link, paid, kind, await sha(input.sourceId || input.text || ""), chat);
  if (g.stop) return;

  const native = link.native_lang, study = link.target_lang;
  let out;
  try {
    if (kind === "lecture") out = await translateLecture(env, { text: input.text, file: input.file, native, study });
    else if (kind === "math") out = await workedMath(env, { text: input.text || job.msg.caption || "", file: input.file, native, study });
    else out = await writingTool(env, { tool: job.tool, text: input.text });
  } catch (e) {
    await g.release().catch(() => {});
    throw e;
  }

  // remember the study text for /oral and /quiz
  const material = (kind === "write" ? input.text : input.text || out || "").slice(0, LIMITS.materialChars);
  const title = kind === "lecture" ? "Lecture translation" : kind === "math" ? "Worked maths" : `Writing: ${job.tool}`;
  await db.saveLink(from.id, {
    last_material: material,
    last_material_at: new Date().toISOString(),
    last_output: String(out || "").slice(0, 20000),
    last_output_title: `${title} · ${new Date().toISOString().slice(0, 10)}`,
    last_output_kind: "note",
    last_output_url: null,
  });

  const buttons = [[SAVE_BTN], [openApp(env, "📱 See formulas in StudyBridge")]];
  if (kind !== "write") buttons.push([{ text: "🧠 Quiz me on this", callback_data: "quiz" }]);
  const tip = kind === "write" ? "" : "\n\nFormulas appear as LaTeX here. Open StudyBridge to see them drawn properly.";
  return tg.send(chat, out + tip + g.note, kb(buttons));
}

async function runOral(job, env, tg, db) {
  const { chat_id: chat, from } = job;
  const link = await db.getLink(from.id);
  const { paid } = await currentPlan(db, link);
  if (!paid) return tg.send(chat, "Oral Defense practice is a Pro feature.", kb([UPGRADE_ROW]));
  if (!link.last_material) return tg.send(chat, "Send me your lecture or notes first.");
  const items = await oralQuestions(env, { material: link.last_material, native: link.native_lang, study: link.target_lang });
  const text = items.map((it, i) => `Question ${i + 1}\n${it.q}\n\nModel answer\n${it.a}\n\nIn ${langName(link.native_lang)}: ${it.hint || ""}`).join("\n\n———\n\n");
  await tg.send(chat, `🎤 Oral Defense practice (${langName(link.target_lang)})\n\n${text}`);
  let audioOk = true;
  for (let i = 0; i < items.length && audioOk; i++) {
    try {
      const bytes = await speak(env, `${items[i].q}\n\n${items[i].a}`);
      if (!bytes) { audioOk = false; await tg.send(chat, "🔈 Audio pronunciation is not switched on yet. The text above is ready to practise."); break; }
      await tg.sendAudio(chat, bytes, { title: `Question ${i + 1}`, caption: `Question ${i + 1} – listen and repeat` });
    } catch (e) {
      console.error("audio failed", e);
      audioOk = false;
      await tg.send(chat, "🔈 I could not make the audio this time. The text above is ready to practise.");
    }
  }
}

async function runQuiz(job, env, tg, db) {
  const { chat_id: chat, from } = job;
  const link = await db.ensureUser(from, langDefaults(from));
  const { paid } = await currentPlan(db, link);
  if (!link.last_material) return tg.send(chat, "Send me your lecture or notes first.");
  const g = await gate(db, tg, link, paid, "quiz", "", chat);
  if (g.stop) return;
  let qs;
  try {
    qs = await makeQuiz(env, { material: link.last_material, native: link.native_lang, study: link.target_lang });
  } catch (e) {
    await g.release().catch(() => {});
    throw e;
  }
  for (const q of qs) await tg.sendPoll(chat, { question: q.question, options: q.options, correct: q.correct, explanation: q.explanation });
  if (g.note) await tg.send(chat, g.note.trim().replace(/^—\n?/, ""));
}
