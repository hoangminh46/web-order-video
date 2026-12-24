import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { heavyWait, lowPriority, watchHeavy } from '../scripts/heavy-queue.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENV_PY = path.join(APP_ROOT, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const PYTHON = fs.existsSync(VENV_PY) ? VENV_PY : (process.platform === 'win32' ? 'python' : 'python3');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-queue-'));
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
let n = 0;

beforeEach(() => {
  process.env.HEAVY_QUEUE_DIR = path.join(root, String(n += 1));
  process.env.HEAVY_SHARED = '1';
  fs.mkdirSync(process.env.HEAVY_QUEUE_DIR);
});
after(() => {
  delete process.env.HEAVY_QUEUE_DIR;
  delete process.env.HEAVY_SHARED;
  fs.rmSync(root, { recursive: true, force: true });
});

// Each job reports when it held its slot, from its own process like the real tools.
function job(lang, kind, holdMs, owner = '') {
  const [bin, args] = lang === 'node'
    ? [process.execPath, ['--input-type=module', '-e', `import { withHeavySlot } from ${JSON.stringify(pathToFileURL(path.join(APP_ROOT, 'scripts', 'heavy-queue.mjs')).href)};
await withHeavySlot('${kind}', async () => { const s = Date.now(); await new Promise((r) => setTimeout(r, ${holdMs})); console.log(JSON.stringify([s, Date.now()])); });`]]
    : [PYTHON, ['-c', `import json, sys, time
sys.path.insert(0, ${JSON.stringify(path.join(APP_ROOT, 'scripts', 'preprocess'))})
from heavy_queue import heavy_slot
with heavy_slot("${kind}"):
    s = time.time()
    time.sleep(${holdMs / 1000})
    print(json.dumps([s * 1000, time.time() * 1000]))`]];
  const child = spawn(bin, args, { env: { ...process.env, PYTHONUTF8: '1', HEAVY_OWNER: owner }, windowsHide: true });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  return new Promise((ok, fail) => {
    child.on('error', fail);
    child.on('close', (code) => (code === 0 ? ok({ span: JSON.parse(out), err }) : fail(new Error(err))));
  });
}
const overlaps = (a, b) => a.span[0] < b.span[1] && b.span[0] < a.span[1];

test('one heavy job at a time across Node and Python, and the one waiting says so', async () => {
  const jobs = await Promise.all([job('node', 'render', 700), job('python', 'transcribe', 700), job('node', 'transcribe', 700), job('python', 'render', 700)]);
  for (const [i, a] of jobs.entries()) for (const b of jobs.slice(i + 1)) assert.ok(!overlaps(a, b), JSON.stringify(jobs.map((j) => j.span)));
  assert.ok(jobs.filter((j) => /\[Hàng chờ\].*Không phải bị treo/.test(j.err)).length >= 3);
  assert.deepEqual(fs.readdirSync(process.env.HEAVY_QUEUE_DIR), []);
});

test('renders go before transcriptions, then the project that started first; a running job is not cut in on', async () => {
  const old = 'chat-1-1700000000000';
  const recent = 'chat-2-1700000009000';
  const running = job('python', 'transcribe', 4000, recent);
  for (let i = 0; i < 200 && !fs.readdirSync(process.env.HEAVY_QUEUE_DIR).some((f) => f.endsWith('.run')); i += 1) await sleep(20);
  // Queued worst first, half a second apart, so arrival order alone would give the reverse.
  const waiting = [];
  for (const args of [['node', 'transcribe', 100, recent], ['python', 'transcribe', 100, old], ['python', 'render', 100, recent], ['node', 'render', 100, old]]) {
    waiting.push(job(...args));
    await sleep(500);
  }
  const [first, ...rest] = await Promise.all([running, ...waiting]);
  const order = [first, ...rest.reverse()];
  for (let i = 1; i < order.length; i += 1) assert.ok(order[i - 1].span[1] <= order[i].span[0], JSON.stringify(order.map((j) => j.span)));
  assert.deepEqual(fs.readdirSync(process.env.HEAVY_QUEUE_DIR), []);
});

test('a machine with more memory runs one job of each kind together', async () => {
  process.env.HEAVY_SHARED = '0';
  const [render, whisper, whisper2] = await Promise.all([job('node', 'render', 3000), job('python', 'transcribe', 3000), job('node', 'transcribe', 300)]);
  assert.ok(overlaps(render, whisper) || overlaps(render, whisper2));
  assert.ok(!overlaps(whisper, whisper2));
});

test('the ticket of a killed job does not block the queue', async () => {
  const dead = path.join(process.env.HEAVY_QUEUE_DIR, '1000000000000-1-render-dead');
  fs.writeFileSync(dead, '');
  const old = new Date(Date.now() - 61_000);
  fs.utimesSync(dead, old, old);
  const [node, python] = await Promise.all([job('node', 'render', 10), job('python', 'render', 10)]);
  assert.ok(!node.err.includes('còn 2') && !python.err.includes('còn 2'));
});

test('waiting is reported per owner and does not use up its time limit', async () => {
  const dir = process.env.HEAVY_QUEUE_DIR;
  const ahead = path.join(dir, '1000000000000-1-transcribe-chat-1');
  fs.writeFileSync(ahead, '');
  fs.writeFileSync(`${ahead}.run`, '');
  fs.writeFileSync(path.join(dir, '1000000000001-2-render-chat-2'), '');
  assert.equal(heavyWait('chat-1'), null);
  assert.equal(heavyWait('chat-3'), null);
  assert.equal(heavyWait('chat-2'), 'Đang chờ tới lượt render, còn 1 việc nặng phía trước');
  const seen = [];
  let expired = 0;
  const started = Date.now();
  const watch = watchHeavy('chat-2', { onChange: (l) => seen.push(l), timeoutMs: 1500, onTimeout: () => { expired = Date.now() - started; } });
  await sleep(3200);
  assert.equal(expired, 0, 'still waiting: the clock is stopped');
  fs.rmSync(ahead);
  fs.rmSync(`${ahead}.run`);
  for (let i = 0; i < 100 && !expired; i += 1) await sleep(50);
  assert.ok(expired >= 3200, String(expired));
  assert.deepEqual(seen, ['Đang chờ tới lượt render, còn 1 việc nặng phía trước', null]);
  watch.stop();
  assert.deepEqual(fs.readdirSync(dir), [], 'stop() takes its tickets away');
});

test('work started by the server runs below normal priority, children included', async () => {
  const script = `const { spawnSync } = require('node:child_process');
setTimeout(() => process.stdout.write(spawnSync(process.execPath, ['-p', 'os.getPriority()'], { encoding: 'utf8' }).stdout), 300);`;
  const child = spawn(process.execPath, ['-e', script], { windowsHide: true });
  lowPriority(child);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  await new Promise((ok) => { child.on('close', ok); });
  assert.ok(Number(out) >= os.constants.priority.PRIORITY_BELOW_NORMAL, out);
});
