// Edits on capcut/plan.json for the web editor. Pure functions: each takes a plan and returns a new one.
//
// The A-roll track is the main storyline, kept end to end from its first clip. Trimming, deleting, splitting,
// reordering or re-timing one of its clips moves everything said in that clip with it: the matching voice
// clips are rebuilt the same way, and every other item (subtitles, text, B-roll, SFX) is re-timed through
// the same old→new time map, so it stays on the words it was placed on.
import type { Item, Keyframes, Points, Track } from '../../src/types.ts';

export type EItem = Item & { id: string; volume?: number; fadeIn?: number; fadeOut?: number };
export type ETrack = Omit<Track, 'items'> & { id: string; items: EItem[]; music?: boolean };
export type Plan = { canvas: [number, number]; tracks: ETrack[]; [key: string]: unknown };

export const FPS = 30;
const EPS = 0.02; // how close two times must be to count as the same moment (less than a frame)
export const MIN_DUR = 1 / FPS;
export const r3 = (v: number) => Math.round(v * 1000) / 1000;

let seq = 0;
export const newId = (p = 'i') => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;
const clone = <T>(v: T): T => structuredClone(v);

/** Adds editor ids to a plan read from disk. */
export function withIds(raw: { tracks: (Track & { music?: boolean })[] } & Record<string, unknown>): Plan {
  const plan = clone(raw) as unknown as Plan;
  for (const t of plan.tracks) {
    t.id ??= newId('t');
    for (const it of t.items) it.id ??= newId();
  }
  return plan;
}

/** The plan as written to disk: editor ids removed, items in time order. */
export function withoutIds(plan: Plan): Record<string, unknown> {
  const out = clone(plan) as unknown as { tracks: Record<string, unknown>[] };
  for (const t of out.tracks) {
    delete t.id;
    const items = (t.items as Record<string, unknown>[]).map((it) => {
      const { id: _drop, ...rest } = it;
      return rest;
    });
    items.sort((a, b) => (a.at as number) - (b.at as number));
    t.items = items;
  }
  return out;
}

export const endOf = (it: { at: number; dur: number }) => it.at + it.dur;
export const planEnd = (plan: Plan) => Math.max(MIN_DUR, ...plan.tracks.flatMap((t) => t.items.map(endOf)));

/** The main storyline: the video track called A-roll, else the first video track. */
export function arollIndex(plan: Plan): number {
  const named = plan.tracks.findIndex((t) => t.type === 'video' && /a[\s-]?roll/i.test(t.name ?? ''));
  return named >= 0 ? named : plan.tracks.findIndex((t) => t.type === 'video');
}

/** Audio tracks carrying the A-roll's own sound: named for it, or every clip sitting exactly on an A-roll clip. */
export function voiceIndexes(plan: Plan): number[] {
  const a = arollIndex(plan);
  if (a < 0) return [];
  const segs = plan.tracks[a].items;
  const audio = plan.tracks.map((t, i) => ({ t, i })).filter(({ t }) => t.type === 'audio' && !t.music && t.items.length);
  const named = audio.filter(({ t }) => /giọng|voice|a[\s-]?roll/i.test(t.name ?? '')).map(({ i }) => i);
  if (named.length) return named;
  // Unnamed: only a track whose every clip sits exactly on an A-roll clip (an SFX can match one by chance).
  return audio
    .filter(({ t }) => t.items.length >= 2 && t.items.every((it) => segs.some((s) => Math.abs(s.at - it.at) < 1e-3 && Math.abs(s.dur - it.dur) < 1e-3)))
    .map(({ i }) => i);
}

export function findItem(plan: Plan, id: string): { ti: number; ii: number; track: ETrack; item: EItem } | null {
  for (let ti = 0; ti < plan.tracks.length; ti++) {
    const ii = plan.tracks[ti].items.findIndex((it) => it.id === id);
    if (ii >= 0) return { ti, ii, track: plan.tracks[ti], item: plan.tracks[ti].items[ii] };
  }
  return null;
}

const sortTrack = (t: ETrack) => t.items.sort((a, b) => a.at - b.at);

// ---------- keyframes ----------

function valueAt(points: Points, t: number): number {
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [t1, v1] = points[i];
    const [t0, v0] = points[i - 1];
    if (t <= t1) return t1 === t0 ? v1 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
  }
  return points[points.length - 1][1];
}

/** Keyframes of the local window [o0, o0 + len] of an item, re-based to 0 and stretched by 1/ratio. */
export function sliceKeyframes(kf: Keyframes | undefined, o0: number, len: number, ratio = 1): Keyframes | undefined {
  if (!kf) return kf;
  const out: Keyframes = {};
  for (const [prop, pts] of Object.entries(kf) as [keyof Keyframes, Points][]) {
    if (!pts?.length) continue;
    const inside = pts.filter(([t]) => t > o0 + 1e-6 && t < o0 + len - 1e-6);
    const res: Points = [[0, valueAt(pts, o0)], ...inside.map(([t, v]) => [t - o0, v] as [number, number]), [len, valueAt(pts, o0 + len)]];
    out[prop] = res.map(([t, v]) => [r3(t / ratio), v]);
  }
  return Object.keys(out).length ? out : undefined;
}

/** Cuts `head` seconds off the start and keeps `len` seconds of an item (source offset and keyframes follow). */
function cropItem(it: EItem, head: number, len: number, ratio = 1): EItem {
  const speed = it.speed ?? 1;
  const out: EItem = { ...clone(it), dur: r3(len / ratio) };
  if (it.file && Math.abs(head) > 1e-9 && !it.freeze) out.from = r3((it.from ?? 0) + head * speed);
  if (it.keyframes) out.keyframes = sliceKeyframes(it.keyframes, head, len, ratio);
  if (!out.keyframes) delete out.keyframes;
  return out;
}

// ---------- A-roll ripple ----------

/** A kept part of old A-roll clip `seg`: local offset o0, length len (old timeline seconds), played at `speed`. */
export type Piece = { seg: number; o0: number; len: number; speed: number; id?: string };

type Mapped = { at: number; seg: number; piece: number } | null;

/**
 * Rebuilds the A-roll from `pieces` (in their new order) and re-times everything else to match.
 * The A-roll keeps starting where its first clip started.
 */
export function rippleAroll(plan: Plan, pieces: Piece[]): Plan {
  const a = arollIndex(plan);
  if (a < 0) return plan;
  const next = clone(plan);
  const segs = [...plan.tracks[a].items].sort((x, y) => x.at - y.at);
  if (!segs.length) return plan;
  const origin = segs[0].at;
  const oldEnd = endOf(segs[segs.length - 1]);

  // New placement of every piece.
  // Rounded boundaries shared by neighbours, so one clip ends exactly where the next starts.
  let raw = origin;
  const placed = pieces.map((p) => {
    const ratio = p.speed / (segs[p.seg].speed ?? 1);
    const start = r3(raw);
    raw += p.len / ratio;
    return { ...p, ratio, start, dur: r3(r3(raw) - start) };
  });
  const newEnd = r3(raw);

  const segAt = (t: number, side: 'start' | 'end') =>
    segs.findIndex((s) => (side === 'start' ? s.at - 1e-6 <= t && t < endOf(s) - 1e-6 : s.at + 1e-6 < t && t <= endOf(s) + 1e-6));

  const map = (t: number, side: 'start' | 'end'): Mapped => {
    if (t < origin - 1e-6 || (t <= origin + 1e-6 && side === 'end')) return { at: t, seg: -1, piece: -1 };
    if (t >= oldEnd + (side === 'end' ? 1e-6 : -1e-6)) return { at: t + (newEnd - oldEnd), seg: -1, piece: -1 };
    const si = segAt(t, side);
    if (si < 0) {
      // In a gap between A-roll clips: moves with the end of the clip before it.
      const before = segs.reduce((best, s, i) => (endOf(s) <= t + 1e-6 ? i : best), -1);
      const m = before >= 0 ? map(endOf(segs[before]), 'end') : null;
      return m ? { at: m.at + (t - endOf(segs[before])), seg: -1, piece: -1 } : { at: t, seg: -1, piece: -1 };
    }
    const o = t - segs[si].at;
    const pi = placed.findIndex((p) => p.seg === si && (side === 'start' ? p.o0 - 1e-6 <= o && o < p.o0 + p.len - 1e-6 : p.o0 + 1e-6 < o && o <= p.o0 + p.len + 1e-6));
    if (pi < 0) return null;
    const p = placed[pi];
    return { at: p.start + (o - p.o0) / p.ratio, seg: si, piece: pi };
  };

  // The earliest old time at or after t that is still kept, with the piece it lands in.
  const nextKept = (t: number): { old: number; m: NonNullable<Mapped> } | null => {
    const si = segAt(t, 'start');
    const cands = placed
      .map((p, pi) => ({ p, pi, old: segs[p.seg].at + p.o0 }))
      .filter(({ p, old }) => (p.seg === si ? old + p.len > t + 1e-6 : segs[p.seg].at > t))
      .map(({ p, pi, old }) => ({ old: Math.max(old, t), m: { at: p.start + (Math.max(old, t) - old) / p.ratio, seg: p.seg, piece: pi } }))
      .sort((x, y) => x.old - y.old);
    return cands[0] ?? null;
  };

  const voices = new Set(voiceIndexes(plan));
  next.tracks.forEach((track, ti) => {
    if (ti === a) {
      track.items = placed.map((p, k) => {
        const seg = segs[p.seg];
        const piece = cropItem(seg, p.o0, p.len, p.ratio);
        piece.at = p.start;
        piece.dur = p.dur;
        piece.speed = p.speed;
        if (piece.speed === 1) delete piece.speed;
        piece.id = p.id ?? (placed.findIndex((q) => q.seg === p.seg) === k ? seg.id : newId());
        // A transition belongs to the cut at the end of its clip, so only the piece ending the old clip keeps it.
        if (Math.abs(p.o0 + p.len - seg.dur) > 1e-6) delete piece.transition;
        return piece;
      });
      return;
    }
    if (voices.has(ti)) {
      // Voice clips pair with A-roll clips one to one, in order; matched by start only if counts differ.
      const old = [...plan.tracks[ti].items].sort((x, y) => x.at - y.at);
      const paired = old.length === segs.length;
      track.items = placed.flatMap((p) => {
        const seg = segs[p.seg];
        const v = paired ? old[p.seg] : old.find((it) => Math.abs(it.at - seg.at) < EPS);
        if (!v) return [];
        const out = cropItem(v, p.o0, p.len, p.ratio);
        out.at = p.start;
        out.dur = p.dur;
        const vs = (v.speed ?? 1) * p.ratio;
        if (Math.abs(vs - 1) > 1e-9) out.speed = r3(vs);
        else delete out.speed;
        out.id = placed.findIndex((q) => q.seg === p.seg) === placed.indexOf(p) ? v.id : newId();
        return [out];
      });
      return;
    }
    const items: EItem[] = [];
    for (const it of plan.tracks[ti].items) {
      const end = endOf(it);
      // Music and pictures running the whole video (logo, BGM) keep their start and stretch to the new length.
      // Text always follows the words it was placed on.
      if (track.type !== 'text' && it.at <= origin + EPS && end >= oldEnd - EPS) {
        items.push({ ...clone(it), dur: r3(Math.max(MIN_DUR, newEnd + (end - oldEnd) - it.at)) });
        continue;
      }
      let head = 0;
      let s = map(it.at, 'start');
      if (!s) {
        const k = nextKept(it.at);
        if (!k || k.old >= end - MIN_DUR) continue; // everything under it was cut
        head = k.old - it.at;
        s = k.m;
      }
      const e = map(end, 'end');
      let newDur: number;
      if (e && (e.piece === s.piece || s.piece < 0) && e.at > s.at) newDur = e.at - s.at;
      else if (!e && s.piece >= 0) newDur = placed[s.piece].start + placed[s.piece].dur - s.at; // its end was cut: stop with its clip
      else {
        // Ends in other material: keep its length, scaled like the clip it starts in.
        const ratio = s.piece >= 0 ? placed[s.piece].ratio : 1;
        newDur = (end - it.at - head) / ratio;
        // ...but never past the end of the storyline unless it already ran past it.
        if (end <= oldEnd + EPS && s.at + newDur > newEnd) newDur = newEnd - s.at;
      }
      if (newDur < MIN_DUR) continue;
      const ratio = s.piece >= 0 ? placed[s.piece].ratio : 1;
      const out = cropItem(it, head, (newDur * ratio), ratio);
      out.dur = r3(newDur);
      out.at = r3(s.at);
      items.push(out);
    }
    track.items = items.sort((x, y) => x.at - y.at);
  });
  return next;
}

const piecesOf = (plan: Plan): Piece[] => {
  const segs = [...plan.tracks[arollIndex(plan)].items].sort((x, y) => x.at - y.at);
  return segs.map((s, i) => ({ seg: i, o0: 0, len: s.dur, speed: s.speed ?? 1, id: s.id }));
};
const arollPos = (plan: Plan, id: string) => [...plan.tracks[arollIndex(plan)].items].sort((x, y) => x.at - y.at).findIndex((s) => s.id === id);

/**
 * Trims an A-roll clip: `head` seconds off its start and `tail` off its end, in timeline seconds.
 * Negative values extend it into more of its source (the caller limits the end to the source length).
 */
export function arollTrim(plan: Plan, id: string, head: number, tail: number): Plan {
  const i = arollPos(plan, id);
  if (i < 0) return plan;
  const seg = plan.tracks[arollIndex(plan)].items.find((s) => s.id === id)!;
  if (head < 0) head = Math.max(head, -(seg.from ?? 0) / (seg.speed ?? 1));
  const len = seg.dur - head - tail;
  if (len < MIN_DUR) return plan;
  const pieces = piecesOf(plan);
  pieces[i] = { ...pieces[i], o0: head, len };
  return rippleAroll(plan, pieces);
}

function shiftKeyframes(kf: Keyframes, dt: number): Keyframes {
  const out: Keyframes = {};
  for (const [k, pts] of Object.entries(kf) as [keyof Keyframes, Points][]) out[k] = pts.map(([t, v]) => [r3(t + dt), v]);
  return out;
}

export function arollSplit(plan: Plan, id: string, t: number): Plan {
  const i = arollPos(plan, id);
  if (i < 0) return plan;
  const seg = plan.tracks[arollIndex(plan)].items.find((s) => s.id === id)!;
  const o = t - seg.at;
  if (o < MIN_DUR || o > seg.dur - MIN_DUR) return plan;
  const pieces = piecesOf(plan);
  pieces.splice(i, 1, { ...pieces[i], len: o }, { seg: i, o0: o, len: seg.dur - o, speed: pieces[i].speed });
  return rippleAroll(plan, pieces);
}

export function arollDelete(plan: Plan, id: string): Plan {
  const i = arollPos(plan, id);
  if (i < 0 || plan.tracks[arollIndex(plan)].items.length < 2) return plan;
  return rippleAroll(plan, piecesOf(plan).filter((_, k) => k !== i));
}

/** Moves an A-roll clip to position `to` (0 = first) in the storyline. */
export function arollMove(plan: Plan, id: string, to: number): Plan {
  const i = arollPos(plan, id);
  const pieces = piecesOf(plan);
  to = Math.max(0, Math.min(pieces.length - 1, to));
  if (i < 0 || to === i) return plan;
  const [p] = pieces.splice(i, 1);
  pieces.splice(to, 0, p);
  return rippleAroll(plan, pieces);
}

export function arollSpeed(plan: Plan, id: string, speed: number): Plan {
  const i = arollPos(plan, id);
  if (i < 0 || !(speed > 0)) return plan;
  const pieces = piecesOf(plan);
  pieces[i] = { ...pieces[i], speed };
  return rippleAroll(plan, pieces);
}

// ---------- every other track ----------

const isAroll = (plan: Plan, ti: number) => ti === arollIndex(plan);
const overlaps = (t: ETrack, at: number, dur: number, except?: string) =>
  t.items.some((it) => it.id !== except && it.at < at + dur - 1e-6 && endOf(it) > at + 1e-6);
const compatible = (a: ETrack['type'], b: ETrack['type']) => a === b;

/** A track of `type` with room for [at, at+dur): the wanted one if free, else another free one, else a new one. */
function roomFor(plan: Plan, wanted: number, type: ETrack['type'], at: number, dur: number, except?: string): number {
  const ok = (ti: number) => ti >= 0 && plan.tracks[ti].type === type && !plan.tracks[ti].locked && !isAroll(plan, ti) && !voiceIndexes(plan).includes(ti) && !overlaps(plan.tracks[ti], at, dur, except);
  if (ok(wanted)) return wanted;
  const near = plan.tracks.map((_, ti) => ti).filter(ok).sort((x, y) => Math.abs(x - wanted) - Math.abs(y - wanted))[0];
  if (near !== undefined) return near;
  const base = plan.tracks[wanted]?.type === type ? wanted : plan.tracks.map((t) => t.type).lastIndexOf(type);
  const name = { video: 'B-roll', image: 'Ảnh', text: 'Chữ', audio: 'Âm thanh' }[type];
  const a = arollIndex(plan);
  const same = plan.tracks.filter((t, i) => t.type === type && i !== a).length;
  const track: ETrack = { id: newId('t'), type, name: `${name} ${same + 1}`, items: [] };
  const insertAt = base >= 0 ? base + 1 : plan.tracks.length;
  plan.tracks.splice(insertAt, 0, track);
  return insertAt;
}

/** Moves an item to `at`, on track `toTrack` if it fits there (a free track of the same kind otherwise). */
export function moveItem(plan: Plan, id: string, at: number, toTrack?: number): Plan {
  const hit = findItem(plan, id);
  if (!hit || isAroll(plan, hit.ti)) return plan;
  const next = clone(plan);
  const { ti, ii } = findItem(next, id)!;
  const [item] = next.tracks[ti].items.splice(ii, 1);
  item.at = r3(Math.max(0, at));
  const wanted = toTrack ?? ti;
  const target = next.tracks[wanted] && compatible(next.tracks[wanted].type, next.tracks[ti].type) ? wanted : ti;
  const dest = roomFor(next, target, next.tracks[ti].type, item.at, item.dur);
  next.tracks[dest].items.push(item);
  sortTrack(next.tracks[dest]);
  return dropEmpty(next, ti === dest ? -1 : ti);
}

// A track emptied by a move goes away, unless it is the A-roll or the only one of its kind.
function dropEmpty(plan: Plan, ti: number): Plan {
  if (ti < 0) return plan;
  const t = plan.tracks[ti];
  if (!t || t.items.length || isAroll(plan, ti) || plan.tracks.filter((x) => x.type === t.type).length < 2) return plan;
  plan.tracks.splice(ti, 1);
  return plan;
}

/** Sets an item's start and end (trimming either side); source offset and keyframes follow a moved start. */
export function trimItem(plan: Plan, id: string, start: number, end: number, sourceDur?: number): Plan {
  const hit = findItem(plan, id);
  if (!hit) return plan;
  const { item } = hit;
  const speed = item.speed ?? 1;
  let head = start - item.at;
  if (item.file && hit.track.type !== 'image' && !item.freeze) head = Math.max(head, -(item.from ?? 0) / speed);
  let len = end - item.at - head;
  if (sourceDur && item.file && hit.track.type !== 'image' && !item.freeze) len = Math.min(len, (sourceDur - (item.from ?? 0)) / speed - head);
  if (len < MIN_DUR) return plan;
  if (isAroll(plan, hit.ti)) return arollTrim(plan, id, head, item.dur - head - len);
  if (head < 0 && item.at + head < 0) return plan;
  const next = clone(plan);
  const h = findItem(next, id)!;
  const kf = item.keyframes;
  const out: EItem = head >= 0 ? cropItem(item, head, len) : { ...clone(item), dur: r3(len) };
  if (head < 0) {
    if (item.file && hit.track.type !== 'image' && !item.freeze) out.from = r3((item.from ?? 0) + head * speed);
    if (kf) out.keyframes = shiftKeyframes(kf, -head);
  }
  out.at = r3(item.at + head);
  out.dur = r3(len);
  h.track.items[h.ii] = out;
  if (overlaps(h.track, out.at, out.dur, id)) return plan;
  sortTrack(h.track);
  return next;
}

export function splitItem(plan: Plan, id: string, t: number): Plan {
  const hit = findItem(plan, id);
  if (!hit) return plan;
  if (isAroll(plan, hit.ti)) return arollSplit(plan, id, t);
  const o = t - hit.item.at;
  if (o < MIN_DUR || o > hit.item.dur - MIN_DUR) return plan;
  const next = clone(plan);
  const h = findItem(next, id)!;
  const left = cropItem(hit.item, 0, o);
  const right = cropItem(hit.item, o, hit.item.dur - o);
  left.at = hit.item.at;
  right.at = r3(hit.item.at + o);
  right.id = newId();
  delete left.transition; // the cut between the halves is a plain cut; the old outgoing transition stays at the end
  if (hit.item.out) delete left.out;
  if (hit.item.in) delete right.in;
  h.track.items.splice(h.ii, 1, left, right);
  return next;
}

export function deleteItem(plan: Plan, id: string): Plan {
  const hit = findItem(plan, id);
  if (!hit) return plan;
  if (isAroll(plan, hit.ti)) return arollDelete(plan, id);
  const next = clone(plan);
  const h = findItem(next, id)!;
  h.track.items.splice(h.ii, 1);
  return dropEmpty(next, h.ti);
}

/** A copy right after the original, on the same track if there is room. */
export function duplicateItem(plan: Plan, id: string): { plan: Plan; id: string } {
  const hit = findItem(plan, id);
  if (!hit || isAroll(plan, hit.ti)) return { plan, id };
  const next = clone(plan);
  const copy: EItem = { ...clone(hit.item), id: newId(), at: r3(endOf(hit.item)) };
  const dest = roomFor(next, hit.ti, hit.track.type, copy.at, copy.dur);
  next.tracks[dest].items.push(copy);
  sortTrack(next.tracks[dest]);
  return { plan: next, id: copy.id };
}

/** Adds an item of `type` at its `at`, on track `wanted` when it fits there. */
export function addItem(plan: Plan, type: ETrack['type'], item: Omit<EItem, 'id'>, wanted = -1): { plan: Plan; id: string } {
  const next = clone(plan);
  const it: EItem = { ...item, id: newId(), at: r3(Math.max(0, item.at)), dur: r3(Math.max(MIN_DUR, item.dur)) } as EItem;
  const dest = roomFor(next, wanted >= 0 && next.tracks[wanted]?.type === type ? wanted : next.tracks.map((t) => t.type).lastIndexOf(type), type, it.at, it.dur);
  next.tracks[dest].items.push(it);
  sortTrack(next.tracks[dest]);
  return { plan: next, id: it.id };
}

/** Changes fields of one item; on the A-roll, a new speed re-times the storyline. */
export function updateItem(plan: Plan, id: string, patch: Partial<EItem>): Plan {
  const hit = findItem(plan, id);
  if (!hit) return plan;
  if ('speed' in patch && isAroll(plan, hit.ti) && (patch.speed ?? 1) !== (hit.item.speed ?? 1)) {
    const { speed, ...rest } = patch;
    return updateItem(arollSpeed(plan, id, speed ?? 1), id, rest);
  }
  const next = clone(plan);
  const h = findItem(next, id)!;
  const item = { ...h.item, ...clone(patch) } as EItem;
  // A new speed keeps the same source span, so the clip gets longer or shorter.
  if ('speed' in patch && hit.item.file) item.dur = r3((hit.item.dur * (hit.item.speed ?? 1)) / (patch.speed ?? 1));
  for (const [k, v] of Object.entries(item)) if (v === undefined) delete (item as Record<string, unknown>)[k];
  h.track.items[h.ii] = item;
  sortTrack(h.track);
  return next;
}

export function setTrack(plan: Plan, ti: number, patch: Partial<Pick<ETrack, 'name' | 'hidden' | 'muted' | 'locked'>>): Plan {
  const next = clone(plan);
  Object.assign(next.tracks[ti], patch);
  // The A-roll's sound is its voice tracks, so muting it mutes them too.
  if ('muted' in patch && ti === arollIndex(plan)) for (const vi of voiceIndexes(plan)) next.tracks[vi].muted = patch.muted;
  return next;
}

/** Where the storyline's source sits at timeline time t: which A-roll clip file and source second. */
export function arollSourceAt(plan: Plan, t: number): { file: string; src: number } | null {
  const a = arollIndex(plan);
  if (a < 0) return null;
  const s = plan.tracks[a].items.find((it) => it.at - 1e-6 <= t && t < endOf(it) - 1e-6);
  return s?.file ? { file: s.file, src: (s.from ?? 0) + (t - s.at) * (s.speed ?? 1) } : null;
}

// ---------- 1-click colour palettes (independent of the skills' styles) ----------

/** pill: coloured text backgrounds; pillText: text on them; title: coloured text with no box; highlight: caption keywords. */
export type Palette = { id: string; name: string; pill: string; pillText: string; title: string; highlight: string };

export const PALETTES: Palette[] = [
  { id: 'showroom-red', name: 'Đỏ Showroom', pill: '#FF3000', pillText: '#FFFFFF', title: '#FF3000', highlight: '#FF7A4D' },
  { id: 'sale-gold', name: 'Vàng Sale', pill: '#FFD400', pillText: '#111111', title: '#FFD400', highlight: '#FFD400' },
  { id: 'modern-blue', name: 'Xanh Hiện đại', pill: '#0077B6', pillText: '#FFFFFF', title: '#00B4F0', highlight: '#7CE8FF' },
  { id: 'neon-pink', name: 'Tím Neon', pill: '#8E24AA', pillText: '#FFFFFF', title: '#E040FB', highlight: '#FF9BE0' },
  { id: 'lux-gold', name: 'Gold Sang', pill: '#C9A227', pillText: '#1C1917', title: '#C9A227', highlight: '#FFE08A' },
  { id: 'sale-orange', name: 'Cam Khuyến Mãi', pill: '#FF6A00', pillText: '#FFFFFF', title: '#FF8A1F', highlight: '#FFD1A3' },
  { id: 'teal-clean', name: 'Xanh Ngọc', pill: '#00A896', pillText: '#FFFFFF', title: '#1DE9C6', highlight: '#B2FFF2' },
];

// Black/white/near-black stay put: caption boxes, plain white text, "Pill đen" and "Pill trắng". Every palette's pill is a hue, so it never lands here.
const isNeutral = (hex: string | undefined) => !hex || /^#(fff|ffffff|000|000000|111|111111|222|222222)$/i.test(hex.trim());

/** The plan with a palette applied to unlocked text and callouts; neutral text, boxes and strokes are kept. */
export function recolor<P extends { tracks: ETrack[] }>(plan: P, pal: Palette): P {
  const next = structuredClone(plan);
  for (const tr of next.tracks) {
    if (tr.locked) continue;
    for (const it of tr.items) {
      if (tr.type === 'video' && it.callout) it.callout.color = pal.title;
      if (tr.type !== 'text') continue;
      const box = it.bg && typeof it.bg === 'object' ? it.bg : null;
      if (it.karaokeColor || it.loop === 'karaoke' || it.in === 'marker-underline') it.karaokeColor = pal.highlight;
      if (box?.color && !isNeutral(box.color)) {
        // A coloured pill: box takes the palette colour, everything written on it the matching text colour.
        box.color = pal.pill;
        it.color = pal.pillText;
        for (const r of it.runs ?? []) if (r.color) r.color = pal.pillText;
        continue;
      }
      // In a caption box a coloured word is a keyword; with no box it is a title.
      if (it.color && !isNeutral(it.color)) it.color = box ? pal.highlight : pal.title;
      for (const r of it.runs ?? []) if (r.color && !isNeutral(r.color)) r.color = pal.highlight;
    }
  }
  return next;
}
