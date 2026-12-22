import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveGrade } from '../renderer/src/effects.ts';
import { restoreMovedAssets } from '../src/moved-assets.js';

test('media moved out of a skill comes back at its old path only for the projects that use it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moved-'));
  try {
    const sharedDir = path.join(import.meta.dirname, '..', 'assets', 'shared');
    const [skillsDir, capcutDrafts, dataDir] = ['skills', 'drafts', 'data'].map((d) => path.join(root, d));
    const opts = { skillsDir, sharedDir, capcutDrafts, dataDir };
    const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
    write(path.join(capcutDrafts, 'New', 'draft_content.json'), { path: 'C:\\app\\assets\\shared\\logos\\namkhanh.png' });
    assert.deepEqual(restoreMovedAssets(opts), []);
    assert.equal(fs.existsSync(skillsDir), false, 'nothing is created when nothing needs it');

    write(path.join(capcutDrafts, 'Old', 'draft_content.json'), { path: 'C:\\app\\skills\\namkhanh-01\\assets\\sfx\\pop1.mp3' });
    write(path.join(dataDir, 'orders', '7', 'capcut', 'plan.json'), { template: 'C:/app/skills/bltk-01/assets/tpl.json' });
    assert.deepEqual(restoreMovedAssets(opts).sort(), ['bltk-01/assets/tpl.json', 'namkhanh-01/assets/sfx/pop1.mp3']);
    assert.deepEqual(fs.readFileSync(path.join(skillsDir, 'namkhanh-01/assets/sfx/pop1.mp3')), fs.readFileSync(path.join(sharedDir, 'sfx/namkhanh/pop1.mp3')));
    assert.deepEqual(restoreMovedAssets(opts), [], 'a second start has nothing to do');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a grade written in the plan is drawn as is; only "grade: true" takes the template values', () => {
  const tpl = { brightness: 0.19, saturation: 0.16 };
  assert.deepEqual(resolveGrade({ contrast: 0.12 }, tpl), { contrast: 0.12 });
  assert.deepEqual(resolveGrade(true, tpl), tpl);
  assert.equal(resolveGrade(false, tpl), null);
});
