/* StudyBridge · Writing Tools (add-on)
   Load AFTER the main inline script:  <script src="/writing-tools.js"></script>
   Reuses (never edits): $, esc, S, save, addXP, toast, newId, dstr, callAI, readFile, filt,
   statsHTML, head, mj, run, go, render, ROUTES, NAV, IC, ic, BRAND, YEAR, JSON_NOTE.
   Only existing function it wraps: render() (falls through untouched for every other page). */
(function () {
  "use strict";
  if (window.__wtLoaded) return;
  window.__wtLoaded = true;

  const MAX = 12000; // characters sent to the AI per run
  const TOOLS = [
    ["para", "Paraphraser", "Paraphrase"],
    ["gram", "Grammar Checker", "Check grammar"],
    ["aid", "AI Detector", "Detect AI"],
    ["plag", "Plagiarism Checker", "Check plagiarism"],
    ["hum", "AI Humanizer", "Humanize"],
    ["sum", "Summarizer", "Summarize"],
  ];
  const MODES = [
    ["standard", "Standard", "Rewrite with different wording and sentence structure, keeping the exact meaning."],
    ["fluency", "Fluency", "Fix awkward phrasing and make it read smoothly, with as few changes as possible."],
    ["academic", "Academic", "Rewrite in a precise, objective academic register suitable for university coursework."],
    ["formal", "Formal", "Rewrite in a formal, polished tone: no contractions, no slang."],
    ["simple", "Simple", "Rewrite with short sentences and plain everyday words that a non-native reader can follow."],
    ["shorten", "Shorten", "Make it roughly 40% shorter while keeping every key point."],
    ["expand", "Expand", "Expand it by roughly 40% with clarifying detail and smoother transitions. Do not invent facts."],
  ];
  const MAX_ALL = 30000; // paraphraser and humanizer work through the whole text in chunks, up to this size
  const LIM = { para: MAX_ALL, hum: MAX_ALL };
  const limit = (tool) => LIM[tool] || MAX;
  function langOf(t) {
    const s = String(t).slice(0, 3000), c = (r) => (s.match(r) || []).length;
    const n = { Russian: c(/[\u0400-\u04FF]/g), Arabic: c(/[\u0600-\u06FF]/g), Chinese: c(/[\u4E00-\u9FFF]/g), Latin: c(/[A-Za-z]/g) };
    const top = Object.entries(n).sort((a, b) => b[1] - a[1])[0];
    return top[1] ? top[0] : "";
  }
  const core = (t) => {
    const L = langOf(t);
    return (
      (L && L !== "Latin"
        ? `LANGUAGE RULE: the text is written in ${L}. Your ENTIRE output MUST be in ${L}. Never translate it into English or any other language. `
        : "LANGUAGE RULE: your output MUST be in exactly the same language as the text. Never translate it. ") +
      "Preserve exactly: LaTeX ($...$, $$...$$), code, numbers, citations, names, URLs. "
    );
  };
  const wrap = (t) => `<text>\n${t}\n</text>`;
  const endRule = (t) => {
    const L = langOf(t);
    return `\n\nReminder: write the result in ${L && L !== "Latin" ? L : "the same language as the text"}, not in English unless the text is English.`;
  };
  const PLAIN = "Return only the result, with no preface and no markdown symbols (no ** or #). ";

  const W = { tool: "para", text: "", mode: "standard", sStyle: "bullets", sLen: "medium", res: {} };

  /* ---------- pure helpers ---------- */
  const words = (t) => (String(t).trim().match(/\S+/g) || []).length;
  const norm = (s) =>
    String(s).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  const units = (t) =>
    String(t).match(/[^.!?…。！？\n]+(?:[.!?…。！？]+["'»”)]*)?\s*|\n+/g) || [String(t)];
  const isSent = (u) => u.trim().length > 0;
  const parse = (s) => {
    try {
      return JSON.parse(String(s).trim().replace(/^```(?:json)?|```$/g, "").trim());
    } catch (e) {
      throw Error("The AI returned a malformed answer. Please press the button again.");
    }
  };
  const clamp = (n) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
  function shingles(s, k = 5) {
    const w = norm(s), o = new Set();
    for (let i = 0; i + k <= w.length; i++) o.add(w.slice(i, i + k).join(" "));
    return o;
  }
  function chunks(t, n) {
    const out = [];
    let cur = "";
    units(t).forEach((u) => {
      if (cur && (cur + u).length > n) { out.push(cur); cur = u; } else cur += u;
    });
    if (cur.trim()) out.push(cur);
    return out.length ? out : [t];
  }
  const N = (list) => list.map((u, i) => i + 1 + ". " + u.trim().replace(/\s+/g, " ")).join("\n");

  /* ---------- AI tools ---------- */
  const ask = (p, json, img) => callAI(p, !!json, img);

  async function each(t, one, prog) {
    const parts = chunks(t, 3500), out = [];
    for (let i = 0; i < parts.length; i++) {
      if (prog) prog(parts.length > 1 ? `Working… part ${i + 1} of ${parts.length}` : "");
      out.push(await one(parts[i]));
    }
    if (prog) prog("");
    return out.join("\n\n");
  }
  const TOOL = {
    async para(t, full, prog) {
      const m = MODES.find((x) => x[0] === W.mode) || MODES[0];
      const one = async (part) =>
        (await ask(`You are a paraphrasing tool. ${m[2]} ${core(part)}${PLAIN}Keep paragraph breaks. Output only the rewritten text.\n\n${wrap(part.trim())}${endRule(part)}`)).trim();
      return { type: "text", text: await each(t, one, prog) };
    },
    async hum(t, full, prog) {
      const one = async (part) =>
        (await ask(
          `Rewrite the text so it reads like natural human writing: vary sentence length and rhythm, use concrete wording, cut stock AI phrases and filler transitions (for example "delve", "moreover", "it is important to note", "in conclusion"), and keep the author's meaning and level of formality. Do not add facts. ${core(part)}${PLAIN}Keep paragraph breaks. Output only the rewritten text.\n\n${wrap(part.trim())}${endRule(part)}`
        )).trim();
      return { type: "text", text: await each(t, one, prog) };
    },
    async sum(t) {
      const bl = { short: "3 to 4 bullets", medium: "5 to 7 bullets", long: "8 to 12 bullets" }[W.sLen];
      const pl = { short: "2 to 3 sentences", medium: "about 5 sentences", long: "about 8 sentences" }[W.sLen];
      const form =
        W.sStyle === "bullets"
          ? `Write ${bl}. Start every line with "• ". One key idea per line.`
          : `Write one paragraph of ${pl}.`;
      const out = await ask(
        `Summarize the text for a student revising for an exam. Keep key terms, definitions and formulas. ${form} Use only information from the text. ${core(t)}${PLAIN}\n\n${wrap(t)}${endRule(t)}`
      );
      return { type: "text", text: out.trim() };
    },
    async gram(t, full) {
      const d = parse(
        await ask(
          `You are a careful proofreader. Find spelling, grammar and punctuation errors (and clear style slips) in the text. Do not change meaning or the author's voice. ${core(t)}\nFormat: {"corrected":"the full corrected text","issues":[{"wrong":"exact snippet copied from the text, 1-6 words","fix":"replacement","type":"spelling|grammar|punctuation|style","why":"short reason in English"}]}\nIf there are no errors return {"corrected":"<same text>","issues":[]}.\n\nTEXT:\n${t}` + JSON_NOTE,
          true
        )
      );
      const issues = (Array.isArray(d.issues) ? d.issues : [])
        .filter((i) => i && i.wrong && typeof i.fix === "string" && i.wrong !== i.fix && t.includes(i.wrong))
        .map((i) => ({
          wrong: String(i.wrong),
          fix: String(i.fix),
          type: ["spelling", "grammar", "punctuation", "style"].includes(i.type) ? i.type : "grammar",
          why: String(i.why || ""),
        }));
      return { type: "gram", src: t, tail: full.slice(MAX), issues, corrected: String(d.corrected || t) };
    },
    async aid(t) {
      const us = units(t).filter(isSent).slice(0, 150);
      const d = parse(
        await ask(
          `You estimate whether text was written by an AI. For EACH numbered sentence give an integer 0-100 for how likely it is AI-generated (signals: generic phrasing, uniform rhythm, stock transitions, hedging, no concrete detail, no personal voice). Also give "overall" 0-100 and a one-sentence "verdict". This is only an estimate.\nFormat: {"overall":0,"verdict":"","scores":[one integer per sentence, exactly ${us.length}]}\n\nSENTENCES:\n${N(us)}` + JSON_NOTE,
          true
        )
      );
      const overall = clamp(d.overall);
      const sc = Array.isArray(d.scores) ? d.scores : [];
      return {
        type: "aid",
        overall,
        verdict: String(d.verdict || ""),
        sents: us.map((s, i) => ({ s, p: sc[i] == null ? overall : clamp(sc[i]) })),
        tail: units(t).filter(isSent).length > 150,
      };
    },
    async plag(t) {
      const us = units(t);
      const map = new Map();
      [...S.notes.map((n) => ({ name: n.title || "Note", t: n.body })), ...S.lec.map((l) => ({ name: l.title, t: l.text }))].forEach(
        (src) => {
          for (const sh of shingles(src.t || "")) if (!map.has(sh)) map.set(sh, src.name);
        }
      );
      const items = us.map((u) => {
        const n = norm(u).length;
        if (!isSent(u) || n < 5) return { u, n, kind: "orig" };
        const sh = [...shingles(u)], hit = sh.filter((x) => map.has(x));
        if (sh.length && hit.length / sh.length >= 0.5) return { u, n, kind: "own", why: "Matches your saved “" + map.get(hit[0]) + "”" };
        return { u, n, kind: "orig" };
      });
      const cand = items.filter((x) => x.kind === "orig" && x.n >= 8).slice(0, 100);
      if (cand.length) {
        const d = parse(
          await ask(
            `You cannot search the internet. Using only what you already know, flag a sentence ONLY if it is near-verbatim text from a well-known published source (textbook, encyclopedia, famous quotation, standard definition wording). Do not guess: when unsure, do not flag.\nFormat: {"flagged":[{"i":sentence number,"why":"likely source, briefly"}]}\n\nSENTENCES:\n${N(cand.map((c) => c.u))}` + JSON_NOTE,
            true
          )
        );
        (Array.isArray(d.flagged) ? d.flagged : []).forEach((f) => {
          const c = cand[(Number(f && f.i) || 0) - 1];
          if (c) { c.kind = "known"; c.why = String(f.why || "Resembles well-known published text"); }
        });
      }
      const tot = items.reduce((a, x) => a + x.n, 0) || 1;
      const sumW = (k) => items.filter((x) => x.kind === k).reduce((a, x) => a + x.n, 0);
      const own = Math.round((sumW("own") / tot) * 100), known = Math.round((sumW("known") / tot) * 100);
      const sim = Math.min(100, own + known);
      return { type: "plag", items, own, known, sim, orig: 100 - sim, nSrc: map.size ? 1 : 0 };
    },
  };

  /* ---------- result painters (return HTML, no stray whitespace) ---------- */
  const bar = (label, v, col) =>
    `<div class="wt-brk"><div class="row2"><span>${label}</span><b>${v}%</b></div><div class="bar"><i style="width:${v}%;background:${col}"></i></div></div>`;

  const PAINT = {
    text: (r) => `<div class="wt-txt">${esc(r.text)}</div>`,
    gram(r) {
      if (!r.issues.length)
        return `<div class="wt-ok">No issues found. Your text looks clean.</div><div class="wt-txt">${esc(r.src)}</div>`;
      let h = "", pos = 0;
      const marks = [];
      r.issues.forEach((it, i) => {
        const at = r.src.indexOf(it.wrong, pos);
        if (at >= 0) { marks.push({ at, it, i }); pos = at + it.wrong.length; }
      });
      pos = 0;
      marks.forEach((m) => {
        h += esc(r.src.slice(pos, m.at)) + `<mark class="wt-m wt-${m.it.type}" data-fix="${m.i}" title="${esc(m.it.why)}">${esc(m.it.wrong)}</mark>`;
        pos = m.at + m.it.wrong.length;
      });
      h += esc(r.src.slice(pos));
      const list = r.issues
        .map(
          (it, i) =>
            `<div class="wt-iss"><span class="wt-ty wt-${it.type}">${it.type}</span> <s>${esc(it.wrong)}</s> → <b>${esc(it.fix)}</b><div class="mu small">${esc(it.why)}</div><button class="b g" data-fix="${i}">Apply</button></div>`
        )
        .join("");
      return `<div class="row2"><b>${r.issues.length} suggestion${r.issues.length === 1 ? "" : "s"}</b><button class="b" data-a="fixall">Fix all</button></div><div class="wt-txt">${h}</div>${list}`;
    },
    aid(r) {
      const lab = r.overall >= 70 ? "Likely AI-generated" : r.overall >= 35 ? "Mixed or uncertain" : "Likely human-written";
      const col = r.overall >= 70 ? "var(--wa)" : r.overall >= 35 ? "var(--hi)" : "var(--ok)";
      const txt = r.sents
        .map((x) => `<span class="${x.p >= 70 ? "wt-ai hi" : x.p >= 40 ? "wt-ai mid" : ""}" title="${x.p}% AI">${esc(x.s)}</span>`)
        .join("");
      return `<div class="wt-score"><div class="ring" style="border-color:${col};color:${col};width:76px;height:76px;font-size:20px">${r.overall}%</div><div><b>${lab}</b><div class="mu small">${esc(r.verdict)}</div></div></div><div class="wt-txt">${txt}</div>${r.tail ? '<div class="mu small">Only the first 150 sentences were analysed.</div>' : ""}<p class="mu small">Red = strongly AI-like, amber = somewhat. AI detectors are unreliable and can flag human writing, so treat this as a rough estimate, never as proof.</p>`;
    },
    plag(r) {
      const txt = r.items
        .map((x) => (x.kind === "orig" ? esc(x.u) : `<span class="wt-pl ${x.kind}" title="${esc(x.why)}">${esc(x.u)}</span>`))
        .join("");
      const why = r.items.filter((x) => x.kind !== "orig").map((x) => `<li><span class="wt-pl ${x.kind}">${esc(x.u.trim().slice(0, 90))}${x.u.trim().length > 90 ? "…" : ""}</span><div class="mu small">${esc(x.why)}</div></li>`).join("");
      return `<div class="wt-score"><div class="ring" style="width:76px;height:76px;font-size:20px;border-color:${r.sim >= 25 ? "var(--wa)" : r.sim >= 10 ? "var(--hi)" : "var(--ok)"};color:${r.sim >= 25 ? "var(--wa)" : r.sim >= 10 ? "var(--hi)" : "var(--ok)"}">${r.sim}%</div><div><b>Estimated similarity</b><div class="mu small">Originality ${r.orig}%</div></div></div>${bar("Matches your saved notes and lectures", r.own, "var(--wa)")}${bar("Resembles well-known published text (AI estimate)", r.known, "var(--hi)")}${bar("Original", r.orig, "var(--ok)")}<div class="wt-txt">${txt}</div>${why ? `<ul class="wt-list">${why}</ul>` : ""}<p class="mu small">This is not a scan of the internet. It compares your text with your own saved notes and lectures, plus an AI estimate of well-known wording. For an official check use your university's system (for example Антиплагиат).</p>`;
    },
  };

  const outText = (r) => {
    if (!r) return "";
    if (r.type === "text") return r.text;
    if (r.type === "gram") return r.corrected + (r.tail || "");
    if (r.type === "aid")
      return `AI detector estimate: ${r.overall}% AI-like. ${r.verdict}\n\n` + r.sents.filter((x) => x.p >= 40).map((x) => `[${x.p}%] ${x.s.trim()}`).join("\n");
    return `Plagiarism estimate: ${r.sim}% similarity, ${r.orig}% original.\n\n` + r.items.filter((x) => x.kind !== "orig").map((x) => `- ${x.u.trim()} (${x.why})`).join("\n");
  };

  /* ---------- page ---------- */
  function copy(t) {
    const done = () => toast("Copied");
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, () => alert("Copy failed. Select the text and copy it by hand."));
    else alert("Copy isn't available here. Select the text and copy it by hand.");
  }
  function award() {
    const t = dstr(new Date());
    const x = S.wtx && S.wtx.d === t ? S.wtx : (S.wtx = { d: t, n: 0 });
    if (x.n < 5) { x.n++; addXP(2, true); } else save();
  }
  function counts() {
    const e = $("#wt-ic");
    if (!e) return;
    const c = W.text.length, lim = limit(W.tool);
    e.textContent = `${words(W.text)} words · ${c} characters` + (c > lim ? ` · only the first ${lim} characters are processed` : "");
  }
  function paintOut() {
    const el = $("#wt-out"), r = W.res[W.tool];
    if (!el) return;
    el.innerHTML = r ? PAINT[r.type](r) : '<div class="mu">Your result appears here.</div>';
    document.querySelectorAll("#wt-acts button").forEach((b) => (b.disabled = !r || (b.dataset.a === "use" && r.type !== "text" && r.type !== "gram")));
    const oc = $("#wt-oc");
    if (oc) oc.textContent = r ? `${words(outText(r))} words · ${outText(r).length} characters` : "";
    mj(el);
  }
  function setText(v) {
    W.text = v;
    const ta = $("#wt-in");
    if (ta) ta.value = v;
    counts();
  }
  const optsHTML = () => {
    if (W.tool === "para")
      return `<div class="wt-modes">${MODES.map((m) => `<button class="wt-chip ${W.mode === m[0] ? "on" : ""}" data-mode="${m[0]}">${m[1]}</button>`).join("")}</div>`;
    if (W.tool === "sum")
      return `<div class="row"><label class="fl" style="margin:0">Format<select id="wt-ss"><option value="bullets" ${W.sStyle === "bullets" ? "selected" : ""}>Key bullet points</option><option value="paragraph" ${W.sStyle === "paragraph" ? "selected" : ""}>Short paragraph</option></select></label><label class="fl" style="margin:0">Length<select id="wt-sl"><option value="short" ${W.sLen === "short" ? "selected" : ""}>Short</option><option value="medium" ${W.sLen === "medium" ? "selected" : ""}>Medium</option><option value="long" ${W.sLen === "long" ? "selected" : ""}>Long</option></select></label></div>`;
    const h = {
      gram: "Finds spelling, grammar and punctuation errors. Click a highlight to fix it, or press Fix all.",
      aid: "Estimates how AI-like each sentence sounds.",
      plag: "Compares your text with your saved notes and lectures, plus an AI estimate of well-known wording.",
      hum: "Rewrites stiff or AI-sounding text into natural writing. Use it to polish your own work, and follow your university's rules on AI use.",
    };
    return `<p class="mu small" style="margin:0">${h[W.tool]}</p>`;
  };

  function vWt(m) {
    head(m, "Writing Tools", "Paraphrase, check, summarise and polish your writing.");
    filt(m);
    const tl = TOOLS.find((x) => x[0] === W.tool);
    const root = document.createElement("div");
    root.innerHTML = `<div class="wt-pills" role="tablist">${TOOLS.map((t) => `<button role="tab" class="${W.tool === t[0] ? "on" : ""}" data-tool="${t[0]}">${t[1]}</button>`).join("")}</div>
<div class="card" id="wt-opts">${optsHTML()}</div>
<div class="wt-grid">
<div class="card"><div class="row2"><h3 style="margin:0">Your text</h3><div class="wt-act"><button class="b g" data-a="paste">Paste text</button><label class="b g">Upload file<input id="wt-f" type="file" accept=".pdf,.docx,.txt,.md,image/*" hidden></label><button class="b g" data-a="clear">Clear</button></div></div>
<textarea id="wt-in" placeholder="Paste or type your text here…" style="margin-top:10px">${esc(W.text)}</textarea>
<div class="row2" style="margin-top:6px"><span class="mu small" id="wt-ic"></span><button class="b" id="wt-go">${tl[2]}</button></div><div id="wt-msg" class="small"></div></div>
<div class="card"><div class="row2"><h3 style="margin:0">Result</h3><div class="wt-act" id="wt-acts"><button class="b g" data-a="copy" disabled>Copy output</button><button class="b g" data-a="note" disabled>Save to Notes</button><button class="b g" data-a="use" disabled>Use as input</button></div></div>
<div id="wt-out" style="margin-top:10px"></div><div class="mu small" id="wt-oc" style="margin-top:8px"></div></div></div>`;
    m.append(root);
    counts();
    paintOut();
    const msg = $("#wt-msg", root);

    $("#wt-in", root).oninput = (e) => { W.text = e.target.value; counts(); };
    $("#wt-go", root).onclick = (e) => {
      if (words(W.text) < 3) { msg.className = "err small"; msg.textContent = "Write or paste some text first."; return; }
      msg.className = "small"; msg.textContent = "";
      const full = W.text.trim(), tool = W.tool;
      run(e.target, msg, async () => {
        const prog = (x) => { if (x || !msg.classList.contains("err")) msg.textContent = x; };
        W.res[tool] = await TOOL[tool](full.slice(0, limit(tool)), full, prog);
        award();
        if (W.tool === tool) paintOut();
      });
    };
    $("#wt-f", root).onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      msg.className = "mu small"; msg.textContent = "Reading file…";
      try {
        const r = await readFile(f);
        let t = r.text;
        if (r.img) { msg.textContent = "Reading the photo…"; t = parse(await ask('Read ALL the text in the image, in order.\nFormat: {"text":""}' + JSON_NOTE, true, r.img)).text; }
        setText(String(t || "").trim());
        msg.textContent = "Loaded.";
      } catch (x) { msg.className = "err small"; msg.textContent = "Could not read that file: " + (x.message || "try pasting the text instead."); }
      e.target.value = "";
    };
    $("#wt-opts", root).onchange = (e) => {
      if (e.target.id === "wt-ss") W.sStyle = e.target.value;
      if (e.target.id === "wt-sl") W.sLen = e.target.value;
    };
    root.onclick = async (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.tool) { W.tool = b.dataset.tool; return render(); }
      if (b.dataset.mode) { W.mode = b.dataset.mode; return render(); }
      const r = W.res[W.tool];
      if (b.dataset.fix != null && r && r.type === "gram") {
        const it = r.issues[+b.dataset.fix];
        if (!it) return;
        setText(W.text.replace(it.wrong, () => it.fix));
        r.src = r.src.replace(it.wrong, () => it.fix);
        r.issues.splice(+b.dataset.fix, 1);
        return paintOut();
      }
      const a = b.dataset.a;
      if (a === "clear") { setText(""); W.res[W.tool] = null; msg.textContent = ""; return paintOut(); }
      if (a === "paste") {
        try { setText(await navigator.clipboard.readText()); } catch (x) { alert("Your browser blocked pasting. Press Ctrl+V (Cmd+V) inside the box instead."); }
        return;
      }
      if (a === "copy" && r) return copy(outText(r));
      if (a === "note" && r) {
        const body = outText(r), nm = TOOLS.find((x) => x[0] === W.tool)[1];
        S.notes.unshift({ id: newId(), title: nm + " · " + body.trim().split(/\s+/).slice(0, 4).join(" "), body, sid: S.f.s, uid: S.f.u, date: dstr(new Date()) });
        save();
        return toast("Saved to Notes");
      }
      if (a === "use" && r) { setText(outText(r)); W.res[W.tool] = null; return paintOut(); }
      if (a === "fixall" && r && r.type === "gram") {
        const t = r.corrected;
        setText(t + (r.tail || ""));
        W.res.gram = { type: "gram", src: t, tail: r.tail, issues: [], corrected: t };
        return paintOut();
      }
    };
    const out = $("#wt-out", root);
    out.addEventListener("click", (e) => { const mk = e.target.closest("mark[data-fix]"); if (mk) { const bt = out.querySelector(`button[data-fix="${mk.dataset.fix}"]`); if (bt) bt.click(); } });
  }

  /* ---------- styles ---------- */
  const css = `
.wt-pills{display:flex;gap:8px;overflow-x:auto;padding-bottom:6px;margin-bottom:12px}
.wt-pills button{flex:none;border:1px solid var(--bd);background:var(--sf);color:var(--mu);border-radius:999px;padding:8px 16px;font:600 14px var(--sans);cursor:pointer}
.wt-pills button:hover{color:var(--tx);border-color:var(--ac)}.wt-pills button.on{background:var(--ac);border-color:var(--ac);color:var(--on)}
.wt-modes{display:flex;gap:8px;flex-wrap:wrap}.wt-chip{border:1px solid var(--bd);background:transparent;color:var(--mu);border-radius:8px;padding:6px 13px;font:600 14px var(--sans);cursor:pointer}
.wt-chip.on{background:var(--ac2);color:var(--ac);border-color:var(--ac)}
.wt-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start}.wt-grid .card{margin:0;min-width:0}
@media(max-width:900px){.wt-grid{grid-template-columns:1fr}}
#wt-in{min-height:320px}.wt-act{display:flex;flex-wrap:wrap;gap:2px;justify-content:flex-end}.wt-act .b{margin:2px 0 2px 6px;padding:7px 12px;font-size:14px}
.wt-txt{white-space:pre-wrap;word-break:break-word;margin:10px 0}.wt-ok{color:var(--ok);font-weight:600}
.wt-m{background:transparent;color:inherit;border-bottom:2px solid var(--hi);cursor:pointer;padding:0 1px;border-radius:2px}
.wt-m.wt-spelling,.wt-ty.wt-spelling{border-color:var(--wa)}.wt-m.wt-grammar,.wt-ty.wt-grammar{border-color:var(--hi)}.wt-m.wt-punctuation,.wt-ty.wt-punctuation{border-color:var(--ac)}.wt-m.wt-style,.wt-ty.wt-style{border-color:var(--mu)}
.wt-ty{display:inline-block;font-size:12px;font-weight:600;text-transform:capitalize;border-bottom:2px solid;padding:0 4px}
.wt-iss{padding:10px 0;border-top:1px solid var(--bd)}.wt-iss .b{padding:5px 12px;font-size:13px;margin:6px 0 0}
.wt-score{display:flex;gap:14px;align-items:center;margin-bottom:12px}
.wt-ai.hi{background:color-mix(in srgb,var(--wa) 30%,transparent)}.wt-ai.mid{background:color-mix(in srgb,var(--hi) 28%,transparent)}
.wt-pl{border-radius:3px;padding:0 2px}.wt-pl.own{background:color-mix(in srgb,var(--wa) 30%,transparent)}.wt-pl.known{background:color-mix(in srgb,var(--hi) 28%,transparent)}
.wt-brk{margin:8px 0}.wt-brk .row2{font-size:14px;margin-bottom:3px}
.wt-list{padding-left:18px;margin:8px 0}.wt-list li{margin:6px 0}
@media(max-width:760px){nav button[data-v=wt] span{font-size:10px;line-height:1.1}}`;
  const st = document.createElement("style");
  st.textContent = css;
  document.head.append(st);

  /* ---------- hook into the existing app ---------- */
  IC.wt = '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/>';
  ROUTES.wt = "/writing-tools";
  if (!NAV.some((n) => n[0] === "wt")) {
    const i = NAV.findIndex((n) => n[0] === "tr");
    NAV.splice(i + 1, 0, ["wt", "wt", "Writing Tools"]);
    const after = $('#nav [data-v="tr"]');
    if (after) after.insertAdjacentHTML("afterend", `<button data-v="wt">${ic("wt")}<span>Writing Tools</span></button>`);
  }
  const baseRender = window.render;
  window.render = function () {
    if (view !== "wt") return baseRender.apply(this, arguments);
    if (typeof navOn === "function") navOn();
    else document.querySelectorAll("#nav button").forEach((b) => b.classList.toggle("on", b.dataset.v === view));
    if (!location.hash && location.pathname !== ROUTES[view]) history.replaceState({ v: view }, "", ROUTES[view]);
    const m = $("#main");
    m.dataset.tgt = S.tgt;
    m.innerHTML = `<div class="stats" id="stats">${statsHTML()}</div>`;
    vWt(m);
    scrollTo(0, 0);
    mj(m);
    if (typeof tipAll === "function") tipAll();
  };
  // direct visit / refresh on /writing-tools: the main script ran before this route existed
  if (location.pathname.replace(/\/+$/, "") === ROUTES.wt) view = "wt";

  window.__wtTest = { TOOL, units, shingles, norm, parse, words, PAINT, outText }; // for tests
})();
