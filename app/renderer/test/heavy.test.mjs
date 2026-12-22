// Heavy sources (4K, 60fps, HEVC, HDR) get a 1080p 30fps copy the page draws; the source itself is never touched.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { playable, prepareTracks, runJobs } from '../plan-props.mjs';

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

    const plan = { canvas: [1080, 1920], tracks: [{ type: 'video', items: [uhd, fast, fine].map((file, i) => ({ file, at: i * 0.5, dur: 0.5 })) }] };
    const { tracks, jobs } = await prepareTracks(plan, path.join(dir, 'plan.json'), { anim: {}, trans: {}, grade: {} });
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

test('HEVC HDR footage plays from an SDR H.264 copy with its sound, made once; the source keeps every byte', { timeout: 120_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hdr-test-'));
  try {
    const src = path.join(dir, 'hlg.mov');
    const made = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=30:d=0.5', '-f', 'lavfi', '-i', 'sine=d=0.5', '-c:v', 'libx265', '-pix_fmt', 'yuv420p10le',
      '-x265-params', 'log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc', '-c:a', 'aac', src], { windowsHide: true });
    if (made.status !== 0) return t.skip('ffmpeg has no libx265 to make an HDR sample');
    const before = fs.readFileSync(src);
    const [out, again] = await Promise.all([playable(src, dir), playable(src, dir)]);
    assert.notEqual(out, src);
    assert.equal(again, out);
    const info = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,pix_fmt,color_transfer', '-of', 'json', out], { encoding: 'utf8' }).stdout;
    const [v, a] = JSON.parse(info).streams;
    const zscale = / zscale /.test(spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' }).stdout);
    assert.deepEqual([v.codec_name, v.pix_fmt, v.color_transfer], ['h264', 'yuv420p', zscale ? 'bt709' : 'arib-std-b67']);
    assert.equal(a.codec_name, 'aac');
    assert.deepEqual(fs.readFileSync(src), before);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes('.part')), []);
    // A file ffmpeg cannot read is served as it is.
    const bad = path.join(dir, 'bad.mp4');
    fs.writeFileSync(bad, 'not a video');
    assert.equal(await playable(bad, dir), bad);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
