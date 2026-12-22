import { Tg, kb } from "./telegram.js";
import { LANGS, LIMITS, MAX_FILE_TEXT, RATE, isLang, langName, langDefaults } from "./config.js";
import { makeDb } from "./db.js";
import { TelegramError } from "./telegram.js";
import { readIncoming } from "./files.js";
import { translateLecture, workedMath, writingTool, oralQuestions, makeQuiz, WRITE_TOOLS } from "./ai.js";
import { speak } from "./tts.js";
import { searchPapers, wikiSummary, searchBooks, formatPapers, formatWiki, formatBooks, cleanQuery } from "./resources.js";
import { upcoming, formatDeadlines } from "./alerts.js";
import { rateLimit } from "./security.js";

const WEB = (env) => env.WEB_APP_URL || "https://studybridge-6bd.pages.dev";
const openApp = (env, label = "📱 Open StudyBridge") => ({ text: label, web_app: { url: WEB(env) } });
const SAVE_BTN = { text: "📌 Save to StudyBridge", callback_data: "save" };

// Remembers the last answer for /save. Runs after the answer is sent and never breaks it:
// a database hiccup must not cost the student a translation they already received.
async function remember(db, telegramId, patch) {
  try {
    await db.saveLink(telegramId, patch);
  } catch (e) {
    console.error("could not remember the last answer", (e && e.message) || e);
  }
}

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
  if (msg.successful_payment) return onPayment(msg, env, tg);
  const m = /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(msg.text || "");
  if (m) return onCommand(m[1].toLowerCase(), (m[2] || "").trim(), msg, env, tg, db);
  return onContent(msg, env, tg, db);
}

async function ensureLink(db, from) {
  let link = await db.getLink(from.id);
  if (!link) link = await db.saveLink(from.id, { first_name: from.first_name || null, username: from.username || null, ...langDefaults(from) });
  return link;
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
          `Everything is free and unlimited for every student. Send /help for every command.`,
        kb([[openApp(env)]])
      );

    case "language":
      return askNative(tg, chat);

    case "upgrade":
    case "plan":
      return tg.send(chat, FREE_TEXT, kb([[openApp(env)]]));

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
      if (!link.last_material) return tg.send(chat, "Send me your lecture or notes first (text, photo, PDF or Word). Then use /oral again.");
      await tg.send(chat, "⏳ Preparing your 3 professor questions… this can take up to a minute.");
      return enqueue(env, { type: "oral", chat_id: chat, from });
    }

    case "quiz":
      return startQuiz(tg, env, chat, from, link);

    case "paysupport":
      return tg.send(chat, `StudyBridge is free now, so there is nothing to pay. If you paid for a plan earlier and want a refund, tell us the date and the amount in Stars.\nContact: ${env.SUPPORT_CONTACT || "see Help inside StudyBridge"}`);

    case "terms":
      return tg.send(chat, `Terms: ${WEB(env)}/terms\nPrivacy: ${WEB(env)}/privacy\nRefunds: ${WEB(env)}/refund`);

    default:
      return tg.send(chat, "I don't know that command. Send /help to see what I can do.");
  }
}

function helpText(link) {
  return (
    "📘 StudyBridge commands\n\n" +
    "Study\n/translate – translate a lecture (formulas kept)\n/math – solve a problem step by step\n/write – paraphrase, grammar, summarize, humanize\n/quiz – quiz from your last material\n/oral – oral defense practice\n\n" +
    "Research (free, no limits)\n/papers <topic> – academic papers\n/wiki <topic> – short encyclopedia summary\n/book <topic> – textbooks\n\n" +
    "Sync with the website\n/save – save my last answer to your notes\n/deadlines – your upcoming exams\n/alerts – daily deadline reminders\n/link – connect your web account\n\n" +
    `Settings\n/language – now ${langName(link.native_lang)} → ${langName(link.target_lang)}\n/paysupport, /terms, /cancel\n\n` +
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
  const sent = await tg.send(chat, text, kb([[SAVE_BTN], [openApp(env)]]));
  await remember(db, from.id, { last_output: text.slice(0, 20000), last_output_title: title.slice(0, 200), last_output_kind: kind === "papers" ? "paper" : kind, last_output_url: url });
  return sent;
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

// ---------------------------------------------------------------- free access (no paid plans)
export const FREE_TEXT =
  "🎉 StudyBridge is 100% free right now.\n\nEvery student gets unlimited lecture translations, worked maths, writing tools, quizzes, " +
  "Oral Defense practice with audio, research search and reminders. No plans, no limits, no payment.";

// Old invoices could still be opened: refuse them, nothing needs to be bought. Answers fast (no database calls).
export function checkPreCheckout(pre) {
  return "StudyBridge is free now, so no payment is needed. Nothing was charged.";
}

// Should never happen (every checkout is refused), but if Telegram reports a payment, log it and offer a refund.
async function onPayment(msg, env, tg) {
  console.error("Unexpected payment while StudyBridge is free", JSON.stringify(msg.successful_payment));
  return tg.send(msg.chat.id, "StudyBridge is free now, so you did not need to pay. Send /paysupport and we will refund your Stars.");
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
  if (k === "plans" || k === "buy") {
    // buttons on old messages
    await tg.answerCallback(cb.id);
    return tg.send(chat, FREE_TEXT);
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
export const friendly = (e) => {
  const m = String((e && e.message) || e);
  if (m === "FILE_TOO_BIG") return "That file is too big. Please send a file under 15 MB, or split it.";
  if (m === "UNSUPPORTED") return "I can read text, photos, PDF files and Word (.docx) files. Please send one of those.";
  if (m === "PDF_UNSUPPORTED") return "I cannot read PDF files with the current AI setup. Please send the lecture as a Word (.docx) or text file, or as photos of the pages.";
  if (m === "AI_DAILY_LIMIT") return "Today's free AI allowance is used up. Please try again tomorrow. (Operator: add a free GROQ_API_KEY or GEMINI_API_KEY to remove this limit.)";
  if (m === "NO_AI_PROVIDER") return "The AI service is not set up yet. (Operator: set GROQ_API_KEY, GEMINI_API_KEY or AI_API_KEY, or enable Workers AI.)";
  if (e && e.setup) return "StudyBridge is still being set up on our side, so I cannot save your work yet. Please try again a little later.";
  if (/^The AI (did not|returned)/.test(m)) return m; // already written for the student
  if (/AI error (429|503)|rate limit|overloaded|timed? ?out|aborted/i.test(m)) return "The AI is very busy right now. Please send it again in a minute.";
  if (e instanceof TelegramError && /file is too big/i.test(e.description)) return "That file is too big for Telegram bots (20 MB). Please split it or send it as text.";
  return "Something went wrong on my side. Please try again in a minute.";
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

async function runContent(job, env, tg, db) {
  const { chat_id: chat, from, kind } = job;
  const link = await db.ensureUser(from, langDefaults(from));
  await tg.typing(chat);

  const input = job.msg.photo || job.msg.document ? await readIncoming(tg, job.msg) : { text: job.msg.text || "" };
  if (input.text !== undefined) {
    input.text = input.text.trim().slice(0, MAX_FILE_TEXT);
    if (!input.text) throw new Error("UNSUPPORTED");
  }
  if (kind === "write" && input.file) return tg.send(chat, "The writing tools work on text. Please send the text, or a Word (.docx) file.");
  if (kind === "write" && !WRITE_TOOLS.includes(job.tool)) return tg.send(chat, "Use /write to choose a tool first.");

  const native = link.native_lang, study = link.target_lang;
  let out;
  if (kind === "lecture") out = await translateLecture(env, { text: input.text, file: input.file, native, study });
  else if (kind === "math") out = await workedMath(env, { text: input.text || job.msg.caption || "", file: input.file, native, study });
  else out = await writingTool(env, { tool: job.tool, text: input.text });

  // remember the study text for /oral and /quiz
  const material = (kind === "write" ? input.text : input.text || out || "").slice(0, LIMITS.materialChars);
  const title = kind === "lecture" ? "Lecture translation" : kind === "math" ? "Worked maths" : `Writing: ${job.tool}`;
  const buttons = [[SAVE_BTN], [openApp(env, "📱 See formulas in StudyBridge")]];
  if (kind !== "write") buttons.push([{ text: "🧠 Quiz me on this", callback_data: "quiz" }]);
  const tip = kind === "write" ? "" : "\n\nFormulas appear as LaTeX here. Open StudyBridge to see them drawn properly.";
  const answer = String(out || "").trim() || "I could not produce an answer this time. Please try again.";
  const sent = await tg.send(chat, answer + tip, kb(buttons));
  await remember(db, from.id, {
    last_material: material,
    last_material_at: new Date().toISOString(),
    last_output: String(out || "").slice(0, 20000),
    last_output_title: `${title} · ${new Date().toISOString().slice(0, 10)}`,
    last_output_kind: "note",
    last_output_url: null,
  });
  return sent;
}

async function runOral(job, env, tg, db) {
  const { chat_id: chat, from } = job;
  const link = await db.getLink(from.id);
  if (!link || !link.last_material) return tg.send(chat, "Send me your lecture or notes first.");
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
  if (!link.last_material) return tg.send(chat, "Send me your lecture or notes first.");
  const qs = await makeQuiz(env, { material: link.last_material, native: link.native_lang, study: link.target_lang });
  let sent = 0;
  for (const q of qs) {
    try {
      await tg.sendPoll(chat, { question: q.question, options: q.options, correct: q.correct, explanation: q.explanation });
      sent++;
    } catch (e) {
      console.error("quiz question skipped", (e && e.message) || e); // one bad question must not stop the others
    }
  }
  if (!sent) return tg.send(chat, "The AI wrote a quiz I could not send. Please press 🧠 Quiz me or send /quiz again.");
}
