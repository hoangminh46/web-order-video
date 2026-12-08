// Renders a small plan built from generated clips and compares key frames with test/snapshots/*.png (SSIM).
// UPDATE_SNAPSHOTS=1 node --test test/render.test.mjs   rewrites the snapshots.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SNAP = path.join(HERE, 'snapshots');
const FONTS = path.resolve(HERE, '..', '..', 'assets', 'shared', 'fonts').replaceAll('\\', '/');
// Fonts antialias and Metal/D3D round ±1/255 differently on Windows and Mac.
// Compare SSIM in yuv420p (RGB SSIM collapses on ±1 LSB noise in flat zero-value color bars)
// plus RGB PSNR to catch any color/grade drift; real breakage scores far lower than either.
const MIN_SSIM = 0.95;
const MIN_PSNR = 26;

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr?.slice(-800) || r.stdout?.slice(-800)}`);
  return r;
};

test('renders transitions, text animations and grade like the snapshots', { timeout: 600_000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renderer-test-'));
  try {
    const clipA = path.join(dir, 'a.mp4');
    const clipB = path.join(dir, 'b.mp4');
    run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:r=30:d=4', '-pix_fmt', 'yuv420p', clipA]);
    run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'smptehdbars=s=1080x1920:r=30:d=4', '-pix_fmt', 'yuv420p', clipB]);
    const plan = {
      canvas: [1080, 1920],
      font: `${FONTS}/Montserrat-Bold.otf`,
      grade: { contrast: 0.1, saturation: 0.2, shadow: 0.1, sharpen: 0.1 },
      tracks: [
        { type: 'video', items: [
          { file: clipA, at: 0, dur: 2, keyframes: { scale: [[0, 1.1], [2, 1]] }, transition: 'iris' },
          { file: clipB, at: 2, dur: 2, transition: 'Glare II' },
        ] },
        { type: 'text', items: [
          { at: 0.1, dur: 1.8, x: 540, y: 500, size: 120, italic: true, color: '#FF3000', font: `${FONTS}/SVN-Justice League.otf`,
            stroke: { color: '#FFFFFF', width: 0.03 }, text: 'GẠCH TRƯỚC', in: 'letter-drop' },
          { at: 0.1, dur: 3.8, x: 540, y: 1560, size: 44, font: `${FONTS}/SVN-Nexa Rush Sans Black.ttf`,
            runs: [{ text: 'mình nên ' }, { text: 'chọn gạch', color: '#FFF089' }], bg: { color: '#000000', alpha: 0.5, radius: 0.2 } },
          { at: 2.2, dur: 1.7, x: 540, y: 700, size: 84, italic: true, text: 'PILL ĐỎ', bg: { color: '#ff3000', alpha: 1, radius: 0.2 }, in: 'Mini Zoom' },
        ] },
      ],
    };
    const planPath = path.join(dir, 'plan.json');
    fs.writeFileSync(planPath, JSON.stringify(plan));
    const out = path.join(dir, 'out.mp4');
    run(process.execPath, [path.join(HERE, '..', 'render.mjs'), planPath, out, '--no-audio']);

    const frames = { 'letter-drop': 0.4, 'iris-mid': 2.0, 'pill-in': 2.35, 'settled': 3.5 };
    fs.mkdirSync(SNAP, { recursive: true });
    const failures = [];
    const scores = [];
    for (const [name, t] of Object.entries(frames)) {
      const got = path.join(dir, `${name}.png`);
      run('ffmpeg', ['-v', 'error', '-y', '-ss', String(t), '-i', out, '-frames:v', '1', '-vf', 'scale=270:480', got]);
      const want = path.join(SNAP, `${name}.png`);
      if (process.env.UPDATE_SNAPSHOTS || !fs.existsSync(want)) {
        fs.copyFileSync(got, want);
        continue;
      }
      const r = run('ffmpeg', [
        '-v', 'info', '-i', got, '-i', want,
        '-lavfi', '[0:v]split[r0][y0];[1:v]split[r1][y1];[y0]format=yuv420p[ya];[y1]format=yuv420p[yb];[ya][yb]ssim;[r0][r1]psnr',
        '-f', 'null', '-',
      ]);
      const ssim = Number(/All:([\d.]+)/.exec(r.stderr)?.[1]);
      const psnrRaw = /average:([\d.]+|inf)/.exec(r.stderr)?.[1];
      const psnr = psnrRaw === 'inf' ? Infinity : Number(psnrRaw);
      scores.push(`${name}=ssim:${ssim.toFixed(4)}/psnr:${psnrRaw}`);
      if (!(ssim >= MIN_SSIM) || !(psnr >= MIN_PSNR)) {
        failures.push(`${name}: SSIM ${ssim} (< ${MIN_SSIM}) / PSNR ${psnrRaw} (< ${MIN_PSNR}) (got ${got})`);
      }
    }
    assert.equal(failures.length, 0, `${failures.join('; ')} | all: ${scores.join(', ')}`);
  } finally {
    if (!process.env.KEEP_TEST_OUTPUT) fs.rmSync(dir, { recursive: true, force: true });
  }
});
