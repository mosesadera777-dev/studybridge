// "Bridge of light": the StudyBridge hero scene (Three.js, one draw call).
// Glyphs from the 7 study languages flow across an arched bridge. On the way they turn into the
// reader's script, while maths symbols (∫ Σ π …) stay exactly the same: the product promise as motion.
//
// Built to be cheap: one Points mesh with a custom shader and a glyph atlas, pixel ratio capped,
// no antialiasing, and the render loop stops whenever the canvas is off-screen or the tab is hidden.

import {
  WebGLRenderer, Scene, PerspectiveCamera, BufferGeometry, BufferAttribute, Points, ShaderMaterial,
  CanvasTexture, Group, Color, AdditiveBlending, NormalBlending, LinearFilter, Sphere, Vector3,
} from "three";

// 32 "source" glyphs (left shore) and 32 "understood" glyphs (right shore). The last 6 of each set are the
// same maths symbols, so they cross the bridge unchanged.
const SOURCE = ["Я", "ж", "д", "л", "П", "ф", "中", "文", "学", "习", "数", "ع", "ب", "ت", "م", "ك", "é", "è", "ç", "à", "ñ", "¿", "ã", "õ", "ê", "ü", "∫", "Σ", "π", "√", "∂", "λ"];
const TARGET = ["a", "b", "c", "d", "e", "f", "g", "h", "k", "m", "n", "p", "r", "s", "t", "u", "v", "w", "y", "z", "A", "B", "E", "S", "T", "x", "∫", "Σ", "π", "√", "∂", "λ"];
const MATH_FROM = 26;

function glyphAtlas() {
  const cells = 8, size = 64, c = document.createElement("canvas");
  c.width = c.height = cells * size;
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.textAlign = "center";
  g.textBaseline = "middle";
  [...SOURCE, ...TARGET].forEach((ch, i) => {
    const x = (i % cells) * size + size / 2, y = Math.floor(i / cells) * size + size / 2;
    g.font = `600 ${/[\u4e00-\u9fff]/.test(ch) ? 38 : 42}px Literata, "Source Sans 3", "Noto Sans", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;
    g.fillText(ch, x, y + 2);
  });
  const t = new CanvasTexture(c);
  t.minFilter = LinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = false;
  return t;
}

const VERT = /* glsl */ `
uniform float uTime, uIntro, uScroll, uSize, uPixelRatio, uSpan, uHeight;
attribute float aT, aLayer, aFlow, aSeed, aGlyph, aGlyph2;
attribute vec3 aCloud;
attribute vec2 aLane;
varying vec3 vColor;
varying float vAlpha, vGlyph;
uniform vec3 uColA, uColB;
void main() {
  float t = aFlow > 0.5 ? fract(aT + uTime * 0.018 * (0.55 + aSeed)) : aT;
  float x = mix(-uSpan, uSpan, t);
  float arch = uHeight * sin(3.14159265 * t);
  float deck = -0.55 + 0.08 * sin(3.14159265 * t);
  vec3 bridge = vec3(x, mix(deck, arch, aLayer), 0.0) + vec3(0.0, aLane.x, aLane.y);
  bridge.y += 0.04 * sin(uTime * (0.8 + aSeed) + aSeed * 40.0);
  float local = clamp(uIntro * 1.45 - aSeed * 0.45, 0.0, 1.0);
  local = local * local * (3.0 - 2.0 * local);
  vec3 p = mix(aCloud, bridge, local);
  p.y -= uScroll * 1.2;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float k = smoothstep(-uSpan * 0.55, uSpan * 0.55, x);
  vColor = mix(uColA, uColB, k);
  vGlyph = (x < (aSeed - 0.5) * uSpan * 0.5) ? aGlyph : aGlyph2;
  float edge = smoothstep(uSpan * 1.02, uSpan * 0.82, abs(x));
  vAlpha = mix(0.35, 1.0, local) * (0.45 + 0.55 * aSeed) * mix(1.0, edge, local) * (1.0 - uScroll * 0.85);
  gl_PointSize = uSize * (0.55 + aSeed * 0.9) * uPixelRatio * (6.0 / -mv.z);
}`;

const FRAG = /* glsl */ `
uniform sampler2D uAtlas;
varying vec3 vColor;
varying float vAlpha, vGlyph;
void main() {
  vec2 cell = vec2(mod(vGlyph, 8.0), floor(vGlyph / 8.0));
  vec2 uv = vec2((cell.x + gl_PointCoord.x) / 8.0, 1.0 - (cell.y + gl_PointCoord.y) / 8.0);
  float a = texture2D(uAtlas, uv).a * vAlpha;
  if (a < 0.02) discard;
  gl_FragColor = vec4(vColor * a, a);
}`;

function cssColor(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  try { return new Color(v || fallback); } catch (e) { return new Color(fallback); }
}

/**
 * Mounts the scene on a canvas. Returns controls; call dispose() when the canvas leaves the page.
 * @param {HTMLCanvasElement} canvas
 * @param {{mode?: "hero"|"calm", onFail?: () => void}} [opts]
 */
export function mountBridge(canvas, opts = {}) {
  const calm = opts.mode === "calm";
  const small = Math.min(window.innerWidth, window.innerHeight) < 700;
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: "low-power", premultipliedAlpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  const camera = new PerspectiveCamera(38, 1, 0.1, 100);
  camera.position.set(0, 0.35, 11);
  const group = new Group();
  scene.add(group);

  // ---- particles
  const N = calm ? (small ? 500 : 900) : small ? 750 : 1700;
  const attr = (n) => new Float32Array(N * n);
  const aT = attr(1), aLayer = attr(1), aFlow = attr(1), aSeed = attr(1), aGlyph = attr(1), aGlyph2 = attr(1), aCloud = attr(3), aLane = attr(2), pos = attr(3);
  const HANGERS = 15;
  for (let i = 0; i < N; i++) {
    const r = Math.random();
    aSeed[i] = Math.random();
    if (r < 0.16) {
      // vertical hangers between deck and arch (do not flow)
      const h = 1 + Math.floor(Math.random() * (HANGERS - 1));
      aT[i] = h / HANGERS;
      aLayer[i] = Math.random();
      aFlow[i] = 0;
    } else {
      aT[i] = Math.random();
      aLayer[i] = r < 0.58 ? 1 : 0; // arch or deck
      aFlow[i] = 1;
    }
    aLane[i * 2] = (Math.random() - 0.5) * (aFlow[i] ? 0.34 : 0.05);
    aLane[i * 2 + 1] = (Math.random() - 0.5) * 0.9;
    const g = Math.floor(Math.random() * 32);
    aGlyph[i] = g;
    aGlyph2[i] = g >= MATH_FROM ? 32 + g : 32 + Math.floor(Math.random() * MATH_FROM);
    // start as a wide, soft cloud
    const th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1), rad = 5 + Math.random() * 6;
    aCloud[i * 3] = rad * Math.sin(ph) * Math.cos(th);
    aCloud[i * 3 + 1] = rad * Math.sin(ph) * Math.sin(th) * 0.6;
    aCloud[i * 3 + 2] = rad * Math.cos(ph) * 0.5 - 2;
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(pos, 3)); // positions come from the shader
  for (const [k, v, n] of [["aT", aT, 1], ["aLayer", aLayer, 1], ["aFlow", aFlow, 1], ["aSeed", aSeed, 1], ["aGlyph", aGlyph, 1], ["aGlyph2", aGlyph2, 1], ["aCloud", aCloud, 3], ["aLane", aLane, 2]]) {
    geo.setAttribute(k, new BufferAttribute(v, n));
  }
  geo.boundingSphere = new Sphere(new Vector3(), 50); // real positions are computed in the shader

  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  const atlas = glyphAtlas();
  const uniforms = {
    uTime: { value: 0 },
    uIntro: { value: 0 },
    uScroll: { value: 0 },
    uSize: { value: calm ? 26 : 30 },
    uPixelRatio: { value: renderer.getPixelRatio() },
    uSpan: { value: 5 },
    uHeight: { value: 1.9 },
    uAtlas: { value: atlas },
    uColA: { value: cssColor("--amber", "#d08a1e") },
    uColB: { value: cssColor("--mint", dark ? "#7fd8bd" : "#17624f") },
  };
  const material = new ShaderMaterial({
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    blending: dark ? AdditiveBlending : NormalBlending,
    premultipliedAlpha: true,
  });
  const points = new Points(geo, material);
  points.frustumCulled = false;
  group.add(points);
  group.rotation.x = -0.08;
  group.position.y = calm ? 0.4 : 1.25; // in the hero the arch rises above the demo card

  // ---- sizing
  function resize() {
    const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // keep the whole bridge in view on narrow screens
    const z = calm ? 12 : 13.5;
    camera.position.z = w / h < 1.15 ? (z * 1.15) / Math.max(0.5, w / h) : z;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  // ---- pointer parallax (smoothed in the loop)
  const target = { x: 0, y: 0 }, cur = { x: 0, y: 0 };
  let scrollTarget = 0;

  // ---- loop: runs only while visible
  let visible = true, last = performance.now(), running = false;
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    uniforms.uTime.value += dt * (calm ? 0.6 : 1);
    cur.x += (target.x - cur.x) * Math.min(1, dt * 3);
    cur.y += (target.y - cur.y) * Math.min(1, dt * 3);
    uniforms.uScroll.value += (scrollTarget - uniforms.uScroll.value) * Math.min(1, dt * 6);
    group.rotation.y = cur.x * 0.28 + Math.sin(uniforms.uTime.value * 0.15) * 0.04;
    group.rotation.x = -0.08 - cur.y * 0.12;
    renderer.render(scene, camera);
  }
  function sync() {
    const want = visible && document.visibilityState === "visible";
    if (want === running) return;
    running = want;
    last = performance.now();
    renderer.setAnimationLoop(want ? frame : null);
  }
  const io = new IntersectionObserver((e) => { visible = e[0].isIntersecting; sync(); }, { threshold: 0.01 });
  io.observe(canvas);
  const onVis = () => sync();
  document.addEventListener("visibilitychange", onVis);
  const onLost = (e) => {
    e.preventDefault();
    renderer.setAnimationLoop(null);
    running = false;
    if (opts.onFail) opts.onFail();
  };
  canvas.addEventListener("webglcontextlost", onLost);
  sync();
  renderer.render(scene, camera);

  let disposed = false;
  return {
    uniforms,
    /** @param {number} x @param {number} y pointer in -1..1 */
    setPointer(x, y) { target.x = x; target.y = y; },
    /** @param {number} v 0..1 how far the hero has scrolled away */
    setScroll(v) { scrollTarget = Math.max(0, Math.min(1, v)); },
    get running() { return running; },
    dispose() {
      if (disposed) return;
      disposed = true;
      renderer.setAnimationLoop(null);
      io.disconnect();
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      canvas.removeEventListener("webglcontextlost", onLost);
      geo.dispose();
      material.dispose();
      atlas.dispose();
      renderer.dispose();
    },
  };
}
