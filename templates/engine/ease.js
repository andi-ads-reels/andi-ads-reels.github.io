// flowcraft — easing vocabulary.
// Every curve here was measured from professional reference films (see references/motion-language.md).
// Scenes may ONLY reference these tokens. Named CSS easings ("ease", "ease-out" …) are not allowed:
// CSS ease-out is (0,0,.58,1); ours is a true cubic (0.33,1,0.68,1) — visibly different.

const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);

// Cubic-bezier solver (x→t by Newton + bisection fallback, then y(t)).
export function bezier(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = t => ((ax * t + bx) * t + cx) * t;
  const Y = t => ((ay * t + by) * t + cy) * t;
  const dX = t => (3 * ax * t + 2 * bx) * t + cx;
  return x => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const e = X(t) - x, d = dX(t);
      if (Math.abs(e) < 1e-7) return Y(t);
      if (Math.abs(d) < 1e-6) break;
      t -= e / d;
    }
    let lo = 0, hi = 1; t = x;
    for (let i = 0; i < 40; i++) { const v = X(t); if (Math.abs(v - x) < 1e-7) break; if (v < x) lo = t; else hi = t; t = (lo + hi) / 2; }
    return Y(t);
  };
}

// Damped spring, unit step response (mass 1). Returns 0→1 with natural overshoot.
export function spring({ stiffness = 200, damping = 12.72, mass = 1, duration = 1 } = {}) {
  const w0 = Math.sqrt(stiffness / mass), z = damping / (2 * Math.sqrt(stiffness * mass));
  // map normalised time u∈[0,1] onto the physical settle time (99.9 % settled)
  const settle = z < 1 ? 6.9 / (z * w0) : 6.9 / w0;
  return u => {
    if (u <= 0) return 0;
    if (u >= 1) return 1;
    const t = u * settle * duration;
    if (z < 1) { const wd = w0 * Math.sqrt(1 - z * z); return 1 - Math.exp(-z * w0 * t) * (Math.cos(wd * t) + (z * w0 / wd) * Math.sin(wd * t)); }
    return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  };
}

// Measured spring for small objects (dots, badges): bounce 13.3 %, 3.5 bounces, reaches target at 20 % of duration.
// Stored as a 121-point table sampled from the reference curve (shape-based spring, not a plain oscillator).
const POP = [0, 0.00518, 0.02052, 0.04537, 0.07863, 0.11893, 0.16474, 0.21455, 0.267, 0.32093, 0.37541, 0.4297, 0.48329, 0.53576, 0.58687, 0.63643, 0.68432, 0.7305, 0.77493, 0.81762, 0.85859, 0.89786, 0.93549, 0.97152, 1.00594, 1.03664, 1.06262, 1.08406, 1.10121, 1.11434, 1.12379, 1.12987, 1.13293, 1.13333, 1.13142, 1.12754, 1.12201, 1.11516, 1.10727, 1.09862, 1.08946, 1.08001, 1.07047, 1.06101, 1.05178, 1.04291, 1.0345, 1.02664, 1.01937, 1.01275, 1.00681, 1.00154, 0.99696, 0.99304, 0.98976, 0.9871, 0.98502, 0.98347, 0.98241, 0.9818, 0.98157, 0.98169, 0.98211, 0.98278, 0.98365, 0.98469, 0.98585, 0.98709, 0.98839, 0.98972, 0.99105, 0.99235, 0.99361, 0.99482, 0.99595, 0.997, 0.99797, 0.99885, 0.99963, 1.00031, 1.0009, 1.0014, 1.00182, 1.00215, 1.0024, 1.00258, 1.0027, 1.00276, 1.00277, 1.00274, 1.00266, 1.00256, 1.00243, 1.00228, 1.00211, 1.00194, 1.00176, 1.00158, 1.0014, 1.00122, 1.00106, 1.0009, 1.00075, 1.00061, 1.00049, 1.00038, 1.00028, 1.00019, 1.00012, 1.00006, 1.00001, 0.99998, 0.99995, 0.99993, 0.99992, 0.99992, 0.99993, 0.99994, 0.99996, 0.99998, 1];
// Jitter "smooth:standard@50", sampled every 5 % through Jitter's own easing function (not a single bezier).
const JT_SMOOTH = [0, 0.0038, 0.0173, 0.0465, 0.104, 0.2246, 0.4467, 0.6228, 0.7286, 0.7995, 0.8508, 0.8894, 0.9192, 0.9422, 0.9601, 0.9738, 0.9841, 0.9915, 0.9964, 0.9991, 1];
function lut(pts) {
  const n = pts.length - 1;
  return x => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const f = x * n, i = Math.floor(f), u = f - i;
    // Catmull-Rom between samples keeps the curve smooth
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[Math.min(n, i + 1)], p3 = pts[Math.min(n, i + 2)];
    return p1 + 0.5 * u * (p2 - p0 + u * (2 * p0 - 5 * p1 + 4 * p2 - p3 + u * (3 * (p1 - p2) + p3 - p0)));
  };
}

const cubicOut = x => 1 - (1 - x) ** 3;
const cubicIn = x => x ** 3;
const cubicInOut = x => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const A = 2 ** -10, B = 2 ** 10 - 1;
const expoOut = x => (x >= 1 ? 1 : 1 - (2 ** (-10 * x) - A) / (1 - A));
const expoIn = x => (x <= 0 ? 0 : (2 ** (10 * x) - 1) / B);

// role → curve. Durations are guidance; validate.mjs enforces the ranges.
export const EASE = {
  // arrivals (fast start, long settle)
  'arrive': cubicOut,                              // text, labels, UI pieces            300–830 ms
  'arrive-hard': expoOut,                          // shot open camera, cards from depth  1000–2000 ms
  'snap': bezier(0, 0, 0, 1),                      // snap into place, card snap-open      260–670 ms
  'swing-in': bezier(0.06, 0.69, 0.30, 1),         // tilted card swings in               ~2100 ms
  'cursor-arrive': bezier(0.04, 0.26, 0.53, 1),    // cursor travels into its target       ~1500 ms
  'shot-open': bezier(0, 0.70, 0.30, 1),           // match-cut push-in open              ~1100 ms
  'soft-settle': bezier(0.22, 0.9, 0.32, 1.10),    // ONE gentle overshoot (~3 %), no oscillation — the soft physical landing the reviewer wants (icons/cards leaving or landing) 400–900 ms
  // departures (slow start, fastest at the end)
  'depart': cubicIn,                               // text exit                           200–1130 ms
  'depart-hard': expoIn,                           // into a speed cut                    700–2400 ms
  'accelerate-away': bezier(0.54, 0, 0.67, 0),     // object leaves toward next focus     ~1350 ms
  'vortex': bezier(0.70, 0, 0.99, 0.28),           // collapse / sucked into a point      ~965 ms
  // travel (inside the frame)
  'camera': bezier(0.80, 0, 0.20, 1),              // chained camera moves                600–2500 ms
  'travel': bezier(0.66, 0, 0.34, 1),              // container grow, list scroll         ~1170–2330 ms
  'travel-sharp': bezier(0.84, 0, 0.16, 1),        // spatial swap, sentence re-layout    800–1700 ms
  'sway': bezier(0.90, 0.03, 0.20, 0.97),          // settling card sway                  ~1400 ms
  'gentle': bezier(0.33, 0, 0.67, 1),              // opacity on objects, colour shift     300–900 ms
  'wipe': cubicInOut,                              // mask wipe, highlight pill            400–660 ms
  // character
  'word-pop': bezier(0.33, -0.08, 0.67, 1.08),     // word appears (with blur 4)          ~133 ms
  'pop': lut(POP),                                 // dots/badges, 13.3 % overshoot, 3.5 bounces ~1060 ms
  'release': bezier(0.65, 0, 0.22, 1.38),          // button release after press          ~185 ms
  'press': cubicInOut,                             // button press down                   ~150–190 ms
  'pass': bezier(0, 0.79, 1, 0.2),                 // object crosses frame, slow mid      ~2000 ms
  'sweep': bezier(0.68, 0.08, 0.85, 0.10),         // giant word sweeps as a graphic      ~1600 ms
  'counter': bezier(0, 0.29, 0.35, 1),             // number counters                     ~4300 ms
  'flash': bezier(1, 0, 0.8, 1),                   // white flash transition              600 ms
  // feeling curves measured from Jitter source files (references/feelings.md)
  'jt-smooth': lut(JT_SMOOTH),                     // Jitter "smooth" — slow wind-up, long expo tail       800–1300 ms
  'jt-slowdown': bezier(0.075, 0.681, 0.325, 0.947), // cascade arrivals, grid tiles                      1200–1500 ms
  'jt-accelerate': bezier(0.55, -0.087, 1, 0.488), // a whole grid leaves together                         ~1500 ms
  'breath': bezier(0.80, 0, 0.42, 1),              // petals: inhale (scale / colour / morph together)     1300–1800 ms
  'exhale': bezier(0.50, 0, 0.23, 1),              // petals: release that follows the breath              1450–1850 ms
  'ring-form': bezier(0.78, 0, 0.12, 1),           // scattered cards gather onto the orbit ring           ~1640 ms
  'spin-in': bezier(0.66, 0, 1, 0.51),             // ring starts turning (ends at full speed)             ~1785 ms
  'spin-hold': bezier(0.10, 0.55, 0.89, 0.53),     // ring keeps speed, slows while a hero faces camera     ~1785 ms
  'spin-out': bezier(0, 0.60, 0.86, 0.30),         // ring keeps turning as everything exits                ~1785 ms
  'card-out': bezier(0.88, 0, 1, 0.49),            // slideshow card leaves into the cut                    ~800 ms
  'card-in': bezier(0, 0.65, 0.18, 1),             // slideshow card enters already fast                    900–1100 ms
  'tile-burst': bezier(0, 0.65, 0.12, 1),          // repeated line explodes into tiles that fill the frame ~800 ms
  'mirror-zoom': bezier(0.54, 0, 0.35, 1),         // mirrored halves zoom through the montage              1600–2300 ms
  // ambient only (never for something that starts or stops in view)
  'ambient': x => x,
  'hold': x => (x >= 1 ? 1 : 0),
};

export const EASE_NAMES = Object.keys(EASE);
export const ease = (name, x) => {
  const f = EASE[name];
  if (!f) throw new Error(`flowcraft: unknown ease "${name}". Allowed: ${EASE_NAMES.join(', ')}`);
  return f(clamp01(x));
};

// Physical settle after an impact: 1 → 1+a → 1-0.2a·… (half period ≈ 250 ms, each extreme ≈ 0.2× the previous).
export function settle(tMs, amplitude = 0.117, halfPeriodMs = 250, decay = 0.2) {
  if (tMs <= 0) return 1;
  const w = Math.PI / halfPeriodMs, k = -Math.log(decay) / halfPeriodMs;
  return 1 + amplitude * Math.exp(-k * tMs) * Math.sin(w * tMs);
}
