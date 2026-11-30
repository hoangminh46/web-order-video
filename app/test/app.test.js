import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { buildRevisionPrompt } from '../src/claude.js';
import { zaloUrl } from '../src/config.js';
import { openDb } from '../src/db.js';
import { estimateProgress } from '../src/worker.js';

const PASSWORD = 'test-password';
const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.js');
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STORYBOARD_PY = path.join(APP_ROOT, 'scripts', 'storyboard.py');
const PYTHON_BIN = [path.join(APP_ROOT, '.venv', 'Scripts', 'python.exe'), path.join(APP_ROOT, '.venv', 'bin', 'python')].find((p) => fs.existsSync(p)) ?? 'python';

let dataDir;
let base;
let server;
let close;
let cookie = '';

async function call(url, { method = 'GET', body, form, auth = true, appHeader = true } = {}) {
  const headers = {};
  if (appHeader) headers['x-app-request'] = '1';
  if (auth) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + url, {
    method,
    headers,
    body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const contentType = res.headers.get('content-type') || '';
  return { res, status: res.status, data: contentType.includes('json') ? await res.json() : await res.text() };
}

const createOrder = async (brief, source_paths = [dataDir]) => {
  const { status, data } = await call('/api/orders', { method: 'POST', body: { title: 'Order', brief, source_paths } });
  assert.equal(status, 201);
  return data;
};

async function waitForStatus(id, wanted) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const { data } = await call(`/api/orders/${id}`);
    if (data.status === wanted) return data;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`order ${id} never reached ${wanted}`);
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-order-'));
  const created = createApp({
    host: '127.0.0.1',
    port: 0,
    password: PASSWORD,
    dataDir,
    claudeBin: FAKE,
    allowedTools: 'Read,Write',
    orderTimeoutMs: 60_000,
    maxUploadBytes: 1024 * 1024,
  });
  close = created.close;
  await new Promise((resolve) => { server = created.app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('API rejects requests without a session', async () => {
  for (const url of ['/api/tasks', '/api/orders', '/api/styles']) {
    assert.equal((await call(url, { auth: false })).status, 401);
  }
});

test('login rejects a wrong password and accepts the right one', async () => {
  assert.equal((await call('/api/login', { method: 'POST', body: { password: 'nope' }, auth: false })).status, 401);
  const { status, res } = await call('/api/login', { method: 'POST', body: { password: PASSWORD }, auth: false });
  assert.equal(status, 200);
  const setCookie = res.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  cookie = setCookie.split(';')[0];
  assert.equal((await call('/api/me')).data.authenticated, true);
});

test('state-changing requests need the app header', async () => {
  const { status } = await call('/api/tasks', { method: 'POST', body: { title: 'x' }, appHeader: false });
  assert.equal(status, 403);
});

test('tasks can be created, updated and deleted', async () => {
  const created = await call('/api/tasks', { method: 'POST', body: { title: 'Quay video', priority: 'high', due_date: '2026-12-01' } });
  assert.equal(created.status, 201);
  assert.equal(created.data.status, 'todo');

  const updated = await call(`/api/tasks/${created.data.id}`, { method: 'PATCH', body: { status: 'done' } });
  assert.equal(updated.data.status, 'done');
  assert.equal(updated.data.title, 'Quay video');
  assert.equal(updated.data.due_date, '2026-12-01');

  assert.equal((await call('/api/tasks', { method: 'POST', body: { title: '  ' } })).status, 400);
  assert.equal((await call(`/api/tasks/${created.data.id}`, { method: 'PATCH', body: { status: 'nope' } })).status, 400);
  assert.equal((await call(`/api/tasks/${created.data.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await call(`/api/tasks/${created.data.id}`, { method: 'DELETE' })).status, 404);
});

test('an order rejects source paths that do not exist or are relative', async () => {
  const missing = await call('/api/orders', { method: 'POST', body: { title: 'x', source_paths: [path.join(dataDir, 'missing.mp4')] } });
  assert.equal(missing.status, 400);
  const relative = await call('/api/orders', { method: 'POST', body: { title: 'x', source_paths: ['clip.mp4'] } });
  assert.equal(relative.status, 400);
});

test('an order does not run until approved, then produces downloadable output', async () => {
  const sourceFile = path.join(dataDir, 'nguon.mp4');
  fs.writeFileSync(sourceFile, 'source');
  const order = await createOrder('MODE_OK cắt 60 giây', [sourceFile]);
  const dir = path.join(dataDir, 'orders', String(order.id));

  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await call(`/api/orders/${order.id}`)).data.status, 'pending');
  assert.equal(fs.existsSync(path.join(dir, 'prompt.txt')), false);

  assert.equal((await call(`/api/orders/${order.id}/approve`, { method: 'POST' })).status, 200);
  const finished = await waitForStatus(order.id, 'done');
  assert.equal(finished.result_text, 'Đã xong order');
  assert.match(finished.log, /Đang edit/);
  const listed = (await call('/api/orders')).data.find((o) => o.id === order.id);
  assert.equal(listed.demo.path, 'sub/ket-qua.mp4');
  assert.deepEqual(finished.outputs.map(({ modified, ...file }) => file), [{ path: 'sub/ket-qua.mp4', size: 10, isVideo: true }]);

  const prompt = fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8');
  assert.ok(prompt.includes(sourceFile));
  assert.ok(prompt.includes('cắt 60 giây'));
  assert.ok(prompt.includes(path.join(dir, 'output')));
  assert.ok(prompt.includes('--workers 1'));
  const args = JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8'));
  assert.ok(args.includes(dataDir));
  assert.ok(args.includes('--dangerously-skip-permissions'));
  assert.ok(!args.includes('--allowedTools'));

  const download = await call(`/api/orders/${order.id}/output?path=${encodeURIComponent('sub/ket-qua.mp4')}`);
  assert.equal(download.data, 'fake video');
  assert.match(download.res.headers.get('content-disposition'), /attachment/);

  assert.equal((await call(`/api/orders/${order.id}/approve`, { method: 'POST' })).status, 409);
});

test('output downloads cannot leave the output folder', async () => {
  const order = await createOrder('MODE_OK');
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  for (const attempt of ['../../../app.db', '..\\prompt.txt', '../prompt.txt', path.join(dataDir, 'app.db'), '']) {
    const { status } = await call(`/api/orders/${order.id}/output?path=${encodeURIComponent(attempt)}`);
    assert.equal(status, 404, attempt);
  }
});

test('uploads keep Vietnamese names, reach the prompt and are limited to pending orders', async () => {
  const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'Upload' } });
  assert.equal((await call(`/api/orders/${order.id}/approve`, { method: 'POST' })).status, 400);

  const form = new FormData();
  form.append('files', new Blob(['video data']), 'clip gốc tiếng Việt.mp4');
  const uploaded = await call(`/api/orders/${order.id}/files`, { method: 'POST', form });
  assert.equal(uploaded.status, 201);
  assert.equal(uploaded.data.files[0].original_name, 'clip gốc tiếng Việt.mp4');
  assert.equal(uploaded.data.files[0].stored_path, undefined);

  await call(`/api/orders/${order.id}`, { method: 'PATCH', body: { brief: 'MODE_OK' } });
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  const prompt = fs.readFileSync(path.join(dataDir, 'orders', String(order.id), 'prompt.txt'), 'utf8');
  assert.ok(prompt.includes('clip gốc tiếng Việt.mp4'));

  const late = new FormData();
  late.append('files', new Blob(['x']), 'late.mp4');
  assert.equal((await call(`/api/orders/${order.id}/files`, { method: 'POST', form: late })).status, 409);
});

test('A-roll and B-roll stay separate in the prompt and B-roll folders are readable', async () => {
  const bDir = path.join(dataDir, 'broll');
  fs.mkdirSync(bDir, { recursive: true });
  const aFile = path.join(dataDir, 'a-roll.mp4');
  const bFile = path.join(bDir, 'b-roll.mp4');
  fs.writeFileSync(aFile, 'a');
  fs.writeFileSync(bFile, 'b');

  const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'AB', brief: 'MODE_OK', source_paths: [aFile], broll_paths: [bFile] } });
  assert.deepEqual(order.broll_paths, [bFile]);
  const form = new FormData();
  form.append('files', new Blob(['x']), 'chen-them.mp4');
  const uploaded = await call(`/api/orders/${order.id}/files?roll=b`, { method: 'POST', form });
  assert.equal(uploaded.data.files[0].roll, 'b');

  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  const dir = path.join(dataDir, 'orders', String(order.id));
  const prompt = fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8');
  const [aPart, bPart] = prompt.split('Nguồn B-roll');
  assert.ok(aPart.includes(aFile));
  assert.ok(bPart.includes(bFile) && bPart.includes('chen-them.mp4'));
  assert.ok(!aPart.includes(bFile));
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8')).includes(bDir));
});

test('an order with only B-roll cannot run', async () => {
  const bFile = path.join(dataDir, 'chi-b.mp4');
  fs.writeFileSync(bFile, 'b');
  const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'B', broll_paths: [bFile] } });
  assert.equal((await call(`/api/orders/${order.id}/approve`, { method: 'POST' })).status, 400);
});

test('B-roll with a voice recording runs and the voice reaches the prompt', async () => {
  const bFile = path.join(dataDir, 'canh-b.mp4');
  const vFile = path.join(dataDir, 'giong-doc.wav');
  fs.writeFileSync(bFile, 'b');
  fs.writeFileSync(vFile, 'v');
  const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'BV', brief: 'MODE_OK', broll_paths: [bFile], voice_paths: [vFile] } });
  assert.deepEqual(order.voice_paths, [vFile]);
  const form = new FormData();
  form.append('files', new Blob(['x']), 'doc-them.m4a');
  assert.equal((await call(`/api/orders/${order.id}/files?roll=v`, { method: 'POST', form })).data.files[0].roll, 'v');

  assert.equal((await call(`/api/orders/${order.id}/approve`, { method: 'POST' })).status, 200);
  await waitForStatus(order.id, 'done');
  const prompt = fs.readFileSync(path.join(dataDir, 'orders', String(order.id), 'prompt.txt'), 'utf8');
  const voicePart = prompt.split('Nguồn giọng đọc')[1];
  assert.ok(voicePart.includes(vFile) && voicePart.includes('doc-them.m4a'));
  assert.ok(voicePart.includes('chỉ B-roll + giọng đọc'));
});

test('a voice recording without B-roll cannot run', async () => {
  const vFile = path.join(dataDir, 'chi-giong.wav');
  fs.writeFileSync(vFile, 'v');
  const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'V', voice_paths: [vFile] } });
  assert.equal((await call(`/api/orders/${order.id}/approve`, { method: 'POST' })).status, 400);
});

test('an upload over the size limit is rejected', async () => {
  const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'Big' } });
  const form = new FormData();
  form.append('files', new Blob([Buffer.alloc(1024 * 1024 + 1)]), 'big.mp4');
  const { status } = await call(`/api/orders/${order.id}/files`, { method: 'POST', form });
  assert.equal(status, 400);
  assert.equal((await call(`/api/orders/${order.id}`)).data.files.length, 0);
});

test('a crash marks the order failed and the queue moves on', async () => {
  const crash = await createOrder('MODE_CRASH');
  const next = await createOrder('MODE_OK');
  await call(`/api/orders/${crash.id}/approve`, { method: 'POST' });
  await call(`/api/orders/${next.id}/approve`, { method: 'POST' });
  const failed = await waitForStatus(crash.id, 'failed');
  assert.match(failed.error, /mã lỗi 3/);
  assert.match(failed.log, /fake crash/);
  await waitForStatus(next.id, 'done');

  const reopened = await call(`/api/orders/${crash.id}/reopen`, { method: 'POST' });
  assert.equal(reopened.data.status, 'pending');
});

test('permission denials are reported on the order', async () => {
  const order = await createOrder('MODE_DENIED');
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  const finished = await waitForStatus(order.id, 'done');
  assert.deepEqual(finished.denials, [{ tool: 'Bash', input: 'rm -rf x' }]);
});

test('a running order can be cancelled but not deleted', async () => {
  const order = await createOrder('MODE_HANG');
  const queued = await createOrder('MODE_OK');
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'running');
  assert.equal((await call(`/api/orders/${order.id}`, { method: 'DELETE' })).status, 409);

  await call(`/api/orders/${queued.id}/approve`, { method: 'POST' });
  assert.equal((await call(`/api/orders/${queued.id}/cancel`, { method: 'POST' })).data.status, 'cancelled');

  await call(`/api/orders/${order.id}/cancel`, { method: 'POST' });
  await waitForStatus(order.id, 'cancelled');
});

test('a chat message continues the same Claude session and keeps the first report', async () => {
  const order = await createOrder('MODE_OK bản đầu');
  const dir = path.join(dataDir, 'orders', String(order.id));
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');

  const sent = await call(`/api/orders/${order.id}/messages`, { method: 'POST', body: { text: 'phụ đề to hơn' } });
  assert.equal(sent.status, 201);
  const finished = await waitForStatus(order.id, 'done');

  const args = JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8'));
  assert.equal(args[args.indexOf('--resume') + 1], 'fake-session-1');
  assert.ok(args.includes('--dangerously-skip-permissions'));
  const prompt = fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8');
  assert.ok(prompt.includes('phụ đề to hơn'));
  assert.ok(!prompt.includes('bản đầu'));
  assert.ok(prompt.includes('Không tạo project mới'));
  assert.ok(prompt.includes('--workers 1'));

  assert.equal(finished.result_text, 'Đã xong order');
  assert.deepEqual(finished.messages.map((m) => [m.role, m.text]), [['user', 'phụ đề to hơn'], ['claude', 'Đã sửa xong']]);
  assert.deepEqual(finished.outputs.map((file) => file.path), ['sub/ket-qua.mp4']);
  assert.equal((await call(`/api/orders/${order.id}/output?path=${encodeURIComponent('sub/ket-qua.mp4')}`)).data, 'fake video v2');
  assert.match(finished.log, /\[Claude đã khởi động\][\s\S]*\[Claude đã khởi động\]/);

  await call(`/api/orders/${order.id}/messages`, { method: 'POST', body: { text: 'lần hai' } });
  await waitForStatus(order.id, 'done');
  const again = JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8'));
  assert.equal(again[again.indexOf('--resume') + 1], 'fake-session-2');
});

test('chat only works once an order has run and is not busy', async () => {
  const order = await createOrder('MODE_OK');
  const send = (id, value = 'sửa') => call(`/api/orders/${id}/messages`, { method: 'POST', body: { text: value } });
  assert.equal((await send(order.id)).status, 409);

  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  assert.equal((await send(order.id, '   ')).status, 400);

  assert.equal((await send(order.id, 'MODE_HANG')).status, 201);
  await waitForStatus(order.id, 'running');
  assert.equal((await send(order.id)).status, 409);
  await call(`/api/orders/${order.id}/cancel`, { method: 'POST' });
  const cancelled = await waitForStatus(order.id, 'cancelled');
  assert.ok(cancelled.session_id);

  assert.equal((await send(order.id)).status, 201);
  await waitForStatus(order.id, 'done');
});

test('a lost Claude session fails once, then the next message starts a new session', async () => {
  const order = await createOrder('MODE_OK');
  const dir = path.join(dataDir, 'orders', String(order.id));
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');

  await call(`/api/orders/${order.id}/messages`, { method: 'POST', body: { text: 'MODE_LOST_SESSION' } });
  const failed = await waitForStatus(order.id, 'failed');
  assert.match(failed.error, /không còn/);
  assert.equal(failed.session_id, null);

  await call(`/api/orders/${order.id}/messages`, { method: 'POST', body: { text: 'thử lại' } });
  await waitForStatus(order.id, 'done');
  assert.ok(!JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8')).includes('--resume'));
  assert.ok(fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8').includes('thử lại'));
});

test('timeline marks are checked, sent as one feedback message and then cleared', async () => {
  const order = await createOrder('MODE_OK');
  const dir = path.join(dataDir, 'orders', String(order.id));
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  const file = 'sub/ket-qua.mp4';
  const mark = (body) => call(`/api/orders/${order.id}/marks`, { method: 'POST', body });

  assert.equal((await mark({ path: '../prompt.txt', start: 1, text: 'x' })).status, 400);
  assert.equal((await mark({ path: file, start: -1, text: 'x' })).status, 400);
  assert.equal((await mark({ path: file, start: 'abc', text: 'x' })).status, 400);
  assert.equal((await mark({ path: file, start: 5, end: 4, text: 'x' })).status, 400);
  assert.equal((await mark({ path: file, start: 5, text: '  ' })).status, 400);
  assert.equal((await call(`/api/orders/${order.id}/marks/send`, { method: 'POST', body: { path: file } })).status, 400);

  assert.equal((await mark({ path: file, start: 12.46, end: 15, text: 'cắt nhanh hơn' })).status, 201);
  const removed = await mark({ path: file, start: 20, text: 'bỏ' });
  assert.equal((await mark({ path: file, start: 3.2, text: 'chữ to hơn' })).status, 201);
  assert.equal((await call(`/api/orders/${order.id}/marks/${removed.data.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await call(`/api/orders/${order.id}/marks/${removed.data.id}`, { method: 'DELETE' })).status, 404);
  assert.deepEqual((await call(`/api/orders/${order.id}`)).data.marks.map((m) => m.text), ['chữ to hơn', 'cắt nhanh hơn']);

  assert.equal((await call(`/api/orders/${order.id}/marks/send`, { method: 'POST', body: { path: file } })).status, 201);
  const finished = await waitForStatus(order.id, 'done');
  const expected = `Feedback theo mốc thời gian trên file ${file}:\n- 0:03.2: chữ to hơn\n- 0:12.4 đến 0:15.0: cắt nhanh hơn`;
  assert.equal(finished.messages[0].text, expected);
  assert.ok(fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8').includes(expected));
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8')).includes('--resume'));
  assert.deepEqual(finished.marks, []);
});

test('a mark can be corrected before it is sent', async () => {
  const order = await createOrder('MODE_OK');
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  const { data: { id } } = await call(`/api/orders/${order.id}/marks`, { method: 'POST', body: { path: 'sub/ket-qua.mp4', start: 2, end: 4, text: 'cũ' } });
  const edit = (body) => call(`/api/orders/${order.id}/marks/${id}`, { method: 'PATCH', body });
  const current = async () => (await call(`/api/orders/${order.id}`)).data.marks[0];

  assert.equal((await edit({ text: 'mới' })).status, 200);
  assert.deepEqual([(await current()).text, (await current()).start_seconds, (await current()).end_seconds], ['mới', 2, 4]);
  assert.equal((await edit({ end: 6.5 })).status, 200);
  assert.equal((await current()).end_seconds, 6.5);
  assert.equal((await edit({ start: 7 })).status, 400);
  assert.equal((await edit({ text: '  ' })).status, 400);
  assert.equal((await edit({ start: -1 })).status, 400);
  assert.equal((await edit({ end: null })).status, 200);
  assert.equal((await current()).end_seconds, null);
  assert.equal((await call(`/api/orders/${order.id}/marks/999999`, { method: 'PATCH', body: { text: 'x' } })).status, 404);
});

test('marks stay when the order is busy and are dropped when starting over', async () => {
  const order = await createOrder('MODE_OK');
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  const file = 'sub/ket-qua.mp4';
  await call(`/api/orders/${order.id}/marks`, { method: 'POST', body: { path: file, start: 1, text: 'giữ lại' } });

  await call(`/api/orders/${order.id}/messages`, { method: 'POST', body: { text: 'MODE_HANG' } });
  await waitForStatus(order.id, 'running');
  assert.equal((await call(`/api/orders/${order.id}/marks/send`, { method: 'POST', body: { path: file } })).status, 409);
  assert.equal((await call(`/api/orders/${order.id}`)).data.marks.length, 1);
  await call(`/api/orders/${order.id}/cancel`, { method: 'POST' });
  await waitForStatus(order.id, 'cancelled');

  await call(`/api/orders/${order.id}/reopen`, { method: 'POST' });
  assert.deepEqual((await call(`/api/orders/${order.id}`)).data.marks, []);
});

test('sessions list every run with its session, usage and what it was asked', async () => {
  const session = async (id) => (await call('/api/sessions')).data.find((item) => item.id === id);
  const order = await createOrder('MODE_OK');
  assert.equal(await session(order.id), undefined);

  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  await call(`/api/orders/${order.id}/messages`, { method: 'POST', body: { text: 'nhạc nhỏ lại' } });
  await waitForStatus(order.id, 'done');

  const item = await session(order.id);
  assert.equal(item.session_id, 'fake-session-2');
  assert.equal(item.activity, '');
  assert.deepEqual(item.runs.map((run) => [run.kind, run.request, run.status, run.session_id, run.model, run.tokens, run.cost_usd]), [
    ['revision', 'nhạc nhỏ lại', 'done', 'fake-session-2', 'fake-model', 100, 0.25],
    ['first', '', 'done', 'fake-session-1', 'fake-model', 100, 0.5],
  ]);
  // The fake CLI leaves no session file behind, and a command for a missing session would only fail.
  assert.equal(item.resume_command, null);
});

test('sessions show the running step and queue position, and stopping is recorded', async () => {
  const session = async (id) => (await call('/api/sessions')).data.find((item) => item.id === id);
  const running = await createOrder('MODE_HANG');
  const queued = await createOrder('MODE_OK');
  await call(`/api/orders/${running.id}/approve`, { method: 'POST' });
  await waitForStatus(running.id, 'running');
  await call(`/api/orders/${queued.id}/approve`, { method: 'POST' });

  const deadline = Date.now() + 10_000;
  while (!(await session(running.id)).activity && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await session(running.id)).activity, 'Đang edit');
  assert.equal((await session(queued.id)).queue_position, 1);
  assert.equal((await session(running.id)).resume_command, null);

  assert.equal((await call(`/api/orders/${queued.id}/cancel`, { method: 'POST' })).status, 200);
  assert.deepEqual((await session(queued.id)), undefined);
  await call(`/api/orders/${running.id}/cancel`, { method: 'POST' });
  await waitForStatus(running.id, 'cancelled');
  assert.equal((await session(running.id)).runs[0].status, 'cancelled');
});

test('a run left unfinished by a restart is marked failed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-order-'));
  const db = openDb(dir);
  const { lastInsertRowid } = db.prepare(`INSERT INTO orders (title, status, started_at) VALUES ('x', 'running', datetime('now'))`).run();
  db.prepare(`INSERT INTO order_runs (order_id, kind) VALUES (?, 'first')`).run(lastInsertRowid);
  db.close();

  const restarted = createApp({ password: 'x', dataDir: dir, claudeBin: FAKE, allowedTools: 'Read', orderTimeoutMs: 1000, maxUploadBytes: 1024 });
  restarted.close();
  const check = openDb(dir);
  assert.equal(check.prepare('SELECT status FROM order_runs').get().status, 'failed');
  check.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('starting over forgets the chat and the Claude session', async () => {
  const order = await createOrder('MODE_OK');
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  await call(`/api/orders/${order.id}/messages`, { method: 'POST', body: { text: 'sửa' } });
  await waitForStatus(order.id, 'done');

  await call(`/api/orders/${order.id}/reopen`, { method: 'POST' });
  const reopened = (await call(`/api/orders/${order.id}`)).data;
  assert.equal(reopened.session_id, null);
  assert.deepEqual(reopened.messages, []);

  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  const args = JSON.parse(fs.readFileSync(path.join(dataDir, 'orders', String(order.id), 'args.json'), 'utf8'));
  assert.ok(!args.includes('--resume'));
});

test('a storyboard review order stops for approval, takes feedback, then builds in the same session', async () => {
  const { data: order } = await call('/api/orders', {
    method: 'POST',
    body: { title: 'Order', brief: 'MODE_STORYBOARD', source_paths: [dataDir], glossary: 'VF-1862', storyboard_review: true },
  });
  const dir = path.join(dataDir, 'orders', String(order.id));
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });

  const waiting = await waitForStatus(order.id, 'storyboard');
  assert.equal(waiting.storyboard_status, 'waiting');
  assert.equal(waiting.storyboard.message, 'Bồn cầu tiết kiệm nước');
  assert.equal(waiting.storyboard.check.ok, true);
  assert.equal(waiting.result_text, 'Kịch bản: 1 nhịp');
  const first = fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8');
  assert.ok(first.includes('DỪNG SAU KỊCH BẢN'));
  assert.ok(first.includes('VF-1862'));
  assert.equal((await call(`/api/orders/${order.id}/messages`, { method: 'POST', body: { text: 'x' } })).status, 409);

  assert.equal((await call(`/api/orders/${order.id}/storyboard`, { method: 'POST', body: { approve: false, text: '' } })).status, 400);
  await call(`/api/orders/${order.id}/storyboard`, { method: 'POST', body: { approve: false, text: 'hook mạnh hơn' } });
  await waitForStatus(order.id, 'storyboard');
  const fix = fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8');
  assert.ok(fix.includes('hook mạnh hơn'));
  assert.ok(fix.includes('DỪNG SAU KỊCH BẢN'));

  await call(`/api/orders/${order.id}/storyboard`, { method: 'POST', body: { approve: true, text: 'nhạc vui' } });
  const built = await waitForStatus(order.id, 'done');
  const build = fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8');
  assert.ok(build.includes('Kịch bản đã được duyệt. Ghi chú thêm: nhạc vui'));
  assert.ok(!build.includes('DỪNG SAU KỊCH BẢN'));
  const args = JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8'));
  assert.ok(args.includes('--resume'));
  assert.equal(built.storyboard_status, 'built');
  assert.deepEqual(built.outputs.map((file) => file.path), ['sub/ket-qua.mp4']);
  assert.deepEqual(built.messages.map((m) => m.role), ['user', 'claude', 'user', 'claude']);
});

test('a storyboard review order fails when the storyboard check did not pass', async () => {
  const { data: order } = await call('/api/orders', {
    method: 'POST',
    body: { title: 'Order', brief: 'MODE_STORYBOARD MODE_BAD_STORYBOARD', source_paths: [dataDir], storyboard_review: true },
  });
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  const failed = await waitForStatus(order.id, 'failed');
  assert.match(failed.error, /storyboard\.py/);
});

test('storyboard.py rejects a line that differs from the transcript and a shot from an unusable part', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'storyboard-'));
  const write = (name, value) => {
    fs.mkdirSync(path.dirname(path.join(work, name)), { recursive: true });
    fs.writeFileSync(path.join(work, name), JSON.stringify(value));
  };
  write('clips.json', [{ name: 'a.mp4', path: 'missing.mp4', offset: 0, src: 0, dur: 6 }]);
  write('transcript.json', [{ s: 0, e: 3, t: 'bồn cầu VF-1862 tiết kiệm nước', w: [
    { w: 'bồn', s: 0, e: 0.4 }, { w: 'cầu', s: 0.4, e: 0.8 }, { w: 'VF-1862', s: 0.8, e: 1.6 }, { w: 'tiết', s: 1.6, e: 2 }, { w: 'kiệm', s: 2, e: 2.4 }, { w: 'nước', s: 2.4, e: 3 },
  ] }]);
  write('broll/catalog.json', [{ i: 0, f: 'b.mp4', path: 'missing-b.mp4', dur: 4 }]);
  write('broll_index.json', [{ clip: 0, summary: 'vòi sen', segments: [{ s: 0, e: 2, desc: 'cận vòi sen', ok: true }, { s: 2, e: 4, desc: 'rung', ok: false }] }]);
  const beat = { role: 'hook', s: 0, e: 3, line: 'máy giặt giá rẻ bất ngờ', intent: 'mở đầu', shots: [{ clip: 0, s: 2.2, e: 3.8, why: 'cận sản phẩm' }] };
  write('storyboard.json', { message: 'tiết kiệm nước', beats: [beat] });

  const run = () => spawnSync(PYTHON_BIN, [STORYBOARD_PY], { cwd: work, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
  const bad = run();
  assert.equal(bad.status, 1, bad.stderr);
  assert.match(bad.stdout, /does not match what is said/);
  assert.match(bad.stdout, /outside the parts broll_index marks ok/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(work, 'storyboard_check.json'), 'utf8')).ok, false);

  const shot = [{ clip: 0, s: 0.2, e: 1.8, why: 'cận sản phẩm' }];
  const hook = { role: 'hook', s: 0, e: 0.8, line: 'bồn cầu', intent: 'mở đầu', shots: shot };
  const body = { role: 'detail', s: 0.8, e: 1.6, line: 'VF-1862', intent: 'mã', shots: shot };
  const recap = { role: 'recap', s: 1.6, e: 2.4, line: 'tiết kiệm', intent: 'chốt', shots: shot };
  const cta = { role: 'cta', s: 2.4, e: 3, line: 'nước', intent: 'kêu gọi', shots: shot };

  write('storyboard.json', { message: 'tiết kiệm nước', beats: [hook, recap, body] });
  const disordered = run();
  assert.equal(disordered.status, 1);
  assert.match(disordered.stdout, /last beat is not a cta/);
  assert.match(disordered.stdout, /recap sums up points the viewer has not heard yet/);

  write('storyboard.json', { message: 'tiết kiệm nước', beats: [hook, body, { ...cta, s: 1.2 }] });
  assert.match(run().stdout, /reuses audio already in beat 2/);

  // Play order differs from the raw clock (the voice-over sits after the A-roll), which is allowed.
  write('storyboard.json', { message: 'tiết kiệm nước', beats: [{ ...hook, s: 2.4, e: 3, line: 'nước' }, body, recap, { ...cta, s: 0, e: 0.8, line: 'bồn cầu' }] });
  const good = run();
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /STORYBOARD OK/);
  fs.rmSync(work, { recursive: true, force: true });
});

test('installed skill SKILL.md path reaches the runner prompt without stopping', async () => {
  const styles = (await call('/api/styles')).data;
  assert.ok(styles.auto);
  assert.ok(styles['bltk-style1']);
  assert.equal(styles['video-shotcraft'], undefined, 'uninstalled hardcoded styles are no longer shown');

  const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'Quảng cáo', style: 'bltk-style1', brief: 'MODE_OK', source_paths: [dataDir] } });
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  const prompt = fs.readFileSync(path.join(dataDir, 'orders', String(order.id), 'prompt.txt'), 'utf8');
  assert.ok(prompt.includes('`bltk-style1`'));
  assert.ok(prompt.includes('SKILL.md'));
});

test('progress follows what Claude reports, never moves back, and starts over for a revision', async () => {
  const order = await createOrder('MODE_HANG');
  assert.equal(order.progress, 0);
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  const deadline = Date.now() + 10_000;
  let current = {};
  while (current.progress !== 40 && Date.now() < deadline) current = (await call(`/api/orders/${order.id}`)).data;
  assert.equal(current.progress, 40);
  assert.equal(current.progress_label, 'Ghép video');
  assert.ok(!current.log.includes('TIEN_DO'));
  assert.ok(fs.readFileSync(path.join(dataDir, 'orders', String(order.id), 'prompt.txt'), 'utf8').includes('[TIEN_DO 40% | Ghép video]'));
  await call(`/api/orders/${order.id}/cancel`, { method: 'POST' });
  assert.equal((await waitForStatus(order.id, 'cancelled')).progress, 40);

  const finished = await createOrder('MODE_OK');
  await call(`/api/orders/${finished.id}/approve`, { method: 'POST' });
  const done = await waitForStatus(finished.id, 'done');
  assert.equal(done.progress, 100);
  assert.equal(done.progress_label, null);

  const sent = await call(`/api/orders/${finished.id}/messages`, { method: 'POST', body: { text: 'MODE_HANG' } });
  assert.ok(sent.data.progress < 100);
  await waitForStatus(finished.id, 'running');
  await call(`/api/orders/${finished.id}/cancel`, { method: 'POST' });
  await waitForStatus(finished.id, 'cancelled');
  await call(`/api/orders/${finished.id}/reopen`, { method: 'POST' });
  assert.equal((await call(`/api/orders/${finished.id}`)).data.progress, 0);
});

test('the time estimate rises steadily and never claims to be finished', () => {
  assert.equal(estimateProgress(0, 1000), 0);
  let previous = 0;
  for (const elapsed of [100, 500, 1000, 2000, 5000, 60_000, 3_600_000]) {
    const value = estimateProgress(elapsed, 1000);
    assert.ok(value >= previous, String(elapsed));
    assert.ok(value <= 95, String(elapsed));
    previous = value;
  }
  assert.equal(previous, 95);
  assert.ok(estimateProgress(1000, 1000) > 50 && estimateProgress(1000, 1000) < 90);
});

test('a silent run keeps climbing on its own, and Claude reporting more wins', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-order-'));
  const source = path.join(dir, 'nguon.mp4');
  fs.writeFileSync(source, 'x');
  const created = createApp({ password: 'x', dataDir: dir, claudeBin: FAKE, allowedTools: 'Read', orderTimeoutMs: 60_000, maxUploadBytes: 1024, expectedRunMs: 300, progressTickMs: 20 });
  const plain = await new Promise((resolve) => { const s = created.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${plain.address().port}/api`;
  const headers = { 'x-app-request': '1', 'content-type': 'application/json' };
  const login = await fetch(`${url}/login`, { method: 'POST', headers, body: JSON.stringify({ password: 'x' }) });
  headers.cookie = login.headers.getSetCookie()[0].split(';')[0];
  const post = (p, body) => fetch(`${url}${p}`, { method: 'POST', headers, body: JSON.stringify(body ?? {}) });

  const order = await (await post('/orders', { title: 'Im lặng', brief: 'MODE_HANG', source_paths: [source] })).json();
  await post(`/orders/${order.id}/approve`);
  const seen = [];
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && !(seen.at(-1) >= 90)) {
    seen.push((await (await fetch(`${url}/orders/${order.id}`, { headers })).json()).progress);
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.ok(seen.at(-1) >= 90, `reached ${seen.at(-1)}`);
  assert.ok(seen.at(-1) <= 95);
  assert.deepEqual(seen, [...seen].sort((a, b) => a - b));
  await post(`/orders/${order.id}/cancel`);
  await new Promise((r) => setTimeout(r, 300));
  created.close();
  await new Promise((resolve) => plain.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('a revision without a saved session repeats the original order in its prompt', () => {
  const order = { title: 'Cũ', style: 'auto', brief: 'cắt 60 giây', source_paths: '[]', broll_paths: '[]', session_id: null, result_text: 'báo cáo cũ' };
  const prompt = buildRevisionPrompt(order, [], 'out', 'nhạc nhỏ lại');
  for (const part of ['cắt 60 giây', 'báo cáo cũ', 'nhạc nhỏ lại']) assert.ok(prompt.includes(part));
  const resumed = buildRevisionPrompt({ ...order, session_id: 's' }, [], 'out', 'nhạc nhỏ lại');
  assert.ok(resumed.includes('nhạc nhỏ lại'));
  assert.ok(!resumed.includes('cắt 60 giây'));
});

test('an older database gains the chat columns', () => {
  const oldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-order-'));
  const old = new DatabaseSync(path.join(oldDir, 'app.db'));
  old.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, title TEXT NOT NULL, status TEXT)');
  old.close();
  const db = openDb(oldDir);
  const columns = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
  for (const column of ['session_id', 'pending_revision', 'broll_paths']) assert.ok(columns.includes(column), column);
  assert.ok(db.prepare('PRAGMA table_info(order_files)').all().some((c) => c.name === 'roll'));
  db.close();
  fs.rmSync(oldDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('the retired Google Drive table is removed from an older database', () => {
  const oldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-order-'));
  const old = new DatabaseSync(path.join(oldDir, 'app.db'));
  old.exec('CREATE TABLE order_links (id INTEGER PRIMARY KEY)');
  old.close();
  const db = openDb(oldDir);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'order_links'").get(), undefined);
  db.close();
  fs.rmSync(oldDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('deleting an order keeps the source files on the machine', async () => {
  const source = path.join(dataDir, 'giu-nguyen.mp4');
  fs.writeFileSync(source, 'keep');
  const order = await createOrder('MODE_OK', [source]);
  const dir = path.join(dataDir, 'orders', String(order.id));
  assert.equal((await call(`/api/orders/${order.id}`, { method: 'DELETE' })).status, 200);
  assert.equal(fs.existsSync(dir), false);
  assert.equal(fs.existsSync(source), true);
});

test('repeated wrong passwords lock the login, even for the right password', async () => {
  for (let i = 0; i < 5; i += 1) {
    await call('/api/login', { method: 'POST', body: { password: 'wrong' }, auth: false });
  }
  const { status, res } = await call('/api/login', { method: 'POST', body: { password: PASSWORD }, auth: false });
  assert.equal(status, 429);
  assert.ok(res.headers.get('retry-after'));
});

test('the Zalo contact accepts common phone formats and rejects anything else', () => {
  for (const value of ['0912345678', '091 234 5678', '0912.345.678', '+84912345678', '84912345678']) {
    assert.equal(zaloUrl(value), 'https://zalo.me/0912345678', value);
  }
  assert.equal(zaloUrl('https://zalo.me/g/abc123'), 'https://zalo.me/g/abc123');
  for (const value of [undefined, '', '123', 'javascript:alert(1)', 'https://evil.example/0912345678']) {
    assert.equal(zaloUrl(value), null, String(value));
  }
});

test('the contact is off until a number is configured', async () => {
  assert.deepEqual((await call('/api/contact')).data, { zalo: null });
  assert.equal((await call('/api/contact', { auth: false })).status, 401);
});

test('logout ends the session', async () => {
  assert.equal((await call('/api/logout', { method: 'POST' })).status, 200);
  assert.equal((await call('/api/tasks')).status, 401);
});

test('per-order AI runner supports claude, gemini (agy) and codex on the same server', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-order-runners-'));
  const source = path.join(dir, 'nguon.mp4');
  fs.writeFileSync(source, 'src');
  const fakeAgy = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-agy.js');
  const fakeCodex = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-codex.js');
  const created = createApp({
    password: 'x',
    dataDir: dir,
    runner: 'agy',
    claudeBin: FAKE,
    agyBin: fakeAgy,
    agyModel: 'Gemini 4 Hydrogen (High)',
    codexBin: fakeCodex,
    codexModel: 'gpt-5.4',
    allowedTools: 'Read,Write',
    orderTimeoutMs: 60_000,
    maxUploadBytes: 1024 * 1024,
  });
  const plain = await new Promise((resolve) => { const s = created.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${plain.address().port}/api`;
  const headers = { 'x-app-request': '1', 'content-type': 'application/json' };
  const login = await fetch(`${url}/login`, { method: 'POST', headers, body: JSON.stringify({ password: 'x' }) });
  headers.cookie = login.headers.getSetCookie()[0].split(';')[0];
  const reqJson = async (p, method = 'GET', body) => {
    const res = await fetch(`${url}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  const wait = async (id, wanted) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const { data } = await reqJson(`/orders/${id}`);
      if (data.status === wanted) return data;
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.fail(`order ${id} never reached ${wanted}`);
  };

  try {
    const runnersResp = await reqJson('/runners');
    assert.equal(runnersResp.status, 200);
    assert.equal(runnersResp.data.default, 'gemini');
    assert.deepEqual(Object.keys(runnersResp.data.runners), ['claude', 'gemini', 'codex']);

    const badRunner = await reqJson('/orders', 'POST', { title: 'Bad', runner: 'unknown', source_paths: [source] });
    assert.equal(badRunner.status, 400);

    // 1. Gemini (Antigravity) order
    const { data: gemOrder } = await reqJson('/orders', 'POST', { title: 'Gemini Order', runner: 'gemini', brief: 'cắt nhanh', source_paths: [source] });
    await reqJson(`/orders/${gemOrder.id}/approve`, 'POST', {});
    const gemDone = await wait(gemOrder.id, 'done');
    assert.equal(gemDone.runner, 'gemini');
    assert.equal(gemDone.result_text, 'Đã xong bằng agy');
    assert.equal(gemDone.session_id, 'agy-conv-1');
    assert.match(gemDone.log, /\[Gemini đã khởi động\]/);
    assert.match(gemDone.log, /\[run_command\] ffmpeg -version/);

    const gemFolder = path.join(dir, 'orders', String(gemOrder.id));
    const gemArgs = JSON.parse(fs.readFileSync(path.join(gemFolder, 'args.json'), 'utf8'));
    assert.ok(gemArgs.includes('--input-format'));
    assert.equal(gemArgs[gemArgs.indexOf('--model') + 1], 'Gemini 4 Hydrogen (High)');
    assert.equal(JSON.parse(fs.readFileSync(path.join(gemFolder, 'stdin.json'), 'utf8')).event, 'user');

    await reqJson(`/orders/${gemOrder.id}/messages`, 'POST', { text: 'thêm chữ' });
    const gemRev = await wait(gemOrder.id, 'done');
    assert.equal(gemRev.session_id, 'agy-conv-2');
    assert.deepEqual(gemRev.messages.map((m) => [m.role, m.text]), [['user', 'thêm chữ'], ['claude', 'Đã sửa bằng agy']]);

    await reqJson(`/orders/${gemOrder.id}/messages`, 'POST', { text: 'MODE_LOST_SESSION' });
    const gemLost = await wait(gemOrder.id, 'failed');
    assert.match(gemLost.error, /không còn/);
    assert.equal(gemLost.session_id, null);

    // 1b. Gemini exits 0 with empty response / missing demo video
    const { data: gemEmpty } = await reqJson('/orders', 'POST', { title: 'Gemini Empty', runner: 'gemini', brief: 'MODE_EMPTY', source_paths: [source] });
    await reqJson(`/orders/${gemEmpty.id}/approve`, 'POST', {});
    const gemEmptyFailed = await wait(gemEmpty.id, 'failed');
    assert.match(gemEmptyFailed.error, /không tạo video demo và câu trả lời/);
    assert.equal(gemEmptyFailed.session_id, 'agy-conv-1');
    assert.equal(gemEmptyFailed.capcut_status, null);

    await reqJson(`/orders/${gemEmpty.id}/messages`, 'POST', { text: 'làm nốt đi' });
    const gemRecovered = await wait(gemEmpty.id, 'done');
    assert.equal(gemRecovered.outputs[0].path, 'ket-qua.mp4');
    assert.equal(gemRecovered.messages.at(-1).text, 'Đã sửa bằng agy');

    const { data: gemNoVid } = await reqJson('/orders', 'POST', { title: 'Gemini No Video', runner: 'gemini', brief: 'MODE_NO_VIDEO', source_paths: [source] });
    await reqJson(`/orders/${gemNoVid.id}/approve`, 'POST', {});
    const gemNoVidFailed = await wait(gemNoVid.id, 'failed');
    assert.match(gemNoVidFailed.error, /không tạo video demo/);
    assert.equal(gemNoVidFailed.result_text, 'Chưa render video demo');

    // 2. Codex order (created with claude, switched to codex before approve)
    const { data: codexOrder } = await reqJson('/orders', 'POST', { title: 'Codex Order', runner: 'claude', brief: 'dựng video', source_paths: [source] });
    const patched = await reqJson(`/orders/${codexOrder.id}`, 'PATCH', { runner: 'codex' });
    assert.equal(patched.data.runner, 'codex');
    await reqJson(`/orders/${codexOrder.id}/approve`, 'POST', {});
    const codexDone = await wait(codexOrder.id, 'done');
    assert.equal(codexDone.runner, 'codex');
    assert.equal(codexDone.session_id, 'codex-thread-1');
    assert.match(codexDone.result_text, /Đã xong bằng codex/);
    assert.match(codexDone.log, /\[Codex đã khởi động\]/);
    assert.match(codexDone.log, /\[command_execution\] python scripts\/build\.py/);
    assert.match(codexDone.log, /\[file_change\] completed/);

    const codexFolder = path.join(dir, 'orders', String(codexOrder.id));
    const codexArgs = JSON.parse(fs.readFileSync(path.join(codexFolder, 'args.json'), 'utf8'));
    assert.equal(codexArgs[0], 'exec');
    assert.ok(codexArgs.includes('--dangerously-bypass-approvals-and-sandbox'));
    assert.equal(codexArgs[codexArgs.indexOf('--model') + 1], 'gpt-5.4');
    assert.equal(codexArgs.at(-1), '-');

    await reqJson(`/orders/${codexOrder.id}/messages`, 'POST', { text: 'đổi màu chữ' });
    const codexRev = await wait(codexOrder.id, 'done');
    assert.equal(codexRev.session_id, 'codex-thread-2');
    const codexRevArgs = JSON.parse(fs.readFileSync(path.join(codexFolder, 'args.json'), 'utf8'));
    assert.deepEqual(codexRevArgs.slice(0, 2), ['exec', 'resume']);
    assert.equal(codexRevArgs.at(-2), 'codex-thread-1');
    assert.equal(codexRevArgs.at(-1), '-');

    await reqJson(`/orders/${codexOrder.id}/messages`, 'POST', { text: 'MODE_LOST_SESSION' });
    const codexLost = await wait(codexOrder.id, 'failed');
    assert.match(codexLost.error, /không còn/);
    assert.equal(codexLost.session_id, null);

    // 3. Claude order on the same server
    const { data: claudeOrder } = await reqJson('/orders', 'POST', { title: 'Claude Order', runner: 'claude', brief: 'MODE_OK', source_paths: [source] });
    await reqJson(`/orders/${claudeOrder.id}/approve`, 'POST', {});
    const claudeDone = await wait(claudeOrder.id, 'done');
    assert.equal(claudeDone.runner, 'claude');
    assert.equal(claudeDone.result_text, 'Đã xong order');

    const { data: sessions } = await reqJson('/sessions');
    assert.equal(sessions.find((s) => s.id === gemOrder.id).runner, 'gemini');
    assert.equal(sessions.find((s) => s.id === codexOrder.id).runner, 'codex');
    assert.equal(sessions.find((s) => s.id === claudeOrder.id).runner, 'claude');
    assert.equal(sessions.find((s) => s.id === codexOrder.id).runs[1].tokens, 280);
  } finally {
    created.close();
    await new Promise((resolve) => plain.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
