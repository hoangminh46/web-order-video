import { TRANSITIONS, resolveTransition } from './registry.ts';
import type { Item } from './types.ts';

export type Cut = {
  at: number;
  dur: number;
  /** Registry id, or null for a name the renderer does not know (drawn as a plain dip). */
  id: string | null;
  name: string;
  /** Both clips are on screen during the transition, so each runs half its length past the cut. */
  overlap: boolean;
};

export type Segment = {
  item: Item;
  /** Where the clip is the visible one. */
  a: number;
  b: number;
  /** Where it is drawn: a and b widened by the overlap of the transitions on either side. */
  start: number;
  end: number;
  cutIn?: Cut;
  cutOut?: Cut;
};

const EPS = 1e-3;

/**
 * Every video item fills the frame, so the upper track hides the lower one: flatten all video tracks
 * (bottom first) into the sequence of clips actually seen, then attach each clip's transition to the cut
 * at its end, the way CapCut plays it. A transition on a clip that is hidden at its end is dropped.
 */
export const flattenVideo = (tracks: Item[][], transDur: Record<string, number> = {}): Segment[] => {
  const times = new Set<number>();
  for (const items of tracks) for (const it of items) {
    times.add(+it.at.toFixed(4));
    times.add(+(it.at + it.dur).toFixed(4));
  }
  const pts = [...times].sort((x, y) => x - y);
  const segs: Segment[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a, b] = [pts[i], pts[i + 1]];
    if (b - a < EPS) continue;
    const mid = (a + b) / 2;
    let item: Item | undefined;
    for (let t = tracks.length - 1; t >= 0 && !item; t--) item = tracks[t].find((it) => it.at - EPS <= mid && mid <= it.at + it.dur + EPS);
    if (!item) continue;
    const last = segs[segs.length - 1];
    if (last && last.item === item && Math.abs(last.b - a) < EPS) {
      // A cut on a lower track hidden under this clip: the clip simply carries on.
      last.b = b;
      last.end = b;
    }
    else segs.push({ item, a, b, start: a, end: b });
  }

  for (let k = 0; k + 1 < segs.length; k++) {
    const [s, n] = [segs[k], segs[k + 1]];
    const spec = s.item.transition;
    if (!spec || Math.abs(s.b - n.a) > EPS || Math.abs(s.item.at + s.item.dur - s.b) > EPS) continue;
    const name = typeof spec === 'string' ? spec : spec.name;
    const id = resolveTransition(name);
    const info = id ? TRANSITIONS[id] : null;
    const asked = typeof spec === 'object' && spec.dur ? spec.dur : (transDur[name] ?? info?.dur ?? 0.45);
    // Never longer than either clip it joins.
    const dur = Math.max(1 / 30, Math.min(asked, s.b - s.a, n.b - n.a));
    const cut: Cut = { at: s.b, dur, id, name, overlap: !!info?.overlap };
    s.cutOut = cut;
    n.cutIn = cut;
    if (cut.overlap) {
      s.end = s.b + dur / 2;
      n.start = n.a - dur / 2;
    }
  }
  return segs;
};

/**
 * Progress 0→1 through the cut's window, or null outside it. With fps the window is snapped to frames the way
 * frameSpan rounds the Sequences, so every layer of one cut gets p = 0 on the same frame (no frame where the
 * incoming clip is drawn unstyled) and the frame at p = 1 is drawn plainly (the clips are identity there).
 */
export const cutProgress = (cut: Cut | undefined, t: number, fps?: number): number | null => {
  if (!cut) return null;
  if (!fps) {
    const p = (t - (cut.at - cut.dur / 2)) / cut.dur;
    return p >= 0 && p <= 1 ? p : null;
  }
  const a = Math.round((cut.at - cut.dur / 2) * fps);
  const b = Math.max(a + 1, Math.round((cut.at + cut.dur / 2) * fps));
  const p = (t * fps - a) / (b - a);
  return p > -1e-6 && p < 1 - 1e-6 ? Math.max(0, p) : null;
};

/**
 * Seconds to a Sequence's frames. Start and end are rounded the same way, so a clip that starts where the last
 * one ended starts on the frame after it: rounding the length on its own left one frame drawn by nothing (black).
 */
export const frameSpan = (a: number, b: number, fps: number) => {
  const from = Math.round(a * fps);
  return { from, durationInFrames: Math.max(1, Math.round(b * fps) - from) };
};
