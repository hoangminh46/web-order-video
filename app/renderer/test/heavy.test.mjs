// 4K and 60fps sources are converted to 1080p 30fps once, before the page renders them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isHeavySource, prepareTracks, runJobs } from '../plan-props.mjs';

const clip = (dir, name, size, rate) => {
  const file = path.join(dir, name);
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=${rate}:d=0.5`, '-pix_fmt', 'yuv420p', file], { windowsHide: true });
  assert.equal(r.status, 0);
  return file;
};
const probe = (file) => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate', '-of', 'json', file], { encoding: 'utf8' }).stdout).streams[0];

test('downscales 4K and 60fps sources the plan uses, leaves 1080p 30fps alone', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-test-'));
  try {
    const uhd = clip(dir, 'uhd.mp4', '2160x3840', 30);
    const fast = clip(dir, 'fast.mp4', '1920x1080', 60);
    const fine = clip(dir, 'fine.mp4', '1080x1920', 30);
    assert.deepEqual([uhd, fast, fine].map(isHeavySource), [true, true, false]);

    const plan = { canvas: [1080, 1920], tracks: [{ type: 'video', items: [uhd, fast, fine].map((file, i) => ({ file, at: i * 0.5, dur: 0.5 })) }] };
    const { tracks, jobs } = prepareTracks(plan, path.join(dir, 'plan.json'), { anim: {}, trans: {}, grade: {} });
    assert.equal(jobs.length, 2);
    await runJobs(jobs);
    const [a, b, c] = tracks[0].items.map((it) => it.file);
    assert.deepEqual(probe(a), { width: 1080, height: 1920, r_frame_rate: '30/1' });
    assert.deepEqual(probe(b), { width: 1920, height: 1080, r_frame_rate: '30/1' });
    assert.equal(c, fine);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
