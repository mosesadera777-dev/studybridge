// All AI calls live here. Default provider: Anthropic (Claude) via AI_API_KEY.
// To use another provider, only change `complete()` below.

import { LIMITS, langName } from "./config.js";

export async function complete(env, { system, content, maxTokens = 2500 }) {
  if (env.AI_API_KEY) {
    const r = await fetch("https://" + ["api", "anthropic", "com"].join(".") + "/v1/messages", {
      method: "POST",
      headers: { "x-api-key": env.AI_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: env.AI_MODEL && !env.AI_MODEL.startsWith("@cf/") ? env.AI_MODEL : "claude-sonnet-4-5",
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content }],
      }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`AI error ${r.status}: ${(d.error && d.error.message) || r.statusText}`);
    return (d.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
  }

  let hasImage = false;
  const userContent = Array.isArray(content)
    ? content.map((b) => {
        if (b.type === "image" && b.source) {
          hasImage = true;
          return { type: "image_url", image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } };
        }
        if (b.type === "text") return { type: "text", text: b.text };
        return { type: "text", text: "[Attached PDF: please switch to Claude or paste text for PDFs]" };
      })
    : String(content);

  const model = hasImage
    ? "@cf/meta/llama-3.2-11b-vision-instruct"
    : env.AI_MODEL || "@cf/mistralai/mistral-small-3.1-24b-instruct";

  const res = await env.AI.run(model, {
    messages: [
      ...(system ? [{ role: "system", content: system }] : []),
      { role: "user", content: userContent },
    ],
    max_tokens: maxTokens,
  });

  return res.response || (res.choices && res.choices[0]?.message?.content) || "";
}



// ---------- helpers ----------
const MATH_KEEP =
  "Keep every formula, equation, LaTeX ($...$ and $$...$$), symbol, variable, number, unit and line of code EXACTLY unchanged. Translate only the words around them.";
const PLAIN = "Reply in plain text only: no markdown symbols (no **, #, backticks). Keep paragraph breaks.";

// Builds the message content: plain text, or a photo / PDF the model can read directly.
function body(instruction, { text, file }) {
  const blocks = [];
  if (file && file.kind === "image") blocks.push({ type: "image", source: { type: "base64", media_type: file.mime, data: file.base64 } });
  if (file && file.kind === "pdf") blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: file.base64 } });
  blocks.push({ type: "text", text: text ? `${instruction}\n\n<material>\n${text}\n</material>` : instruction });
  return blocks;
}

export function chunkText(text, size = LIMITS.chunkChars) {
  const parts = String(text).split(/\n{2,}|(?<=[.!?。！？])\s+/);
  const out = [];
  let cur = "";
  for (const p of parts) {
    if (cur && cur.length + p.length + 2 > size) {
      out.push(cur);
      cur = p;
    } else cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur.trim()) out.push(cur);
  return out.length ? out : [String(text)];
}

async function pool(items, n, fn) {
  const res = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        res[k] = await fn(items[k], k);
      }
    })
  );
  return res;
}

function parseJson(s) {
  try {
    return JSON.parse(String(s).trim().replace(/^```(?:json)?|```$/g, "").trim());
  } catch (e) {
    throw new Error("The AI returned a malformed answer. Please try again.");
  }
}

// ---------- 1) Lecture translation (math stays unchanged) ----------
export async function translateLecture(env, { text, file, native, study }) {
  const n = langName(native), s = langName(study);
  const system =
    `You are StudyBridge, a careful university lecture translator. ${MATH_KEEP} ${PLAIN} ` +
    `Translate faithfully; do not summarise, shorten or add comments.`;
  const rule = `Translate into ${n}. If the text is already written in ${n}, translate it into ${s} instead.`;
  if (file) {
    const out = await complete(env, { system, content: body(`${rule} First read all the text in the attached file, then translate it. Output only the translation.`, { file }) });
    return out;
  }
  const parts = chunkText(text);
  const res = await pool(parts, LIMITS.parallel, (p) =>
    complete(env, { system, content: body(`${rule} Output only the translation of this part.`, { text: p }) })
  );
  return res.join("\n\n");
}

// ---------- 2) Worked maths ----------
export async function workedMath(env, { text, file, native, study }) {
  const n = langName(native), s = langName(study);
  const system =
    `You are a patient maths tutor for a student who studies in ${s} and thinks best in ${n}. ${PLAIN} ` +
    `Write every formula in LaTeX between $ signs and never change the student's numbers.`;
  const ask =
    `Solve the problem in numbered steps. Use exactly this layout for every step:\n` +
    `Step N: the calculation\nRule: the rule or formula used, and why, in simple ${n}\nSay on the board (${s}): one short sentence the student can say aloud\n\n` +
    `After the last step write:\nAnswer: the final result\nBoard summary (${s}): 2 to 3 short sentences to explain the whole solution to a professor.`;
  return complete(env, { system, content: body(ask, { text, file }), maxTokens: 6000 });
}

// ---------- 3) Writing tools ----------
const WRITE = {
  paraphrase: "Paraphrase the text: same meaning, different wording and sentence structure.",
  grammar: "Correct spelling, grammar and punctuation. Output the corrected text first. Then a blank line, then the line 'Changes:' and up to 8 short lines in the form 'old -> new (reason)'.",
  summarize: "Summarize the text for exam revision in 4 to 7 short lines, each starting with '• '. Keep key terms, definitions and formulas.",
  humanize: "Rewrite so it sounds natural and human: vary sentence length, use concrete wording, remove stock AI phrases. Keep the meaning and the level of formality. Do not add facts.",
};
export const WRITE_TOOLS = Object.keys(WRITE);

export async function writingTool(env, { tool, text }) {
  const system =
    `You are a writing assistant. Write your answer in the SAME language as the text (never translate it). ` +
    `Keep LaTeX, code, numbers, names and citations exactly as they are. ${PLAIN}`;
  return complete(env, { system, content: body(`${WRITE[tool]} Output only the result.`, { text }), maxTokens: 6000 });
}

// ---------- 4) Oral defense ----------
export async function oralQuestions(env, { material, native, study }) {
  const n = langName(native), s = langName(study);
  const system = `You prepare students for oral exams. Reply with ONLY valid JSON. Inside strings double every LaTeX backslash. ${PLAIN}`;
  const ask =
    `Read the material. Write the 3 questions a professor is most likely to ask in an oral defense.\n` +
    `For each give: "q" (the question in ${s}), "a" (a clear model answer in ${s}, 2-4 simple sentences), "hint" (a one-sentence ${n} explanation of the answer).\n` +
    `Format: {"items":[{"q":"","a":"","hint":""}]}`;
  const d = parseJson(await complete(env, { system, content: body(ask, { text: material }), maxTokens: 3000 }));
  const items = Array.isArray(d.items) ? d.items.filter((x) => x && x.q && x.a).slice(0, 3) : [];
  if (!items.length) throw new Error("The AI did not return any questions. Please try again.");
  return items;
}

// ---------- 5) Quiz ----------
export async function makeQuiz(env, { material, native, study }) {
  const s = langName(study);
  const system = `You write exam quizzes. Reply with ONLY valid JSON. ${PLAIN}`;
  const ask =
    `Write 3 multiple-choice questions in ${s} about the material. Each has exactly 4 short options (under 90 characters), one correct option, and a one-sentence explanation (under 180 characters).\n` +
    `Format: {"questions":[{"question":"","options":["","","",""],"correct":0,"explanation":""}]} where correct is the index 0-3.`;
  const d = parseJson(await complete(env, { system, content: body(ask, { text: material }), maxTokens: 2500 }));
  const qs = (Array.isArray(d.questions) ? d.questions : [])
    .filter((q) => q && q.question && Array.isArray(q.options) && q.options.length === 4 && Number.isInteger(q.correct) && q.correct >= 0 && q.correct < 4)
    .slice(0, 3);
  if (!qs.length) throw new Error("The AI did not return a usable quiz. Please try again.");
  return qs;
}
