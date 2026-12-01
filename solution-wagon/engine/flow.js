// flowcraft — deterministic scene renderer.  renderAt(timeMs) draws exactly one frame from the JSON scene.
// Format: references/scene-format.md.  Motion vocabulary: engine/ease.js.
import { ease, settle, EASE } from './ease.js';
import { Background } from './backgrounds.js';
import * as THREE from '../vendor/three.module.js';
import { GLTFLoader } from '../vendor/GLTFLoader.js';
import { RoomEnvironment } from '../vendor/RoomEnvironment.js';

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, k) => a + (b - a) * k;
const isHex = v => typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v);
const hexRgb = h => { let s = h.slice(1); if (s.length === 3) s = [...s].map(c => c + c).join(''); const n = parseInt(s, 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const mixHex = (a, b, k) => { const A = hexRgb(a), B = hexRgb(b); return '#' + A.map((x, i) => Math.round(lerp(x, B[i], k)).toString(16).padStart(2, '0')).join(''); };
const RTL_RE = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
let SVG_ID = 0;
const svgId = p => `fc-${p}-${++SVG_ID}`;

// ---------- fonts: theme.font + every layer `font`, weights 100–900, italics / width axis when the scene uses them ----------
// Google Fonts answers 400 for an axis/weight a family does not have, so candidates are probed from richest to the
// original request (wght 300..800) and the first one that answers is used. Exported for render.html / player.html.
export async function loadFonts(scene, doc = document) {
  const fams = new Set(), use = { ital: false, wdth: false };
  if (scene.theme?.font) fams.add(scene.theme.font);
  const walk = ls => (ls || []).forEach(l => { if (l.font) fams.add(l.font); if (l.italic) use.ital = true; if (l.stretch !== undefined) use.wdth = true; walk(l.children); });
  (scene.shots || []).forEach(s => walk(s.layers));
  const W9 = '100;200;300;400;500;600;700;800;900';
  for (const fam of fams) {
    if (/^(system-ui|sans-serif|serif|monospace)$/i.test(fam)) continue;
    const f = encodeURIComponent(fam), base = `https://fonts.googleapis.com/css2?family=${f}`;
    // simple request first: a family Google does not serve (a local @font-face) costs one request, not a dozen CORS failures
    try { const r = await fetch(base + '&display=block'); if (!r.ok) continue; } catch { continue; }
    const c = [];
    if (use.ital && use.wdth) c.push(`${base}:ital,wdth,wght@0,50..200,100..900;1,50..200,100..900`, `${base}:ital,wdth,wght@0,75..100,100..900;1,75..100,100..900`);
    if (use.wdth) c.push(`${base}:wdth,wght@50..200,100..900`, `${base}:wdth,wght@75..125,100..900`, `${base}:wdth,wght@75..100,100..900`);
    if (use.ital) c.push(`${base}:ital,wght@0,100..900;1,100..900`, `${base}:ital,wght@${W9.split(';').map(w => '0,' + w).join(';')};${W9.split(';').map(w => '1,' + w).join(';')}`, `${base}:ital,wght@0,400;0,700;1,400;1,700`);
    c.push(...['100..900', '200..900', '300..900', '100..800', '200..800', W9, '300;400;500;600;700;800;900'].map(w => `${base}:wght@${w}`));
    // nothing matched (a single-weight or narrow family, e.g. Pacifico): the v1 API is lenient and serves the weights the
    // family has from a full list, so the real face still loads instead of a fallback
    const I = W9.split(';'), orig = `https://fonts.googleapis.com/css?family=${f}:${[...I, ...(use.ital ? I.map(w => w + 'i') : [])].join(',')}`;
    let href = orig;
    // a refused request comes back without CORS headers, so fetch() throws for it: keep probing
    // the v1 API (CORS-enabled, lenient) lists the weights the family really has: wght candidates that cannot exist are
    // skipped, so the first one that answers is the same as before but without the refused (CORS-failing) requests
    let have = null;
    try { const r = await fetch(`https://fonts.googleapis.com/css?family=${f}:${W9.replace(/;/g, ',')}`); if (r.ok) { const ws = [...(await r.text()).matchAll(/font-weight:\s*(\d+)/g)].map(m => +m[1]); if (ws.length) have = ws; } } catch {}
    const fits = u => { if (!have) return true; const m = u.match(/:wght@([\d.;]+)$/); if (!m) return true;
      const lo = Math.min(...have), hi = Math.max(...have);
      return m[1].includes('..') ? (([x, y]) => x >= lo && y <= hi)(m[1].split('..').map(Number)) : m[1].split(';').every(w => have.includes(+w)); };
    for (const u of c.filter(fits)) { try { const r = await fetch(u + '&display=block'); if (r.ok) { href = u; break; } } catch {} }
    const l = doc.createElement('link'); l.rel = 'stylesheet'; l.href = href + '&display=block'; doc.head.appendChild(l);
    await new Promise(r => { l.onload = r; l.onerror = r; });
  }
}

// polygon with rounded corners, as an SVG path in a w×h box (first vertex at the top)
function polygonPath(w, h, sides = 6, radius = 0, rot = 0) {
  const n = Math.max(3, Math.round(sides)), pts = [];
  for (let i = 0; i < n; i++) { const a = (-90 + rot + i * 360 / n) * Math.PI / 180; pts.push([w / 2 + w / 2 * Math.cos(a), h / 2 + h / 2 * Math.sin(a)]); }
  if (!radius) return 'M' + pts.map(p => p.map(v => v.toFixed(2)).join(' ')).join(' L') + ' Z';
  let d = '';
  pts.forEach((v, i) => {
    const p = pts[(i + n - 1) % n], q = pts[(i + 1) % n];
    const lp = Math.hypot(p[0] - v[0], p[1] - v[1]), lq = Math.hypot(q[0] - v[0], q[1] - v[1]);
    const ang = Math.acos(clamp(((p[0] - v[0]) * (q[0] - v[0]) + (p[1] - v[1]) * (q[1] - v[1])) / (lp * lq), -1, 1));
    const cut = Math.min(radius / Math.tan(ang / 2), lp / 2, lq / 2);
    const a = [v[0] + (p[0] - v[0]) * cut / lp, v[1] + (p[1] - v[1]) * cut / lp], b = [v[0] + (q[0] - v[0]) * cut / lq, v[1] + (q[1] - v[1]) * cut / lq];
    d += `${i ? 'L' : 'M'}${a[0].toFixed(2)} ${a[1].toFixed(2)} Q${v[0].toFixed(2)} ${v[1].toFixed(2)} ${b[0].toFixed(2)} ${b[1].toFixed(2)} `;
  });
  return d + 'Z';
}
// rounded corner path through any vertex list (star, polygon)
function roundedPoly(pts, radius = 0) {
  const n = pts.length;
  if (!radius) return 'M' + pts.map(p => p.map(v => v.toFixed(2)).join(' ')).join(' L') + ' Z';
  let d = '';
  pts.forEach((v, i) => {
    const p = pts[(i + n - 1) % n], q = pts[(i + 1) % n];
    const lp = Math.hypot(p[0] - v[0], p[1] - v[1]), lq = Math.hypot(q[0] - v[0], q[1] - v[1]);
    const ang = Math.acos(clamp(((p[0] - v[0]) * (q[0] - v[0]) + (p[1] - v[1]) * (q[1] - v[1])) / (lp * lq), -1, 1));
    const cut = Math.min(radius / Math.tan(ang / 2), lp / 2, lq / 2);
    const a = [v[0] + (p[0] - v[0]) * cut / lp, v[1] + (p[1] - v[1]) * cut / lp], b = [v[0] + (q[0] - v[0]) * cut / lq, v[1] + (q[1] - v[1]) * cut / lq];
    d += `${i ? 'L' : 'M'}${a[0].toFixed(2)} ${a[1].toFixed(2)} Q${v[0].toFixed(2)} ${v[1].toFixed(2)} ${b[0].toFixed(2)} ${b[1].toFixed(2)} `;
  });
  return d + 'Z';
}
// star: `points` tips, `inner` = inner radius / outer radius (default 0.45), first tip at the top
function starPath(w, h, points = 5, inner = 0.45, radius = 0, rot = 0) {
  const n = Math.max(2, Math.round(points)), pts = [];
  for (let i = 0; i < n * 2; i++) { const a = (-90 + rot + i * 180 / n) * Math.PI / 180, k = i % 2 ? inner : 1; pts.push([w / 2 + w / 2 * k * Math.cos(a), h / 2 + h / 2 * k * Math.sin(a)]); }
  return roundedPoly(pts, radius);
}
// rect with per-corner radii [tl, tr, br, bl]
function roundRectPath(x, y, w, h, r) {
  const m = Math.min(w, h) / 2, [a, b, c, d] = (Array.isArray(r) ? r : [r, r, r, r]).map(v => clamp(v ?? 0, 0, m));
  return `M${x + a} ${y} H${x + w - b} A${b} ${b} 0 0 1 ${x + w} ${y + b} V${y + h - c} A${c} ${c} 0 0 1 ${x + w - c} ${y + h} H${x + d} A${d} ${d} 0 0 1 ${x} ${y + h - d} V${y + a} A${a} ${a} 0 0 1 ${x + a} ${y} Z`;
}
const radiusCss = r => Array.isArray(r) ? r.map(v => (v ?? 0) + 'px').join(' ') : (r ?? 0) + 'px';
// thousands separator: 12345.6 -> "12,345.6"
function fmtNum(v, dec, sep) {
  const s = v.toFixed(dec); if (!sep) return s;
  const [i, f] = s.split('.'); return i.replace(/\B(?=(\d{3})+(?!\d))/g, sep) + (f !== undefined ? '.' + f : '');
}
// SVG <linearGradient>/<radialGradient> from {type, angle, at, stops:["#hex" | "#hex 40%"]} (CSS angle convention)
function svgGradient(id, g) {
  const st = g.stops.map((s, i, A) => { const m = String(s).trim().match(/^(.*?)\s+([\d.]+%)$/); return `<stop offset="${m ? m[2] : (A.length > 1 ? i / (A.length - 1) * 100 : 0) + '%'}" stop-color="${m ? m[1] : s}"/>`; }).join('');
  if (g.type === 'radial') return `<radialGradient id="${id}">${st}</radialGradient>`;
  const a = (g.angle ?? 180) * Math.PI / 180, dx = Math.sin(a) / 2, dy = -Math.cos(a) / 2;
  return `<linearGradient id="${id}" x1="${0.5 - dx}" y1="${0.5 - dy}" x2="${0.5 + dx}" y2="${0.5 + dy}">${st}</linearGradient>`;
}
const svgPaint = (fill, defs, p) => { if (!fill) return '#4F6BFF'; if (typeof fill === 'string') return fill; const id = svgId(p); defs.push(svgGradient(id, fill)); return `url(#${id})`; };
// edgeFade: number (all edges) or {top, bottom, left, right} — fraction of the box that fades to transparent
function edgeFadeMask(e) {
  const E = typeof e === 'number' ? { top: e, bottom: e, left: e, right: e } : e, pc = v => clamp(v ?? 0, 0, 0.5) * 100;
  const v = `linear-gradient(to bottom, transparent 0%, #000 ${pc(E.top)}%, #000 ${100 - pc(E.bottom)}%, transparent 100%)`;
  const h = `linear-gradient(to right, transparent 0%, #000 ${pc(E.left)}%, #000 ${100 - pc(E.right)}%, transparent 100%)`;
  return `${v}, ${h}`;
}

// ---------- keyframe tracks: [{t, v, ease}] — ease is the curve INTO that key ----------
export function sample(track, t, fallback) {
  if (track === undefined) return fallback;
  if (!Array.isArray(track)) return track;
  if (!track.length) return fallback;
  if (t <= track[0].t) return track[0].v;
  for (let i = 1; i < track.length; i++) {
    const a = track[i - 1], b = track[i];
    if (t < b.t) {
      const k = ease(b.ease || 'arrive', (t - a.t) / Math.max(1, b.t - a.t));
      if (typeof a.v === 'number') return lerp(a.v, b.v, k);
      if (isHex(a.v) && isHex(b.v)) return mixHex(a.v, b.v, k);
      if (Array.isArray(a.v)) return a.v.map((x, j) => lerp(x, b.v[j], k));
      const g = mixGradient(a.v, b.v, k); if (g) return g;
      return k < 1 ? a.v : b.v;
    }
  }
  return track[track.length - 1].v;
}

// two gradients {angle, stops:["#hex" | "#hex 40%"]} with the same stop count blend stop by stop (colour + position, angle)
function mixGradient(a, b, k) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || !Array.isArray(a.stops) || !Array.isArray(b.stops) || a.stops.length !== b.stops.length) return null;
  const P = st => { const m = String(st).trim().match(/^(#[0-9a-f]{3,6})(?:\s+([\d.]+)%)?$/i); return m ? [m[1], m[2] !== undefined ? +m[2] : null] : null; };
  const stops = a.stops.map((sa, i) => { const A = P(sa), B = P(b.stops[i]); if (!A || !B) return null; const c = mixHex(A[0], B[0], k); return A[1] !== null && B[1] !== null ? `${c} ${lerp(A[1], B[1], k).toFixed(2)}%` : c; });
  if (stops.some(x => x === null)) return null;
  const o = { ...(k < 0.5 ? a : b), stops };
  if (typeof a.angle === 'number' || typeof b.angle === 'number') o.angle = lerp(a.angle ?? 180, b.angle ?? 180, k);
  return o;
}

// ---------- curved paths: tracks.pos = [{t, v:[x,y], ease, arc?: 1|-1, bend?: number}] ----------
// arc: the segment INTO this key is a half circle (side +1 / -1). bend: quadratic curve, control point pushed
// sideways by bend × segment length. The path itself is never drawn — only the motion follows it.
export function samplePath(track, t) {
  if (!Array.isArray(track) || !track.length) return null;
  if (t <= track[0].t) return track[0].v;
  for (let i = 1; i < track.length; i++) {
    const a = track[i - 1], b = track[i];
    if (t >= b.t) continue;
    const k = ease(b.ease || 'camera', (t - a.t) / Math.max(1, b.t - a.t));
    const [x0, y0] = a.v, [x1, y1] = b.v, dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    if (b.arc) {
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, r = len / 2;
      const a0 = Math.atan2(y0 - cy, x0 - cx), sweep = Math.PI * (b.arc > 0 ? 1 : -1);
      const ang = a0 + sweep * k;
      return [cx + r * Math.cos(ang), cy + r * Math.sin(ang)];
    }
    const bend = b.bend ?? 0, mx = (x0 + x1) / 2 + nx * bend * len, my = (y0 + y1) / 2 + ny * bend * len;
    const u = 1 - k;
    return [u * u * x0 + 2 * u * k * mx + k * k * x1, u * u * y0 + 2 * u * k * my + k * k * y1];
  }
  return track[track.length - 1].v;
}

// ---------- fluid paths: tracks.path = [{t, v:[x,y], stop?:true}] ----------
// One continuous curve through every point (centripetal Catmull-Rom) with a C1 time mapping (monotone cubic),
// so the object never stops or changes speed abruptly at a point. stop:true on the first/last key = eases in/out there.
export function sampleFluid(track, t) {
  if (!Array.isArray(track) || track.length < 2) return track?.[0]?.v ?? null;
  const n = track.length, T = track.map(k => k.t);
  if (t <= T[0]) return track[0].v;
  if (t >= T[n - 1]) return track[n - 1].v;
  if (!track._m) {   // Fritsch–Carlson slopes of u(t) through (T[i], i)
    const d = T.slice(1).map((x, i) => 1 / Math.max(1, x - T[i]));
    const m = T.map((_, i) => i === 0 ? d[0] : i === n - 1 ? d[n - 2] : (d[i - 1] * d[i] > 0 ? 2 / (1 / d[i - 1] + 1 / d[i]) : 0));
    if (track[0].stop) m[0] = 0;
    if (track[n - 1].stop) m[n - 1] = 0;
    Object.defineProperty(track, '_m', { value: m });
  }
  let i = 0; while (t >= T[i + 1]) i++;
  const h = T[i + 1] - T[i], s = (t - T[i]) / h, m = track._m;
  const s2 = s * s, s3 = s2 * s;
  const u = i * (2 * s3 - 3 * s2 + 1) + (s3 - 2 * s2 + s) * h * m[i] + (i + 1) * (-2 * s3 + 3 * s2) + (s3 - s2) * h * m[i + 1];
  const j = Math.min(n - 2, Math.max(0, Math.floor(u))), f = u - j;
  // beyond the ends the curve continues straight (unless stop), so an object enters/leaves at full speed
  const P = k => k < 0 ? (track[0].stop ? track[0].v : [2 * track[0].v[0] - track[1].v[0], 2 * track[0].v[1] - track[1].v[1]])
    : k > n - 1 ? (track[n - 1].stop ? track[n - 1].v : [2 * track[n - 1].v[0] - track[n - 2].v[0], 2 * track[n - 1].v[1] - track[n - 2].v[1]])
    : track[k].v;
  const p0 = P(j - 1), p1 = P(j), p2 = P(j + 1), p3 = P(j + 2);
  const tj = (a, b) => Math.pow(Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-3, 0.5);
  const t1 = tj(p0, p1), t2 = t1 + tj(p1, p2), t3 = t2 + tj(p2, p3), tt = t1 + f * (t2 - t1);
  const L = (a, b, ta, tb) => [0, 1].map(c => ((tb - tt) * a[c] + (tt - ta) * b[c]) / (tb - ta || 1e-3));
  const A1 = L(p0, p1, 0, t1), A2 = L(p1, p2, t1, t2), A3 = L(p2, p3, t2, t3);
  const B1 = L(A1, A2, 0, t2), B2 = L(A2, A3, t1, t3);
  return L(B1, B2, t1, t2);
}

// ---------- entrance / exit presets (per unit) ----------
// Each returns {o, dx, dy, s, blur, reveal} for a unit at local time u (ms since the unit's own start).
const PRESET = {
  // durations / curves measured from the reference films (references/motion-language.md §3)
  fade:        { dur: 600, ease: 'arrive', o: 1 },
  slide:       { dur: 600, ease: 'arrive', o: 1, dy: 0.05 },        // dy as fraction of frame height (from below)
  'slide-x':   { dur: 800, ease: 'arrive-hard', o: 1, dx: 0.07 },
  rack:        { dur: 700, ease: 'arrive', o: 1, blur: 0.022, s: 1.08 },
  focus:       { dur: 600, ease: 'arrive', o: 1, s: 0.94 },
  'word-pop':  { dur: 133, ease: 'word-pop', o: 1, blur: 0.0037 },
  'word-drop': { dur: 400, ease: 'snap', o: 1, dy: -0.06 },
  wipe:        { dur: 600, ease: 'wipe', reveal: true },
  label:       { dur: 584, ease: 'arrive', o: 1, dy: 0.032 },       // small UI labels
  answer:      { dur: 400, ease: 'word-pop', o: 1, dy: 0.04 },      // AI answer lines
  pop:         { dur: 1060, ease: 'pop', s: 0 },                    // dots / badges only
  snap:        { dur: 400, ease: 'snap', s: 0.2, o: 1 },             // card snaps open in a gap
  depth:       { dur: 1000, ease: 'arrive-hard', o: 1, z: -1200 },  // card arrives from depth (most growth inside ~8 frames)
};
const EXIT = {
  fade:        { dur: 500, ease: 'depart', o: 1 },
  'slide-up':  { dur: 700, ease: 'depart', o: 1, dy: -0.05 },
  rack:        { dur: 700, ease: 'depart', o: 1, blur: 0.022, s: 1.08 },
  'drop-blur': { dur: 600, ease: 'depart-hard', o: 1, dy: 0.35, mblur: 0.02 },
  shrink:      { dur: 300, ease: 'depart', s: 0 },
};
const DEFAULT_STAGGER = { char: 20, word: 100, line: 120, none: 0 };

function unitState(spec, table, u, isExit) {
  const p = { ...table[spec.preset] };
  if (!table[spec.preset]) throw new Error(`flowcraft: unknown ${isExit ? 'exit' : 'enter'} preset "${spec.preset}"`);
  const dur = spec.dur ?? p.dur;
  let k = clamp(u / dur);
  k = ease(spec.ease ?? p.ease, k);
  const a = isExit ? k : 1 - k;               // amount of "away" state
  return {
    o: p.o ? 1 - a : 1,
    dx: (p.dx ?? 0) * a, dy: (p.dy ?? 0) * a, z: (p.z ?? 0) * a,
    s: p.s !== undefined ? lerp(1, p.s, a) : 1,
    blur: (p.blur ?? 0) * a + (p.mblur ?? 0) * a,
    reveal: p.reveal ? 1 - a : 1,
  };
}

// ---------- the player ----------
export class Flow {
  constructor(root, scene, { mode = 'preview', baseUrl = '' } = {}) {
    this.root = root; this.scene = scene; this.mode = mode; this.baseUrl = baseUrl;
    const m = scene.meta || {};
    this.W = m.width || 1920; this.H = m.height || 1080; this.fps = m.fps || 30;
    let t = 0;
    this.shots = scene.shots.map(s => { const r = { ...s, start: t }; t += s.duration; return r; });
    this.duration = t;
    this.theme = scene.theme || {};
    this.build();
  }

  defs() {   // one hidden <svg> holding the scene's filters (goo, rgbSplit)
    if (!this.defsSvg) { this.defsSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); Object.assign(this.defsSvg.style, { position: 'absolute', width: '0', height: '0' }); this.root.appendChild(this.defsSvg); }
    return this.defsSvg;
  }

  url(src) { return /^(https?:|data:|blob:|\/)/.test(src) ? src : this.baseUrl + src; }

  build() {
    const r = this.root;
    r.innerHTML = '';
    r.style.position = 'relative'; r.style.overflow = 'hidden';
    this.bgCanvas = Object.assign(document.createElement('canvas'), { width: Math.round(this.W * 0.6), height: Math.round(this.H * 0.6) });   // soft gradient field: 0.6x resolution is indistinguishable and ~2.8x cheaper to shade
    Object.assign(this.bgCanvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
    r.appendChild(this.bgCanvas);
    this.bg = new Background(this.bgCanvas);
    this.stage = document.createElement('div');
    Object.assign(this.stage.style, { position: 'absolute', left: '0', top: '0', width: this.W + 'px', height: this.H + 'px', transformOrigin: '0 0', perspective: '1800px' });
    this.cam = document.createElement('div');
    Object.assign(this.cam.style, { position: 'absolute', inset: '0', transformStyle: 'preserve-3d', transformOrigin: '0 0' });
    this.stage.appendChild(this.cam);
    this.hud = document.createElement('div');                // screen-space layers (screen:true) — ignore the camera
    Object.assign(this.hud.style, { position: 'absolute', inset: '0', transformStyle: 'preserve-3d', pointerEvents: 'none' });
    this.stage.appendChild(this.hud);
    r.appendChild(this.stage);
    this.overlay = document.createElement('div');            // flash / full-frame washes (not affected by camera)
    Object.assign(this.overlay.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
    this.stage.appendChild(this.overlay);
    const fit = () => { const s = r.clientWidth / this.W; this.stage.style.transform = `scale(${s})`; r.style.height = this.H * s + 'px'; };
    this.fit = fit; fit();
    new ResizeObserver(fit).observe(r);
    this.nodes = new Map();
    this.recs = [];
    // a speaker video with "cutout" (transparent person video, scripts/cutout.py) becomes two layers: the full video, and the
    // person alone 2 z-levels above it — layers with zIndex in between appear BEHIND the speaker's head, in front of the room.
    // Both share every track (position, size, radius, split), so layouts move them as one. Layers are built in zIndex order.
    const expand = ls => ls.flatMap(l => l.type === 'video' && l.cutout
      ? [{ ...l, cutout: undefined }, { ...l, id: (l.id ?? 'video') + '__person', src: l.cutout, cutout: undefined, shadow: undefined, backdrop: undefined, zIndex: (l.zIndex ?? 0) + 2, isCutout: true,
          tracks: { ...l.tracks, backdrop: undefined, opacity: l.tracks?.cutout ?? l.tracks?.opacity } }]   // tracks.cutout = when the person layer is on (0/1)
      : [l]);
    this.shots.forEach((s, si) => expand(s.layers).map((l, i) => [l, i]).sort((a, b) => ((a[0].zIndex ?? 0) - (b[0].zIndex ?? 0)) || a[1] - b[1]).forEach(([l]) => this.make(l, si, this.cam)));
    const fam = this.theme.font || 'Inter';
    this.root.style.fontFamily = `"${fam}", Inter, system-ui, sans-serif`;
  }

  make(l, si, parent) {
    const el = document.createElement('div');
    el.className = 'fc-layer fc-' + l.type;
    Object.assign(el.style, { position: 'absolute', left: '0', top: '0', transformStyle: 'preserve-3d', willChange: 'transform, opacity, filter' });
    const rec = { l, el, si, units: [] };
    const th = this.theme;
    switch (l.type) {
      case 'text': case 'captions': this.makeText(rec); break;
      case 'shape': {
        const fill = l.fill ?? th.accent ?? '#2E6BE6';
        el.style.width = l.w + 'px'; el.style.height = l.h + 'px';
        el.style.borderRadius = l.shape === 'ellipse' ? '50%' : l.shape === 'pill' ? (l.h / 2) + 'px' : radiusCss(l.radius);
        // shape "needle": a tapered gauge needle (base = full w at the bottom, tip = l.tip px at the top, default w*0.2);
        // drawn in an inner clipped box so its glow (drop-shadow on the layer) follows the tapered outline
        let fillEl = el;
        const dash = l.dash ?? l.stroke?.dash;
        if (l.shape === 'star' || l.shape === 'path') {
          // star {points, inner, radius (corner rounding), rotate} / path {d (SVG path in the w×h box), fillRule}: like polygon
          const inner = document.createElement('div'), d = l.shape === 'star' ? starPath(l.w, l.h, l.points ?? 5, l.inner ?? 0.45, l.radius ?? 0, l.rotate ?? 0) : l.d;
          Object.assign(inner.style, { position: 'absolute', inset: '0', clipPath: l.fillRule === 'evenodd' ? `path(evenodd, "${d}")` : `path("${d}")` });
          el.appendChild(inner); fillEl = inner; el.style.borderRadius = '0'; rec.polyD = d;
        }
        if (l.shape === 'polygon') {
          // shape "polygon": sides (default 6), radius = corner rounding (px), rotate (deg, first vertex at the top);
          // fill in an inner clip-path box (CSS gradients + glow follow the outline), stroke drawn as SVG on top
          const inner = document.createElement('div'), d = polygonPath(l.w, l.h, l.sides ?? 6, l.radius ?? 0, l.rotate ?? 0);
          Object.assign(inner.style, { position: 'absolute', inset: '0', clipPath: `path("${d}")` });
          el.appendChild(inner); fillEl = inner; el.style.borderRadius = '0'; rec.polyD = d;
        }
        if (l.shape === 'needle') {
          const tip = clamp((l.tip ?? l.w * 0.2) / l.w / 2, 0, 0.5) * 100, inner = document.createElement('div');
          Object.assign(inner.style, { position: 'absolute', inset: '0', clipPath: `polygon(${50 - tip}% 0%, ${50 + tip}% 0%, 100% 100%, 0% 100%)` });
          el.appendChild(inner); fillEl = inner; el.style.borderRadius = '0';
        }
        rec.fillEl = fillEl;
        fillEl.style.background = fill === 'none' ? 'transparent' : typeof fill === 'string' ? fill : gradientCss(fill);
        // stroke: outline {width, color} (with fill:"none" an outline-only shape: rings, brackets, frames)
        // dash [a, b] or polygon: the stroke is an SVG outline (exact dash pattern; follows ellipse / pill / polygon)
        const outl = ['polygon', 'star', 'path'].includes(l.shape), cornerArr = Array.isArray(l.radius) && !['ellipse', 'pill'].includes(l.shape);
        if (l.stroke && (dash || outl || cornerArr)) {
          const sw = l.stroke.width ?? 2, col = l.stroke.color ?? th.accent, i2 = sw / 2, defs = [];
          const paint = svgPaint(col, defs, 'sg');
          const da = dash ? ` stroke-dasharray="${dash.join(' ')}"` : '';
          const r = l.shape === 'ellipse' ? null : l.shape === 'pill' ? l.h / 2 : (l.radius ?? 0);
          const geo = outl ? `<path d="${rec.polyD}"${l.fillRule === 'evenodd' ? ' fill-rule="evenodd"' : ''}` : cornerArr ? `<path d="${roundRectPath(i2, i2, Math.max(0, l.w - sw), Math.max(0, l.h - sw), l.radius.map(v => Math.max(0, (v ?? 0) - i2)))}"` : l.shape === 'ellipse' ? `<ellipse cx="${l.w / 2}" cy="${l.h / 2}" rx="${Math.max(0, l.w / 2 - i2)}" ry="${Math.max(0, l.h / 2 - i2)}"`
            : `<rect x="${i2}" y="${i2}" width="${Math.max(0, l.w - sw)}" height="${Math.max(0, l.h - sw)}" rx="${Math.max(0, r - i2)}"`;
          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('width', l.w); svg.setAttribute('height', l.h); svg.setAttribute('viewBox', `0 0 ${l.w} ${l.h}`);
          Object.assign(svg.style, { position: 'absolute', left: '0', top: '0', overflow: 'visible', pointerEvents: 'none' });
          // a polygon stroke is centred on the outline (half inside, half outside), like SVG strokes elsewhere
          svg.innerHTML = `<defs>${defs.join('')}</defs>${geo} fill="none" stroke="${paint}" stroke-width="${sw}"${da} stroke-linecap="${l.stroke.cap ?? 'butt'}" stroke-linejoin="round"/>`;
          el.appendChild(svg);
        } else if (l.stroke) { el.style.boxSizing = 'border-box'; el.style.border = `${l.stroke.width ?? 2}px solid ${l.stroke.color ?? th.accent}`; }
        if (l.glass) Object.assign(el.style, { background: l.fill ?? 'rgba(255,255,255,0.55)', backdropFilter: 'blur(24px) saturate(1.4)', border: '1px solid rgba(255,255,255,0.7)', boxShadow: '0 30px 80px rgba(20,20,60,0.12)' });
        if (l.shadow) el.style.boxShadow = l.shadow === true ? '0 24px 70px rgba(10,10,40,0.16)' : l.shadow;
        if (l.clip) el.style.overflow = 'hidden';
        if (l.glow && (l.shape === 'needle' || outl)) rec.extraFilter = glowFilter(l.glow, th);
        else if (l.glow) { const g = `0 0 ${l.glow.size ?? 60}px ${l.glow.color ?? th.accent}`; el.style.boxShadow = l.shadow && l.shadow !== true ? `${l.shadow}, ${g}` : g; }   // a custom shadow string and a glow combine
        if (l.blurPx) el.style.filter = `blur(${l.blurPx}px)`;
        if (l.label) { const t = document.createElement('div'); t.textContent = l.label; Object.assign(t.style, { position: 'absolute', inset: '0', display: 'flex', alignItems: 'center', justifyContent: 'center', color: l.labelColor ?? '#fff', fontSize: (l.labelSize ?? l.h * 0.4) + 'px', fontWeight: l.labelWeight ?? 600 }); el.appendChild(t); }
        break;
      }
      case 'image': case 'video': {
        const m = document.createElement(l.type === 'image' ? 'img' : 'video');
        m.src = this.url(l.src);
        if (l.type === 'video') Object.assign(m, { muted: true, playsInline: true, preload: 'auto', crossOrigin: 'anonymous' });
        Object.assign(m.style, { width: '100%', height: '100%', objectFit: l.fit ?? 'cover', objectPosition: l.focus ?? '50% 50%', display: 'block' });   // focus: keep the face in frame when cropped (e.g. '50% 30%')
        el.style.width = l.w + 'px'; el.style.height = l.h + 'px'; el.style.overflow = 'hidden';
        el.style.borderRadius = radiusCss(l.radius);
        // flipX / flipY: mirror the picture inside its box (the box, radius and shadow stay)
        rec.flip = (l.flipX ? ' scaleX(-1)' : '') + (l.flipY ? ' scaleY(-1)' : '');
        if (rec.flip) m.style.transform = rec.flip.trim();
        if (l.shadow) el.style.boxShadow = l.shadow === true ? '0 30px 90px rgba(10,10,40,0.22)' : l.shadow;
        el.appendChild(m); rec.media = m;
        // glow: bloom around the picture; dropShadow: a shadow that follows the image's alpha (cut-out PNGs)
        const fx = [];
        if (l.dropShadow) { const d = l.dropShadow === true ? {} : l.dropShadow; fx.push(`drop-shadow(${d.x ?? 0}px ${d.y ?? 18}px ${d.blur ?? 30}px ${d.color ?? 'rgba(10,10,40,0.35)'})`); }
        if (l.glow) fx.push(glowFilter(l.glow, th));
        if (fx.length) rec.extraFilter = fx.join(' ');
        break;
      }
      case 'cursor': {
        el.innerHTML = `<svg width="${l.size ?? 44}" height="${(l.size ?? 44) * 1.25}" viewBox="0 0 24 30"><path d="M2 1 L2 24 L8 18.5 L12 28 L16 26.3 L12 17 L20 17 Z" fill="${l.color ?? '#111'}" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
        el.style.transformOrigin = '4px 4px';
        break;
      }
      case 'orb': {
        // a living gradient sphere: the brand gradient swirls inside it (conic layer turning with global time),
        // a soft specular highlight on top, and a gentle two-tone glow — not a flat blue ball with a blue shadow
        const d = l.size ?? 90;
        el.style.width = d + 'px'; el.style.height = d + 'px'; el.style.borderRadius = '50%'; el.style.overflow = 'hidden';
        const stops = l.colors ?? th.accentGradient?.stops ?? [l.color ?? th.accent ?? '#4F6BFF', '#9C7EFC'];
        const [c0, c1] = [stops[0], stops[stops.length - 1]];
        rec.orb = { c0, c1, c2: mixHex(c1, '#ffffff', 0.3), c3: mixHex(c0, '#9C7EFC', 0.5) };
        const swirl = document.createElement('div'), shine = document.createElement('div');
        Object.assign(swirl.style, { position: 'absolute', inset: '-25%', filter: `blur(${d * 0.08}px)` });
        Object.assign(shine.style, { position: 'absolute', inset: '0', borderRadius: '50%',
          background: 'radial-gradient(circle at 32% 26%, rgba(255,255,255,.85) 0%, rgba(255,255,255,.25) 18%, transparent 42%), radial-gradient(circle at 50% 120%, rgba(255,255,255,.35), transparent 55%)',
          boxShadow: `inset 0 -${d * 0.08}px ${d * 0.2}px rgba(40,20,120,.25), inset 0 ${d * 0.04}px ${d * 0.1}px rgba(255,255,255,.4)` });
        el.append(swirl, shine); rec.swirl = swirl;
        const [r0, g0, b0] = hexRgb(c0), [r1, g1, b1] = hexRgb(c1);
        el.style.boxShadow = `0 0 ${d * 0.35}px rgba(${r1},${g1},${b1},.45), 0 0 ${d * 0.9}px rgba(${r0},${g0},${b0},.18)`;
        break;
      }
      case 'line': {
        if (!l.dash && !l.fill) {
          el.innerHTML = `<svg width="${l.w}" height="${l.h}" viewBox="0 0 ${l.w} ${l.h}" style="overflow:visible"><path d="${l.d}" fill="none" stroke="${l.color ?? th.accent}" stroke-width="${l.width ?? 6}" stroke-linecap="${l.cap ?? 'round'}"/></svg>`;
          rec.path = el.querySelector('path');
        } else {
          // dash [a, b]: the visible stroke is dashed and a solid copy in a mask does the progress draw-on.
          // fill: area between the path and the baseline (fillTo, default the box bottom), revealed with the draw.
          const defs = [], sw = l.width ?? 6, cap = l.cap ?? (l.dash ? 'butt' : 'round'), mid = svgId('m'), cid = svgId('c');
          const B = `x="${-l.w}" y="${-l.h}" width="${l.w * 3}" height="${l.h * 3}"`;
          const tmp = document.createElementNS('http://www.w3.org/2000/svg', 'path'); tmp.setAttribute('d', l.d);
          const ns = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); ns.style.position = 'absolute'; ns.style.visibility = 'hidden'; ns.appendChild(tmp); document.body.appendChild(ns);
          const L0 = tmp.getTotalLength(), p0 = tmp.getPointAtLength(0), p1 = tmp.getPointAtLength(L0); ns.remove();
          const base = l.fillTo ?? l.h;
          let area = '';
          if (l.fill) {
            defs.push(`<clipPath id="${cid}" clipPathUnits="userSpaceOnUse"><rect x="${Math.min(p0.x, p1.x) - sw}" y="${-l.h}" width="0" height="${l.h * 3}"/></clipPath>`);
            area = `<path class="fc-area" d="${l.d} L${p1.x} ${base} L${p0.x} ${base} Z" fill="${svgPaint(l.fill, defs, 'lf')}" fill-opacity="${l.fillOpacity ?? 1}" stroke="none" clip-path="url(#${cid})"/>`;
          }
          defs.push(`<mask id="${mid}" maskUnits="userSpaceOnUse" ${B}><path class="fc-reveal" d="${l.d}" fill="none" stroke="#fff" stroke-width="${sw + 2}" stroke-linecap="${cap}"/></mask>`);
          const da = l.dash ? ` stroke-dasharray="${l.dash.join(' ')}"` : '', sp = svgPaint(l.color ?? th.accent, defs, 'ls');
          el.innerHTML = `<svg width="${l.w}" height="${l.h}" viewBox="0 0 ${l.w} ${l.h}" style="overflow:visible"><defs>${defs.join('')}</defs>${area}<path class="fc-stroke" d="${l.d}" fill="none" stroke="${sp}" stroke-width="${sw}" stroke-linecap="${cap}"${da} mask="url(#${mid})"/></svg>`;
          rec.path = el.querySelector('.fc-reveal'); rec.areaClip = el.querySelector(`#${cid} rect`); rec.lineEnds = [p0, p1];
          if (l.width === 0 || l.color === 'none') el.querySelector('.fc-stroke').remove();
        }
        if (l.glow) rec.extraFilter = glowFilter(l.glow, th, l.color);   // glow: true | {size, color, strength} — light along the stroke
        break;
      }
      case 'burst': {
        // pixel glow: a grid of small cells lit by a wave spreading from the click point (click feedback)
        const cv = document.createElement('canvas'); cv.width = l.w; cv.height = l.h;
        Object.assign(cv.style, { width: l.w + 'px', height: l.h + 'px', display: 'block', mixBlendMode: l.blend ?? 'normal' });
        el.appendChild(cv); rec.cv = cv;
        if (l.radius) { el.style.borderRadius = l.radius + 'px'; el.style.overflow = 'hidden'; }
        break;
      }
      case 'counter': {
        Object.assign(el.style, { fontSize: (l.size ?? 80) + 'px', fontWeight: l.weight ?? 600, color: l.color ?? th.ink, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' });
        if (l.font) el.style.fontFamily = `"${l.font}", Inter, system-ui, sans-serif`;
        if (l.gradient) Object.assign(el.style, { background: gradientCss(l.gradient), webkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent', padding: '0 0.04em' });   // digits filled with a gradient
        break;
      }
      case 'list': {
        el.style.width = l.w + 'px'; el.style.height = l.h + 'px'; el.style.overflow = 'hidden';
        const inner = document.createElement('div'); inner.style.position = 'absolute'; inner.style.left = '0'; inner.style.right = '0';
        (l.items || []).forEach(it => { const d = document.createElement('div'); d.textContent = it; Object.assign(d.style, { height: (l.itemH ?? 56) + 'px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: (l.size ?? 26) + 'px', color: l.color ?? th.muted ?? '#888' }); inner.appendChild(d); });
        el.appendChild(inner); rec.list = inner;
        const pill = document.createElement('div');
        Object.assign(pill.style, { position: 'absolute', left: '10%', right: '10%', height: (l.itemH ?? 56) * 0.8 + 'px', top: (l.h - (l.itemH ?? 56) * 0.8) / 2 + 'px', borderRadius: '999px', background: l.pill ?? 'rgba(255,255,255,0.8)', boxShadow: '0 6px 24px rgba(20,20,60,.10)', zIndex: '-1' });
        el.appendChild(pill);
        break;
      }
      case 'group': {
        // clip:true (needs w, h) = a w×h box centred on the group origin hides what is outside (radius rounds it);
        // mask {shape, w, h, radius, x, y} = an animatable ellipse/rect window (iris). Children keep their coordinates.
        let host = el;
        if (l.clip || l.mask) {
          const cw = l.clip ? (l.w ?? 0) : 0, ch = l.clip ? (l.h ?? 0) : 0, box = document.createElement('div'), inner = document.createElement('div');
          Object.assign(box.style, { position: 'absolute', left: -cw / 2 + 'px', top: -ch / 2 + 'px', width: cw + 'px', height: ch + 'px', transformStyle: 'preserve-3d' });
          if (l.clip) Object.assign(box.style, { overflow: 'hidden', borderRadius: radiusCss(l.radius), transformStyle: 'flat' });
          Object.assign(inner.style, { position: 'absolute', left: cw / 2 + 'px', top: ch / 2 + 'px', transformStyle: 'preserve-3d' });
          box.appendChild(inner); el.appendChild(box); host = inner; rec.maskEl = box; rec.maskBox = [cw, ch];
        }
        // local: true — children without x/y sit at the group origin (0,0) instead of the frame centre
        (l.children || []).forEach(c => this.make(l.local ? { ...c, x: c.x ?? 0, y: c.y ?? 0 } : c, si, host));
        // goo {blur, threshold}: blur the group then cut its alpha hard, so overlapping/near shapes melt into one blob
        if (l.goo) {
          const g = l.goo === true ? {} : l.goo, id = svgId('goo'), b = g.blur ?? 18, th = clamp(g.threshold ?? 0.5, 0.01, 0.99), K = g.sharpness ?? 30;
          this.defs().insertAdjacentHTML('beforeend', `<filter id="${id}" filterUnits="userSpaceOnUse" x="-6000" y="-6000" width="12000" height="12000" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceGraphic" stdDeviation="${b}"/><feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 ${K} ${-K * th}"/></filter>`);
          rec.extraFilter = `url(#${id})`;
        }
        break;
      }
      case 'model': this.makeModel(rec); break;
      default: throw new Error('flowcraft: unknown layer type ' + l.type);
    }
    // shimmer on a shape / image: a light band sweeping across, clipped to the box (and to a needle/polygon outline)
    if (l.shimmer && (l.type === 'shape' || l.type === 'image' || l.type === 'video')) {
      const sh = document.createElement('div'), host = rec.fillEl && rec.fillEl !== el ? rec.fillEl : el;
      Object.assign(sh.style, { position: 'absolute', inset: '0', borderRadius: 'inherit', overflow: 'hidden', pointerEvents: 'none', mixBlendMode: l.shimmer.blend ?? 'normal' });
      host.appendChild(sh); rec.shimmerEl = sh;
    }
    // rgbSplit {px, angle}: chromatic split — red shifted one way, blue the other (tracks.rgbSplit animates px)
    if (l.rgbSplit) {
      const id = svgId('rgb'), M = c => `${c[0]} 0 0 0 0  0 ${c[1]} 0 0 0  0 0 ${c[2]} 0 0  0 0 0 1 0`;
      this.defs().insertAdjacentHTML('beforeend', `<filter id="${id}" filterUnits="userSpaceOnUse" x="-6000" y="-6000" width="12000" height="12000" color-interpolation-filters="sRGB">`
        + `<feColorMatrix in="SourceGraphic" values="${M([1, 0, 0])}" result="r"/><feOffset in="r" result="ro"/>`
        + `<feColorMatrix in="SourceGraphic" values="${M([0, 1, 0])}" result="g"/>`
        + `<feColorMatrix in="SourceGraphic" values="${M([0, 0, 1])}" result="b"/><feOffset in="b" result="bo"/>`
        + `<feBlend mode="screen" in="ro" in2="g" result="rg"/><feBlend mode="screen" in="rg" in2="bo"/></filter>`);
      rec.rgbOff = [...this.defsSvg.querySelectorAll(`#${id} feOffset`)];
      rec.extraFilter = (rec.extraFilter ? rec.extraFilter + ' ' : '') + `url(#${id})`;
    }
    if (l.edgeFade) { el.style.maskImage = el.style.webkitMaskImage = edgeFadeMask(l.edgeFade); el.style.maskComposite = 'intersect'; el.style.webkitMaskComposite = 'source-in'; }
    // screen:true — screen-space layer (captions, HUD): lives outside the camera, so shot zoom/pan/rot never move it
    if (l.screen === true && parent === this.cam) parent = this.hud;
    // flat: true — the layer (a rotated card group) is drawn as one flat picture with its own perspective, so its rx/ry
    // tilt never cuts into other layers' planes (in the shared 3D space a tilted card slid half behind a background shape)
    if (l.flat) {
      const wr = document.createElement('div');
      Object.assign(wr.style, { position: 'absolute', left: '0', top: '0', width: this.W + 'px', height: this.H + 'px', perspective: '1800px', perspectiveOrigin: '50% 50%', transformStyle: 'flat', pointerEvents: 'none', zIndex: String(l.zIndex ?? 0) });
      parent.appendChild(wr); parent = wr; rec.flatWrap = wr;
    }
    parent.appendChild(el);
    this.nodes.set(l.id ?? Symbol(), rec);
    rec.parentEl = parent;
    this.recs.push(rec);
  }

  // ----- text: split into units, support accent markup **word**, gradient fill, centred build -----
  makeText(rec) {
    const { l, el } = rec, th = this.theme;
    const size = l.size ?? 72;
    Object.assign(el.style, {
      fontSize: size + 'px', fontWeight: l.weight ?? 600, letterSpacing: (l.tracking ?? -0.01) + 'em',
      lineHeight: l.lineHeight ?? 1.15, color: l.color ?? th.ink ?? '#111', whiteSpace: l.maxWidth ? 'normal' : 'nowrap',
      width: l.maxWidth ? l.maxWidth + 'px' : 'auto', textAlign: l.align ?? 'center',
    });
    if (l.font) el.style.fontFamily = `"${l.font}", Inter, system-ui, sans-serif`;
    if (l.italic) el.style.fontStyle = 'italic';
    if (l.stretch !== undefined) { el.style.fontStretch = typeof l.stretch === 'number' ? l.stretch + '%' : l.stretch; if (typeof l.stretch === 'number') el.style.fontVariationSettings = `"wdth" ${l.stretch}`; }
    // textStroke {width, color, fill?}: outline letters; the fill is transparent unless textStroke.fill is given
    if (l.textStroke) { const ts = l.textStroke; el.style.webkitTextStroke = `${ts.width ?? 2}px ${ts.color ?? th.ink ?? '#111'}`; el.style.color = ts.fill ?? 'transparent'; el.style.paintOrder = 'stroke fill'; }
    // RTL: dir "rtl" (or auto when the text contains Arabic/Hebrew). Words stay whole (letters must join), units reveal
    // right-to-left in reading order, wipes open from the right. dir:"ltr" forces left-to-right.
    const rtl = l.type === 'text' && (l.dir === 'rtl' || (l.dir === undefined && RTL_RE.test(l.text ?? '')));
    rec.rtl = rtl;
    if (rtl) { el.dir = 'rtl'; el.style.direction = 'rtl'; }
    const enter = l.enter || {}, mode = enter.preset === 'draw' ? 'draw' : enter.units ?? (enter.preset === 'typewriter' ? 'char' : ['word-pop', 'word-drop', 'build'].includes(enter.preset) ? 'word' : 'none');
    rec.mode = mode;
    const words = parseMarkup(l.type === 'captions' ? '' : l.text ?? '');
    const accent = l.accent ?? (l.onDark ? th.accentOnDark : null) ?? th.accent ?? '#2E6BE6';
    const paint0 = (span, isAccent) => {
      const g = isAccent ? (l.accentGradient ?? (l.onDark ? th.accentGradientOnDark : null) ?? th.accentGradient) : l.gradient;
      if (g) Object.assign(span.style, { background: `linear-gradient(${g.angle ?? 90}deg, ${g.stops.join(', ')})`, webkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' });
      else if (isAccent) span.style.color = accent;
    };
    rec.paint = paint0; rec.accentColor = accent;
    // paint(span, word | bool): a word with `parts` (inline accent) is rebuilt as child spans, each painted on its own
    const paint = (span, w, suffix = '') => {
      if (typeof w === 'object' && w.parts) { span.textContent = ''; w.parts.forEach(q => { const c = document.createElement('span'); c.textContent = q.text; paint0(c, q.accent); span.appendChild(c); }); if (suffix) span.appendChild(document.createTextNode(suffix)); return; }
      paint0(span, typeof w === 'object' ? w.accent : w);
    };
    const charAcc = w => { const a = []; (w.parts ?? [w]).forEach(q => [...q.text].forEach(() => a.push(q.accent))); return a; };
    if (l.type === 'captions') {
      rec.capWords = l.words;
      Object.assign(el.style, { fontWeight: l.weight ?? 800, textShadow: l.shadow ?? '0 2px 18px rgba(0,0,0,0.45)', whiteSpace: 'normal', width: (l.maxWidth ?? this.W * 0.86) + 'px', color: l.color ?? '#fff' });
      return;
    }
    if (mode === 'draw') {
      // write-on: the HTML words only lay the text out (invisible); SVG <text> copies placed on their baselines draw
      // their glyph outlines on (stroke-dasharray), then the fill comes in (drawWrite)
      words.forEach((w, wi) => { const s = document.createElement('span'); s.style.display = 'inline-block'; s.style.whiteSpace = 'pre'; s.w = w;
        const pr = document.createElement('span'); Object.assign(pr.style, { display: 'inline-block', width: '0', height: '0', verticalAlign: 'baseline' }); s.append(pr, document.createTextNode(w.text)); s.probe = pr;
        el.appendChild(s); rec.units.push(s); if (wi < words.length - 1) el.appendChild(document.createTextNode(' ')); });
      Object.assign(el.style, { color: 'transparent', webkitTextStroke: '' });
      return;
    }
    if (mode === 'char' && rtl) {
      // Arabic letters cannot be split into boxes (they would lose their joined forms): one unit per word, with a start
      // offset = characters before it (char stagger stays per character); the typewriter types inside each word.
      let acc = 0; rec.offs = [];
      words.forEach((w, wi) => { const s = document.createElement('span'); s.textContent = w.text; s.full = w.text; s.style.display = 'inline-block'; s.style.whiteSpace = 'pre'; paint0(s, w.accent); el.appendChild(s); rec.units.push(s); rec.offs.push(acc); acc += [...w.text].length + 1; if (wi < words.length - 1) { const sp = document.createElement('span'); sp.textContent = ' '; sp.style.whiteSpace = 'pre'; el.appendChild(sp); s.space = sp; } });
      rec.charTotal = acc;
    } else if (mode === 'char') {
      words.forEach((w, wi) => { const ca = charAcc(w); [...(w.text + (wi < words.length - 1 ? ' ' : ''))].forEach((ch, ci) => { const s = document.createElement('span'); s.textContent = ch; s.style.display = 'inline-block'; s.style.whiteSpace = 'pre'; paint0(s, ca[ci] ?? w.accent); el.appendChild(s); rec.units.push(s); }); });
    } else if (mode === 'word' || mode === 'line') {
      words.forEach((w, wi) => { const s = document.createElement('span'); s.textContent = w.text; s.style.display = 'inline-block'; paint(s, w); el.appendChild(s); rec.units.push(s); if (wi < words.length - 1) el.appendChild(document.createTextNode(' ')); });
    } else {
      // maxWidth + wrap:true: the spans keep normal white-space so the line wraps at the spaces (pre spans never wrapped;
      // opt-in because existing scenes were laid out around the unwrapped line)
      words.forEach((w, wi) => { const s = document.createElement('span'); const sp = wi < words.length - 1 ? ' ' : ''; s.textContent = w.text + sp; paint(s, w, sp); s.style.whiteSpace = l.maxWidth && l.wrap ? 'normal' : 'pre'; el.appendChild(s); });
      rec.units.push(el);
    }
    if (enter.preset === 'typewriter' && enter.caret) { const c = document.createElement('span'); c.textContent = '|'; c.style.opacity = '0.6'; c.style.fontWeight = 300; el.appendChild(c); rec.caret = c; }
  }

  async makeModel(rec) {
    const { l, el } = rec;
    el.style.width = l.w + 'px'; el.style.height = l.h + 'px';
    const cv = document.createElement('canvas'); cv.width = Math.round(l.w); cv.height = Math.round(l.h);
    Object.assign(cv.style, { width: '100%', height: '100%' }); el.appendChild(cv);
    // only the first shot's chairs are set up before the page opens; the rest start in the background one at a time (see ready()), so a slow device is never held on the loading screen by 3D work for later shots
    rec.deferGate = rec.si === 0 ? Promise.resolve() : new Promise(r => { rec.openGate = r; });
    rec.modelReady = (async () => {
      await rec.deferGate;
      // ONE shared WebGL renderer for every model layer (browsers cap live contexts at ~16): each layer renders into it at
      // its own canvas size and copies the pixels into its 2D canvas.
      this._gl3 ??= (() => { const r = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true }); r.outputColorSpace = THREE.SRGBColorSpace; r.setPixelRatio(1); r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.05; r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap; return r; })();
      const renderer = this._gl3, ctx2d = cv.getContext('2d');
      const scene = new THREE.Scene();
      if (!this._env3) { const pmrem = new THREE.PMREMGenerator(renderer); this._env3 = pmrem.fromScene(new RoomEnvironment(), 0.04).texture; pmrem.dispose(); } scene.environment = this._env3;   // one environment map shared by every model layer (memory)   // reflections/ambient for PBR materials (chrome etc.)
      scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 0.35));
      const key = new THREE.DirectionalLight(0xffffff, 3.2); key.position.set(2, 3, 4); scene.add(key);
      const fill = new THREE.DirectionalLight(0xffffff, 0.5); fill.position.set(-3, 1, -2); scene.add(fill);
      key.castShadow = true; key.shadow.mapSize.set(512, 512); key.shadow.camera.left = -3; key.shadow.camera.right = 3; key.shadow.camera.top = 3; key.shadow.camera.bottom = -3; key.shadow.bias = -0.002;
      const cam = new THREE.PerspectiveCamera(30, l.w / l.h, 0.01, 100); cam.position.set(0, 0, l.distance ?? 4);
      this._gltf3 ??= new Map(); const gkey = (s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return s.length + ':' + (h >>> 0); })(String(l.src));
      if (!this._gltf3.has(gkey)) this._gltf3.set(gkey, (() => {
        // the hosted page's CSP has no data: in connect-src, so fetch()/loadAsync of a data: URI is blocked: decode the embedded GLB ourselves
        const u = this.url(l.src), m = /^data:[^,]*;base64,/.exec(u);
        if (!m) return new GLTFLoader().loadAsync(u);
        const bin = atob(u.slice(m[0].length)), buf = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
        return new Promise((res, rej) => new GLTFLoader().parse(buf.buffer, '', res, rej));
      })());
      const gltf = await this._gltf3.get(gkey);
      const obj = gltf.scene.clone(true);   // one parsed model reused by every layer that embeds the same file
      if (!this._envM) {   // studio environment for chrome: bright sky, soft boxes, dark floor line, so a mirror finish has something to reflect
        const c = document.createElement('canvas'); c.width = 1024; c.height = 512; const g = c.getContext('2d');
        const gr = g.createLinearGradient(0, 0, 0, 512); gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.42, '#e8e6f4'); gr.addColorStop(0.5, '#4d4b5c'); gr.addColorStop(0.58, '#17161d'); gr.addColorStop(1, '#8c8aa3');
        g.fillStyle = gr; g.fillRect(0, 0, 1024, 512);
        g.fillStyle = '#ffffff'; for (const [x, w] of [[90, 70], [330, 120], [600, 60], [820, 110]]) g.fillRect(x, 40, w, 150);
        g.fillStyle = '#ffffff'; g.fillRect(0, 214, 1024, 10);
        const tex = new THREE.CanvasTexture(c); tex.mapping = THREE.EquirectangularReflectionMapping; tex.colorSpace = THREE.SRGBColorSpace;
        const pm = new THREE.PMREMGenerator(renderer); this._envM = pm.fromEquirectangular(tex).texture; pm.dispose(); tex.dispose();
      }
      obj.traverse(o => { if (o.isMesh && o.material) { const metal = o.material.metalness > 0.5; if (metal) { o.material.envMap = this._envM; o.material.envMapIntensity = 1.5; } else o.material.envMapIntensity = 0.45; o.castShadow = true; } });
      const box = new THREE.Box3().setFromObject(obj), size = box.getSize(new THREE.Vector3()).length();
      obj.position.sub(box.getCenter(new THREE.Vector3())); const holder = new THREE.Group(); holder.add(obj); holder.scale.setScalar(2.2 / size);
      scene.add(holder);
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(12, 12), new THREE.ShadowMaterial({ opacity: 0.22 }));
      ground.rotation.x = -Math.PI / 2; ground.position.y = (box.min.y - box.getCenter(new THREE.Vector3()).y) * 2.2 / size - 0.01; ground.receiveShadow = true; scene.add(ground);
      // screen: one image, or an image sequence (array) for a live screen — frame chosen by tracks.screenFrame (index,
      // shot-local ms) or by l.screenFps from the layer's in-time. All frames are preloaded, so renders stay deterministic.
      let screenMat = null, screenTex = [];
      if (l.screen) {
        const loader = new THREE.TextureLoader(), list = Array.isArray(l.screen) ? l.screen : [l.screen];
        screenTex = await Promise.all(list.map(async src => { const t = await loader.loadAsync(this.url(src)); t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; return t; }));
        screenMat = new THREE.MeshBasicMaterial({ map: screenTex[0], toneMapped: false });
        obj.traverse(o => { if (o.isMesh && /screen|display/i.test(o.name + ' ' + (o.material?.name ?? ''))) o.material = screenMat; });
      }
      rec.three = { THREE, renderer, scene, cam, holder, key, screenMat, screenTex, cv, ctx2d };
    })();
    rec.modelReady.then(() => { rec.mDone = true; }, () => { rec.mDone = true; });
  }

  // ---------- frame ----------
  shotAt(t) { for (let i = 0; i < this.shots.length; i++) if (t < this.shots[i].start + this.shots[i].duration) return i; return this.shots.length - 1; }

  async renderAt(t) {
    t = clamp(t, 0, Math.max(0, this.duration - 1));
    const si = this.shotAt(t), shot = this.shots[si], lt = t - shot.start;
    // background: global time, never restarts
    let bg = shot.background ?? this.scene.background ?? { type: 'solid', base: this.theme.paper ?? '#000' };
    // background.tracks: animate base / colors / intensity / corner / speed over the shot (shot-local ms), e.g. a colour-act morph
    if (bg.tracks) {
      const BT = bg.tracks; bg = { ...bg };
      for (const key of Object.keys(BT)) {
        if (key === 'colors') bg.colors = (BT.colors[0]?.v ?? bg.colors).map((c, i) => sample(BT.colors.map(kf => ({ ...kf, v: kf.v[Math.min(i, kf.v.length - 1)] })), lt, c));
        else bg[key] = sample(BT[key], lt, bg[key]);
      }
    }
    this.bg.render(bg, t, this.W / this.H);
    // camera
    const c = shot.camera || {};
    const zoom = sample(c.zoom, lt, 1), cx = sample(c.x, lt, this.W / 2), cy = sample(c.y, lt, this.H / 2), rot = sample(c.rot, lt, 0);
    this.cam.style.transform = `translate(${this.W / 2}px, ${this.H / 2}px) scale(${zoom}) rotate(${rot}deg) translate(${-cx}px, ${-cy}px)`;
    // flash overlay at the start of a shot whose cut is "flash" (600 ms white wash fading out)
    const flash = shot.cut === 'flash' ? 1 - ease('arrive', lt / 600) : 0;
    this.overlay.style.background = flash > 0 ? `rgba(251,250,253,${flash})` : 'transparent';
    const waits = [];
    for (const rec of this.recs) {
      const visible = rec.si === si;
      if (!visible) { rec.el.style.display = 'none'; if (rec.refl) rec.refl.style.display = 'none'; if (rec.media?.tagName === 'VIDEO' && !rec.media.paused) rec.media.pause(); continue; }
      const w = this.drawLayer(rec, lt, t);
      if (w) waits.push(w);
    }
    if (waits.length) await Promise.all(waits);
  }

  drawLayer(rec, lt, globalT) {
    const r = this.drawLayer0(rec, lt, globalT);
    if (!rec.l.reflection) return r;
    if (r && r.then) return r.then(() => this.drawReflection(rec));
    this.drawReflection(rec);
  }

  // reflection {gap, opacity, blur, fade}: a mirrored copy of the layer below its base line (box bottom; group: l.h/2 or
  // reflection.base px below the origin), fading out over `fade` × the layer height. Rebuilt every frame from the layer.
  drawReflection(rec) {
    const { l, el } = rec, R = l.reflection === true ? {} : l.reflection, S = 4000;
    if (!rec.refl) {
      const c = document.createElement('div'), box = document.createElement('div');
      Object.assign(c.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none', transformStyle: 'flat' });
      Object.assign(box.style, { position: 'absolute', left: -S + 'px', top: -S + 'px', width: 2 * S + 'px', height: 2 * S + 'px' });
      c.appendChild(box); rec.parentEl.insertBefore(c, el); rec.refl = c; rec.reflBox = box;
    }
    const c = rec.refl;
    if (el.style.display === 'none') { c.style.display = 'none'; return; }
    c.style.display = '';
    const isG = l.type === 'group', w = el.offsetWidth, h = el.offsetHeight;
    const base = isG ? (R.base ?? (l.h ?? 0) / 2) : h, fh = isG ? (l.h ?? R.height ?? 300) : h;
    const cs = getComputedStyle(el), [ox, oy] = cs.transformOrigin.split(' ').map(parseFloat);
    void ox;
    Object.assign(c.style, { width: w + 'px', height: h + 'px', transformOrigin: el.style.transformOrigin || '', zIndex: el.style.zIndex,
      transform: `${el.style.transform} translateY(${2 * (base - oy) + (R.gap ?? 0)}px) scaleY(-1)`,
      opacity: String((+el.style.opacity || 0) * (R.opacity ?? 0.35)), filter: (R.blur ? `blur(${R.blur}px)` : '') });
    const f = clamp(R.fade ?? 0.6, 0.01, 1) * fh, m = `linear-gradient(to bottom, transparent ${S + base - f}px, #000 ${S + base}px)`;
    rec.reflBox.style.maskImage = rec.reflBox.style.webkitMaskImage = m;
    const k = el.cloneNode(true);
    Object.assign(k.style, { left: S + 'px', top: S + 'px', transform: 'none', opacity: '1', display: '' });
    k.querySelectorAll('.fc-layer').forEach(n => { if (n.style.display === 'none') n.remove(); });
    // media / canvases do not survive a clone: copy their current pixels into canvases (synchronous, deterministic)
    const src = [...el.querySelectorAll('img, video, canvas')], dst = [...k.querySelectorAll('img, video, canvas')];
    src.forEach((s0, i) => { const d0 = dst[i]; if (!d0) return; try {
      const cv = document.createElement('canvas'), nw = s0.naturalWidth || s0.videoWidth || s0.width, nh = s0.naturalHeight || s0.videoHeight || s0.height;
      cv.width = s0.tagName === 'CANVAS' ? s0.width : s0.offsetWidth || nw; cv.height = s0.tagName === 'CANVAS' ? s0.height : s0.offsetHeight || nh;
      const x = cv.getContext('2d');
      if (s0.tagName === 'CANVAS') x.drawImage(s0, 0, 0);
      else if (nw && nh) { const fit = getComputedStyle(s0).objectFit, sc = fit === 'contain' ? Math.min(cv.width / nw, cv.height / nh) : fit === 'fill' ? null : Math.max(cv.width / nw, cv.height / nh);
        if (sc === null) x.drawImage(s0, 0, 0, cv.width, cv.height); else x.drawImage(s0, (cv.width - nw * sc) / 2, (cv.height - nh * sc) / 2, nw * sc, nh * sc); }
      cv.style.cssText = s0.style.cssText; d0.replaceWith(cv);
    } catch {} });
    rec.reflBox.replaceChildren(k);
  }

  drawLayer0(rec, lt, globalT) {
    const { l, el } = rec;
    const tin = l.in ?? 0, tout = l.out ?? Infinity;
    if (lt < tin || lt > tout) { el.style.display = 'none'; return; }
    el.style.display = '';
    const T = l.tracks || {};
    const u = lt - tin;
    // tracks.orbit {cx, cy, r | rx/ry, deg}: position on a circle/ellipse (each field a number or a track; deg 0 = right,
    // 90 = below — clockwise on screen). Animate deg to travel along the arc.
    const O = T.orbit, P = O ? (() => { const a = sample(O.deg, lt, 0) * Math.PI / 180, r = sample(O.r, lt, 200); return [sample(O.cx, lt, this.W / 2) + sample(O.rx, lt, r) * Math.cos(a), sample(O.cy, lt, this.H / 2) + sample(O.ry, lt, r) * Math.sin(a)]; })()
      : T.path ? sampleFluid(T.path, lt) : samplePath(T.pos, lt);
    const x = P ? P[0] : sample(T.x, lt, l.x ?? this.W / 2), y = P ? P[1] : sample(T.y, lt, l.y ?? this.H / 2), z = sample(T.z, lt, l.z ?? 0);
    let s = sample(T.scale, lt, l.scale ?? 1);
    const rx = sample(T.rx, lt, l.rx ?? 0), ry = sample(T.ry, lt, l.ry ?? 0), rz = sample(T.rz, lt, l.rz ?? 0);
    let o = sample(T.opacity, lt, l.opacity ?? 1), blur = sample(T.blur, lt, 0);
    if (T.settle) for (const k of T.settle) if (lt >= k.t) s *= settle(lt - k.t, k.amp ?? 0.117, k.half ?? 250);
    // whole-layer enter/exit for non-unit layers
    let ex = { o: 1, dx: 0, dy: 0, z: 0, s: 1, blur: 0, reveal: 1 };
    const unitMode = (l.type === 'text') && rec.mode !== 'none';
    if (l.enter && !unitMode && l.enter.preset !== 'typewriter') ex = mergeState(ex, unitState(l.enter, PRESET, u - (l.enter.delay ?? 0), false));
    if (l.exit && l.out !== undefined && !(unitMode && l.exit.units)) {
      const d = l.exit.dur ?? EXIT[l.exit.preset]?.dur ?? 500;
      ex = mergeState(ex, unitState(l.exit, EXIT, lt - (l.out - d), true));
    }
    const W = l.w ?? 0, H = l.h ?? 0;
    const ax = l.anchor === 'left' ? 0 : l.anchor === 'right' ? 1 : 0.5;
    // pivot: the point of the layer that sits at (x, y) AND that rotation/scale turn around — "center" | "top" | "bottom" |
    // "left" | "right" | [fx, fy] (fractions of the box). A needle with pivot "bottom" rotates around its base.
    const pv = typeof l.pivot === 'string' ? PIVOTS[l.pivot] : Array.isArray(l.pivot) ? l.pivot : null;
    const fx = pv ? pv[0] : ax, fy = pv ? pv[1] : 0.5;
    if (pv) el.style.transformOrigin = l.type === 'group' && (l.w || l.h) ? `${(fx - 0.5) * W}px ${(fy - 0.5) * H}px` : `${fx * 100}% ${fy * 100}%`;   // group: pivot inside a w×h box centred on its origin
    el.style.transform = `translate3d(${x + ex.dx * this.H}px, ${y + ex.dy * this.H}px, ${z + ex.z}px) translate(${-fx * 100}%, ${-fy * 100}%) rotateX(${rx}deg) rotateY(${ry}deg) rotateZ(${rz}deg) scale(${s * ex.s})`;
    if (T.skewX !== undefined || l.skewX) el.style.transform += ` skewX(${sample(T.skewX, lt, l.skewX ?? 0)}deg)`;   // slanted text/shapes
    el.style.opacity = String(clamp(o * ex.o));
    el.style.zIndex = String(l.zIndex ?? 0);
    const fb = (blur + ex.blur * this.H);
    el.style.filter = fb > 0.05 ? `blur(${fb}px)` : (l.blurPx ? `blur(${l.blurPx}px)` : '');
    if (l.grade) el.style.filter += ' ' + l.grade;
    if (rec.rgbOff) { const R = l.rgbSplit === true ? {} : l.rgbSplit, px = sample(T.rgbSplit, lt, R.px ?? 4), a = (R.angle ?? 0) * Math.PI / 180, dx = px * Math.cos(a), dy = px * Math.sin(a);
      rec.rgbOff[0].setAttribute('dx', dx); rec.rgbOff[0].setAttribute('dy', dy); rec.rgbOff[1].setAttribute('dx', -dx); rec.rgbOff[1].setAttribute('dy', -dy); }
    if (rec.extraFilter) el.style.filter += ' ' + rec.extraFilter;
    if (rec.media && T.mscale) { rec.media.style.transformOrigin = l.focus ?? '50% 50%'; rec.media.style.transform = `scale(${sample(T.mscale, lt, 1)})` + (rec.flip ?? ''); }   // colour grade on media, e.g. "brightness(1.08) contrast(1.06) saturate(1.05)"
    // backdrop: a soft colour disc/plate behind a cut-out speaker (shows in circle / card layouts); tracks.backdrop = 0..1
    if (T.backdrop || l.backdrop) { const [r, g, b] = hexRgb(l.backdrop ?? '#ffffff'); el.style.background = `rgba(${r},${g},${b},${sample(T.backdrop, lt, 0)})`; }
    // glow (bloom) on text: a tight and a wide halo in the accent — light coming off the letters, not a shadow
    if ((l.type === 'text' || l.type === 'counter') && l.glow) {
      const g = l.glow === true ? {} : l.glow, c = g.color ?? this.theme.accentGradient?.stops?.[1] ?? this.theme.accent ?? '#4F6BFF', s0 = (g.size ?? (l.size ?? 72) * 0.35);
      const [r, gg, b] = hexRgb(c), a = g.strength ?? 0.55;
      el.style.filter += ` drop-shadow(0 0 ${s0 * 0.25}px rgba(${r},${gg},${b},${a})) drop-shadow(0 0 ${s0}px rgba(${r},${gg},${b},${a * 0.6}))`;
    }
    if (ex.reveal < 1) el.style.clipPath = rec.rtl ? `inset(0 0 0 ${(1 - ex.reveal) * 100}%)` : `inset(0 ${(1 - ex.reveal) * 100}% 0 0)`; else el.style.clipPath = '';
    if (T.w || T.h) { if (T.w) el.style.width = sample(T.w, lt, W) + 'px'; if (T.h) el.style.height = sample(T.h, lt, H) + 'px'; }
    if (T.radius) el.style.borderRadius = radiusCss(sample(T.radius, lt, l.radius ?? 0));
    if (T.fill) { const f = sample(T.fill, lt, l.fill); (rec.fillEl ?? el).style.background = f && typeof f === 'object' ? gradientCss(f) : f; }
    // split: cut the layer along a straight line — tracks.split = [{t, v:[edge, angle]}], edge = where the line crosses the
    // layer's centre (0 top … 1 bottom), angle in degrees (0 = horizontal half, ±10…25 = diagonal). l.splitKeep: "top" | "bottom".
    // Morph v between keys to slide/tilt the seam (e.g. [1,0] full → [0.5,0] half → [0.55,-14] diagonal).
    if (T.split) {
      const [e, a] = sample(T.split, lt, [1, 0]), wb = T.w ? sample(T.w, lt, W) : W, hb = T.h ? sample(T.h, lt, H) : H;
      const k = Math.tan(a * Math.PI / 180), yL = (e * hb - k * wb / 2) / hb * 100, yR = (e * hb + k * wb / 2) / hb * 100;
      el.style.clipPath = l.splitKeep === 'bottom' ? `polygon(0% ${yL}%, 100% ${yR}%, 100% 100%, 0% 100%)` : `polygon(0% 0%, 100% 0%, 100% ${yR}%, 0% ${yL}%)`;
    }
    // feather: soft edges (0..1 = fraction of the box) so a full-frame container dissolves into the background
    // instead of showing a hard edge sliding past the camera. Shadow fades out with it.
    if (T.feather) {
      const f = clamp(sample(T.feather, lt, 0), 0, 0.5) * 100;
      const m = f > 0.5 ? `linear-gradient(to bottom, transparent 0%, #000 ${f}%, #000 ${100 - f}%, transparent 100%), linear-gradient(to right, transparent 0%, #000 ${f}%, #000 ${100 - f}%, transparent 100%)` : '';
      el.style.maskImage = el.style.webkitMaskImage = m; el.style.maskComposite = 'intersect'; el.style.webkitMaskComposite = 'source-in';
      if (l.shadow) el.style.boxShadow = f > 0.5 ? 'none' : (l.shadow === true ? '0 24px 70px rgba(10,10,40,0.16)' : l.shadow);
    }
    // mask {shape:"ellipse"|"rect", w, h, radius, x, y}: a window centred on the layer (+x/y offset); every field may be a
    // track, so w/h → 0 is an iris close. On a group it clips the children; on other layers it replaces reveal/split clips.
    if (l.mask) {
      const M = l.mask, mw = Math.max(0, sample(M.w, lt, W || 400)), mh = Math.max(0, sample(M.h, lt, mw)), mx = sample(M.x, lt, 0), my = sample(M.y, lt, 0);
      const [bw, bh] = rec.maskBox ?? [T.w ? sample(T.w, lt, W) : W, T.h ? sample(T.h, lt, H) : H], cx = bw / 2 + mx, cy = bh / 2 + my;
      let cp;
      if (M.shape === 'path' || M.invert) {
        // path: d in the layer's box (0,0 = top-left; group: 0,0 = group origin, or the clip box's top-left with clip:true)
        // invert: everything EXCEPT the shape is shown (a hole) — evenodd against a huge outer rect
        const rr = Math.max(0, sample(M.radius, lt, 0)), E = 1e5;
        const d = M.shape === 'path' ? M.d : M.shape === 'rect' ? roundRectPath(cx - mw / 2, cy - mh / 2, mw, mh, rr)
          : `M${cx - mw / 2} ${cy} A${mw / 2} ${mh / 2} 0 1 0 ${cx + mw / 2} ${cy} A${mw / 2} ${mh / 2} 0 1 0 ${cx - mw / 2} ${cy} Z`;
        cp = M.invert ? `path(evenodd, "M${-E} ${-E} H${E} V${E} H${-E} Z ${d}")` : `path("${d}")`;
      } else cp = M.shape === 'rect' ? `inset(${cy - mh / 2}px ${bw - cx - mw / 2}px ${bh - cy - mh / 2}px ${cx - mw / 2}px round ${Math.max(0, sample(M.radius, lt, 0))}px)`
        : `ellipse(${mw / 2}px ${mh / 2}px at ${cx}px ${cy}px)`;
      (rec.maskEl ?? el).style.clipPath = cp;
    }
    if (rec.shimmerEl) {   // light sweep on shapes/images: {at, dur, width, angle, color, blend, repeat}
      const sh = l.shimmer, dur = sh.dur ?? 1400, rep = sh.repeat, d0 = lt - (sh.at ?? 0), p = (rep ? ((d0 % rep) + rep) % rep : d0) / dur, w = (sh.width ?? 0.18) * 100;
      if (d0 >= 0 && p > 0 && p < 1) { const c = -w + p * (100 + 2 * w); rec.shimmerEl.style.background = `linear-gradient(${sh.angle ?? 105}deg, transparent ${c - w}%, ${sh.color ?? 'rgba(255,255,255,0.55)'} ${c}%, transparent ${c + w}%)`; }
      else rec.shimmerEl.style.background = 'none';
    }
    switch (l.type) {
      case 'text':
        // tracks.color: animated text colour (accent words keep the accent; textStroke keeps its outline)
        if (T.color) { rec.curColor = sample(T.color, lt, l.color ?? this.theme.ink); if (!l.textStroke && rec.mode !== 'draw' && !l.shimmer) el.style.color = rec.curColor; }
        this.drawText(rec, lt);
        if (l.shimmer) {   // accent band sweeping across the line, linear, once (measured: width ≈ 18 %, 1.4 s)
          const sh = l.shimmer, p = (lt - (sh.at ?? 0)) / (sh.dur ?? 1400), w = (sh.width ?? 0.18) * 100;
          const base = rec.curColor ?? l.color ?? this.theme.ink ?? '#111', band = sh.color ?? this.theme.accent ?? '#fff';
          if (p > 0 && p < 1) {
            const c = -w + p * (100 + 2 * w);
            Object.assign(el.style, { background: `linear-gradient(90deg, ${base} 0%, ${base} ${c - w}%, ${band} ${c}%, ${base} ${c + w}%, ${base} 100%)`, webkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' });
          } else Object.assign(el.style, { background: 'none', color: base });
        }
        break;
      case 'captions': this.drawCaptions(rec, lt); break;
      case 'line': { const p = clamp(sample(T.progress, lt, 1)); const L = rec.path.getTotalLength();
        if (T.trimStart !== undefined) {   // comet: only the part between trimStart and progress is drawn
          const s0 = Math.min(p, clamp(sample(T.trimStart, lt, 0))); rec.path.style.strokeDasharray = `${L * (p - s0)} ${L * 3}`; rec.path.style.strokeDashoffset = `${-L * s0}`; rec.path.style.visibility = p - s0 > 1e-4 ? '' : 'hidden';
        } else { rec.path.style.strokeDasharray = `${L}`; rec.path.style.strokeDashoffset = `${L * (1 - p)}`; }
        if (rec.areaClip) { const [a, b] = rec.lineEnds, q = rec.path.getPointAtLength(L * p), sw = l.width ?? 6, x0 = Math.min(a.x, b.x) - sw; rec.areaClip.setAttribute('width', String(Math.max(0, (p >= 1 ? Math.max(a.x, b.x) + sw : q.x) - x0))); }
        break; }
      case 'burst': this.drawBurst(rec, lt); break;
      case 'counter': { const v = sample(T.value, lt, l.to ?? 0); el.textContent = (l.prefix ?? '') + fmtNum(v, l.decimals ?? 0, l.separator) + (l.suffix ?? '');
        if (T.color && !l.gradient) el.style.color = sample(T.color, lt, l.color ?? this.theme.ink); break; }
      case 'list': if (l.arc) { this.drawListArc(rec, lt); break; } { const idx = sample(T.index, lt, 0); rec.list.style.top = (l.h / 2 - (l.itemH ?? 56) / 2 - idx * (l.itemH ?? 56)) + 'px'; [...rec.list.children].forEach((c, i) => { const d = Math.abs(i - idx); c.style.opacity = String(clamp(1 - d * 0.28, 0.15, 1)); c.style.color = d < 0.5 ? (l.activeColor ?? this.theme.ink) : (l.color ?? this.theme.muted ?? '#888'); c.style.transform = `scale(${1 - Math.min(d, 3) * 0.06})`; }); break; }
      case 'cursor': this.drawCursor(rec, lt); break;
      case 'orb': {   // colours swirl inside the sphere on global time (never restarts at a cut)
        const o = rec.orb, a = (globalT / 1000) * 70, b = (globalT / 1000) * -45;
        rec.swirl.style.background = `radial-gradient(circle at ${50 + 22 * Math.cos(b * Math.PI / 180)}% ${50 + 22 * Math.sin(b * Math.PI / 180)}%, ${o.c2} 0%, transparent 45%), conic-gradient(from ${a}deg, ${o.c0}, ${o.c1}, ${o.c3}, ${o.c1}, ${o.c0})`;
        break;
      }
      case 'video': return this.syncVideo(rec, lt);
      case 'model': return this.drawModel(rec, lt);
    }
    // press / click reactions declared on the target: tracks.press = [ms,...]
    if (T.press) for (const tp of T.press) {
      const d = lt - tp;
      if (d >= 0 && d < 420) {
        const k = d < 150 ? lerp(1, 0.85, ease('press', d / 150)) : lerp(0.85, 1, ease('release', (d - 150) / 185));
        el.style.transform += ` scale(${k})`;
        if (l.pressGlow) el.style.filter += ` brightness(${1 + 0.5 * Math.max(0, 1 - Math.abs(d - 150) / 200)})`;
      }
    }
  }

  drawText(rec, lt) {
    const { l } = rec, en = l.enter, u0 = lt - (l.in ?? 0) - (en?.delay ?? 0);
    if (!en || rec.mode === 'none') return;
    const n = rec.units.length;
    if (en.preset === 'typewriter') {
      const per = en.perChar ?? 55;
      if (rec.offs) {   // RTL: type characters inside whole words (prefix of the word, shaped by the browser)
        const k = Math.floor(u0 / per) + 1;
        rec.units.forEach((s, i) => { const c = clamp(k - rec.offs[i], 0, [...s.full].length); s.textContent = [...s.full].slice(0, c).join(''); s.style.display = c > 0 ? 'inline-block' : 'none'; if (s.space) s.space.style.display = k - rec.offs[i] > [...s.full].length ? '' : 'none'; });
        if (rec.caret) rec.caret.style.opacity = (Math.floor(lt / 530) % 2 && u0 > rec.charTotal * per) ? '0' : '0.6';
        return;
      }
      // unrevealed characters take no space, so the caret (and the line's growth) follow the last typed letter
      rec.units.forEach((s, i) => { const on = u0 >= i * per; s.style.display = on ? 'inline-block' : 'none'; s.style.opacity = on ? '1' : '0'; });
      if (rec.caret) rec.caret.style.opacity = (Math.floor(lt / 530) % 2 && u0 > n * per) ? '0' : '0.6';
      return;
    }
    if (en.preset === 'build') return this.drawBuild(rec, u0);
    if (en.preset === 'draw') return this.drawWrite(rec, u0);
    const stag = en.stagger ?? DEFAULT_STAGGER[rec.mode] ?? 0;
    const ex = l.exit, out = l.out;
    rec.units.forEach((s, i) => {
      const order = en.order === 'reverse' ? n - 1 - i : i;
      const off = rec.offs && en.order !== 'reverse' ? rec.offs[i] * stag : order * stag;
      let st = unitState(en, PRESET, u0 - off, false);
      if (ex && out !== undefined && ex.units) {
        const d = ex.dur ?? EXIT[ex.preset].dur, xs = ex.stagger ?? 125;
        st = mergeState(st, unitState(ex, EXIT, lt - (out - d - (n - 1) * xs) - i * xs, true));
      }
      const sz = (l.size ?? 72);
      s.style.opacity = String(st.o);
      s.style.transform = `translate(${st.dx * this.H}px, ${st.dy * this.H}px) scale(${st.s})`;
      s.style.filter = st.blur > 0 ? `blur(${st.blur * this.H}px)` : '';
      // the arriving word is lighter and darkens as it settles (only for word builds)
      if (rec.mode === 'word' && l.settleTone) s.style.filter += ` opacity(${0.55 + 0.45 * clamp((u0 - order * stag) / 300)})`;
      if (st.reveal < 1) s.style.clipPath = rec.rtl ? `inset(0 0 0 ${(1 - st.reveal) * 100}%)` : `inset(0 ${(1 - st.reveal) * 100}% 0 0)`; else s.style.clipPath = '';
      void sz;
    });
  }

  // enter "draw": glyph outlines stroke on letter by letter (stroke-dasharray on SVG text), then the fill comes in.
  // enter {preset:"draw", dur (per letter, 900), stagger (ms between letters, 60), strokeWidth, fillAt (0..1 of dur, 0.55), keepStroke}
  drawWrite(rec, u0) {
    const { l, el } = rec, en = l.enter, size = l.size ?? 72, dur = en.dur ?? 900, per = en.stagger ?? 60, fillAt = en.fillAt ?? 0.55;
    const NS = 'http://www.w3.org/2000/svg', base = rec.curColor ?? l.color ?? this.theme.ink ?? '#111';
    if (!rec.writeSvg) {
      const svg = document.createElementNS(NS, 'svg'), defs = [];
      Object.assign(svg.style, { position: 'absolute', left: '0', top: '0', width: '1px', height: '1px', overflow: 'visible', pointerEvents: 'none' });
      const sw = en.strokeWidth ?? Math.max(1, size * 0.022);
      const gOf = acc => { const g = acc ? (l.accentGradient ?? (l.onDark ? this.theme.accentGradientOnDark : null) ?? this.theme.accentGradient) : l.gradient; return g ? svgPaint({ ...g, stops: g.stops }, defs, 'wg') : acc ? rec.accentColor : null; };
      rec.chars = []; let k = 0, html = '';
      rec.units.forEach((s, wi) => {
        const x = s.probe.offsetLeft, y = s.probe.offsetTop, w = s.w;
        const pieces = []; (w.parts ?? [w]).forEach(q => rec.rtl ? pieces.push([q.text, q.accent]) : [...q.text].forEach(c => pieces.push([c, q.accent])));
        html += `<text x="${x}" y="${y}" ${rec.rtl ? 'direction="rtl" ' : ''}style="white-space:pre">` + pieces.map(([c, acc]) => { const pnt = gOf(acc); rec.chars.push({ i: k++, pnt }); return `<tspan data-c="${k - 1}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round">${c.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</tspan>`; }).join('') + '</text>';
        void wi;
      });
      svg.innerHTML = `<defs>${defs.join('')}</defs>${html}`;
      if (rec.rtl) svg.querySelectorAll('text').forEach((t, i) => t.setAttribute('x', String(rec.units[i].probe.offsetLeft)));
      el.appendChild(svg); rec.writeSvg = svg; rec.tspans = [...svg.querySelectorAll('tspan')];
    }
    const L = size * 2.6, n = rec.tspans.length;
    rec.tspans.forEach((ts, i) => {
      const a = (u0 - (en.order === 'reverse' ? n - 1 - i : i) * per) / dur, pd = ease(en.ease ?? 'gentle', clamp(a / fillAt)), pf = ease('arrive', clamp((a - fillAt) / (1 - fillAt)));
      const pnt = rec.chars[i].pnt ?? base;
      ts.setAttribute('stroke', pnt); ts.setAttribute('fill', pnt);
      ts.setAttribute('stroke-dasharray', `${L} ${L}`); ts.setAttribute('stroke-dashoffset', String(L * (1 - pd)));
      ts.setAttribute('stroke-opacity', String(a <= 0 ? 0 : en.keepStroke ? 1 : 1 - pf)); ts.setAttribute('fill-opacity', String(pf));
    });
  }

  // centred word-by-word build: each word fades in at its final place while the line re-centres (Text Animation)
  drawBuild(rec, u0) {
    const { l } = rec, en = l.enter, per = en.stagger ?? 380, n = rec.units.length;
    if (!rec.widths) { rec.widths = rec.units.map(s => s.offsetWidth + (l.size ?? 72) * 0.28); const tops = rec.units.map(s => s.offsetTop); rec.lineOf = tops.map(t => [...new Set(tops)].indexOf(t)); rec.multiLine = new Set(tops).size > 1; }
    if (rec.multiLine) {   // wrapped (maxWidth): every line re-centres on its own as its words arrive
      const full = {}, vis = {};
      rec.units.forEach((s, i) => { const a = u0 - i * per, ln = rec.lineOf[i]; s.style.opacity = String(ease('arrive', clamp(a / 303))); full[ln] = (full[ln] ?? 0) + rec.widths[i]; vis[ln] = (vis[ln] ?? 0) + rec.widths[i] * ease('arrive', clamp(a / 500)); });
      rec.units.forEach((s, i) => { const ln = rec.lineOf[i]; s.style.transform = `translateX(${(rec.rtl ? -1 : 1) * (full[ln] - vis[ln]) / 2}px)`; });
      return;
    }
    const full = rec.widths.reduce((a, b) => a + b, 0);
    let visible = 0;
    rec.units.forEach((s, i) => {
      const a = u0 - i * per;
      s.style.opacity = String(ease('arrive', clamp(a / 303)));
      visible += rec.widths[i] * ease('arrive', clamp(a / 500));
    });
    rec.el.style.transform += ` translateX(${(rec.rtl ? -1 : 1) * (full - visible) / 2}px)`;
    void n;
  }

  // captions for talking-head reels — multi-line, typographic:
  //   small words on a line, the KEY word (w.key) alone on its own line, ×keyScale bigger, in the accent gradient with a
  //   soft bloom. Every word of a group is laid out in its final place up front (nothing re-centres = no jitter), then each
  //   word slides up into place on its own start; when the next group begins the old one slides up and dissolves.
  //   Groups break on punctuation, pauses > 350 ms, maxWords, and right after a key word.
  drawCaptions(rec, lt) {
    const { l, el } = rec, words = l.words || [], maxW = l.maxWords ?? 4, t = lt, th = this.theme;
    const size = l.size ?? 64, keyScale = l.keyScale ?? 2.1;
    if (!rec.groups) {
      rec.groups = []; let g = [];
      words.forEach((w, i) => {
        g.push(w); const gap = words[i + 1] ? words[i + 1].start - w.end : 1e9;
        if (g.length >= maxW || gap > 350 || w.key || /[.!?،؟]$/.test(w.w)) { rec.groups.push(g); g = []; }
      });
      if (g.length) rec.groups.push(g);
      Object.assign(el.style, { width: (l.maxWidth ?? this.W * 0.88) + 'px', whiteSpace: 'normal', textShadow: 'none' });
      rec.live = null; rec.leaving = null;
    }
    const G = rec.groups;
    const gi = G.findIndex((g, i) => t >= g[0].start - 80 && t < (G[i + 1]?.[0].start ?? g[g.length - 1].end + 700) - 80);
    const build = g => {
      const box = document.createElement('div'); Object.assign(box.style, { position: 'absolute', left: '0', right: '0', top: '50%', transform: 'translateY(-50%)', textAlign: 'center', lineHeight: '1.04' });
      const lines = []; let cur = null;
      g.forEach(w => {
        if (w.hide) return;
        if (w.key) { cur = null; const ln = document.createElement('div'); ln.dataset.key = '1'; lines.push(ln); ln.w = [w]; cur = null; return; }
        if (!cur) { cur = document.createElement('div'); cur.w = []; lines.push(cur); }
        cur.w.push(w);
      });
      const spans = [];
      lines.forEach(ln => {
        const key = !!ln.dataset.key;
        Object.assign(ln.style, { whiteSpace: 'nowrap', fontSize: (key ? size * keyScale : size) + 'px', fontWeight: key ? (l.keyWeight ?? 800) : (l.weight ?? 650), letterSpacing: key ? '-0.035em' : '-0.01em', margin: key ? '0.02em 0 0.06em' : '0' });
        ln.w.forEach((w, i) => {
          const s = document.createElement('span'); s.textContent = w.w;
          Object.assign(s.style, { display: 'inline-block', margin: '0 0.12em', opacity: '0' });
          if (key) {
            const gr = l.keyGradient ?? (l.onDark ? th.accentGradientOnDark : th.accentGradient) ?? { angle: 90, stops: [th.accent ?? '#4F6BFF', '#9C7EFC'] };
            Object.assign(s.style, { background: `linear-gradient(${gr.angle ?? 90}deg, ${gr.stops.join(', ')})`, webkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent', padding: '0 0.04em 0.08em' });
            const [r, gg, b] = hexRgb(gr.stops[gr.stops.length - 1]); s.glow = `drop-shadow(0 0 ${size * 0.12}px rgba(${r},${gg},${b},.55)) drop-shadow(0 0 ${size * 0.5}px rgba(${r},${gg},${b},.35))`;
          }
          s.key = key; s.w = w; spans.push(s); ln.appendChild(s);
        });
        box.appendChild(ln);
      });
      el.appendChild(box); return { box, spans, gi: G.indexOf(g) };
    };
    // deterministic at any t (seek, render, preview): the live group is gi; the previous group is "leaving" only during the
    // 320 ms after gi starts. DOM for each group is built once and cached.
    rec.boxes ??= new Map();
    const get = i => { if (!rec.boxes.has(i)) rec.boxes.set(i, build(G[i])); return rec.boxes.get(i); };
    const startOf = i => G[i][0].start - 80, leaveDur = 320;
    const prev = gi > 0 && t - startOf(gi) < leaveDur ? gi - 1 : (gi < 0 ? G.findIndex((g, i) => t >= g[g.length - 1].end + 700 - 80 && t - (g[g.length - 1].end + 700 - 80) < leaveDur && !(G[i + 1] && t >= startOf(i + 1))) : -1);
    for (const [i, b] of rec.boxes) b.box.style.display = i === gi || i === prev ? '' : 'none';
    const base = sample(l.tracks?.color, t, l.color ?? '#fff');
    const dark = /^#f|^#e|^#d/i.test(base);   // light text on video → a soft shadow keeps it readable
    if (gi >= 0) { const live = get(gi); Object.assign(live.box.style, { opacity: '1', transform: 'translateY(-50%)', filter: '' });
      live.spans.forEach(s => {
        const a = t - s.w.start + 40, k = ease('arrive', clamp(a / (s.key ? 520 : 380)));
        s.style.opacity = String(a < 0 ? 0 : k);
        s.style.transform = `translateY(${(1 - k) * (s.key ? 0.32 : 0.5)}em) scale(${s.key ? 1 + (1 - k) * 0.06 : 1})`;
        if (!s.key) { s.style.color = base; s.style.textShadow = dark ? '0 2px 16px rgba(0,0,0,.35)' : 'none'; }
        s.style.filter = `blur(${(1 - k) * 7}px)` + (s.key && k > 0.05 ? ' ' + s.glow : '');
      }); }
    if (prev >= 0) {
      const b = get(prev), from = gi > 0 && prev === gi - 1 ? startOf(gi) : G[prev][G[prev].length - 1].end + 700 - 80;
      b.spans.forEach(s => { s.style.opacity = '1'; s.style.transform = 'none'; if (!s.key) s.style.color = base; s.style.filter = s.key ? s.glow : ''; });
      const k = ease('depart', clamp((t - from) / leaveDur));
      Object.assign(b.box.style, { opacity: String(1 - k), transform: `translateY(calc(-50% - ${k * 0.6}em))`, filter: `blur(${k * 6}px)` });
    }
  }

  // list with arc (px radius; + bends the column's ends to the right, − to the left): items ride a circular wheel and
  // turn with it, instead of a straight column
  drawListArc(rec, lt) {
    const { l } = rec, idx = sample(l.tracks?.index, lt, 0), ih = l.itemH ?? 56, R = Math.abs(l.arc), sg = Math.sign(l.arc);
    rec.list.style.top = '0'; rec.list.style.height = l.h + 'px';
    [...rec.list.children].forEach((c, i) => {
      const d = i - idx, th = clamp(d * ih / R, -Math.PI / 2, Math.PI / 2);
      Object.assign(c.style, { position: 'absolute', left: '0', right: '0', top: (l.h - ih) / 2 + 'px', opacity: String(clamp(1 - Math.abs(d) * 0.28, 0.15, 1) * (Math.abs(d * ih / R) > Math.PI / 2 ? 0 : 1)),
        color: Math.abs(d) < 0.5 ? (l.activeColor ?? this.theme.ink) : (l.color ?? this.theme.muted ?? '#888'),
        transform: `translate(${sg * R * (1 - Math.cos(th))}px, ${R * Math.sin(th)}px) rotate(${sg * -th * 180 / Math.PI}deg) scale(${1 - Math.min(Math.abs(d), 3) * 0.06})` });
    });
  }

  drawBurst(rec, lt) {
    const { l } = rec, c = rec.cv.getContext('2d'), d = lt - (l.at ?? 0);
    c.clearRect(0, 0, l.w, l.h);
    if (d < 0 || d > (l.dur ?? 900)) return;
    const cell = l.cell ?? 9, gap = 3, speed = l.speed ?? 2.2, band = l.band ?? 70;   // px, px/ms, px
    const ox = l.originX ?? l.w / 2, oy = l.originY ?? l.h / 2, front = d * speed;
    const life = 1 - ease('depart', d / (l.dur ?? 900));
    const [r, g, b] = hexRgb(l.color ?? this.theme.accent ?? '#4F6BFF');
    for (let y = 0; y < l.h; y += cell + gap) for (let x = 0; x < l.w; x += cell + gap) {
      const dist = Math.hypot(x + cell / 2 - ox, y + cell / 2 - oy);
      // deterministic per-cell jitter so the wave looks like pixels, not a ring
      const j = (Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
      const k = Math.exp(-(((dist - front) / band) ** 2)) * life * (0.35 + 0.65 * Math.abs(j)) * (l.strength ?? 0.7);
      if (k < 0.02) continue;
      const hot = Math.max(0, k - 0.5) * 2;      // the wave front burns toward white
      c.fillStyle = `rgba(${Math.round(lerp(r, 255, hot))},${Math.round(lerp(g, 255, hot))},${Math.round(lerp(b, 255, hot))},${Math.min(1, k * 1.3)})`;
      c.fillRect(x, y, cell, cell);
    }
    // bloom: the lit pixels glow into their surroundings
    rec.cv.style.filter = `drop-shadow(0 0 3px rgba(${r},${g},${b},0.95)) drop-shadow(0 0 10px rgba(${r},${g},${b},0.7)) drop-shadow(0 0 24px rgba(${r},${g},${b},0.45))`;
  }

  drawCursor(rec, lt) {
    const { l, el } = rec, T = l.tracks || {};
    // a flat physical object: leans a few degrees into its travel, presses down (scale) on click — no 3D flips
    const dt = 16;
    const vx = (sample(T.x, lt + dt, l.x) - sample(T.x, lt - dt, l.x)) / (2 * dt);
    const rz = clamp(vx * 6, -8, 8);
    let k = 1;
    for (const c of l.clicks || []) {
      const d = lt - c;
      if (d >= -50 && d < 400) k *= d < 100 ? lerp(1, 0.86, ease('press', (d + 50) / 150)) : lerp(0.86, 1, ease('arrive', (d - 100) / 300));
    }
    el.style.transform += ` rotate(${rz}deg) scale(${k})`;
    el.style.filter = 'drop-shadow(0 4px 8px rgba(10,10,40,0.25))';
  }

  syncVideo(rec, lt) {
    const v = rec.media, l = rec.l;
    const target = ((lt - (l.in ?? 0)) * (l.rate ?? 1) + (l.trim ?? 0)) / 1000;
    if (this.mode === 'render') {
      if (!v.paused) v.pause();
      if (Math.abs(v.currentTime - target) < 0.001 && v.readyState >= 2) return;
      return new Promise(res => { const done = () => res(); v.addEventListener('seeked', done, { once: true }); v.currentTime = Math.max(0, target); setTimeout(done, 3000); });
    }
    // preview: never jump for small drift (a seek reads as a stutter); nudge the playback rate to converge instead.
    // Two videos of the same person (room + cutout) stay within a frame of each other this way.
    const drift = v.currentTime - target, base = l.rate ?? 1;
    if (Math.abs(drift) > 0.35 || !this.playing) { if (Math.abs(drift) > 0.04) v.currentTime = Math.max(0, target); v.playbackRate = base; }
    else v.playbackRate = base * clamp(1 - drift * 1.5, 0.92, 1.08);
    if (v.paused && this.playing) v.play().catch(() => {});
    if (!this.playing && !v.paused) v.pause();
  }

  async drawModel(rec, lt) {
    if (!rec.mDone) return;   // still loading: draw the frame without this layer instead of waiting
    try { await rec.modelReady; } catch (e) { if (!rec.warned) { rec.warned = true; console.warn('flowcraft: model failed to load', rec.l.src, e); } return; }   // a missing GLB never breaks the frame
    const m = rec.three; if (!m) return;
    const T = rec.l.tracks || {};
    if (m.screenTex.length > 1) {
      const n = m.screenTex.length, fr = T.screenFrame ? sample(T.screenFrame, lt, 0) : rec.l.screenFps ? (lt - (rec.l.in ?? 0)) / 1000 * rec.l.screenFps : 0;
      const tex = m.screenTex[clamp(Math.floor(fr), 0, n - 1)];
      if (m.screenMat.map !== tex) { m.screenMat.map = tex; m.screenMat.needsUpdate = true; }
    }
    m.holder.rotation.set(sample(T.mrx, lt, rec.l.mrx ?? 0) * Math.PI / 180, sample(T.mry, lt, rec.l.mry ?? 0) * Math.PI / 180, sample(T.mrz, lt, 0) * Math.PI / 180);
    if (T.lightAngle || rec.l.lightAngle !== undefined) { const la = sample(T.lightAngle, lt, rec.l.lightAngle ?? 40) * Math.PI / 180; m.key.position.set(Math.sin(la) * 4, 2.6, Math.cos(la) * 4); }   // light orbit: key light circles the object, shading follows
    // adaptive resolution: while playing, if frames run slow (software GL / weak device) render the chair at a lower pixel size
    // (the canvas is stretched by CSS); paused / scrubbed frames always render at full size
    const q = this.playing ? (this.q3 ?? 1) : 1, tw = Math.max(256, Math.round(rec.l.w * q)), th = Math.max(256, Math.round(rec.l.h * q));
    if (m.cv.width !== tw || m.cv.height !== th) { m.cv.width = tw; m.cv.height = th; }
    const ck = [m.holder.rotation.x, m.holder.rotation.y, m.holder.rotation.z, m.key.position.x, m.key.position.z, m.screenMat?.map?.id, m.cv.width].map(v => typeof v === 'number' ? Math.round(v * 1e4) : v).join('|');
    if (m.lastKey === ck) return;   // nothing that affects the picture changed: keep the pixels already on this layer's canvas
    m.lastKey = ck;
    const R = m.renderer, sz = R.getSize(new m.THREE.Vector2());
    if (sz.x !== m.cv.width || sz.y !== m.cv.height) R.setSize(m.cv.width, m.cv.height, false);
    R.render(m.scene, m.cam);
    m.ctx2d.clearRect(0, 0, m.cv.width, m.cv.height); m.ctx2d.drawImage(R.domElement, 0, 0);
  }

  // ---------- preview playback ----------
  play() {
    this.playing = true;
    const t0 = performance.now() - (this.t ?? 0);
    const tick = async () => {
      if (!this.playing) return;
      const now = performance.now(); if (this._lf) { const dt = now - this._lf; this._ema = this._ema ? this._ema * 0.8 + dt * 0.2 : dt;
        if (this._ema > 80 && (this.q3 ?? 1) > 0.5 && now - (this._qa ?? 0) > 1200) { this.q3 = Math.max(0.5, (this.q3 ?? 1) * 0.75); this._qa = now; }
        else if (this._ema < 30 && (this.q3 ?? 1) < 1 && now - (this._qa ?? 0) > 4000) { this.q3 = Math.min(1, (this.q3 ?? 1) / 0.75); this._qa = now; } }
      this._lf = now;
      this.t = Math.min(performance.now() - t0, this.duration);
      const rp = this.renderAt(this.t);
      this.onTime?.(this.t);
      if(this.t >= this.duration){this.pause();return;}
      this.raf = requestAnimationFrame(tick);
      await rp;
    };
    tick();
  }
  pause() { this.playing = false; this._lf = 0; cancelAnimationFrame(this.raf); }
  async ready() {
    // fonts load lazily (only once text uses them), so document.fonts.ready alone can resolve before any face is fetched:
    // ask for every family / weight / style the text layers actually use, then wait (10 s cap)
    if (document.fonts?.load) {
      const want = new Set();
      for (const r of this.recs) if (['text', 'counter', 'captions', 'list'].includes(r.l.type) || r.l.label) {
        const cs = getComputedStyle(r.el); want.add(`${cs.fontStyle} ${cs.fontWeight} ${cs.fontStretch} 40px ${cs.fontFamily}`);
        r.el.querySelectorAll('*').forEach(n => { const c = getComputedStyle(n); want.add(`${c.fontStyle} ${c.fontWeight} ${c.fontStretch} 40px ${c.fontFamily}`); });
      }
      const loads = [...want].map(f => document.fonts.load(f.replace(/ normal 40px| 100% 40px/, ' 40px')).catch(() => {}));
      await Promise.race([Promise.all(loads), new Promise(r => setTimeout(r, 10000))]);
    }
    await Promise.race([document.fonts?.ready, new Promise(r => setTimeout(r, 8000))]);   // a stuck font face must never hold the page in "loading"
    const media = this.recs.filter(r => r.media).map(r => new Promise(res => {
      const m = r.media;
      if (m.tagName === 'IMG') { if (m.complete) res(); else { m.onload = res; m.onerror = res; } }
      else { if (m.readyState >= 2) res(); else { m.addEventListener('loadeddata', res, { once: true }); m.addEventListener('error', res, { once: true }); } }
    }));
    const later = this.recs.filter(r => r.modelReady && r.si !== 0), models = this.recs.filter(r => r.modelReady && r.si === 0), total = media.length + models.length; this.loadTotal = total; this.loadDone = 0;
    const tick = p => p.then(() => { this.loadDone++; }, () => { this.loadDone++; });
    // media/models get a bounded wait: if something is slow the player opens anyway (a model that is not ready yet is skipped for that frame, never blocks it)
    await Promise.race([Promise.all([...media.map(tick), ...models.map(r => tick(r.modelReady))]), new Promise(r => setTimeout(r, 40000))]);
    // v8: pay image decode/raster cost before playback, not at shot cuts:
    // decode every layer image, then warm-render the middle of each shot once.
    for (const r of this.recs) { if (r.media?.tagName === 'IMG' && r.media.decode) await r.media.decode().catch(() => {}); }
    if (!this.playing) {
      for (const s of this.shots) { for (const f of [0.25, 0.5, 0.75]) { await this.renderAt(s.start + Math.min(s.duration * f, s.duration - 50)); await new Promise(res => setTimeout(res, 20)); } }
      await this.renderAt(this.t ?? 0);
    }
    (async () => { for (const r of later) { r.openGate?.(); await r.modelReady.catch(() => {}); if (!this.playing) this.renderAt(this.t ?? 0); await new Promise(res => setTimeout(res, 60)); } })();
  }
}

function mergeState(a, b) { return { o: a.o * b.o, dx: a.dx + b.dx, dy: a.dy + b.dy, z: (a.z || 0) + (b.z || 0), s: a.s * b.s, blur: a.blur + b.blur, reveal: Math.min(a.reveal, b.reveal) }; }
const PIVOTS = { center: [0.5, 0.5], top: [0.5, 0], bottom: [0.5, 1], left: [0, 0.5], right: [1, 0.5] };
function glowFilter(g, th, fallback) {   // two drop-shadows (tight + wide) in the glow colour: bloom that follows the outline
  g = g === true ? {} : g; const [r, gg, b] = hexRgb(g.color ?? fallback ?? th.accent ?? '#4F6BFF'), s = g.size ?? 24, a = g.strength ?? 0.8;
  return `drop-shadow(0 0 ${s * 0.25}px rgba(${r},${gg},${b},${a})) drop-shadow(0 0 ${s}px rgba(${r},${gg},${b},${a * 0.55}))`;
}
// radial: shape "circle" (default) | "ellipse", size e.g. "farthest-corner" | "60% 40%" (ellipse radii)
function gradientCss(f) { return f.type === 'radial' ? `radial-gradient(${f.shape ?? 'circle'}${f.size ? ' ' + f.size : ''} at ${f.at ?? '50% 50%'}, ${f.stops.join(', ')})` : `linear-gradient(${f.angle ?? 90}deg, ${f.stops.join(', ')})`; }
// words: [{text, accent, parts?}] — an accent touching its neighbours without a space (work**ly**.app) stays ONE word whose
// `parts` carry the accent per piece (no spaces are inserted around it)
function parseMarkup(text) {
  const out = []; let open = true;   // open = the previous piece ended with whitespace (or nothing yet)
  text.split(/(\*\*[^*]+\*\*)/).forEach(part => {
    if (!part) return;
    const acc = part.startsWith('**'), body = part.replace(/\*\*/g, '');
    body.split(/\s+/).filter(Boolean).forEach((w, i) => {
      const prev = out[out.length - 1];
      if (prev && i === 0 && !open && !/^\s/.test(body)) {
        prev.parts ??= [{ text: prev.text, accent: prev.accent }];
        prev.parts.push({ text: w, accent: acc }); prev.text += w; prev.accent = prev.parts.every(q => q.accent);
      } else out.push({ text: w, accent: acc });
    });
    if (body.length) open = /\s$/.test(body);
  });
  return out;
}
export { EASE };
