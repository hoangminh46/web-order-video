import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isHeavyVideo, toEditMp4 } from '../src/editor.js';
import { checkSystem, missingFonts, skillFonts } from '../src/system-check.js';

const probe = (file) => spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt,color_transfer', '-of', 'csv=p=0', file], { encoding: 'utf8' }).stdout.trim();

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

test('an HDR (HLG) clip counts as heavy and is tone-mapped to 8-bit BT.709 on import', { timeout: 120000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hdr-'));
  try {
    const src = path.join(dir, 'hlg.mp4');
    const gen = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=30:d=0.5', '-c:v', 'libx265', '-pix_fmt', 'yuv420p10le',
      '-x265-params', 'log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc', src], { encoding: 'utf8' });
    if (gen.status !== 0) return t.skip('ffmpeg has no libx265 to make an HDR sample');
    assert.equal(probe(src), 'yuv420p10le,arib-std-b67');
    assert.equal(await isHeavyVideo(src), true);
    const out = path.join(dir, 'out.mp4');
    await toEditMp4(src, out);
    const zscale = / zscale /.test(spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' }).stdout);
    assert.equal(probe(out), zscale ? 'yuv420p,bt709' : 'yuv420p,arib-std-b67');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
