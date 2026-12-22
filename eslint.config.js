import js from "@eslint/js";
import globals from "globals";

// Globals defined by the main inline script in web/index.html and shared with the add-on scripts.
const appGlobals = Object.fromEntries(
  ["$", "esc", "S", "save", "addXP", "toast", "newId", "dstr", "callAI", "readFile", "filt", "statsHTML", "head", "mj", "run",
    "go", "render", "ROUTES", "NAV", "IC", "ic", "BRAND", "YEAR", "JSON_NOTE", "LANGS", "CFG", "Sync", "sb", "U", "match", "tipAll",
    "navOn", "loadPlan", "toast", "supabase", "turnstile", "MathJax"].map((n) => [n, "readonly"])
);

export default [
  { ignores: ["**/node_modules/**", "dist/**", "**/.wrangler/**", "web/js/**"] },
  js.configs.recommended,
  {
    rules: {
      "no-unused-vars": ["error", { args: "none", caughtErrors: "none" }],
      "no-empty": ["error", { allowEmptyCatch: true }],
      eqeqeq: ["error", "smart"],
      "no-implied-eval": "error",
      "no-new-func": "error",
    },
  },
  {
    files: ["bot/src/**/*.js"],
    languageOptions: { sourceType: "module", globals: { ...globals.serviceworker, ...globals.es2022 } },
  },
  {
    files: ["**/*.mjs", "scripts/**/*.js", "eslint.config.js", "bot/scripts/**", "bot/test/**"],
    languageOptions: { sourceType: "module", globals: { ...globals.node, ...globals.es2022 } },
  },
  {
    // functions passed to page.evaluate() run in the browser
    files: ["tests/e2e.mjs", "scripts/screens.mjs"],
    languageOptions: { globals: { ...globals.browser, S: "readonly" } },
  },
  {
    files: ["web/**/*.js"],
    languageOptions: { sourceType: "script", globals: { ...globals.browser, ...appGlobals, view: "writable", module: "readonly" } },
  },
  {
    // motion layer sources; bundled into web/js by scripts/bundle.mjs
    files: ["web-src/**/*.js"],
    languageOptions: { sourceType: "module", globals: { ...globals.browser, ...globals.es2022, view: "readonly" } },
  },
];
