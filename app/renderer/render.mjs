// Render capcut/plan.json to a finished MP4 with Remotion.
//
//   node render.mjs <capcut/plan.json> <out.mp4> [--draft] [--frames=0-89] [--concurrency=6] [--no-audio]
//
// --draft: the agent's demo, same full-size settings as the export, plus contact sheets
// demo_qa_*.jpg of the moments worth checking, written to the order's work/ folder.
// Media referenced by the plan is served from a local HTTP server bound to 127.0.0.1, only those files.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { withHeavySlot } from '../scripts/heavy-queue.mjs';
import { buildProps, MIME, mixAudio, planWarnings, prepareTracks, readTpl, runJobs } from './plan-props.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? (args.includes(`--${name}`) ? true : undefined);
const [planPath, outPath] = args.filter((a) => !a.startsWith('--'));
if (!planPath || !outPath) {
  console.error('Usage: node render.mjs <plan.json> <out.mp4> [--draft] [--frames=a-b] [--concurrency=n] [--no-audio]');
  process.exit(2);
}
const draft = Boolean(flag('draft'));
// Half the cores: the server also runs other work. An M4 has only 4 fast cores, and CapCut needs some of them.
const halfCores = Math.max(1, Math.floor(os.cpus().length / 2));
const defaultConcurrency = process.platform === 'darwin' ? Math.min(3, halfCores) : halfCores;

let t0 = Date.now();
const lap = (label) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${label}`);

const planBytes = fs.readFileSync(planPath);
const plan = JSON.parse(planBytes.toString('utf8'));
const tpl = readTpl(plan);
for (const line of planWarnings(plan)) console.log(`[WARN] ${line}`);

// Every file the page may load gets an opaque URL; nothing else is reachable.
const served = [];
const server = http.createServer((req, res) => {
  const m = /^\/f\/(\d+)/.exec(req.url ?? '');
  const file = m && served[Number(m[1])];
  if (!file) return res.writeHead(404).end();
  const size = fs.statSync(file).size;
  const headers = { 'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' };
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
  if (range) {
    const start = range[1] ? Number(range[1]) : size - Number(range[2]);
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': size });
  fs.createReadStream(file).pipe(res);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const port = server.address().port;
const urlOf = (file) => {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new Error(`Không thấy file: ${abs}`);
  let i = served.indexOf(abs);
  if (i < 0) i = served.push(abs) - 1;
  return `http://127.0.0.1:${port}/f/${i}${path.extname(abs).toLowerCase()}`;
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-render-'));
const render = async () => {
  t0 = Date.now();
  let wav = null;
  if (!flag('no-audio')) {
    wav = path.join(tmp, 'mix.wav');
    for (const line of await mixAudio(planPath, wav)) console.log(line);
    lap('audio mixed');
  }

  const { tracks, jobs } = await prepareTracks(plan, planPath, tpl);
  await runJobs(jobs);
  if (jobs.length) lap(`processed ${jobs.length} heavy clips to 1080p 30fps copies`);

  const inputProps = buildProps(plan, tracks, tpl, urlOf, wav);
  const serveUrl = await bundle({ entryPoint: path.join(HERE, 'src', 'index.ts') });
  lap('bundled');
  const composition = await selectComposition({ serveUrl, id: 'Plan', inputProps });
  const frames = flag('frames');
  let last = -1;
  // Written aside and moved into place when complete, so a stopped render never leaves a broken file.
  const part = `${outPath}.part.mp4`;
  await renderMedia({
    serveUrl,
    composition,
    inputProps,
    codec: 'h264',
    // The demo uses the export settings too, so what the order page plays is what gets delivered.
    videoBitrate: '12M',
    audioBitrate: '192k',
    outputLocation: part,
    concurrency: Number(flag('concurrency') ?? process.env.RENDER_CONCURRENCY) || defaultConcurrency,
    frameRange: typeof frames === 'string' ? frames.split('-').map(Number) : null,
    muted: !wav,
    onProgress: ({ progress }) => {
      const pct = Math.floor(progress * 10) * 10;
      if (pct !== last) {
        last = pct;
        lap(`render ${pct}%`);
      }
    },
  });
  fs.renameSync(part, outPath);
  lap(`done: ${path.resolve(outPath)} (${(fs.statSync(outPath).size / 1e6).toFixed(1)} MB)`);

  if (draft) {
    const planDir = path.dirname(path.resolve(planPath));
    const workDir = path.basename(planDir) === 'capcut' ? path.join(path.dirname(planDir), 'work') : path.dirname(path.resolve(outPath));
    const python = path.join(APP, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const fallbackPy = process.platform === 'win32' ? 'python' : 'python3';
    // Not spawnSync: the queue ticket must keep being touched meanwhile.
    const report = await new Promise((ok, fail) => {
      execFile(fs.existsSync(python) ? python : fallbackPy, [path.join(APP, 'scripts', 'preprocess', 'qa_frames.py'), path.resolve(planPath), path.resolve(outPath)], {
        cwd: workDir, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' }, windowsHide: true, maxBuffer: 16 << 20,
      }, (err, stdout, stderr) => (err ? fail(new Error(`Tạo ảnh kiểm duyệt lỗi: ${stderr.slice(-500) || err.message}`)) : ok(stdout)));
    });
    process.stdout.write(report);
    // Which plan this demo shows: the server compares it to spot edits made after the last render (demoIsStale).
    if (!frames) fs.writeFileSync(path.join(workDir, 'demo_plan.sha256'), createHash('sha256').update(planBytes).digest('hex'));
  }
};
try {
  await withHeavySlot('render', render);
} finally {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
