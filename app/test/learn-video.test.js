import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { learnSkillFromProject, SkillLearnError } from '../src/skill-learner.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PY_WIN = path.join(APP_ROOT, '.venv', 'Scripts', 'python.exe');
const PY_POSIX = path.join(APP_ROOT, '.venv', 'bin', 'python');
const PYTHON_BIN = fs.existsSync(PY_WIN) ? PY_WIN : (fs.existsSync(PY_POSIX) ? PY_POSIX : (process.platform === 'win32' ? 'python' : 'python3'));

test('a skill learned from an MP4 alone finds its cuts and writes a usable skill', { timeout: 120000 }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-video-'));
  try {
    // Three different pictures, each moving: cuts at 1.5 s and 2.5 s.
    const video = path.join(tmp, 'mau.mp4');
    const made = spawnSync('ffmpeg', ['-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=s=360x640:r=30:d=1.5',
      '-f', 'lavfi', '-i', 'mandelbrot=s=360x640:r=30',
      '-f', 'lavfi', '-i', 'life=s=360x640:r=30:mold=10:ratio=0.5',
      '-filter_complex', '[1]trim=duration=1,setpts=PTS-STARTPTS[b];[2]trim=duration=2,setpts=PTS-STARTPTS,format=yuv420p[c];[0]format=yuv420p[a];[a][b][c]concat=n=3:v=1[v]',
      '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);

    const skillsDir = path.join(tmp, 'skills');
    fs.mkdirSync(skillsDir);
    assert.throws(() => learnSkillFromProject({ skillsDir, pythonBin: PYTHON_BIN, projectDir: '', videoPath: '' }), SkillLearnError);

    const { skill, analysis } = learnSkillFromProject({ skillsDir, pythonBin: PYTHON_BIN, projectDir: '', videoPath: video, label: 'Mẫu' });
    assert.equal(analysis.source, 'video');
    assert.deepEqual(analysis.samples[0].cuts, [1.5, 2.5]);
    assert.equal(analysis.samples[0].metrics.shot_median, 1.5);
    assert.equal(skill.id, 'mau');

    const refs = path.join(skill.kitDir, 'references');
    const profile = JSON.parse(fs.readFileSync(path.join(refs, 'style_profile.json'), 'utf8'));
    assert.equal(profile.version, 2);
    assert.deepEqual(Object.keys(profile.rules).sort(), ['cover', 'cuts_per_10s', 'shot_median']);
    for (const f of ['reference_sheet.jpg', 'frames/v1_hook_0-2s.jpg', 'frames/v1_cut01_1.50s.jpg', 'frames/v1_cut02_2.50s.jpg']) {
      assert.ok(fs.existsSync(path.join(refs, f)), f);
    }
    assert.equal(skill.enabled, false);
    assert.match(fs.readFileSync(skill.skillMdPath, 'utf8'), /enabled: false[\s\S]*Số đo từng video mẫu/, 'one md holds the header and the style');
    assert.ok(!fs.existsSync(skill.tplPath), 'no CapCut template, so the AI gets the video prompt');
    const tpl = spawnSync(PYTHON_BIN, ['-m', 'py_compile', path.join(skill.kitDir, 'scripts', 'plan_template.py')], { encoding: 'utf8' });
    assert.equal(tpl.status, 0, tpl.stderr);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
