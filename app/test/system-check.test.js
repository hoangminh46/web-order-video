import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkSystem, missingFonts, skillFonts } from '../src/system-check.js';

test('skill fonts come from the plan skeleton and the header, and a missing one is reported per skill', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-'));
  const shared = path.join(dir, 'shared-fonts');
  try {
    fs.mkdirSync(path.join(dir, 'a', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'a', 'assets', 'fonts'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'off'), { recursive: true });
    fs.mkdirSync(shared);
    fs.writeFileSync(path.join(dir, 'a', 'skill.json'), JSON.stringify({ id: 'a', previewFont: 'Preview.ttf' }));
    fs.writeFileSync(path.join(dir, 'a', 'scripts', 'plan_template.py'), 'F = {"B": find_font(["Own.otf", "x.ttf"], R), "S": find_font( [ \'Shared.TTF\' ], R)}\n');
    fs.writeFileSync(path.join(dir, 'off', 'skill.json'), JSON.stringify({ enabled: false, previewFont: 'Ghost.ttf' }));
    fs.writeFileSync(path.join(dir, 'a', 'assets', 'fonts', 'own.otf'), '');
    fs.writeFileSync(path.join(shared, 'shared.ttf'), '');
    assert.deepEqual(skillFonts(dir), { a: ['Preview.ttf', 'Own.otf', 'Shared.TTF'] });
    assert.deepEqual(missingFonts(dir, shared), ['a: Preview.ttf']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checkSystem reports every component with a status, and an error with a fix for a broken Python', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syscheck-'));
  try {
    const rows = await checkSystem({ pythonBin: path.join(dir, 'no-python'), skillsDir: dir, dataDir: dir, runner: 'claude', claudeBin: path.join(dir, 'no-claude'), capcutDrafts: null });
    for (const r of rows) assert.ok(['ok', 'warn', 'error', 'info'].includes(r.status) && r.label && r.detail, JSON.stringify(r));
    const py = rows.find((r) => r.label === 'Python + Whisper');
    assert.equal(py.status, 'error');
    assert.match(py.fix, /Cai-dat/);
    assert.equal(rows.find((r) => r.label.startsWith('AI chạy order')).status, 'error');
    assert.equal(rows.find((r) => r.label === 'CapCut (tuỳ chọn)').status, 'info');
    assert.ok(rows.some((r) => r.label === 'Dung lượng ổ đĩa'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
