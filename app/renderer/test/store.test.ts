// The editor store: a drag applies at most one plan per screen frame, and its last move always lands as one undo step.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withIds } from '../web/editor/ops.ts';
import { get, gesture, init, type State, undo } from '../web/editor/store.ts';

function fresh() {
  init({
    orderId: 1, title: '', plan: withIds({ canvas: [1080, 1920], tracks: [{ type: 'text', items: [{ at: 0, dur: 1, text: 'a' }] }] }),
    base: '', media: {}, info: {}, tpl: { anim: {}, trans: {}, grade: {} }, fonts: [], locked: false, selected: null, multi: [],
    time: 0, playing: false, pps: 60, snap: true, dirty: false, saving: false, message: null, past: [], future: [],
  } as State);
}

const moveTo = (at: number) => (p: ReturnType<typeof get>['plan']) => ({ ...p, tracks: [{ ...p.tracks[0], items: [{ ...p.tracks[0].items[0], at }] }] });

test('store: a drag is drawn once per frame, ends on its last move, and undoes in one step', () => {
  fresh();
  const frames: FrameRequestCallback[] = [];
  const g0 = globalThis as unknown as Record<string, unknown>;
  g0.requestAnimationFrame = (cb: FrameRequestCallback) => frames.push(cb);
  g0.cancelAnimationFrame = (id: number) => {
    frames[id - 1] = () => {};
  };
  try {
    const start = get().plan;
    const g = gesture();
    let calls = 0;
    for (let i = 1; i <= 50; i++) g.update((p) => (calls++, moveTo(i)(p)));
    assert.equal(frames.length, 1, 'one frame asked for 50 moves');
    assert.equal(get().plan, start, 'nothing drawn before the frame');
    frames[0](0);
    assert.equal(calls, 1, 'only the last move is computed');
    assert.equal(get().plan.tracks[0].items[0].at, 50);
    assert.ok(get().dirty);

    // A move still waiting for its frame when the pointer is let go is applied by end(), not lost.
    g.update(moveTo(7));
    assert.equal(frames.length, 2);
    g.end();
    frames[1](0); // the cancelled frame does nothing
    assert.equal(get().plan.tracks[0].items[0].at, 7);
    assert.equal(get().past.length, 1, 'one undo step for the whole drag');
    undo();
    assert.equal(get().plan, start);
  } finally {
    delete g0.requestAnimationFrame;
    delete g0.cancelAnimationFrame;
  }
});

test('store: without animation frames (tests, old browsers) a drag applies each move at once', () => {
  fresh();
  const g = gesture();
  g.update(moveTo(3));
  assert.equal(get().plan.tracks[0].items[0].at, 3);
  g.end();
  assert.equal(get().past.length, 1);
});

test('store: a drag that changed nothing leaves no undo step', () => {
  fresh();
  const g = gesture();
  g.update((p) => p);
  g.end();
  assert.equal(get().past.length, 0);
  assert.equal(get().dirty, false);
});
