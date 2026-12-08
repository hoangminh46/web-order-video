import type React from 'react';
import { TEXT_ANIMS, TEXT_LOOPS, resolveLoop, resolveTextAnim } from './registry.ts';
import type { Grade, Item, Points, TplMeta } from './types.ts';

export const interp = (pts: Points | undefined, t: number, fallback: number): number => {
  if (!pts || !pts.length) return fallback;
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [t0, v0] = pts[i - 1];
    const [t1, v1] = pts[i];
    if (t <= t1) return v0 + (v1 - v0) * ((t - t0) / Math.max(1e-6, t1 - t0));
  }
  return pts[pts.length - 1][1];
};

const clamp01 = (p: number) => Math.max(0, Math.min(1, p));
export const easeOutCubic = (p: number) => 1 - (1 - clamp01(p)) ** 3;
const easeOutBack = (p: number, s = 1.70158) => {
  const q = clamp01(p) - 1;
  return 1 + (s + 1) * q ** 3 + s * q ** 2;
};
const easeOutBounce = (x: number) => {
  const n = 7.5625;
  const d = 2.75;
  if (x < 1 / d) return n * x * x;
  if (x < 2 / d) return n * (x -= 1.5 / d) * x + 0.75;
  if (x < 2.5 / d) return n * (x -= 2.25 / d) * x + 0.9375;
  return n * (x -= 2.625 / d) * x + 0.984375;
};
const hash = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const SCRAMBLE_GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#%&*';

/** Style for one character: index and character count. */
export type CharStyle = (i: number, n: number) => React.CSSProperties;
/** Optional per-character glyph substitution (e.g. scramble decode). */
export type CharText = (c: string, i: number, n: number) => string;

export type AnimState = {
  sc: number;
  dx: number;
  dy: number;
  alpha: number;
  filter?: string;
  /** CSS mask-image on the whole item (wipes). */
  mask?: string;
  /** Extra letter-spacing in em units (added to item.tracking). */
  tracking?: number;
  /** Per-character styles; makes the text render one span per character. */
  chars?: CharStyle;
  /** Per-character text override (scramble). */
  charText?: CharText;
  /** Smooth left-to-right highlight sweep (upgraded karaoke). */
  karaoke?: { progress: number; color: string };
  /** Animated marker underline under the text (0..1). */
  underline?: { progress: number; color: string };
  /** Diagonal specular sheen sweep across glyphs (0..1). */
  sheen?: number;
  /** Mechanical odometer digit-roll progress (0..1). */
  digitRoll?: number;
};

const LETTER_ANIMS = new Set(['letter-drop', 'typewriter', 'split-rise', 'drift-in']);

const animLength =(name: string, id: string, tpl: TplMeta, table: typeof TEXT_ANIMS) => tpl.anim[name] ?? table[id]?.dur ?? 0.5;

const enter = (id: string | null, p: number, lt: number, s: AnimState, item: Item): void => {
  const e = easeOutCubic(p);
  switch (id) {
    case 'pop-zoom':
      s.sc *= 1.32 - 0.32 * e;
      s.alpha *= clamp01(p / 0.4);
      break;
    case 'wipe-right':
      // Revealed left to right behind a soft edge.
      s.mask = `linear-gradient(90deg, #000 ${e * 120 - 20}%, transparent ${e * 120}%)`;
      break;
    case 'fade':
      s.alpha *= e;
      break;
    case 'rise':
      s.dy += 45 * (1 - e);
      s.mask = `linear-gradient(0deg, #000 ${e * 130 - 30}%, transparent ${e * 130}%)`;
      break;
    case 'glitch': {
      const f = Math.floor(lt * 30);
      const k = 1 - p;
      s.dx += (f % 2 ? 10 : -10) * k;
      // Flicker and colour fringes fade with k, so the text settles instead of snapping clean when the filter drops.
      s.alpha *= f % 3 ? 1 : 1 - 0.4 * k;
      s.filter = `drop-shadow(${-6 * k}px 0 rgba(255,0,70,${(0.85 * k).toFixed(3)})) drop-shadow(${6 * k}px 0 rgba(0,235,255,${(0.85 * k).toFixed(3)}))`;
      break;
    }
    case 'blur-slide':
      s.dx += -50 * (1 - e);
      s.alpha *= e;
      s.filter = `blur(${16 * (1 - e)}px)`;
      break;
    case 'pop':
      s.sc *= Math.max(0.2, 0.3 + 0.7 * easeOutBack(p, 2.2));
      s.alpha *= clamp01(p / 0.3);
      break;
    case 'letter-drop':
      // Each letter falls in and bounces, left to right.
      s.chars = (i, n) => {
        const q = clamp01((p - (i / Math.max(1, n)) * 0.5) / 0.5);
        return { transform: `translateY(${-70 * (1 - easeOutBounce(q))}px)`, opacity: clamp01(q * 4) };
      };
      break;
    case 'typewriter':
      s.chars = (i, n) => ({ opacity: i < Math.floor(p * n + 1e-6) ? 1 : 0 });
      break;
    case 'split-rise':
      // Each glyph rises from below its baseline clip with a subtle overshoot.
      s.chars = (i, n) => {
        const delay = (i / Math.max(1, n)) * 0.45;
        const q = clamp01((p - delay) / 0.55);
        const y = 115 * (1 - easeOutBack(q, 1.35));
        return {
          transform: `translateY(${y.toFixed(1)}%)`,
          clipPath: `inset(-25% 0 ${Math.max(0, y).toFixed(1)}% 0)`,
          opacity: clamp01(q * 6),
        };
      };
      break;
    case 'drift-in': {
      // Glyphs drift in from seeded directions with blur, then lock with a subtle settle pulse.
      const settle = p > 0.78 ? Math.sin(((p - 0.78) / 0.22) * Math.PI) * 0.05 : 0;
      s.sc *= 1 + settle;
      s.chars = (i, n) => {
        const delay = (i / Math.max(1, n)) * 0.38;
        const q = easeOutCubic(clamp01((p - delay) / 0.62));
        const ang = hash(i * 17 + 3) * Math.PI * 2;
        const dist = (90 + hash(i * 31 + 7) * 90) * (1 - q);
        return {
          transform: `translate(${(Math.cos(ang) * dist).toFixed(1)}px, ${(Math.sin(ang) * dist).toFixed(1)}px)`,
          filter: q < 0.99 ? `blur(${(8 * (1 - q)).toFixed(1)}px)` : undefined,
          // From 0: starting at 0.2 made every letter pop up on the first frame.
          opacity: q,
        };
      };
      break;
    }
    case 'letter-expand':
      // Wide tracking contracts into crisp editorial focus.
      s.tracking = 0.36 * (1 - e);
      s.sc *= 1.08 - 0.08 * e;
      s.alpha *= clamp01(p / 0.65);
      if (e < 0.99) s.filter = `blur(${(10 * (1 - e)).toFixed(1)}px)`;
      break;
    case 'marker-underline': {
      // Snappy blur-rise entrance followed by a bold marker underline sweep.
      const q = easeOutCubic(clamp01(p / 0.5));
      s.dy += 28 * (1 - q);
      s.alpha *= q;
      if (q < 0.99) s.filter = `blur(${(8 * (1 - q)).toFixed(1)}px)`;
      s.underline = { progress: easeOutCubic(clamp01((p - 0.42) / 0.58)), color: item.karaokeColor ?? '#FF3000' };
      break;
    }
    case 'scramble': {
      const step = Math.floor(lt * 24);
      s.alpha *= clamp01(p / 0.2);
      s.charText = (c, i, n) => {
        if (c === ' ' || c === '\n') return c;
        const lock = (i + 1) / Math.max(1, n);
        if (p >= lock) return c;
        return SCRAMBLE_GLYPHS[Math.floor(hash(step * 13 + i * 29) * SCRAMBLE_GLYPHS.length)];
      };
      break;
    }
    case 'digit-roll':
      s.digitRoll = p;
      s.alpha *= clamp01(p / 0.22);
      break;
    default:
      // Unknown name: plain fade, so the export never fails on it.
      s.alpha *= e;
  }
};

const loop = (id: string | null, lt: number, period: number, s: AnimState, item: Item): void => {
  switch (id) {
    case 'letter-pulse':
      // A swell runs through the letters once per period.
      if (!s.chars) {
        s.chars = (i, n) => {
          const phase = ((lt / period) % 1) * (n + 3) - i;
          const k = phase > 0 && phase < 3 ? Math.sin((phase / 3) * Math.PI) : 0;
          return { transform: `scale(${1 + 0.18 * k})` };
        };
      }
      break;
    case 'karaoke': {
      // Smooth soft-edge highlight sweep; follows Whisper word timings when present, else item duration.
      const color = item.karaokeColor ?? '#FFF089';
      let p = clamp01(lt / Math.max(0.1, item.dur * 0.9));
      if (item.words?.length) {
        const ws = item.words;
        const lens = ws.map((w) => Math.max(1, [...w.w.trim()].length));
        const total = lens.reduce((a, b) => a + b, 0);
        let acc = 0;
        p = 0;
        for (let i = 0; i < ws.length; i++) {
          const w = ws[i];
          const frac = lens[i] / total;
          if (lt >= w.e) {
            acc += frac;
            p = acc;
          } else if (lt > w.s) {
            const wp = clamp01((lt - w.s) / Math.max(1e-3, w.e - w.s));
            p = acc + frac * wp;
            break;
          } else {
            p = acc;
            break;
          }
        }
      }
      s.karaoke = { progress: p, color };
      break;
    }
    case 'sway':
      s.dx += 5 * Math.sin(2 * Math.PI * lt * 2.2);
      break;
    case 'beat':
      s.sc *= 1 + 0.03 * Math.sin((2 * Math.PI * lt) / period);
      break;
    case 'sheen': {
      // Periodic diagonal light sweep across the glyphs (45% sweep, 55% rest).
      const phase = (lt / period) % 1;
      if (phase < 0.45) s.sheen = phase / 0.45;
      break;
    }
    case 'weight-pump': {
      // Beat-synced punch with sharp attack and power decay.
      const phase = (lt / period) % 1;
      const k = (1 - phase) ** 3;
      s.sc *= 1 + 0.065 * k;
      if (k > 0.04) {
        const glow = `brightness(${(1 + 0.3 * k).toFixed(3)}) drop-shadow(0 0 ${(12 * k).toFixed(1)}px rgba(255,255,255,0.6))`;
        s.filter = s.filter ? `${s.filter} ${glow}` : glow;
      }
      break;
    }
  }
};

// In/out lengths follow capcut.js: in = min(animation length, 50% of the item), out = min(length, 30%).
export const overlayAnim = (item: Item, lt: number, tpl: TplMeta): AnimState => {
  const s: AnimState = { sc: 1, dx: 0, dy: 0, alpha: 1 };
  const dur = Math.max(0.05, item.dur);
  if (item.in) {
    const id = resolveTextAnim(item.in);
    const inDur = Math.min(item.inDur ?? animLength(item.in, id ?? '', tpl, TEXT_ANIMS), dur * 0.5);
    if (lt < inDur) enter(id, lt / Math.max(1e-4, inDur), lt, s, item);
    else if (id === 'marker-underline') s.underline = { progress: 1, color: item.karaokeColor ?? '#FF3000' };
  }
  if (item.out) {
    const id = resolveTextAnim(item.out);
    const outDur = Math.min(item.outDur ?? animLength(item.out, id ?? '', tpl, TEXT_ANIMS), dur * 0.3);
    const rem = dur - lt;
    if (rem < outDur) {
      // Exits play their entrance backwards.
      enter(id, clamp01(rem / Math.max(1e-4, outDur)), rem, s, item);
    }
  }
  if (item.loop) {
    const id = resolveLoop(item.loop);
    const period = tpl.anim[item.loop] ?? (id ? TEXT_LOOPS[id].dur : 1) ?? 1;
    loop(id, lt, Math.max(0.2, period), s, item);
  }
  // Letter-by-letter animations lay the text out one inline-block per letter (no kerning; digits tabular).
  // Keep that layout for the item's whole life, or the line shifts sideways the frame the animation ends.
  const ids = [item.in, item.out].map((n) => resolveTextAnim(n));
  if (!s.chars && ids.some((id) => id && LETTER_ANIMS.has(id))) s.chars = () => ({});
  if (s.digitRoll === undefined && ids.includes('digit-roll')) s.digitRoll = 1;
  return s;
};

export const resolveGrade = (spec: boolean | Grade | undefined, tplGrade: Grade): Grade | null => {
  if (!spec) return null;
  if (spec === true) return Object.keys(tplGrade).length ? { ...tplGrade } : null;
  return { ...tplGrade, ...spec };
};

// Values are CapCut's slider units (about -1..1). brightness/contrast/saturation/temperature map as in
// render_plan_demo.py's ffmpeg chain; shadow lifts the dark tones, black moves the black level.
// sharpen and clear are done on the source clips by render.mjs (ffmpeg), not here.
export const gradeParams = (g: Grade) => {
  const black = Math.max(-0.5, Math.min(0.5, g.black ?? 0)) * 0.16;
  return {
    brightness: Math.max(-0.4, Math.min(0.4, (g.brightness ?? 0) * 0.35)),
    contrast: Math.max(0.2, Math.min(2.5, 1 + (g.contrast ?? 0))),
    saturation: Math.max(0, Math.min(3, 1 + (g.saturation ?? 0))),
    temp: Math.max(-0.35, Math.min(0.35, (g.temperature ?? 0) * 0.22)),
    shadowExp: Math.max(0.5, Math.min(1.5, 1 - (g.shadow ?? 0) * 0.8)),
    blackSlope: black >= 0 ? 1 - black : 1 / (1 + black),
    blackIntercept: black >= 0 ? black : black / (1 + black),
  };
};
