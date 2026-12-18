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

// StudyBridge is 100% free for now: there are no plans, tiers or usage limits.
// (The old Telegram Stars plans were removed. Abuse is held back by the rate limits in RATE.)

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
  ["oral", "Oral defense practice with audio"],
  ["papers", "Find academic papers (OpenAlex)"],
  ["wiki", "Quick Wikipedia summary of a topic"],
  ["book", "Find textbooks (Open Library)"],
  ["save", "Save my last answer to StudyBridge notes"],
  ["deadlines", "My upcoming exams and deadlines"],
  ["alerts", "Turn daily deadline reminders on or off"],
  ["link", "Connect your StudyBridge web account"],
  ["language", "Choose your languages"],
  ["cancel", "Cancel what I am waiting for"],
  ["terms", "Terms, privacy and refunds"],
];
