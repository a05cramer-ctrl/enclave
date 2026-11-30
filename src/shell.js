// ENCLAVE shell (classic script, loaded in <head>, no dependencies).
// 1) Draws the device outline: the browser-tab silhouette around the app ("the tab is the enclave").
// 2) Plays the one-time intro. One deterministic frame(t). Its last frame IS the hero:
//    the tab outline it draws is the same path the static outline uses.
//    Beats: (1) tab outline draws · (2) a key slides to the tab edge and is stopped by a cyan seal ·
//    (3) the seal collapses into the round-E mark, which flies into the nav logo slot as the page builds in.
// Skippable on any input, once per session, never with prefers-reduced-motion, hard cap 3 s.

const DUR = 2.4;
const CAP_MS = 3000;
const SKEY = 'enclave_intro_v1';
const SVGNS = 'http://www.w3.org/2000/svg';
const ACCENT = '#3DE0FF';
const LINE_ALPHA = 0.16; // must match --outline in style.css

const root = document.documentElement;
const qs = new URLSearchParams(location.search);
const hold = qs.has('introhold'); // render-only mode for frame strips: no autoplay, window.__intro.seek(t)
const force = hold || qs.has('intro');
const reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
let seen = false;
try { seen = sessionStorage.getItem(SKEY) === '1'; } catch {}
const play = force || (!reduced && !seen);
if (play) root.classList.add('intro');

// ---------- geometry (shared by the static outline and the intro) ----------
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const seg = (t, a, b) => clamp01((t - a) / (b - a));
const lerp = (a, b, p) => a + (b - a) * p;
const eIO = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
const eOut = (p) => 1 - Math.pow(1 - p, 3);
const eIn = (p) => p * p * p;
const eBack = (p) => { const c1 = 1.5, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); };

function earRadii(eh) { const re = Math.min(10, eh / 3); return { re, c: re }; }

/** Tab silhouette, starting at the ear's top-left so a draw-on begins at the tab. */
export function tabPath(x, y, w, h, ew, eh, R) {
  const { re, c } = earRadii(eh);
  return `M${x} ${y + re}A${re} ${re} 0 0 1 ${x + re} ${y}L${x + ew - re} ${y}A${re} ${re} 0 0 1 ${x + ew} ${y + re}` +
    `L${x + ew} ${y + eh - c}A${c} ${c} 0 0 0 ${x + ew + c} ${y + eh}L${x + w - R} ${y + eh}A${R} ${R} 0 0 1 ${x + w} ${y + eh + R}` +
    `L${x + w} ${y + h - R}A${R} ${R} 0 0 1 ${x + w - R} ${y + h}L${x + R} ${y + h}A${R} ${R} 0 0 1 ${x} ${y + h - R}Z`;
}
/** Same silhouette, but the path starts on the right edge at ym (where the key hits), so the seal closes from there. */
function sealPath(x, y, w, h, ew, eh, R, ym) {
  const { re, c } = earRadii(eh);
  return `M${x + w} ${ym}L${x + w} ${y + h - R}A${R} ${R} 0 0 1 ${x + w - R} ${y + h}L${x + R} ${y + h}A${R} ${R} 0 0 1 ${x} ${y + h - R}` +
    `L${x} ${y + re}A${re} ${re} 0 0 1 ${x + re} ${y}L${x + ew - re} ${y}A${re} ${re} 0 0 1 ${x + ew} ${y + re}` +
    `L${x + ew} ${y + eh - c}A${c} ${c} 0 0 0 ${x + ew + c} ${y + eh}L${x + w - R} ${y + eh}A${R} ${R} 0 0 1 ${x + w} ${y + eh + R}Z`;
}
function radius() { return innerWidth < 720 ? 14 : 18; }
function earBox(dev) {
  const ear = dev.querySelector('.dev-ear');
  return { ew: ear ? ear.offsetWidth : 220, eh: ear ? ear.offsetHeight : 40 };
}

// ---------- static outline ----------
function drawOutline() {
  const dev = document.getElementById('device');
  const svg = document.getElementById('device-outline');
  if (!dev || !svg) return;
  const W = dev.offsetWidth, H = dev.offsetHeight;
  const { ew, eh } = earBox(dev);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('width', W); svg.setAttribute('height', H);
  svg.querySelector('.o-line').setAttribute('d', tabPath(0.5, 0.5, W - 1, H - 1, ew, eh, radius()));
  dev.classList.add('outlined');
}

// ---------- intro ----------
let L = null, ov = null, els = null, done = false, raf = 0, t0 = 0;

function el(tag, attrs, parent) {
  const n = document.createElementNS(SVGNS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(n);
  return n;
}

function measure() {
  const dev = document.getElementById('device');
  const logo = document.getElementById('brand-mark');
  const r = dev.getBoundingClientRect();
  const lr = logo.getBoundingClientRect();
  const { ew, eh } = earBox(dev);
  const vw = innerWidth, vh = innerHeight, mobile = vw < 720;
  const x = r.left + 0.5, y = r.top + 0.5, w = r.width - 1, h = r.height - 1;
  const visBottom = Math.min(y + h, vh - 16);
  const ym = Math.round((y + eh + visBottom) / 2);
  const inset = 6;
  const keyScale = mobile ? 0.62 : 0.86;   // key glyph is ~92 units wide
  const keyHalf = 47 * keyScale;
  const stopX = x + w - inset - keyHalf - (mobile ? 14 : 22);
  return {
    vw, vh, x, y, w, h, ew, eh, ym, inset, R: radius(), keyScale,
    keyStartX: x + w * (mobile ? 0.42 : 0.5), stopX, hitX: x + w - inset - keyHalf - 2,
    markSize: mobile ? 72 : 96,
    logo: { cx: lr.left + lr.width / 2, cy: lr.top + lr.height / 2, s: lr.width },
    groups: [...document.querySelectorAll('[data-build]')],
    brand: logo, outline: document.getElementById('device-outline'),
  };
}

function build() {
  ov = el('svg', { id: 'intro-ov', width: L.vw, height: L.vh, viewBox: `0 0 ${L.vw} ${L.vh}`, 'aria-hidden': 'true' });
  ov.style.cssText = 'position:fixed;inset:0;z-index:100;pointer-events:none;overflow:visible';
  const defs = el('defs', {}, ov);
  const m = el('mask', { id: 'io-slots', maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: 1000, height: 1000 }, defs);
  el('rect', { width: 1000, height: 1000, fill: '#fff' }, m);
  el('rect', { x: 455, y: 330, width: 600, height: 92, rx: 46, fill: '#000' }, m);
  el('rect', { x: 455, y: 578, width: 600, height: 92, rx: 46, fill: '#000' }, m);
  el('rect', { x: 690, y: 422, width: 400, height: 156, fill: '#000' }, m);
  const cp = el('clipPath', { id: 'io-disc' }, defs);
  el('circle', { cx: 500, cy: 500, r: 325 }, cp);

  const line = el('path', { d: tabPath(L.x, L.y, L.w, L.h, L.ew, L.eh, L.R), fill: 'none', stroke: '#F4F4F7', 'stroke-width': 1 }, ov);
  const i = L.inset;
  const sealG = el('g', {}, ov);
  const seal = el('path', { d: sealPath(L.x + i, L.y + i, L.w - 2 * i, L.h - 2 * i, L.ew - 2 * i, L.eh, L.R - i, L.ym), fill: 'none', stroke: ACCENT, 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke', 'stroke-linecap': 'round' }, sealG);
  const ripple = el('circle', { cx: L.x + L.w - i, cy: L.ym, r: 0, fill: 'none', stroke: ACCENT, 'stroke-width': 1.5, opacity: 0 }, ov);
  const key = el('g', {}, ov);
  el('circle', { cx: -30, cy: 0, r: 15, fill: 'none', stroke: '#F4F4F7', 'stroke-width': 7 }, key);
  el('rect', { x: -15, y: -3.5, width: 62, height: 7, rx: 2, fill: '#F4F4F7' }, key);
  el('rect', { x: 30, y: 2, width: 7, height: 13, rx: 1.5, fill: '#F4F4F7' }, key);
  el('rect', { x: 41, y: 2, width: 6, height: 9, rx: 1.5, fill: '#F4F4F7' }, key);
  const mark = el('g', {}, ov);
  el('circle', { cx: 500, cy: 500, r: 325, fill: '#F4F4F7', mask: 'url(#io-slots)' }, mark);
  el('rect', { x: 712, y: 422, width: 113, height: 156, fill: ACCENT, 'clip-path': 'url(#io-disc)' }, mark);
  document.body.appendChild(ov);
  els = { line, seal, sealG, ripple, key, mark, lineLen: line.getTotalLength(), sealLen: seal.getTotalLength() };
}

/** The whole intro as a pure function of t (seconds) and the layout measured once. */
function frame(t) {
  const E = els;
  // Beat 1 — the tab outline draws (0 → 0.75 s), bright, then settles to the page's outline tone.
  const p1 = eIO(seg(t, 0, 0.75));
  E.line.setAttribute('stroke-dasharray', `${E.lineLen} ${E.lineLen}`);
  E.line.setAttribute('stroke-dashoffset', String(E.lineLen * (1 - p1)));
  E.line.setAttribute('stroke-opacity', String(lerp(0.62, LINE_ALPHA, eIO(seg(t, 1.35, 2.2)))));

  // Beat 2 — key appears, slides to the edge, the seal closes and stops it.
  const kIn = eOut(seg(t, 0.5, 0.78));
  const slide = eIn(seg(t, 0.78, 1.16));
  const recoil = eOut(seg(t, 1.16, 1.42));
  let kx = lerp(L.keyStartX, L.hitX, slide);
  if (t >= 1.16) kx = lerp(L.hitX, L.stopX, recoil);
  const kCollapse = eIn(seg(t, 1.5, 1.74));
  const ks = L.keyScale * lerp(0.86, 1, kIn) * lerp(1, 0.35, kCollapse);
  E.key.setAttribute('transform', `translate(${kx} ${L.ym}) scale(${ks})`);
  E.key.setAttribute('opacity', String(kIn * (1 - kCollapse)));

  const ps = eOut(seg(t, 0.84, 1.16));
  const a = (E.sealLen * ps) / 2;
  E.seal.setAttribute('stroke-dasharray', ps >= 1 ? `${E.sealLen} 0` : `${a} ${Math.max(0, E.sealLen - 2 * a)} ${a} 0`);
  const hit = seg(t, 1.16, 1.5);
  E.seal.setAttribute('stroke-width', String(1.5 + 1.5 * Math.sin(Math.PI * hit)));
  E.ripple.setAttribute('r', String(lerp(4, 46, eOut(hit))));
  E.ripple.setAttribute('opacity', String(hit > 0 && hit < 1 ? 0.85 * (1 - hit) : 0));

  // Beat 3 — the seal collapses into the mark at the key, the mark flies to the nav slot.
  const col = eIn(seg(t, 1.46, 1.78));
  const cx = L.stopX, cy = L.ym;
  const s = Math.max(0.0001, 1 - col);
  E.sealG.setAttribute('transform', `translate(${cx} ${cy}) scale(${s}) translate(${-cx} ${-cy})`);
  E.sealG.setAttribute('opacity', String(ps > 0 ? 1 - seg(t, 1.66, 1.8) : 0));

  const born = seg(t, 1.66, 1.92);
  const fly = eIO(seg(t, 1.92, 2.3));
  const size = lerp(L.markSize * eBack(born), L.logo.s, fly);
  const mx = lerp(cx, L.logo.cx, fly);
  const my = lerp(cy, L.logo.cy, fly) - Math.sin(Math.PI * fly) * Math.min(80, L.vh * 0.08);
  const landed = t >= 2.3;
  E.mark.setAttribute('transform', `translate(${mx - size / 2} ${my - size / 2}) scale(${Math.max(0.0001, size / 1000)})`);
  E.mark.setAttribute('opacity', String(born > 0 && !landed ? 1 : 0));
  L.brand.style.opacity = landed ? '1' : '0';

  // Page builds in under the overlay (same background: nothing fades to black).
  for (const g of L.groups) {
    const k = Number(g.dataset.build) || 0;
    const p = eOut(seg(t, 1.74 + k * 0.07, 2.08 + k * 0.07));
    g.style.opacity = String(p);
    g.style.transform = p >= 1 ? '' : `translateY(${(1 - p) * 14}px)`;
  }
  // The drawn outline hands off to the static one on the last frame (identical path).
  const end = t >= DUR;
  L.outline.style.opacity = end ? '1' : '0';
  E.line.setAttribute('opacity', end ? '0' : '1');
}

function finish() {
  if (done) return;
  done = true;
  cancelAnimationFrame(raf);
  if (els) frame(DUR);
  ov?.remove();
  if (L) {
    for (const g of L.groups) { g.style.opacity = ''; g.style.transform = ''; }
    L.brand.style.opacity = ''; L.outline.style.opacity = '';
  }
  root.classList.remove('intro');
  try { sessionStorage.setItem(SKEY, '1'); } catch {}
  for (const ev of SKIP_EVENTS) removeEventListener(ev, finish, true);
}
const SKIP_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'];

function loop(now) {
  const t = (now - t0) / 1000;
  if (t >= DUR) return finish();
  frame(t);
  raf = requestAnimationFrame(loop);
}

function start() {
  drawOutline();
  try { L = measure(); build(); } catch (e) { return finish(); }
  frame(0);
  if (hold) {
    window.__intro = { seek: (t) => frame(Math.max(0, Math.min(DUR, t))), finish, DUR };
    return;
  }
  for (const ev of SKIP_EVENTS) addEventListener(ev, finish, { capture: true, passive: true });
  t0 = performance.now();
  raf = requestAnimationFrame(loop);
}

function ready() {
  drawOutline();
  const dev = document.getElementById('device');
  if (dev && 'ResizeObserver' in window) new ResizeObserver(() => drawOutline()).observe(dev);
  if (!play) return;
  if (!hold) setTimeout(finish, CAP_MS); // hard cap, measured from page start
  // Give the self-hosted fonts a moment so the measured layout is final.
  const fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
  Promise.race([fontsReady, new Promise((r) => setTimeout(r, 250))]).then(() => { if (!done) start(); });
}

if (play && !hold) for (const ev of SKIP_EVENTS) addEventListener(ev, finish, { capture: true, passive: true });
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true });
else ready();
