// Endpoints used by the StudyBridge web page when it is opened inside Telegram.
//   POST /api/telegram/auth  { initData }                       -> one-time sign-in token
//   POST /api/telegram/link  { initData } + Authorization: Bearer <web session token>  -> links the accounts

import { validateInitData, HttpError } from "./auth.js";
import { makeDb } from "./db.js";
import { langDefaults } from "./config.js";

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin": env.WEB_APP_URL || "https://studybridge-6bd.pages.dev",
    "Access-Control-Allow-Headers": "content-type, authorization",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}
const json = (obj, env, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...corsHeaders(env) } });

export async function handleApi(request, env) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(env) });
  try {
    if (request.method !== "POST") throw new HttpError(405, "POST only");
    const path = new URL(request.url).pathname;
    const body = await request.json().catch(() => {
      throw new HttpError(400, "Bad request");
    });
    const { user } = await validateInitData(body.initData, env.TELEGRAM_BOT_TOKEN, 3600);
    const db = makeDb(env);

    if (path === "/api/telegram/auth") {
      const link = await db.ensureUser(user, langDefaults(user));
      await db.saveLink(user.id, { first_name: user.first_name || null, username: user.username || null });
      const login = await db.mintLogin(link.user_id);
      return json({ type: "magiclink", email: login.email, token_hash: login.token_hash, native_lang: link.native_lang, target_lang: link.target_lang }, env);
    }

    if (path === "/api/telegram/link") {
      const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      if (!token) throw new HttpError(401, "Sign in first");
      const web = await db.userFromToken(token);
      if (web.user_metadata && web.user_metadata.source === "telegram") throw new HttpError(400, "This is already the Telegram account.");
      const r = await db.linkWebAccount(user.id, web.id, user);
      return json({ linked: true, merged_plan: r.mergedPlan }, env);
    }

    throw new HttpError(404, "Not found");
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error("api error", e && e.stack || e);
    return json({ error: status < 500 ? e.message : "Server error. Please try again." }, env, status);
  }
}
