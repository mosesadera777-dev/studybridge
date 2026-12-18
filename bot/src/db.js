// Supabase adapter. Uses the SERVICE (secret) key, so it only ever runs inside this Worker.
// It re-uses your existing tables: entitlements, lecture_usage (from plans.sql).

import { HttpError } from "./auth.js";

export const planActive = (ent, now = Date.now()) => {
  if (!ent) return false;
  const until = ent.pro_until ? Date.parse(ent.pro_until) : null;
  return (ent.plan === "pro" && (!until || until > now)) || (ent.plan === "cram" && !!until && until > now);
};

export function isoWeek(d = new Date()) {
  // ISO-8601 week, e.g. "2026-W49"
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const week = Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7);
  return `${y}-W${String(week).padStart(2, "0")}`;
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
      throw new HttpError(r.status >= 500 ? 502 : r.status, `Database: ${msg}`);
    }
    return data;
  }

  const db = {
    // ---------- Telegram link rows ----------
    async getLink(telegramId) {
      const id = Number(telegramId);
      if (!Number.isSafeInteger(id)) throw new HttpError(400, "Bad Telegram id");
      const rows = await req(`/rest/v1/telegram_links?telegram_id=eq.${id}&select=*&limit=1`);
      return rows && rows[0] ? rows[0] : null;
    },
    async saveLink(telegramId, patch) {
      if (!Number.isSafeInteger(Number(telegramId))) throw new HttpError(400, "Bad Telegram id");
      const rows = await req(`/rest/v1/telegram_links?on_conflict=telegram_id`, {
        method: "POST",
        prefer: "resolution=merge-duplicates,return=representation",
        body: { telegram_id: telegramId, ...patch, updated_at: new Date().toISOString() },
      });
      return rows[0];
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
        // Account already exists (for example the link row was deleted): find it by email.
        const list = await req(`/auth/v1/admin/users?page=1&per_page=1000`);
        const found = ((list && list.users) || []).find((u) => u.email === email);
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

    // ---------- Plans ----------
    async getEntitlement(userId) {
      const rows = await req(`/rest/v1/entitlements?user_id=eq.${userId}&select=plan,pro_until&limit=1`);
      return rows && rows[0] ? rows[0] : null;
    },
    // Adds `days` to the plan. If the user already has time left, the new time is added after it.
    async grantPlan(userId, plan, days) {
      const ent = await db.getEntitlement(userId);
      const now = Date.now();
      const left = planActive(ent, now) && ent.pro_until ? Date.parse(ent.pro_until) : now;
      const until = new Date(Math.max(left, now) + days * 86400000).toISOString();
      await req(`/rest/v1/entitlements?on_conflict=user_id`, {
        method: "POST",
        prefer: "resolution=merge-duplicates",
        body: { user_id: userId, plan, pro_until: until, updated_at: new Date().toISOString() },
      });
      return until;
    },

    // ---------- Free-plan counters ----------
    async claimLecture(userId, week, lectureId, limit) {
      return req(`/rest/v1/rpc/claim_lecture`, { method: "POST", body: { p_user: userId, p_week: week, p_lecture: lectureId, p_limit: limit } });
    },
    async releaseLecture(userId, week, lectureId) {
      await req(`/rest/v1/lecture_usage?user_id=eq.${userId}&week=eq.${week}&lecture_id=eq.${encodeURIComponent(lectureId)}`, { method: "DELETE" });
    },
    async bumpToolRun(userId, limit) {
      return req(`/rest/v1/rpc/bump_tool_usage`, { method: "POST", body: { p_user: userId, p_limit: limit } }); // -1 = limit reached
    },
    async refundToolRun(userId) {
      await req(`/rest/v1/rpc/refund_tool_usage`, { method: "POST", body: { p_user: userId } });
    },

    // ---------- Payments ----------
    // Returns the stored payment row. `isNew` is false when Telegram re-sent the same payment.
    async recordPayment(p) {
      const rows = await req(`/rest/v1/telegram_payments?on_conflict=charge_id`, {
        method: "POST",
        prefer: "resolution=ignore-duplicates,return=representation",
        body: p,
      });
      if (rows && rows[0]) return { ...rows[0], isNew: true };
      const old = await req(`/rest/v1/telegram_payments?charge_id=eq.${encodeURIComponent(p.charge_id)}&select=*&limit=1`);
      return { ...old[0], isNew: false };
    },
    async markPayment(chargeId, status) {
      await req(`/rest/v1/telegram_payments?charge_id=eq.${encodeURIComponent(chargeId)}`, { method: "PATCH", body: { status } });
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
    // Moves a Telegram user onto a real web account. Plans are merged, nothing is lost.
    async linkWebAccount(telegramId, webUserId, from) {
      const mine = await db.getLink(telegramId);
      const taken = await req(`/rest/v1/telegram_links?user_id=eq.${webUserId}&select=telegram_id&limit=1`);
      if (taken && taken[0] && Number(taken[0].telegram_id) !== Number(telegramId)) {
        throw new HttpError(409, "This StudyBridge account is already linked to a different Telegram account.");
      }
      let mergedPlan = null;
      if (mine && mine.user_id && mine.user_id !== webUserId) {
        const a = await db.getEntitlement(mine.user_id);
        const b = await db.getEntitlement(webUserId);
        const best = [a, b].filter((e) => planActive(e)).sort((x, y) => (Date.parse(y.pro_until || "2999-01-01") - Date.parse(x.pro_until || "2999-01-01")))[0];
        if (best && !(b && b.plan === best.plan && b.pro_until === best.pro_until)) {
          await req(`/rest/v1/entitlements?on_conflict=user_id`, {
            method: "POST",
            prefer: "resolution=merge-duplicates",
            body: { user_id: webUserId, plan: best.plan, pro_until: best.pro_until, updated_at: new Date().toISOString() },
          });
          mergedPlan = best.plan;
        }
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
      return { mergedPlan };
    },
  };
  return db;
}
