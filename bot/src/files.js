// Reads what the user sent: text, photo, PDF, Word (.docx), plain text files.

import { LIMITS } from "./config.js";

const b64 = (buf) => {
  const u8 = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
};

async function inflateRaw(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Response(stream).arrayBuffer();
}

function xmlToText(xml) {
  return xml
    .replace(/<\/w:p>/g, "\n")
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br[^>]*\/>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// A .docx is a ZIP file. We read word/document.xml out of it with no library.
export async function docxToText(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf), dec = new TextDecoder();
  let e = u8.length - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("That does not look like a Word (.docx) file.");
  const count = dv.getUint16(e + 10, true);
  let p = dv.getUint32(e + 16, true);
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const lho = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    if (name === "word/document.xml") {
      const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
      const data = u8.subarray(start, start + csize);
      const xml = method === 0 ? dec.decode(data) : dec.decode(await inflateRaw(data));
      return xmlToText(xml);
    }
    p += 46 + nlen + elen + clen;
  }
  throw new Error("Could not find any text in that Word file.");
}

// Returns { text } or { file: {kind, mime, base64} }, plus `sourceId` used to recognise the same lecture again.
export async function readIncoming(tg, msg) {
  if (msg.photo && msg.photo.length) {
    const best = msg.photo[msg.photo.length - 1];
    const buf = await tg.downloadFile(best.file_id, LIMITS.maxFileBytes);
    return { file: { kind: "image", mime: "image/jpeg", base64: b64(buf) }, sourceId: best.file_unique_id };
  }
  const d = msg.document;
  if (d) {
    const name = (d.file_name || "").toLowerCase(), mime = d.mime_type || "";
    if (d.file_size && d.file_size > LIMITS.maxFileBytes) throw new Error("FILE_TOO_BIG");
    const buf = await tg.downloadFile(d.file_id, LIMITS.maxFileBytes);
    if (mime === "application/pdf" || name.endsWith(".pdf")) return { file: { kind: "pdf", mime: "application/pdf", base64: b64(buf) }, sourceId: d.file_unique_id };
    if (name.endsWith(".docx") || mime.includes("wordprocessingml")) return { text: await docxToText(buf), sourceId: d.file_unique_id };
    if (/^image\/(jpeg|png|webp|gif)$/.test(mime)) return { file: { kind: "image", mime, base64: b64(buf) }, sourceId: d.file_unique_id };
    if (mime.startsWith("text/") || /\.(txt|md|tex)$/.test(name)) return { text: new TextDecoder().decode(buf), sourceId: d.file_unique_id };
    throw new Error("UNSUPPORTED");
  }
  if (msg.text) return { text: msg.text };
  throw new Error("UNSUPPORTED");
}

export async function sha(s) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}
