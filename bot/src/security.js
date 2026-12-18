// Small security helpers shared by the webhook, the Mini App API and the poller.

/** Constant-time string comparison (no early exit on the first different character). */
export function safeEqual(a, b) {
  a = String(a ?? "");
  b = String(b ?? "");
  let d = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

/** Telegram allows 1-256 characters: A-Z, a-z, 0-9, _ and -. */
export const validWebhookSecret = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{16,256}$/.test(s);

// Fallback limiter: a fixed window kept in this Worker isolate's memory.
// It is per isolate (not global), so it only slows abuse down; bind RATE_LIMITER for a real global limit.
const windows = new Map();
function memoryLimit(key, limit, windowSec, now = Date.now()) {
  const slot = Math.floor(now / (windowSec * 1000));
  const k = `${key}|${slot}`;
  const n = (windows.get(k) || 0) + 1;
  windows.set(k, n);
  if (windows.size > 5000) {
    for (const old of windows.keys()) {
      if (!old.endsWith(`|${slot}`)) windows.delete(old);
    }
  }
  return n <= limit;
}
export const _resetRateLimits = () => windows.clear();

/**
 * Returns true when the action is allowed.
 * Uses the Cloudflare Workers Rate Limiting binding when configured (free), otherwise the in-memory window.
 * @param {any} env
 * @param {string} key
 * @param {{limit:number, windowSec:number, binding?:string}} opts
 */
export async function rateLimit(env, key, { limit, windowSec, binding = "RATE_LIMITER" }) {
  const rl = env && env[binding];
  if (rl && typeof rl.limit === "function") {
    try {
      const { success } = await rl.limit({ key });
      return !!success;
    } catch (e) {
      console.error("rate limiter binding failed, using memory fallback", e);
    }
  }
  return memoryLimit(key, limit, windowSec);
}

/** Reads a JSON body with a size cap. Throws an Error with .status 413 / 400. */
export async function readJson(request, maxBytes = 16 * 1024) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > maxBytes) throw Object.assign(new Error("Request too large"), { status: 413 });
  const text = await request.text();
  if (text.length > maxBytes) throw Object.assign(new Error("Request too large"), { status: 413 });
  try {
    return JSON.parse(text);
  } catch (e) {
    throw Object.assign(new Error("Bad request"), { status: 400 });
  }
}

/** Fails fast with a clear message when a required secret is missing. */
export function missingSecrets(env, names) {
  return names.filter((n) => !env || !env[n] || !String(env[n]).trim());
}
