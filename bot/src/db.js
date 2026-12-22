// Supabase adapter. Uses the SERVICE (secret) key, so it only ever runs inside this Worker.
// It uses telegram_links and study_inbox (sql/telegram.sql) plus Supabase Auth.

import { HttpError } from "./auth.js";

// Columns added by the v1.1 part of sql/telegram.sql. If that migration was not run, saving them fails
// with PostgREST "Could not find the 'x' column", which used to break every answer. Now the bot drops
// the unknown columns, keeps working, and logs which migration is missing.
const MISSING_COLUMN = /Could not find the '([a-z_]+)' column/i;
const MIGRATION_HINT = "Run bot/sql/telegram.sql in the Supabase SQL editor (it is safe to run again).";
const GRANT_HINT = "Run bot/sql/telegram.sql again in the Supabase SQL editor: its last section grants the bot access (safe to run again).";

/** A database problem the operator must fix (missing table or column, wrong key). */
export class DbSetupError extends HttpError {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(status, message);
    this.setup = true;
  }
}

export function makeDb(env) {
  const base = env.SUPABASE_URL.replace(/\/$/, "");
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  // New "sb_secret_..." keys go in `apikey` only. Old JWT-style service keys also go in Authorization.
  const headers = (extra = {}) => ({
    apikey: key,
    ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}),
    "content-type": "application/json",
    ...extra,
  });

  /** @param {string} path @param {{method?: string, body?: any, prefer?: string, raw?: boolean}} [opts] */
  async function req(path, { method = "GET", body, prefer, raw } = {}) {
    const r = await fetch(base + path, {
      method,
      headers: headers(prefer ? { Prefer: prefer } : {}),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (e) {
      data = text;
    }
    if (raw) return { status: r.status, data };
    if (!r.ok) {
      const msg = (data && (data.message || data.msg || data.error_description || data.error)) || r.statusText;
      const code = data && data.code;
      // 42P01 / PGRST205: table missing. PGRST204: column missing. 401/403: wrong or missing service key.
      // 42501: the key is fine but the service_role has no privileges on this table (newer Supabase
      // projects no longer grant them automatically). Re-running the SQL file adds the grants.
      if (code === "42501") throw new DbSetupError(r.status || 403, `Database setup: ${msg}. The service_role has no access to this table. ${GRANT_HINT}`);
      if (code === "42P01" || code === "PGRST205" || code === "PGRST204" || r.status === 401 || r.status === 403) {
        throw new DbSetupError(r.status >= 500 ? 502 : r.status, `Database setup: ${msg}. ${r.status === 401 || r.status === 403 ? "Check SUPABASE_SERVICE_ROLE_KEY (it must be the secret key)." : MIGRATION_HINT}`);
      }
      throw new HttpError(r.status >= 500 ? 502 : r.status, `Database: ${msg}`);
    }
    return data;
  }

  const db = {
    /** Checks the tables and columns the bot needs. Returns a list of problems (empty = all good). */
    async checkSchema() {
      const problems = [];
      const probe = async (path, what) => {
        try {
          await req(path);
        } catch (e) {
          problems.push(`${what}: ${(e && e.message) || e}`);
        }
      };
      await probe(`/rest/v1/telegram_links?select=telegram_id,user_id,native_lang,target_lang,pending,last_material&limit=1`, "telegram_links");
      await probe(`/rest/v1/telegram_links?select=alerts,last_alert_on,last_output,last_output_title,last_output_kind,last_output_url&limit=1`, "telegram_links v1.1 columns");
      await probe(`/rest/v1/study_inbox?select=id&limit=1`, "study_inbox");
      await probe(`/rest/v1/user_state?select=user_id&limit=1`, "user_state");
      return problems;
    },

    // ---------- Telegram link rows ----------
    async getLink(telegramId) {
      const id = Number(telegramId);
      if (!Number.isSafeInteger(id)) throw new HttpError(400, "Bad Telegram id");
      const rows = await req(`/rest/v1/telegram_links?telegram_id=eq.${id}&select=*&limit=1`);
      return rows && rows[0] ? rows[0] : null;
    },
    async saveLink(telegramId, patch) {
      if (!Number.isSafeInteger(Number(telegramId))) throw new HttpError(400, "Bad Telegram id");
      let body = { telegram_id: telegramId, ...patch, updated_at: new Date().toISOString() };
      for (let tries = 0; ; tries++) {
        try {
          const rows = await req(`/rest/v1/telegram_links?on_conflict=telegram_id`, {
            method: "POST",
            prefer: "resolution=merge-duplicates,return=representation",
            body,
          });
          return (rows && rows[0]) || body;
        } catch (e) {
          const col = MISSING_COLUMN.exec((e && e.message) || "");
          if (!col || tries >= 8 || !(col[1] in body) || col[1] === "telegram_id") throw e;
          console.error(`telegram_links has no "${col[1]}" column; saving without it. ${MIGRATION_HINT}`);
          body = { ...body };
          delete body[col[1]];
        }
      }
    },

    // Makes sure this Telegram user has a StudyBridge account. Telegram-only users get a hidden one.
    async ensureUser(from, defaults = {}) {
      let link = await db.getLink(from.id);
      if (link && link.user_id) return link;
      const domain = env.SHADOW_EMAIL_DOMAIN || "telegram.invalid";
      const email = `tg-${from.id}@${domain}`;
      const password = crypto.randomUUID() + "!Aa1";


      const res = await req(`/auth/v1/admin/users`, {
        method: "POST",
        raw: true,
        body: {
          email,
          password,
          email_confirm: true,
          user_metadata: { source: "telegram", telegram_id: from.id, first_name: from.first_name || "" },
        },
      });
      let userId = res.data && res.data.id;
      if (!userId) {
        // Account already exists (for example the link row was deleted): find it by email, page by page.
        let found = null;
        for (let page = 1; page <= 50 && !found; page++) {
          const list = await req(`/auth/v1/admin/users?page=${page}&per_page=1000`);
          const users = (list && list.users) || [];
          found = users.find((u) => u.email === email) || null;
          if (users.length < 1000) break;
        }
        if (!found) throw new HttpError(500, "Could not create the Telegram account. " + JSON.stringify(res.data).slice(0, 200));
        userId = found.id;
      }
      link = await db.saveLink(from.id, {
        user_id: userId,
        first_name: from.first_name || null,
        username: from.username || null,
        ...defaults,
      });
      return link;
    },

    // ---------- Telegram -> web sync ----------
    // Items saved in Telegram land in study_inbox; the website moves them into the user's notes on next load.
    async saveToInbox(userId, item) {
      if (!userId) throw new HttpError(400, "No StudyBridge account");
      const row = {
        user_id: userId,
        kind: ["note", "paper", "book", "wiki"].includes(item.kind) ? item.kind : "note",
        title: String(item.title || "Saved from Telegram").slice(0, 200),
        body: String(item.body || "").slice(0, 20000),
        url: item.url ? String(item.url).slice(0, 1000) : null,
        source: "telegram",
      };
      await req(`/rest/v1/study_inbox`, { method: "POST", body: row, prefer: "return=minimal" });
      return row;
    },
    // Exams and deadlines the user added on the website (stored in user_state.data.items).
    async getDeadlines(userId) {
      if (!userId) return [];
      const rows = await req(`/rest/v1/user_state?user_id=eq.${encodeURIComponent(userId)}&select=items:data->items&limit=1`);
      const items = rows && rows[0] && rows[0].items;
      return Array.isArray(items) ? items : [];
    },
    async deadlinesFor(userIds) {
      if (!userIds.length) return new Map();
      const ids = userIds.map((x) => `"${String(x).replace(/"/g, "")}"`).join(",");
      const rows = await req(`/rest/v1/user_state?user_id=in.(${encodeURIComponent(ids)})&select=user_id,items:data->items`);
      return new Map((rows || []).map((r) => [r.user_id, Array.isArray(r.items) ? r.items : []]));
    },
    async alertRecipients(limit = 500) {
      return (await req(`/rest/v1/telegram_links?alerts=eq.true&user_id=not.is.null&select=telegram_id,user_id,native_lang,last_alert_on&limit=${limit}`)) || [];
    },

    // ---------- Web account sign-in and linking ----------
    async userFromToken(accessToken) {
      const r = await fetch(`${base}/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${accessToken}` } });
      if (!r.ok) throw new HttpError(401, "Your StudyBridge session is not valid. Sign in again.");
      return r.json();
    },
    // One-time login proof for the web app: it exchanges token_hash for a real session.
    async mintLogin(userId) {
      const u = await req(`/auth/v1/admin/users/${userId}`);
      if (!u || !u.email) throw new HttpError(500, "This account has no email to sign in with.");
      const link = await req(`/auth/v1/admin/generate_link`, { method: "POST", body: { type: "magiclink", email: u.email } });
      const hashed = link && (link.hashed_token || (link.properties && link.properties.hashed_token));
      if (!hashed) throw new HttpError(500, "Could not create a sign-in token.");
      return { email: u.email, token_hash: hashed };
    },
    // Moves a Telegram user onto a real web account. Saved items move with it, nothing is lost.
    async linkWebAccount(telegramId, webUserId, from) {
      const mine = await db.getLink(telegramId);
      const taken = await req(`/rest/v1/telegram_links?user_id=eq.${webUserId}&select=telegram_id&limit=1`);
      if (taken && taken[0] && Number(taken[0].telegram_id) !== Number(telegramId)) {
        throw new HttpError(409, "This StudyBridge account is already linked to a different Telegram account.");
      }
      if (mine && mine.user_id && mine.user_id !== webUserId) {
        // things saved in Telegram before linking move to the web account
        await req(`/rest/v1/study_inbox?user_id=eq.${encodeURIComponent(mine.user_id)}`, { method: "PATCH", body: { user_id: webUserId } }).catch((e) => console.error("inbox move failed", e && e.message));
        // the hidden Telegram-only account must give up user_id (it is unique)
        await req(`/rest/v1/telegram_links?telegram_id=eq.${telegramId}`, { method: "PATCH", body: { user_id: null } });
      }
      await db.saveLink(telegramId, {
        user_id: webUserId,
        first_name: (from && from.first_name) || (mine && mine.first_name) || null,
        username: (from && from.username) || (mine && mine.username) || null,
      });
      return { linked: true };
    },
  };
  return db;
}
