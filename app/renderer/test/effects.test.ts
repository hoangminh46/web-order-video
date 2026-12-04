import assert from 'node:assert/strict';
import test from 'node:test';
import { overlayAnim } from '../src/effects.ts';
import { TEXT_ANIMS } from '../src/registry.ts';

const tpl = { anim: {} } as never;
const text = (extra: object) => ({ at: 0, dur: 4, text: 'AVATAR 2026', ...extra }) as never;

test('letter and digit animations keep their per-letter layout after they end', () => {
  for (const id of ['letter-drop', 'typewriter', 'split-rise', 'drift-in']) {
    assert.ok(overlayAnim(text({ in: id }), 3, tpl).chars, id);
  }
  assert.equal(overlayAnim(text({ in: 'digit-roll' }), 3, tpl).digitRoll, 1);
  assert.equal(overlayAnim(text({ in: 'fade' }), 3, tpl).chars, undefined);
});

test('no entrance shows the text fully on its first frame', () => {
  for (const id of Object.keys(TEXT_ANIMS)) {
    if (id === 'glitch') continue; // glitch appears at once by design
    const s = overlayAnim(text({ in: id }), 0, tpl);
    const hidden = s.alpha === 0 || !!s.mask || (s.chars && Number(s.chars(0, 10).opacity ?? 1) === 0);
    assert.ok(hidden, id);
  }
});
