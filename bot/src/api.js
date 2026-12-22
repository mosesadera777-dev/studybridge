// Endpoints used by the StudyBridge web page when it is opened inside Telegram.
//   POST /api/telegram/auth  { initData }                       -> one-time sign-in token
//   POST /api/telegram/link  { initData } + Authorization: Bearer <web session token>  -> links the accounts

import { validateInitData, HttpError } from "./auth.js";
import { makeDb } from "./db.js";
import { langDefaults, RATE } from "./config.js";
import { rateLimit, readJson } from "./security.js";

const PATHS = new Set(["/api/telegram/auth", "/api/telegram/link"]);

// Origins allowed to call this API: WEB_APP_URL plus any in ALLOWED_ORIGINS (comma separated),
// for example a custom domain or a Cloudflare Pages preview address.
export function allowedOrigin(env, origin) {
  const list = [env.WEB_APP_URL || "https://studybridge-6bd.pages.dev", ...String(env.ALLOWED_ORIGINS || "").split(",")]
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean);
  return origin && list.includes(origin) ? origin : list[0];
}
function corsHeaders(env, origin) {
  return {
    "Access-Control-Allow-Origin": allowedOrigin(env, origin),
    "Access-Control-Allow-Headers": "content-type, authorization",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}
const jsonFor = (origin) => (obj, env, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...corsHeaders(env, origin) } });

export async function handleApi(request, env) {
  const origin = request.headers.get("origin") || "";
  const json = jsonFor(origin);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(env, origin) });
  try {
    if (request.method !== "POST") throw new HttpError(405, "POST only");
    const path = new URL(request.url).pathname;
    if (!PATHS.has(path)) throw new HttpError(404, "Not found");
    if (!env.TELEGRAM_BOT_TOKEN || !env.SUPABASE_SERVICE_ROLE_KEY) throw new HttpError(503, "Not configured");
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    if (!(await rateLimit(env, `api:${ip}`, { limit: RATE.apiPerMinute, windowSec: 60, binding: "API_LIMITER" }))) throw new HttpError(429, "Too many requests. Please wait a minute.");
    const body = await readJson(request, 16 * 1024).catch((e) => {
      throw new HttpError(e.status || 400, e.message);
    });
    if (!body || typeof body.initData !== "string" || body.initData.length > 8192) throw new HttpError(400, "Missing initData");
    const { user } = await validateInitData(body.initData, env.TELEGRAM_BOT_TOKEN, 3600);
    const db = makeDb(env);

    if (path === "/api/telegram/auth") {
      const link = await db.ensureUser(user, langDefaults(user));
      await db.saveLink(user.id, { first_name: user.first_name || null, username: user.username || null });
      const login = await db.mintLogin(link.user_id);
      return json({ type: "magiclink", email: login.email, token_hash: login.token_hash, native_lang: link.native_lang, target_lang: link.target_lang }, env);
    }

    if (path === "/api/telegram/link") {
      const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
      if (!token || token.length > 4096) throw new HttpError(401, "Sign in first");
      const web = await db.userFromToken(token);
      if (web.user_metadata && web.user_metadata.source === "telegram") throw new HttpError(400, "This is already the Telegram account.");
      const r = await db.linkWebAccount(user.id, web.id, user);
      return json({ linked: !!r.linked }, env);
    }

    throw new HttpError(404, "Not found");
  } catch (e) {
    const status = e.status || 500;
    if (status === 503) console.error("Mini App API is not configured (TELEGRAM_BOT_TOKEN / SUPABASE_SERVICE_ROLE_KEY)");
    if (status >= 500) console.error("api error", e && e.stack || e);
    return json({ error: status < 500 ? e.message : "Server error. Please try again." }, env, status);
  }
}
