// Validates Telegram Mini App `initData` (the signed login proof Telegram gives the page).
// Docs: HMAC-SHA256 with key = HMAC("WebAppData", bot_token).

const enc = new TextEncoder();

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function hmac(keyBytes, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}
const toHex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function validateInitData(initData, botToken, maxAgeSeconds = 3600) {
  if (!initData || typeof initData !== "string") throw new HttpError(400, "Missing initData");
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) throw new HttpError(401, "Missing hash");
  params.delete("hash");

  const checkString = [...params.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

  const secret = await hmac(enc.encode("WebAppData"), botToken);
  const expected = toHex(await hmac(secret, checkString));
  if (!safeEqual(expected, hash)) throw new HttpError(401, "Telegram login check failed");

  const authDate = Number(params.get("auth_date"));
  if (!authDate || Date.now() / 1000 - authDate > maxAgeSeconds) {
    throw new HttpError(401, "Telegram login expired. Close and reopen the app.");
  }
  let user = null;
  try {
    user = JSON.parse(params.get("user") || "null");
  } catch (e) {}
  if (!user || !user.id) throw new HttpError(401, "No Telegram user in login data");
  return { user, authDate };
}
