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
