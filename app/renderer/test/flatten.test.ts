import assert from 'node:assert/strict';
import test from 'node:test';
import { cutProgress, flattenVideo, frameSpan } from '../src/flatten.ts';
import { resolveLoop, resolveTextAnim, resolveTransition } from '../src/registry.ts';

const clip = (at: number, dur: number, extra = {}) => ({ at, dur, file: 'x.mp4', ...extra });

test('the upper track hides the lower one and a continuous clip stays one segment', () => {
  const aroll = clip(0, 10);
  const broll = clip(3, 2);
  const segs = flattenVideo([[aroll], [broll]]);
  assert.deepEqual(segs.map((s) => [s.item === aroll ? 'A' : 'B', s.a, s.b]), [['A', 0, 3], ['B', 3, 5], ['A', 5, 10]]);
});

test('a clip over a cut on the track below is drawn to its own end', () => {
  const broll = clip(2, 3);
  const segs = flattenVideo([[clip(0, 3), clip(3, 4)], [broll]]);
  const b = segs.find((s) => s.item === broll)!;
  assert.deepEqual([b.a, b.b, b.start, b.end], [2, 5, 2, 5]);
  // Every moment is covered by some segment.
  for (let t = 0; t < 7; t += 0.1) assert.ok(segs.some((s) => s.start <= t && t <= s.end), `gap at ${t}`);
});

test('an overlap transition widens both clips by half its length', () => {
  const a = clip(0, 3, { transition: 'Delay Zoom' });
  const b = clip(3, 3);
  const [s, n] = flattenVideo([[a, b]], { 'Delay Zoom': 0.4 });
  assert.equal(s.cutOut?.id, 'zoom-blur');
  assert.equal(s.end, 3.2);
  assert.equal(n.start, 2.8);
  assert.ok(Math.abs(cutProgress(s.cutOut, 3)! - 0.5) < 1e-9);
  assert.equal(cutProgress(s.cutOut, 3.3), null);
});

test('a non-overlap transition keeps the clips where they are', () => {
  const [s, n] = flattenVideo([[clip(0, 3, { transition: 'Glare II' }), clip(3, 3)]]);
  assert.equal(s.cutOut?.id, 'glare');
  assert.equal(s.end, 3);
  assert.equal(n.start, 3);
});

test('a transition on a clip hidden at its end is dropped, and length never exceeds a clip', () => {
  const hidden = clip(0, 5, { transition: 'Glare II' });
  const segs = flattenVideo([[hidden, clip(5, 2)], [clip(4, 1.05)]]);
  assert.ok(segs.every((s) => !s.cutOut));
  const [s] = flattenVideo([[clip(0, 0.2, { transition: { name: 'Snapshot', dur: 2 } }), clip(0.2, 3)]]);
  assert.ok(Math.abs(s.cutOut!.dur - 0.2) < 1e-9);
});

test('CapCut names resolve to our ids; unknown names do not', () => {
  assert.equal(resolveTextAnim('Mini Zoom'), 'pop-zoom');
  assert.equal(resolveTextAnim('mini zoom'), 'pop-zoom');
  assert.equal(resolveTextAnim('blur-slide'), 'blur-slide');
  assert.equal(resolveLoop('Enlarge Letters'), 'letter-pulse');
  assert.equal(resolveTransition('Comparison II'), 'split-wipe');
  assert.equal(resolveTransition('No Such Thing'), null);
});

test('back-to-back clips leave no frame uncovered, whatever the rounding', () => {
  // Order 31: 6.28-7.29 then 7.29-9.29 at 30 fps left frame 218 black.
  const a = frameSpan(6.28, 7.29, 30);
  const b = frameSpan(7.29, 9.29, 30);
  assert.equal(a.from + a.durationInFrames, b.from);
  for (let i = 0; i < 500; i += 1) {
    const t0 = Math.random() * 20;
    const t1 = t0 + 0.05 + Math.random() * 3;
    const t2 = t1 + 0.05 + Math.random() * 3;
    const x = frameSpan(t0, t1, 30);
    const y = frameSpan(t1, t2, 30);
    assert.equal(x.from + x.durationInFrames, y.from, `${t0} ${t1} ${t2}`);
  }
});
