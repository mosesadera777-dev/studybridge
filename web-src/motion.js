// StudyBridge motion layer: GSAP choreography plus the lazy-loaded Three.js hero.
// Plain JS (the site has no framework), so cleanup uses gsap.context() / gsap.matchMedia():
// every screen builds its animations inside a context and reverts it when the screen changes,
// which removes tweens, ScrollTriggers, SplitText wrappers and inline styles. Nothing leaks.
//
// Motion is decoration only: the page is complete without this file, and with
// prefers-reduced-motion everything shows immediately (no transforms, no WebGL).

import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";

gsap.registerPlugin(ScrollTrigger, SplitText);
gsap.defaults({ ease: "power3.out", duration: 0.7 });

const root = document.documentElement;
const reduceQ = matchMedia("(prefers-reduced-motion: reduce)");
const reduced = () => reduceQ.matches || root.classList.contains("no-motion");
const qs = (s, e = document) => e.querySelector(s);
const qsa = (s, e = document) => Array.from(e.querySelectorAll(s));

/* ------------------------------------------------------------------ WebGL gate */
function canRun3D() {
  if (reduced() || root.classList.contains("in-telegram") || /[?&]no3d\b/.test(location.search)) return false;
  const nav = /** @type {any} */ (navigator);
  if (nav.connection && nav.connection.saveData) return false;
  if ((nav.hardwareConcurrency || 4) < 4 || (nav.deviceMemory || 4) < 3) return false;
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch (e) {
    return false;
  }
}
let bridgeModule = null;
const loadBridge = () => (bridgeModule ||= import("./bridge3d.js"));

/** Mounts the 3D scene in `stage` (a box with a canvas.bridge-canvas). Returns a dispose function. */
async function mount3D(stage, mode, ctx) {
  if (!stage || !canRun3D()) return () => {};
  const canvas = qs("canvas.bridge-canvas", stage);
  if (!canvas) return () => {};
  let api = null, gone = false;
  try {
    const { mountBridge } = await loadBridge();
    if (gone || !canvas.isConnected) return () => {};
    api = mountBridge(canvas, { mode, onFail: () => stage.classList.remove("is-3d") });
  } catch (e) {
    console.warn("3D scene unavailable:", e && e.message);
    return () => {};
  }
  stage.classList.add("is-3d");
  ctx.add(() => {
    gsap.fromTo(api.uniforms.uIntro, { value: 0 }, { value: 1, duration: mode === "calm" ? 2.2 : 2.8, ease: "power2.inOut" });
    gsap.fromTo(canvas, { opacity: 0 }, { opacity: 1, duration: 1.2, ease: "power1.out" });
  });
  const onMove = (e) => {
    const r = stage.getBoundingClientRect();
    api.setPointer(((e.clientX - r.left) / r.width) * 2 - 1, ((e.clientY - r.top) / r.height) * 2 - 1);
  };
  window.addEventListener("pointermove", onMove, { passive: true });
  if (mode === "hero") {
    ctx.add(() => ScrollTrigger.create({ trigger: stage, start: "top top", end: "bottom top", onUpdate: (s) => api.setScroll(s.progress) }));
  }
  return () => {
    gone = true;
    window.removeEventListener("pointermove", onMove);
    if (api) api.dispose();
    stage.classList.remove("is-3d");
  };
}

/* ------------------------------------------------------------------ small helpers */
function countUp(el, to, dur = 1.4) {
  const o = { v: 0 }, fmt = el.dataset.fmt || "";
  return gsap.to(o, {
    v: to,
    duration: dur,
    ease: "power2.out",
    onUpdate: () => { el.textContent = Math.round(o.v).toLocaleString() + fmt; },
  });
}

function magnetic(el, strength = 0.28) {
  const xTo = gsap.quickTo(el, "x", { duration: 0.5, ease: "power3.out" });
  const yTo = gsap.quickTo(el, "y", { duration: 0.5, ease: "power3.out" });
  const move = (e) => {
    const r = el.getBoundingClientRect();
    xTo((e.clientX - r.left - r.width / 2) * strength);
    yTo((e.clientY - r.top - r.height / 2) * strength);
  };
  const leave = () => { xTo(0); yTo(0); };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerleave", leave);
  return () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerleave", leave); gsap.set(el, { x: 0, y: 0 }); };
}

/* ------------------------------------------------------------------ landing */
function landing() {
  const scope = qs("#landing");
  if (!scope) return () => {};
  const cleanups = [];
  const mm = gsap.matchMedia(scope);
  const ctx = gsap.context(() => {}, scope);

  // Sticky nav turns to glass once the page moves.
  ctx.add(() => {
    const nav = qs(".lp-nav", scope);
    if (nav) ScrollTrigger.create({ start: 12, end: "max", onToggle: (s) => nav.classList.toggle("scrolled", s.isActive) });
  });

  mm.add({ motion: "(prefers-reduced-motion: no-preference)", wide: "(min-width: 900px)" }, (c) => {
    const { motion, wide } = /** @type {{motion: boolean, wide: boolean}} */ (c.conditions);
    if (!motion || reduced()) { root.classList.remove("motion-pending"); return; }

    // 1. Hero entrance
    const h1 = qs(".lp-hero h1", scope);
    const tl = gsap.timeline({ defaults: { ease: "expo.out" } });
    if (h1) {
      const split = SplitText.create(h1, { type: "lines,words", mask: "lines", linesClass: "sl", autoSplit: true });
      tl.from(split.words, { yPercent: 110, duration: 1.1, stagger: 0.045 }, 0.1);
    }
    tl.from(".lp-eyebrow", { y: 12, opacity: 0, duration: 0.6 }, 0)
      .from(".lp-hero .lead", { y: 18, opacity: 0, duration: 0.9 }, 0.45)
      .from(".lp-hero .lp-cta > *", { y: 16, opacity: 0, scale: 0.96, duration: 0.8, stagger: 0.08, ease: "back.out(1.7)" }, 0.6)
      .from(".lp-hero .lp-note, .lp-ticker", { opacity: 0, duration: 0.8 }, 0.85)
      .from(".lp-demo", { y: 40, opacity: 0, rotateX: 14, transformOrigin: "50% 100%", duration: 1.3 }, 0.5);
    root.classList.remove("motion-pending"); // starting states are set: safe to show the hero

    // 2. Section headings and cards reveal as they enter
    qsa(".lp-sec > h2, .lp-sec > .sub, .lp-kicker", scope).forEach((el) => {
      gsap.from(el, { y: 26, opacity: 0, duration: 0.9, scrollTrigger: { trigger: el, start: "top 88%", once: true } });
    });
    gsap.set(".lp-card", { y: 34, opacity: 0 });
    ScrollTrigger.batch(".lp-card", {
      start: "top 90%",
      once: true,
      onEnter: (batch) => gsap.to(batch, { y: 0, opacity: 1, duration: 0.9, stagger: 0.08, ease: "power3.out", overwrite: true }),
    });

    // 3. Numbers tick up
    qsa("[data-count]", scope).forEach((el) => {
      ScrollTrigger.create({ trigger: el, start: "top 92%", once: true, onEnter: () => countUp(el, Number(el.dataset.count)) });
    });

    // 4. The story: pinned on wide screens, the lecture translates while formulas stay put
    const story = qs(".lp-story", scope);
    if (story) {
      const steps = qsa(".lp-step", story), panes = qsa(".story-pane", story), formulas = qsa(".story-f", story);
      if (wide && steps.length === 3 && panes.length === 3) {
        gsap.set(panes.slice(1), { autoAlpha: 0, y: 30 });
        const st = gsap.timeline({
          defaults: { ease: "power2.inOut", duration: 1 },
          scrollTrigger: { trigger: story, start: "top top", end: "+=180%", pin: true, scrub: 0.6, snap: { snapTo: [0, 0.5, 1], duration: 0.5, ease: "power1.inOut" } },
        });
        st.to(steps[0], { opacity: 0.38 }, 0.2).to(steps[1], { opacity: 1 }, 0.2)
          .to(panes[0], { autoAlpha: 0, y: -30 }, 0.2).to(panes[1], { autoAlpha: 1, y: 0 }, 0.35)
          .fromTo(formulas, { boxShadow: "0 0 0 0 rgba(0,0,0,0)" }, { boxShadow: "0 0 0 6px var(--ring)", duration: 0.4, yoyo: true, repeat: 1 }, 0.55)
          .to(steps[1], { opacity: 0.38 }, 1.2).to(steps[2], { opacity: 1 }, 1.2)
          .to(panes[1], { autoAlpha: 0, y: -30 }, 1.2).to(panes[2], { autoAlpha: 1, y: 0 }, 1.35);
        gsap.set(steps.slice(1), { opacity: 0.38 });
      } else {
        steps.forEach((s) => gsap.from(s, { y: 24, opacity: 0, scrollTrigger: { trigger: s, start: "top 88%", once: true } }));
      }
    }

    // 5. Tactile CTAs
    if (matchMedia("(hover: hover)").matches) qsa(".lp-cta .b, .lp-plan .b", scope).forEach((b) => cleanups.push(magnetic(b)));
  });

  // FAQ: smooth open/close (falls back to the native toggle with reduced motion)
  const faq = (e) => {
    const sum = e.target.closest("summary");
    if (!sum || reduced()) return;
    const d = /** @type {HTMLDetailsElement} */ (sum.parentElement), body = sum.nextElementSibling;
    if (!body) return;
    e.preventDefault();
    if (d.open) {
      gsap.to(body, { height: 0, opacity: 0, duration: 0.35, ease: "power2.in", onComplete: () => { d.open = false; gsap.set(body, { clearProps: "all" }); } });
    } else {
      d.open = true;
      gsap.fromTo(body, { height: 0, opacity: 0 }, { height: "auto", opacity: 1, duration: 0.5, ease: "power3.out", clearProps: "height" });
    }
  };
  scope.addEventListener("click", faq);
  cleanups.push(() => scope.removeEventListener("click", faq));

  // Three.js hero (lazy, only when allowed)
  let dispose3D = () => {};
  mount3D(qs(".lp-stage", scope), "hero", ctx).then((d) => { dispose3D = d; });

  return () => {
    dispose3D();
    cleanups.forEach((f) => f());
    mm.revert();
    ctx.revert();
  };
}

/* ------------------------------------------------------------------ sign-in screen */
function auth() {
  const scope = qs("#auth");
  if (!scope) return () => {};
  let ctx = gsap.context(() => {}, scope), dispose3D = () => {};
  const build = () => {
    dispose3D();
    ctx.revert();
    ctx = gsap.context(() => {
      if (reduced()) return;
      gsap.from(".auth-card, #auth .card", { y: 24, opacity: 0, duration: 0.8, ease: "expo.out" });
      gsap.from("#auth .heroTx > *", { y: 20, opacity: 0, duration: 1, stagger: 0.1, ease: "expo.out", delay: 0.15 });
    }, scope);
    const hero = qs("aside.hero", scope);
    if (hero && !qs("canvas.bridge-canvas", hero)) {
      hero.insertAdjacentHTML("afterbegin", '<canvas class="bridge-canvas" aria-hidden="true"></canvas>');
    }
    mount3D(hero, "calm", ctx).then((d) => { dispose3D = d; });
  };
  build();
  // The sign-in panel is re-rendered when switching Log in / Sign up: rebuild with it.
  let lastHero = qs("aside.hero", scope);
  const mo = new MutationObserver(() => {
    const h = qs("aside.hero", scope);
    if (h !== lastHero) { lastHero = h; build(); }
  });
  mo.observe(scope, { childList: true });
  return () => { mo.disconnect(); dispose3D(); ctx.revert(); };
}

/* ------------------------------------------------------------------ app */
function app() {
  const main = qs("#main"), nav = qs("#nav");
  if (!main) return () => {};
  let ctx = gsap.context(() => {}, main), lastView = null, lastXP = null;

  const enter = () => {
    // `view` is a top-level `let` in the app script: shared by name with modules, but not on window.
    const v = typeof view !== "undefined" ? view : null;
    const xpEl = qs(".st.xp", document);
    // XP pill ticks when it changes
    if (xpEl) {
      const n = parseInt(xpEl.textContent, 10);
      if (lastXP != null && n > lastXP && !reduced()) {
        gsap.fromTo(xpEl, { scale: 1.18 }, { scale: 1, duration: 0.6, ease: "elastic.out(1, 0.45)" });
      }
      lastXP = n;
    }
    if (v === lastView) return; // re-render of the same view (timer ticks, typing): no entrance
    lastView = v;
    ctx.revert();
    ctx = gsap.context(() => {
      if (reduced()) return;
      const items = qsa(":scope > *", main).slice(0, 14);
      gsap.from(items, { y: 14, opacity: 0, duration: 0.55, stagger: 0.045, ease: "power3.out", clearProps: "transform,opacity" });
      const bars = qsa(".bar > i", main);
      if (bars.length) gsap.from(bars, { scaleX: 0, transformOrigin: "0 50%", duration: 1, stagger: 0.05, ease: "expo.out", delay: 0.2, clearProps: "transform" });
      const on = nav && qs("button.on", nav);
      if (on) gsap.fromTo(on, { "--pill": 0 }, { "--pill": 1, duration: 0.45, ease: "power2.out" });
    }, main);
  };

  const w = /** @type {any} */ (window);
  const base = w.render;
  if (typeof base === "function" && !base.__motion) {
    const wrapped = function () {
      const out = base.apply(this, arguments);
      try { enter(); } catch (e) { console.warn("motion", e); }
      return out;
    };
    wrapped.__motion = true;
    w.render = wrapped;
  }
  enter();
  return () => ctx.revert();
}

/* ------------------------------------------------------------------ global micro-interactions */
// Toasts and dialogs spring in. (They are created by the app; we only animate what appears.)
new MutationObserver((list) => {
  if (reduced()) return;
  for (const m of list) {
    for (const n of m.addedNodes) {
      if (!(n instanceof HTMLElement)) continue;
      if (n.classList.contains("toast")) gsap.from(n, { y: 24, opacity: 0, scale: 0.96, duration: 0.5, ease: "back.out(1.8)" });
      else if (n.classList.contains("ov")) {
        gsap.from(n, { opacity: 0, duration: 0.25, ease: "power1.out" });
        const d = qs(".dlg", n);
        if (d) gsap.from(d, { y: 18, scale: 0.97, opacity: 0, duration: 0.45, ease: "expo.out" });
      }
    }
  }
}).observe(document.body, { childList: true });

/* ------------------------------------------------------------------ screen switching */
const screens = { landing, auth, app };
let current = null, stop = () => {};
function sync() {
  const s = document.body.dataset.screen;
  if (s === current) return;
  stop();
  current = s;
  stop = screens[s] ? screens[s]() : () => {};
  ScrollTrigger.refresh();
}
new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ["data-screen"] });
reduceQ.addEventListener("change", () => { stop(); current = null; sync(); });
root.classList.add("motion-ready");
sync();
if (current !== "landing") root.classList.remove("motion-pending");

// Exposed for tests and debugging.
/** @type {any} */ (window).__motion = { gsap, ScrollTrigger, get screen() { return current; }, canRun3D };
