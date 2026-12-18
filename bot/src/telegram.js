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

export class Tg {
  constructor(token) {
    this.token = token;
  }

  async call(method, body) {
    const r = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    const d = await r.json().catch(() => ({}));
    if (!d.ok) throw new Error(`Telegram ${method} failed: ${d.description || r.status}`);
    return d.result;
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
        disable_web_page_preview: true,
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

  // Telegram Stars invoice: currency XTR, exactly one price line, NO provider_token.
  sendInvoice(chatId, { title, description, payload, stars }) {
    return this.call("sendInvoice", {
      chat_id: chatId,
      title,
      description,
      payload,
      currency: "XTR",
      prices: [{ label: title, amount: stars }],
    });
  }
  answerPreCheckout(id, ok, errorMessage) {
    return this.call("answerPreCheckoutQuery", {
      pre_checkout_query_id: id,
      ok,
      ...(ok ? {} : { error_message: errorMessage || "Payment cannot be completed." }),
    });
  }

  sendPoll(chatId, p) {
    return this.call("sendPoll", {
      chat_id: chatId,
      question: p.question.slice(0, 300),
      options: p.options.map((o) => ({ text: String(o).slice(0, 100) })),
      type: "quiz",
      is_anonymous: false,
      correct_option_id: p.correct,
      ...(p.explanation ? { explanation: p.explanation.slice(0, 200) } : {}),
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
    const r = await fetch(`https://api.telegram.org/bot${this.token}/sendAudio`, { method: "POST", body: f });
    const d = await r.json().catch(() => ({}));
    if (!d.ok) throw new Error(`Telegram sendAudio failed: ${d.description || r.status}`);
    return d.result;
  }

  async downloadFile(fileId, maxBytes) {
    const info = await this.call("getFile", { file_id: fileId });
    if (!info.file_path) throw new Error("Telegram gave no file path (the file may be over 20 MB).");
    if (info.file_size && info.file_size > maxBytes) throw new Error("FILE_TOO_BIG");
    const r = await fetch(`https://api.telegram.org/file/bot${this.token}/${info.file_path}`);
    if (!r.ok) throw new Error("Could not download the file from Telegram.");
    const buf = await r.arrayBuffer();
    if (buf.byteLength > maxBytes) throw new Error("FILE_TOO_BIG");
    return buf;
  }
}

export const kb = (rows) => ({ reply_markup: { inline_keyboard: rows } });
