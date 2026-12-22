// Thin wrapper around the Telegram Bot API (no libraries needed).

const MAX_MSG = 3900; // Telegram's hard limit is 4096

export function splitText(text, max = MAX_MSG) {
  const out = [];
  let rest = String(text || "").trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n\n", max);
    if (cut < max * 0.4) cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.4) cut = rest.lastIndexOf(" ", max);
    if (cut < max * 0.4) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out.length ? out : [""];
}

export class TelegramError extends Error {
  /** @param {string} method @param {number} code @param {string} description */
  constructor(method, code, description) {
    super(`Telegram ${method} failed (${code}): ${description}`);
    this.method = method;
    this.code = code;
    this.description = description;
  }
}

export class Tg {
  constructor(token) {
    this.token = token;
  }

  /**
   * Calls a Bot API method. Retries once when Telegram says "Too Many Requests" (429, with retry_after)
   * or the network fails, and gives up after 20 seconds. Errors carry Telegram's status and description
   * (never the token), so the logs say exactly what went wrong.
   * @param {string} method @param {any} [body]
   */
  async call(method, body) {
    for (let attempt = 0; ; attempt++) {
      let r, d;
      try {
        r = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body || {}),
          signal: AbortSignal.timeout(20000),
        });
        d = await r.json().catch(() => ({}));
      } catch (e) {
        if (attempt === 0) continue; // one retry for a dropped connection or timeout
        throw new TelegramError(method, 0, `network error: ${(e && e.message) || e}`);
      }
      if (d.ok) return d.result;
      const retry = d.parameters && d.parameters.retry_after;
      if (r.status === 429 && attempt === 0 && retry && retry <= 10) {
        await new Promise((ok) => setTimeout(ok, retry * 1000));
        continue;
      }
      throw new TelegramError(method, d.error_code || r.status, d.description || r.statusText || "unknown error");
    }
  }

  // Sends long text as several messages. `extra` (for example a keyboard) goes on the last one.
  async send(chatId, text, extra = {}) {
    const parts = splitText(text);
    let res;
    for (let i = 0; i < parts.length; i++) {
      const last = i === parts.length - 1;
      res = await this.call("sendMessage", {
        chat_id: chatId,
        text: parts[i] || "…",
        link_preview_options: { is_disabled: true },
        ...(last ? extra : {}),
      });
    }
    return res;
  }

  typing(chatId) {
    return this.call("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
  }
  answerCallback(id, text) {
    return this.call("answerCallbackQuery", { callback_query_id: id, ...(text ? { text } : {}) }).catch(() => {});
  }
  editMarkup(chatId, messageId, markup) {
    return this.call("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: markup }).catch(() => {});
  }

  // StudyBridge is free, so the bot sends no invoices. It still answers (refuses) a stray pre-checkout.
  answerPreCheckout(id, ok, errorMessage) {
    return this.call("answerPreCheckoutQuery", {
      pre_checkout_query_id: id,
      ok,
      ...(ok ? {} : { error_message: errorMessage || "Payment cannot be completed." }),
    });
  }

  sendPoll(chatId, p) {
    // Telegram rejects empty options, more than 10 options, and a correct index outside the list.
    const options = p.options.map((o) => String(o ?? "").trim().slice(0, 100)).filter(Boolean).slice(0, 10);
    const correct = Number(p.correct);
    if (options.length < 2 || !Number.isInteger(correct) || correct < 0 || correct >= options.length) {
      return Promise.reject(new Error("BAD_QUIZ"));
    }
    return this.call("sendPoll", {
      chat_id: chatId,
      question: String(p.question).trim().slice(0, 300),
      options: options.map((text) => ({ text })),
      type: "quiz",
      is_anonymous: false,
      correct_option_id: correct,
      ...(p.explanation ? { explanation: String(p.explanation).slice(0, 200) } : {}),
    });
  }

  /** @param {any} chatId @param {ArrayBuffer} bytes @param {{title?: string, caption?: string}} [meta] */
  async sendAudio(chatId, bytes, meta = {}) {
    const { title, caption } = meta;
    const f = new FormData();
    f.set("chat_id", String(chatId));
    if (title) f.set("title", title.slice(0, 60));
    if (caption) f.set("caption", caption.slice(0, 200));
    f.set("audio", new Blob([bytes], { type: "audio/mpeg" }), "pronunciation.mp3");
    const r = await fetch(`https://api.telegram.org/bot${this.token}/sendAudio`, { method: "POST", body: f, signal: AbortSignal.timeout(30000) });
    const d = await r.json().catch(() => ({}));
    if (!d.ok) throw new TelegramError("sendAudio", d.error_code || r.status, d.description || "unknown error");
    return d.result;
  }

  async downloadFile(fileId, maxBytes) {
    const info = await this.call("getFile", { file_id: fileId });
    if (!info.file_path) throw new Error("Telegram gave no file path (the file may be over 20 MB).");
    if (info.file_size && info.file_size > maxBytes) throw new Error("FILE_TOO_BIG");
    const r = await fetch(`https://api.telegram.org/file/bot${this.token}/${info.file_path}`, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error("Could not download the file from Telegram.");
    const buf = await r.arrayBuffer();
    if (buf.byteLength > maxBytes) throw new Error("FILE_TOO_BIG");
    return buf;
  }
}

export const kb = (rows) => ({ reply_markup: { inline_keyboard: rows } });
