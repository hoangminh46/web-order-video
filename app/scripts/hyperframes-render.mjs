// Renders a HyperFrames HTML/GSAP project to a 30fps MP4 (full-screen) or transparent WebM overlay.
//
//   node scripts/hyperframes-render.mjs <projectDir> <outputFile> [--mode=full|transparent] [--fps=30] [--skip-check]
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withHeavySlot } from './heavy-queue.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HYPERFRAMES_BIN = path.join(APP_ROOT, 'node_modules', 'hyperframes', 'bin', 'hyperframes.mjs');

// Not spawnSync: the queue ticket must keep being touched meanwhile.
const runNode = (args, options) => new Promise((ok) => {
  execFile(process.execPath, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 16 << 20, ...options }, (err, stdout, stderr) => {
    ok({ status: err ? err.code ?? err.signal ?? 1 : 0, stdout, stderr });
  });
});

export async function renderHyperframes({ projectDir, outputFile, mode = 'full', fps = 30, skipCheck = false, bin = HYPERFRAMES_BIN } = {}) {
  const dir = path.resolve(projectDir);
  const out = path.resolve(outputFile);
  if (!fs.existsSync(bin)) {
    throw new Error('Chưa cài HyperFrames. Chạy cài đặt lại (Cai-dat.bat / Cai-dat.command).');
  }
  if (!fs.existsSync(path.join(dir, 'index.html'))) {
    throw new Error(`Không thấy index.html trong ${dir}`);
  }
  const transparent = mode === 'transparent' || path.extname(out).toLowerCase() === '.webm';
  const format = transparent ? 'webm' : 'mp4';
  fs.mkdirSync(path.dirname(out), { recursive: true });

  // Strip APP_* env vars from app/.env so HyperFrames does not warn about unknown project env keys.
  const env = { ...process.env, HYPERFRAMES_TELEMETRY: '0' };

  if (!skipCheck) {
    // --no-craft skips "silent film" warnings on mute B-roll/overlays; --no-contrast avoids false hits on empty alpha.
    const check = await runNode([bin, 'check', dir, '--no-craft', '--no-contrast', '--no-cache'], { cwd: dir, env, timeout: 120_000 });
    if (check.stdout) process.stdout.write(check.stdout);
    if (check.stderr) process.stderr.write(check.stderr);
    if (check.status !== 0) {
      throw new Error(`HyperFrames check báo lỗi (mã ${check.status}): ${(check.stderr || check.stdout || '').slice(-600)}`);
    }
  }

  const ext = `.${format}`;
  const part = `${out}.part${ext}`;
  fs.rmSync(part, { force: true });
  // Always --workers 1: parallel workers in HyperFrames can disagree on brightness and flicker frame-to-frame.
  const args = [
    bin, 'render', dir,
    '--format', format,
    '--fps', String(fps),
    '--workers', '1',
    '--output', part,
  ];
  const res = await runNode(args, { cwd: dir, env, timeout: 300_000 });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  if (res.status !== 0 || !fs.existsSync(part) || fs.statSync(part).size === 0) {
    fs.rmSync(part, { force: true });
    throw new Error(`HyperFrames render thất bại (mã ${res.status}): ${(res.stderr || res.stdout || '').slice(-600)}`);
  }
  fs.renameSync(part, out);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? (args.includes(`--${name}`) ? true : undefined);
  const [projectDir, outputFile] = args.filter((a) => !a.startsWith('--'));
  if (!projectDir || !outputFile) {
    console.error('Usage: node hyperframes-render.mjs <projectDir> <outputFile> [--mode=full|transparent] [--fps=30] [--skip-check]');
    process.exit(2);
  }
  try {
    const out = await withHeavySlot('render', () => renderHyperframes({
      projectDir,
      outputFile,
      mode: flag('mode') === 'transparent' ? 'transparent' : 'full',
      fps: Number(flag('fps')) || 30,
      skipCheck: Boolean(flag('skip-check')),
    }));
    console.log(`Rendered: ${out} (${(fs.statSync(out).size / 1e6).toFixed(2)} MB)`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
