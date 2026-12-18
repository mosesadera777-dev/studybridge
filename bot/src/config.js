// Everything you may want to change lives here.

export const LANGS = {
  en: { name: "English",    flag: "🇬🇧" },
  ru: { name: "Russian",    flag: "🇷🇺" },
  zh: { name: "Chinese",    flag: "🇨🇳" },
  fr: { name: "French",     flag: "🇫🇷" },
  es: { name: "Spanish",    flag: "🇪🇸" },
  ar: { name: "Arabic",     flag: "🇸🇦" },
  pt: { name: "Portuguese", flag: "🇵🇹" },
};
export const isLang = (c) => Object.prototype.hasOwnProperty.call(LANGS, c);
export const langName = (c) => (LANGS[c] ? LANGS[c].name : "English");

// Telegram Stars (currency "XTR"). `plan` matches the values in your `entitlements` table.
export const PLANS = {
  pro: {
    plan: "pro",
    stars: 380,
    days: 30,
    title: "Pro Student Plan (30 Days)",
    description: "Unlimited 7-language lecture translation, Oral Defense prep, audio pronunciation and unlimited writing tools for 30 days.",
  },
  cram: {
    plan: "cram",
    stars: 800,
    days: 30,
    title: "Exam Cram Pass (30 Days)",
    description: "All Pro features for 30 days. One-time payment, no renewal.",
  },
};

export const FREE = {
  lecturesPerWeek: 1,
  toolRunsPerDay: 5,
  // Which actions use up the 5 daily runs on the Free plan. Change to false to make one free.
  countsAsToolRun: { write: true, math: true, quiz: true },
};

export const LIMITS = {
  maxTextChars: 12000,          // text sent in one message
  maxFileBytes: 15 * 1024 * 1024,
  materialChars: 8000,          // how much recent material is kept for /oral and /quiz
  chunkChars: 3500,             // long text is translated in pieces of this size
  parallel: 3,                  // pieces translated at the same time
};

export const MAX_FILE_TEXT = 40000; // characters read from a PDF/Word/text file

// First-time defaults: native language from the user's Telegram app language, study language Russian.
export function langDefaults(from) {
  const lc = String((from && from.language_code) || "en").slice(0, 2).toLowerCase();
  const native = isLang(lc) ? lc : "en";
  return { native_lang: native, target_lang: native === "ru" ? "en" : "ru" };
}

// Abuse protection (per Telegram user / per IP). Bind RATE_LIMITER in wrangler.toml for a global limit.
export const RATE = {
  updatesPerMinute: 30,   // messages + button presses from one Telegram user
  lookupsPerMinute: 10,   // /papers, /wiki, /book
  apiPerMinute: 20,       // Mini App sign-in / link calls from one IP
};

// The bot's command menu. scripts/telegram-setup.mjs sends this list to Telegram (setMyCommands).
export const COMMANDS = [
  ["start", "Start and open StudyBridge"],
  ["help", "What I can do"],
  ["translate", "Translate a lecture"],
  ["math", "Solve a maths problem step by step"],
  ["write", "Paraphrase, grammar, summarize, humanize"],
  ["quiz", "Quick quiz from your last material"],
  ["oral", "Oral defense practice (Pro)"],
  ["papers", "Find academic papers (OpenAlex)"],
  ["wiki", "Quick Wikipedia summary of a topic"],
  ["book", "Find textbooks (Open Library)"],
  ["save", "Save my last answer to StudyBridge notes"],
  ["deadlines", "My upcoming exams and deadlines"],
  ["alerts", "Turn daily deadline reminders on or off"],
  ["link", "Connect your StudyBridge web account"],
  ["language", "Choose your languages"],
  ["plan", "See your plan"],
  ["upgrade", "Pro Student Plan and Exam Cram Pass"],
  ["cancel", "Cancel what I am waiting for"],
  ["paysupport", "Payment help"],
  ["terms", "Terms, privacy and refunds"],
];
