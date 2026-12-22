// The editor's plan edits. The A-roll ones must keep voice, subtitles and picture on the same words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addItem, arollDelete, arollIndex, arollMove, arollSpeed, arollSplit, arollTrim, deleteItem,
  duplicateItem, endOf, findItem, moveItem, PALETTES, type Plan, recolor, setTrack, sliceKeyframes, splitItem, trimItem, updateItem, voiceIndexes, withIds, withoutIds,
} from '../web/editor/ops.ts';

const near = (a: number, b: number, msg = '') => assert.ok(Math.abs(a - b) < 2e-3, `${msg} ${a} != ${b}`);

/** Where the storyline's source sits at timeline time t: which A-roll clip file and source second. */
function arollSourceAt(plan: Plan, t: number): { file: string; src: number } | null {
  const a = arollIndex(plan);
  if (a < 0) return null;
  const s = plan.tracks[a].items.find((it) => it.at - 1e-6 <= t && t < endOf(it) - 1e-6);
  return s?.file ? { file: s.file, src: (s.from ?? 0) + (t - s.at) * (s.speed ?? 1) } : null;
}

function sample(): Plan {
  return withIds({
    canvas: [1080, 1920],
    tracks: [
      { type: 'video', name: 'A-roll', items: [
        { file: 'a.mp4', at: 0, dur: 2, from: 10, keyframes: { scale: [[0, 1.1], [2, 1]] } },
        { file: 'b.mp4', at: 2, dur: 3, from: 5, transition: { name: 'Glare II', dur: 0.4 } },
        { file: 'a.mp4', at: 5, dur: 2, from: 20 },
      ] },
      { type: 'video', name: 'B-roll', items: [{ file: 'c.mp4', at: 1.5, dur: 1.5, from: 0 }] },
      { type: 'image', name: 'Logo', items: [{ file: 'logo.png', at: 0, dur: 7 }] },
      { type: 'text', name: 'Subtitles', items: [
        { at: 0.1, dur: 1.8, text: 'một' }, { at: 2, dur: 1.5, text: 'hai' }, { at: 3.5, dur: 1.5, text: 'ba' }, { at: 5.2, dur: 1.6, text: 'bốn' },
      ] },
      { type: 'text', name: 'Text-1', items: [{ at: 4.5, dur: 1.5, text: 'qua cắt' }] },
      { type: 'audio', name: 'Giọng A-roll', items: [
        { file: 'a.wav', at: 0, dur: 2, from: 10 }, { file: 'b.wav', at: 2, dur: 3, from: 5 }, { file: 'a.wav', at: 5, dur: 2, from: 20 },
      ] },
      { type: 'audio', name: 'SFX', items: [{ file: 'ding.mp3', at: 2.1, dur: 0.5 }] },
      { type: 'audio', name: 'BGM', music: true, items: [{ file: 'bgm.mp3', at: 0, dur: 7, from: 0 }] },
    ],
  } as never);
}

const items = (p: Plan) => p.tracks.flatMap((t) => t.items);
const byText = (p: Plan, text: string) => items(p).find((it) => it.text === text);

/** Invariants after any A-roll edit. */
function check(before: Plan, after: Plan) {
  const a = after.tracks[arollIndex(after)].items;
  // The storyline is end to end from 0.
  let t = 0;
  for (const s of a) {
    near(s.at, t, 'A-roll gap');
    assert.ok(s.dur > 0);
    t = endOf(s);
  }
  // Each voice clip sits on its picture clip and plays the same source moment.
  for (const vi of voiceIndexes(after)) {
    assert.equal(after.tracks[vi].items.length, a.length, 'one voice clip per A-roll clip');
    after.tracks[vi].items.forEach((v, k) => {
      near(v.at, a[k].at, 'voice at');
      near(v.dur, a[k].dur, 'voice dur');
      near(v.from ?? 0, a[k].from ?? 0, 'voice from');
      near(v.speed ?? 1, a[k].speed ?? 1, 'voice speed');
    });
  }
  // Every item still there starts on the same words it started on (or on the first kept word after a cut).
  for (const it of items(after)) {
    const old = items(before).find((x) => x.id === it.id);
    if (!old || it.file) continue;
    const was = arollSourceAt(before, old.at);
    const now = arollSourceAt(after, it.at);
    if (was && now && was.file === now.file && Math.abs(was.src - now.src) < 2e-3) continue;
    // Allowed only when the moment it started on was cut away (it then starts where kept material resumes).
    if (!was) continue;
    // (The same source second may also sit in another clip; only the clip it was on counts.)
    const under = before.tracks[arollIndex(before)].items.find((s) => s.at - 1e-6 <= old.at && old.at < endOf(s) - 1e-6);
    const stillThere = a.some((s) => s.id === under?.id && (s.from ?? 0) - 1e-3 <= was.src && was.src < (s.from ?? 0) + s.dur * (s.speed ?? 1) - 1e-3);
    assert.ok(!stillThere, `${it.text}: moved off its words (${JSON.stringify(was)} -> ${JSON.stringify(now)})`);
  }
  const end = Math.max(...a.map(endOf));
  near(after.tracks.find((tr) => tr.name === 'BGM')!.items[0].dur, end, 'BGM follows length');
  near(after.tracks.find((tr) => tr.name === 'Logo')!.items[0].dur, end, 'logo follows length');
}

const aroll = (p: Plan) => p.tracks[arollIndex(p)].items;

test('ops: A-roll head trim keeps subtitles on their words and pulls the rest in', () => {
  const p = sample();
  const id = aroll(p)[1].id;
  const q = arollTrim(p, id, 0.5, 0);
  check(p, q);
  near(aroll(q)[1].from!, 5.5);
  near(aroll(q)[1].dur, 2.5);
  // "hai" started exactly on the cut-away half second: it now starts where the clip resumes.
  near(byText(q, 'hai')!.at, 2);
  near(byText(q, 'hai')!.dur, 1);
  near(byText(q, 'ba')!.at, 3);
  near(byText(q, 'bốn')!.at, 4.7);
  near(items(q).find((it) => it.file === 'ding.mp3')!.at, 2); // in the cut half second: snaps to the kept start
  assert.ok(aroll(q)[1].transition, 'the clip keeps its outgoing transition');
});

test('ops: A-roll tail trim and extension', () => {
  const p = sample();
  const id = aroll(p)[0].id;
  const q = arollTrim(p, id, 0, 0.5);
  check(p, q);
  near(byText(q, 'một')!.dur, 1.4, 'subtitle cut to the clip');
  near(byText(q, 'hai')!.at, 1.5);
  near(sliceKeyframes(aroll(q)[0].keyframes, 0, 1.5)!.scale!.at(-1)![1], 1.025, 'keyframe value at the new end');
  const r = arollTrim(p, id, -1, -0.5);
  check(p, r);
  near(aroll(r)[0].from!, 9);
  near(aroll(r)[0].dur, 3.5);
  near(byText(r, 'một')!.at, 1.1, 'stays on its words');
  near(byText(r, 'hai')!.at, 3.5);
  // Cannot extend before the source start.
  near(aroll(arollTrim(p, aroll(p)[1].id, -9, 0))[1].from!, 0);
});

test('ops: A-roll delete, split, move and speed', () => {
  const p = sample();
  const [s0, s1, s2] = aroll(p).map((s) => s.id);
  const del = arollDelete(p, s1);
  check(p, del);
  assert.equal(aroll(del).length, 2);
  assert.equal(byText(del, 'hai'), undefined);
  assert.equal(byText(del, 'ba'), undefined);
  near(byText(del, 'bốn')!.at, 2.2);
  near(byText(del, 'qua cắt')!.at, 2, 'starts where the kept material resumes');

  const sp = arollSplit(p, s1, 3.2);
  check(p, sp);
  assert.equal(aroll(sp).length, 4);
  assert.equal(aroll(sp)[1].transition, undefined);
  assert.ok(aroll(sp)[2].transition);
  near(aroll(sp)[2].from!, 6.2);

  const mv = arollMove(p, s2, 0);
  check(p, mv);
  assert.deepEqual(aroll(mv).map((s) => s.id), [s2, s0, s1]);
  near(byText(mv, 'bốn')!.at, 0.2);
  near(byText(mv, 'một')!.at, 2.1);

  const fast = arollSpeed(p, s1, 2);
  check(p, fast);
  near(aroll(fast)[1].dur, 1.5);
  near(byText(fast, 'ba')!.at, 2.75);
  near(byText(fast, 'ba')!.dur, 0.75);
  near(byText(fast, 'bốn')!.at, 3.7);
  near(voiceIndexes(fast).length, 1);
});

test('ops: random A-roll edit sequences keep voice, words and picture together', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let run = 0; run < 200; run++) {
    let p = sample();
    for (let step = 0; step < 6; step++) {
      const segs = aroll(p);
      const s = segs[Math.floor(rnd() * segs.length)];
      const before = p;
      const op = Math.floor(rnd() * 5);
      if (op === 0) p = arollTrim(p, s.id, (rnd() - 0.3) * s.dur * 0.6, (rnd() - 0.3) * s.dur * 0.6);
      else if (op === 1) p = arollSplit(p, s.id, s.at + rnd() * s.dur);
      else if (op === 2) p = arollDelete(p, s.id);
      else if (op === 3) p = arollMove(p, s.id, Math.floor(rnd() * segs.length));
      else p = arollSpeed(p, s.id, [0.5, 0.75, 1, 1.5, 2][Math.floor(rnd() * 5)]);
      check(before, p);
    }
  }
});

test('ops: other tracks move, trim, split, duplicate and find room', () => {
  const p = sample();
  const ding = items(p).find((it) => it.file === 'ding.mp3')!;
  const sfx = p.tracks.findIndex((t) => t.name === 'SFX');
  // Onto the voice track is refused: it lands on a free audio track instead.
  const moved = moveItem(p, ding.id, 3, voiceIndexes(p)[0]);
  const hit = findItem(moved, ding.id)!;
  assert.ok(!voiceIndexes(moved).includes(hit.ti));
  near(hit.item.at, 3);

  const broll = p.tracks[1].items[0];
  const tr = trimItem(p, broll.id, 2, 3, 10);
  near(findItem(tr, broll.id)!.item.from!, 0.5);
  near(findItem(tr, broll.id)!.item.dur, 1);
  // Extending before the source start is limited.
  near(findItem(trimItem(p, broll.id, 0.5, 3, 10), broll.id)!.item.at, 1.5);
  // The end is limited by the source length.
  near(endOf(findItem(trimItem(p, broll.id, 1.5, 20, 2), broll.id)!.item), 3.5);

  const sp = splitItem(p, byText(p, 'ba')!.id, 4);
  assert.deepEqual(sp.tracks[3].items.map((it) => [it.at, it.dur]), [[0.1, 1.8], [2, 1.5], [3.5, 0.5], [4, 1], [5.2, 1.6]]);

  const dup = duplicateItem(p, ding.id);
  near(findItem(dup.plan, dup.id)!.item.at, 2.6);
  assert.equal(findItem(dup.plan, dup.id)!.ti, sfx);

  // Overlapping text goes to a new text track.
  const add = addItem(p, 'text', { at: 4.6, dur: 1, text: 'mới' }, 4);
  assert.notEqual(findItem(add.plan, add.id)!.ti, 4);
  assert.equal(findItem(add.plan, add.id)!.track.type, 'text');

  const gone = deleteItem(p, ding.id);
  assert.equal(gone.tracks.length, p.tracks.length - 1, 'an emptied extra track goes away');

  const slow = updateItem(p, broll.id, { speed: 0.5 });
  near(findItem(slow, broll.id)!.item.dur, 3);
  const aslow = updateItem(p, aroll(p)[0].id, { speed: 0.5 });
  check(p, aslow);
});

test('ops: ids are added for editing and removed on save', () => {
  const p = sample();
  const saved = withoutIds(p) as { tracks: { id?: string; items: { id?: string }[] }[] };
  assert.equal(saved.tracks[0].id, undefined);
  assert.equal(saved.tracks[0].items[0].id, undefined);
});

test('ops: track mute follows the A-roll onto its voice, and a locked track takes no new clips', () => {
  const p = sample();
  const a = arollIndex(p);
  const muted = setTrack(p, a, { muted: true });
  assert.ok(muted.tracks[a].muted);
  for (const vi of voiceIndexes(p)) assert.ok(muted.tracks[vi].muted, 'voice muted with the A-roll');
  assert.ok(!muted.tracks.find((t) => t.name === 'BGM')!.muted);
  assert.ok(!setTrack(muted, a, { muted: false }).tracks[voiceIndexes(p)[0]].muted);

  const sfx = p.tracks.findIndex((t) => t.name === 'SFX');
  const ding = items(p).find((it) => it.file === 'ding.mp3')!;
  const locked = setTrack(p, sfx, { locked: true });
  // Dropped onto the locked SFX track at a free time, the clip goes to another track.
  const moved = moveItem(locked, ding.id, 6, sfx);
  assert.notEqual(findItem(moved, ding.id)!.track.name, 'SFX');
});

test('palettes: pills, titles and caption keywords follow the palette, neutrals stay, switching never sticks', () => {
  const plan = withIds({
    canvas: [1080, 1920],
    tracks: [{ type: 'text', items: [
      { at: 0, dur: 1, text: 'PILL', color: '#FFFFFF', bg: { color: '#FF3000', alpha: 1 } },
      { at: 0, dur: 1, text: 'TITLE', color: '#FF3000' },
      { at: 0, dur: 1, runs: [{ text: 'a ' }, { text: 'key', color: '#FFF089' }], color: '#FFFFFF', bg: { color: '#000000', alpha: 0.5 } },
      { at: 0, dur: 1, text: 'BLACK PILL', color: '#FFFFFF', bg: { color: '#111111', alpha: 1 } },
    ] }],
  } as Plan);
  const [gold, red] = [PALETTES.find((p) => p.id === 'sale-gold')!, PALETTES.find((p) => p.id === 'showroom-red')!];
  const check = (pl: Plan, pal: typeof gold) => {
    const [pill, title, caption, black] = pl.tracks[0].items;
    assert.deepEqual([(pill.bg as { color: string }).color, pill.color], [pal.pill, pal.pillText]);
    assert.equal(title.color, pal.title);
    assert.deepEqual([caption.runs![1].color, caption.color, (caption.bg as { color: string }).color], [pal.highlight, '#FFFFFF', '#000000']);
    assert.deepEqual([(black.bg as { color: string }).color, black.color], ['#111111', '#FFFFFF']);
  };
  const g = recolor(plan, gold);
  check(g, gold);
  check(recolor(g, red), red);
});
