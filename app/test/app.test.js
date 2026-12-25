import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp, macPickArgs } from '../src/app.js';
import { locateFiles } from '../src/folder-locate.js';
import { hashPassword } from '../src/auth.js';
import { geminiReport } from '../src/worker.js';
import { buildPrompt, buildRevisionPrompt, REPORT_SEPARATOR } from '../src/claude.js';
import { zaloUrl } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createWorker, estimateProgress } from '../src/worker.js';

const PASSWORD = 'test-password';
const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.js');
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STORYBOARD_PY = path.join(APP_ROOT, 'scripts', 'storyboard.py');
const PYTHON_BIN = [path.join(APP_ROOT, '.venv', 'Scripts', 'python.exe'), path.join(APP_ROOT, '.venv', 'bin', 'python')].find((p) => fs.existsSync(p)) ?? (process.platform === 'win32' ? 'python' : 'python3');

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

const uploadFile = async (orderId, name, { content = 'video', roll = 'a' } = {}) => {
  const form = new FormData();
  form.append('files', new Blob([content]), name);
  const { status, data } = await call(`/api/orders/${orderId}/files?roll=${roll}`, { method: 'POST', form });
  assert.equal(status, 201);
  return data;
};

const createOrder = async (brief) => {
  const { status, data } = await call('/api/orders', { method: 'POST', body: { title: 'Order', brief } });
  assert.equal(status, 201);
  await uploadFile(data.id, 'nguon.mp4');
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

let libraryDir;
let librarySymlink = false;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-order-'));
  // A source library with a subfolder, a hidden folder, a non-media file and a link leading outside it.
  libraryDir = path.join(dataDir, 'kho');
  fs.mkdirSync(path.join(libraryDir, 'Inax'), { recursive: true });
  fs.mkdirSync(path.join(libraryDir, '.an'));
  fs.mkdirSync(path.join(dataDir, 'ngoai'));
  fs.writeFileSync(path.join(libraryDir, 'Inax', 'cận cảnh.mp4'), 'video kho');
  fs.writeFileSync(path.join(libraryDir, '.an', 'x.mp4'), 'an');
  fs.writeFileSync(path.join(libraryDir, 'ghi-chu.txt'), 'x');
  fs.writeFileSync(path.join(libraryDir, 'giong.mp3'), 'giong');
  fs.writeFileSync(path.join(dataDir, 'ngoai', 'bi-mat.mp4'), 'bi mat');
  try {
    fs.symlinkSync(path.join(dataDir, 'ngoai'), path.join(libraryDir, 'ra-ngoai'), 'junction');
    librarySymlink = true;
  } catch {
    // Creating links can need extra rights on Windows; the check that uses it is skipped then.
  }
  const created = createApp({
    sourceLibrary: libraryDir,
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
  // spawnSync can block this process past the 5 s idle limit; the next fetch would then reuse a connection being closed.
  server.keepAliveTimeout = 0;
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

test('an order does not run until approved, then produces downloadable output', async () => {
  const order = await createOrder('MODE_OK cắt 60 giây');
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
  assert.ok(prompt.includes('nguon.mp4'));
  assert.ok(prompt.includes('cắt 60 giây'));
  assert.ok(prompt.includes(path.join(dir, 'output')));
  assert.ok(prompt.includes('--workers 1'));
  const args = JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8'));
  assert.ok(args.includes('--dangerously-skip-permissions'));
  assert.ok(!args.includes('--allowedTools'));

  const download = await call(`/api/orders/${order.id}/output?path=${encodeURIComponent('sub/ket-qua.mp4')}`);
  assert.equal(download.data, 'fake video');
  assert.match(download.res.headers.get('content-disposition'), /attachment/);

  assert.equal((await call(`/api/orders/${order.id}/approve`, { method: 'POST' })).status, 409);
});

test('an order whose plan changed after its last demo render is checked again, then lists the warnings left', async () => {
  const run = async (brief) => {
    const order = await createOrder(brief);
    await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
    const detail = await waitForStatus(order.id, 'done');
    const dir = path.join(dataDir, 'orders', String(order.id));
    assert.equal(fs.readFileSync(path.join(dir, 'rechecks.txt'), 'utf8'), 'x', 'asked once, never in a loop');
    return { detail, notes: detail.messages.filter((m) => m.role === 'system').map((m) => m.text).join('\n') };
  };

  const ok = await run('MODE_STALE_DEMO');
  assert.equal(ok.detail.result_text, 'Đã sửa xong', 'the report given after the re-check is the one shown');
  assert.ok(!ok.notes.includes('chưa được soát trên video'));
  assert.match(ok.notes, /Hệ thống tự soát bản dựng[^\n]*còn \d+ cảnh báo:\n- 0\.50s: /);
  const { data: sessions } = await call('/api/sessions');
  assert.equal(sessions.flatMap((s) => s.runs).find((r) => r.tokens === 200)?.status, 'done', 'both parts of the run are counted');

  const crashed = await run('MODE_STALE_DEMO RECHECK_CRASH');
  assert.equal(crashed.detail.result_text, 'Đã xong order', 'a failed re-check keeps the finished work');
  assert.match(crashed.notes, /chưa được soát trên video/);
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

test('A-roll and B-roll stay separate in the prompt', async () => {
  const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'AB', brief: 'MODE_OK' } });
  await uploadFile(order.id, 'a-roll.mp4', { roll: 'a' });
  await uploadFile(order.id, 'chen-them.mp4', { roll: 'b' });

  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  const dir = path.join(dataDir, 'orders', String(order.id));
  const prompt = fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8');
  const [aPart, bPart] = prompt.split('Nguồn B-roll');
  assert.ok(aPart.includes('a-roll.mp4'));
  assert.ok(bPart.includes('chen-them.mp4'));
  assert.ok(!aPart.includes('chen-them.mp4'));
});

test('text colours picked on the order reach the prompt and the skill env, and saved colours are shared', async () => {
  const bad = await call('/api/orders', { method: 'POST', body: { title: 'C', style: 'bltk-01', text_colors: { accent: 'red' } } });
  assert.equal(bad.status, 400);
  const { data: order } = await call('/api/orders', {
    method: 'POST',
    body: { title: 'C', style: 'bltk-01', brief: 'MODE_OK', text_colors: { accent: '#00aaff', unknown: '#123456' } },
  });
  assert.deepEqual(order.text_colors, { accent: '#00AAFF' });
  await uploadFile(order.id, 'a.mp4');
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  const dir = path.join(dataDir, 'orders', String(order.id));
  assert.match(fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8'), /Màu hộp nhấn: #00AAFF \(thay cho #FF3000\)/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'order_colors.json'), 'utf8')), { accent: '#00AAFF' });

  assert.equal((await call('/api/color-presets', { method: 'PUT', body: { colors: ['nope'] } })).status, 400);
  await call('/api/color-presets', { method: 'PUT', body: { colors: ['#ff3000', '#FF3000', '#00AAFF'] } });
  assert.deepEqual((await call('/api/color-presets')).data, ['#FF3000', '#00AAFF']);
});

test('an order with only B-roll cannot run', async () => {
  const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'B' } });
  await uploadFile(order.id, 'chi-b.mp4', { roll: 'b' });
  assert.equal((await call(`/api/orders/${order.id}/approve`, { method: 'POST' })).status, 400);
});

test('B-roll with a voice recording runs and the voice reaches the prompt', async () => {
  const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'BV', brief: 'MODE_OK' } });
  await uploadFile(order.id, 'canh-b.mp4', { roll: 'b' });
  await uploadFile(order.id, 'giong-doc.wav', { roll: 'v' });

  assert.equal((await call(`/api/orders/${order.id}/approve`, { method: 'POST' })).status, 200);
  await waitForStatus(order.id, 'done');
  const prompt = fs.readFileSync(path.join(dataDir, 'orders', String(order.id), 'prompt.txt'), 'utf8');
  const voicePart = prompt.split('Nguồn giọng đọc')[1];
  assert.ok(voicePart.includes('giong-doc.wav'));
  assert.ok(voicePart.includes('chỉ B-roll + giọng đọc'));
});

test('a voice recording without B-roll cannot run', async () => {
  const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'V' } });
  await uploadFile(order.id, 'chi-giong.wav', { roll: 'v' });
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

test('retry runs the failed revision again without adding a user message', async () => {
  const order = await createOrder('MODE_OK');
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  assert.equal((await call(`/api/orders/${order.id}/retry`, { method: 'POST' })).status, 409);

  await call(`/api/orders/${order.id}/messages`, { method: 'POST', body: { text: 'MODE_CRASH' } });
  await waitForStatus(order.id, 'failed');
  assert.equal((await call(`/api/orders/${order.id}/retry`, { method: 'POST' })).status, 200);
  const again = await waitForStatus(order.id, 'failed');
  assert.deepEqual(again.messages.map((m) => [m.role, m.text]), [['user', 'MODE_CRASH'], ['system', 'Thử lại lượt trước.']]);
  const runs = (await call('/api/sessions')).data.find((s) => s.id === order.id).runs;
  assert.deepEqual(runs.slice(0, 2).map((r) => [r.kind, r.request]), [['revision', 'MODE_CRASH'], ['revision', 'MODE_CRASH']]);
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

test('a late background result never replaces the order report', async () => {
  const order = await createOrder('MODE_LATE_RESULT');
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  assert.equal((await waitForStatus(order.id, 'done')).result_text, 'Lệnh nền xong\n\nTóm tắt\n--- Chi tiết kỹ thuật ---\nchi tiết');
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

  assert.equal((await call(`/api/orders/${order.id}/marks/send`, { method: 'POST', body: { path: file, text: ' nhạc nhỏ lại ' } })).status, 201);
  const finished = await waitForStatus(order.id, 'done');
  const expected = `Feedback theo mốc thời gian trên file ${file}:\n- 0:03.2: chữ to hơn\n- 0:12.4 đến 0:15.0: cắt nhanh hơn\n\nGóp ý chung: nhạc nhỏ lại`;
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
    body: { title: 'Order', brief: 'MODE_STORYBOARD', glossary: 'VF-1862', storyboard_review: true },
  });
  await uploadFile(order.id, 'nguon.mp4');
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

test('a shot the reviewer clicks is swapped into the storyboard before the build, with its picture', async () => {
  const { data: order } = await call('/api/orders', {
    method: 'POST',
    body: { title: 'Order', brief: 'MODE_STORYBOARD MODE_ALTS', storyboard_review: true },
  });
  await uploadFile(order.id, 'nguon.mp4');
  const dir = path.join(dataDir, 'orders', String(order.id));
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  const waiting = await waitForStatus(order.id, 'storyboard');
  assert.deepEqual(waiting.storyboard.beats[0].alts.map((alt) => [alt.clip, alt.thumb]), [[5, true]]);
  assert.ok(fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8').includes('CẢNH DỰ PHÒNG'));
  assert.equal((await call(`/api/orders/${order.id}/storyboard/1?alt=1`)).data, 'alt');

  assert.equal((await call(`/api/orders/${order.id}/storyboard`, { method: 'POST', body: { approve: true, swaps: { 1: 2 } } })).status, 400);
  assert.equal((await call(`/api/orders/${order.id}/storyboard`, { method: 'POST', body: { approve: true, swaps: { 1: 1 } } })).status, 200);
  const built = await waitForStatus(order.id, 'done');
  const board = JSON.parse(fs.readFileSync(path.join(dir, 'work', 'storyboard.json'), 'utf8'));
  assert.equal(board.beats[0].shots[0].clip, 5);
  assert.equal(board.beats[0].alts[0].clip, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'work', 'storyboard', 'beat_01.jpg'), 'utf8'), 'alt');
  assert.equal(fs.readFileSync(path.join(dir, 'work', 'storyboard', 'alt_01_1.jpg'), 'utf8'), 'chosen');
  const build = fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8');
  assert.ok(build.includes('Nhịp 1: đổi sang B-roll #5 (1–3s)'));
  assert.match(built.messages[0].text, /Duyệt kịch bản\.\nNgười duyệt đã đổi cảnh/);
  // Only a storyboard that is waiting can be changed.
  assert.equal((await call(`/api/orders/${order.id}/storyboard`, { method: 'POST', body: { approve: true, swaps: { 1: 1 } } })).status, 409);
});

test('every run keeps the demo it replaces, warns when a revision left the video unchanged, and can go back', async () => {
  const order = await createOrder('MODE_OK phiên bản');
  const dir = path.join(dataDir, 'orders', String(order.id));
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  const first = await waitForStatus(order.id, 'done');
  assert.deepEqual(first.versions, []);
  fs.mkdirSync(path.join(dir, 'capcut', 'backups'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'capcut', 'backups', 'old.json'), 'backup');
  fs.writeFileSync(path.join(dir, 'capcut', 'plan.json'), 'plan 1');

  await call(`/api/orders/${order.id}/messages`, { method: 'POST', body: { text: 'phụ đề to hơn' } });
  const second = await waitForStatus(order.id, 'done');
  assert.deepEqual(second.versions.map((v) => [v.n, v.label, v.videos]), [[1, 'Trước lượt sửa: phụ đề to hơn', ['sub/ket-qua.mp4']]]);
  assert.ok(!second.messages.some((m) => m.role === 'system'), 'a changed video gets no warning');
  assert.equal((await call(`/api/orders/${order.id}/versions/1/file?path=${encodeURIComponent('sub/ket-qua.mp4')}`)).data, 'fake video');
  assert.equal((await call(`/api/orders/${order.id}/versions/1/file?path=${encodeURIComponent('../meta.json')}`)).status, 404);
  assert.ok(!fs.existsSync(path.join(dir, 'versions', '1', 'capcut', 'backups')), 'CapCut backups are not copied into a version');
  fs.writeFileSync(path.join(dir, 'capcut', 'plan.json'), 'plan 2');

  // The fake agent writes the same video again, so this revision changes nothing on screen.
  await call(`/api/orders/${order.id}/messages`, { method: 'POST', body: { text: 'sửa lại y như cũ' } });
  const third = await waitForStatus(order.id, 'done');
  assert.equal(third.messages.at(-1).role, 'system');
  assert.match(third.messages.at(-1).text, /không thay đổi/);
  assert.deepEqual(third.versions.map((v) => v.n), [2, 1]);

  const restored = await call(`/api/orders/${order.id}/versions/1/restore`, { method: 'POST' });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.restored_from, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'output', 'sub', 'ket-qua.mp4'), 'utf8'), 'fake video');
  assert.equal(fs.readFileSync(path.join(dir, 'capcut', 'plan.json'), 'utf8'), 'plan 1');
  assert.equal(fs.readFileSync(path.join(dir, 'capcut', 'backups', 'old.json'), 'utf8'), 'backup');
  const after = (await call(`/api/orders/${order.id}`)).data;
  // What was on screen before going back is kept as a new version (same video as version 2, so not duplicated).
  assert.deepEqual(after.versions.map((v) => v.n), [2, 1]);
  assert.match(after.messages.at(-1).text, /quay về bản 1/);
  assert.equal((await call(`/api/orders/${order.id}/versions/9/restore`, { method: 'POST' })).status, 404);

  await call(`/api/orders/${order.id}/messages`, { method: 'POST', body: { text: 'tiếp từ bản 1' } });
  const fourth = await waitForStatus(order.id, 'done');
  assert.ok(fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8').includes('người dùng đã quay về bản 1'));
  assert.equal(fourth.restored_from, null);
  assert.ok(!fourth.messages.at(-1).text.includes('không thay đổi'), 'v1 -> v2 is a real change');
});

test('saveVersion drops the oldest beyond the limit but never the one being restored', async () => {
  const { saveVersion, restoreVersion, listVersions, MAX_VERSIONS } = await import('../src/versions.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'versions-'));
  const demo = (content) => {
    fs.mkdirSync(path.join(dir, 'output'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'output', 'demo.mp4'), content);
  };
  assert.equal(saveVersion(dir, 'chưa có video'), null);
  for (let i = 1; i <= MAX_VERSIONS; i++) {
    demo(`v${i}`);
    saveVersion(dir, `bản ${i}`);
  }
  assert.equal(listVersions(dir).length, MAX_VERSIONS);
  demo('mới');
  assert.ok(restoreVersion(dir, 1));
  assert.equal(fs.readFileSync(path.join(dir, 'output', 'demo.mp4'), 'utf8'), 'v1');
  const kept = listVersions(dir).map((v) => v.n);
  assert.equal(kept.length, MAX_VERSIONS);
  assert.ok(kept.includes(1) && !kept.includes(2) && kept[0] === MAX_VERSIONS + 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the macOS file dialog script prints every chosen path', { skip: process.platform !== 'darwin' }, () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pick-')));
  try {
    const files = ['cảnh một.mp4', 'canh hai.mp4'].map((n) => path.join(dir, n));
    for (const f of files) fs.writeFileSync(f, 'x');
    // Nobody can click on a test machine: the dialog's answer is given, or its cancel error raised.
    const run = (answer) => spawnSync('osascript', macPickArgs('T', true).map((l) => l.replace(/^set picked to \(choose file .*\)$/, answer)), { encoding: 'utf8' });
    const picked = run(`set picked to {${files.map((f) => `(POSIX file "${f}") as alias`).join(', ')}}`);
    assert.equal(picked.status, 0, picked.stderr);
    assert.deepEqual(picked.stdout.trim().split('\n').map((f) => f.normalize('NFC')), files.map((f) => f.normalize('NFC')));
    const cancelled = run('error number -128');
    assert.equal(cancelled.status, 0, cancelled.stderr);
    assert.equal(cancelled.stdout.trim(), '');
    for (const real of [true, false]) {
      const built = spawnSync('osacompile', ['-o', path.join(dir, 'x.scpt'), ...macPickArgs('T', real)], { encoding: 'utf8' });
      assert.equal(built.status, 0, built.stderr);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('footage on this machine is found by name, size and date, linked without a copy, and outlives the order', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'footage-'));
  try {
    const file = path.join(dir, 'sub', 'cảnh 1.mp4');
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, 'goc');
    fs.writeFileSync(path.join(dir, 'cảnh 1.mp4'), 'khac hon');
    const mtime = fs.statSync(file).mtimeMs;
    const roots = [{ dir, depth: 3 }];
    const wanted = { name: 'cảnh 1.mp4', size: 3, mtime };
    assert.deepEqual(await locateFiles([wanted, { ...wanted, name: 'x.mp4' }, { ...wanted, mtime: mtime - 60_000 }], roots), [file, null, null]);
    assert.deepEqual(await locateFiles([wanted], roots, path.dirname(file)), [null], 'the skipped folder is not searched');

    const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'Tại chỗ' } });
    const link = (paths) => call(`/api/orders/${order.id}/links`, { method: 'POST', body: { roll: 'a', paths } });
    assert.equal((await link([file, path.join(dir, 'khong-co.mp4')])).status, 400);
    assert.equal((await link([dir])).status, 400);
    const added = await link([file]);
    assert.equal(added.status, 201);
    assert.deepEqual(added.data.files.map((f) => [f.original_name, f.roll, f.size]), [['cảnh 1.mp4', 'a', 3]], 'a refused request added nothing');
    assert.deepEqual(fs.readdirSync(path.join(dataDir, 'orders', String(order.id), 'input')), []);

    // Moved away: the run stops at once and says which file; put back, it runs.
    fs.renameSync(file, `${file}.x`);
    await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
    const failed = await waitForStatus(order.id, 'failed');
    assert.match(failed.error, /Không thấy 1 file footage gốc.*cảnh 1\.mp4/);
    fs.renameSync(`${file}.x`, file);
    assert.equal((await call(`/api/orders/${order.id}`, { method: 'DELETE' })).status, 200);
    assert.equal(fs.readFileSync(file, 'utf8'), 'goc');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the source library lists only media inside it, and picked files are used where they lie', async () => {
  const listing = await call('/api/library');
  assert.equal(listing.status, 200);
  assert.deepEqual(listing.data.items.map((item) => [item.name, item.type]), [['Inax', 'dir'], ['giong.mp3', 'audio']]);
  const inside = await call(`/api/library?dir=${encodeURIComponent('Inax')}`);
  assert.deepEqual(inside.data.items.map((item) => [item.path, item.size]), [['Inax/cận cảnh.mp4', 9]]);
  for (const bad of ['..', 'Inax/../..', '.an', 'Inax\\..\\..', 'khong-co']) {
    assert.equal((await call(`/api/library?dir=${encodeURIComponent(bad)}`)).status, 400, bad);
  }
  if (librarySymlink) assert.equal((await call(`/api/library?dir=${encodeURIComponent('ra-ngoai')}`)).status, 400);

  const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'Kho' } });
  assert.equal((await call(`/api/orders/${order.id}/library`, { method: 'POST', body: { roll: 'b', paths: ['../ngoai.mp4'] } })).status, 400);
  assert.equal((await call(`/api/orders/${order.id}/library`, { method: 'POST', body: { roll: 'b', paths: ['Inax'] } })).status, 400);
  const added = await call(`/api/orders/${order.id}/library`, { method: 'POST', body: { roll: 'b', paths: ['Inax/cận cảnh.mp4'] } });
  assert.equal(added.status, 201);
  assert.deepEqual(added.data.files.map((file) => [file.original_name, file.roll, file.size]), [['cận cảnh.mp4', 'b', 9]]);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'orders', String(order.id), 'input')), [], 'no copy');
  assert.equal(fs.readFileSync(path.join(libraryDir, 'Inax', 'cận cảnh.mp4'), 'utf8'), 'video kho', 'the library is never changed');

  await uploadFile(order.id, 'a.mp4');
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  assert.equal((await call(`/api/orders/${order.id}/library`, { method: 'POST', body: { roll: 'a', paths: ['giong.mp3'] } })).status, 409);
  await waitForStatus(order.id, 'done');
});

test('a storyboard review order fails when the storyboard check did not pass', async () => {
  const { data: order } = await call('/api/orders', {
    method: 'POST',
    body: { title: 'Order', brief: 'MODE_STORYBOARD MODE_BAD_STORYBOARD', storyboard_review: true },
  });
  await uploadFile(order.id, 'nguon.mp4');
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

  // Alternatives the reviewer can click must pass the same checks as the chosen shot.
  const withAlts = (alts) => write('storyboard.json', { message: 'tiết kiệm nước', beats: [{ ...hook, s: 2.4, e: 3, line: 'nước', alts }, body, recap, { ...cta, s: 0, e: 0.8, line: 'bồn cầu' }] });
  withAlts([{ clip: 0, s: 2.2, e: 3.8, why: 'góc khác' }]);
  assert.match(run().stdout, /alt #0 2\.2-3\.8s is mostly outside/);
  withAlts([{ clip: 0, s: 0, e: 1, why: 'a' }, { clip: 0, s: 1, e: 2, why: 'b' }, { clip: 0, s: 0.5, e: 1.5, why: 'c' }]);
  assert.match(run().stdout, /at most 2 alts/);
  withAlts([{ clip: 0, s: 0, e: 1, why: 'góc khác' }]);
  assert.equal(run().status, 0);
  fs.rmSync(work, { recursive: true, force: true });
});

test('qa_frames.py picks QA frames at text entries and cuts and writes contact sheets', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-qa-'));
  const mp4 = path.join(work, 'demo.mp4');
  const ff = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=270x480:rate=30:duration=3', '-pix_fmt', 'yuv420p', mp4]);
  assert.equal(ff.status, 0, String(ff.stderr));
  const plan = { tracks: [
    { type: 'video', items: [{ at: 0, dur: 1.5 }, { at: 1.5, dur: 1.5 }] },
    { type: 'text', items: [{ at: 0.1, dur: 1 }, { at: 1.6, dur: 0.4 }] },
    { type: 'audio', items: [{ at: 0, dur: 3 }] },
  ] };
  const code = `import json, sys; sys.path.insert(0, ${JSON.stringify(path.join(APP_ROOT, 'scripts', 'preprocess'))})
import qa_frames as r
times = r.qa_times(json.loads(sys.argv[1]), 3.0)
stagger = r.qa_times({"tracks": [{"type": "text", "items": [{"at": 0.0, "dur": 1.6}, {"at": 0.45, "dur": 1.15}, {"at": 0.9, "dur": 0.7}]}]}, 2.0)
print(json.dumps({"times": times, "stagger": stagger, "sheets": r.qa_sheets(sys.argv[2], times * 3)}))`;
  const res = spawnSync(PYTHON_BIN, ['-c', code, JSON.stringify(plan), mp4], { cwd: work, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout.trim().split('\n').pop());
  // Each text lands within 0.6s of a cut and replaces it; the short text settles at dur/2.
  assert.deepEqual(out.times.map(([t, k]) => [Number(t.toFixed(2)), k]), [[0.55, 'TEXT'], [1.8, 'TEXT']]);
  assert.deepEqual(out.stagger.map(([t, k]) => [Number(t.toFixed(2)), k]), [[0.45, 'TEXT'], [0.9, 'TEXT'], [1.25, 'TEXT']]);
  assert.deepEqual(out.sheets, ['demo_qa_0.jpg']);
  assert.ok(fs.statSync(path.join(work, 'demo_qa_0.jpg')).size > 0);
  fs.rmSync(work, { recursive: true, force: true });
});

test('installed skill SKILL.md path reaches the runner prompt without stopping', async () => {
  const styles = (await call('/api/styles')).data;
  assert.ok(styles.auto);
  assert.ok(styles['bltk-01']);
  assert.equal(styles['video-shotcraft'], undefined, 'uninstalled hardcoded styles are no longer shown');

  const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'Quảng cáo', style: 'bltk-01', brief: 'MODE_OK' } });
  await uploadFile(order.id, 'nguon.mp4');
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  await waitForStatus(order.id, 'done');
  const prompt = fs.readFileSync(path.join(dataDir, 'orders', String(order.id), 'prompt.txt'), 'utf8');
  assert.ok(prompt.includes('`bltk-01`'));
  assert.ok(prompt.includes('SKILL.md'));
});

test('progress follows what Claude reports, never moves back, and starts over for a revision', async () => {
  const order = await createOrder('MODE_HANG');
  assert.equal(order.progress, 0);
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  const deadline = Date.now() + 10_000;
  let current = {};
  while (current.progress_label !== 'Lùi lại' && Date.now() < deadline) {
    current = (await call(`/api/orders/${order.id}`)).data;
    // The agent runs below normal priority: a busy loop here starves it on a small machine.
    await new Promise((r) => setTimeout(r, 50));
  }
  // A later step with a lower percent still shows its label, but the bar stays at 40.
  assert.equal(current.progress, 40);
  assert.equal(current.progress_label, 'Lùi lại');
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
  const created = createApp({ password: 'x', dataDir: dir, claudeBin: FAKE, allowedTools: 'Read', orderTimeoutMs: 60_000, maxUploadBytes: 1024, expectedRunMs: 300, progressTickMs: 20 });
  const plain = await new Promise((resolve) => { const s = created.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${plain.address().port}/api`;
  const headers = { 'x-app-request': '1', 'content-type': 'application/json' };
  const login = await fetch(`${url}/login`, { method: 'POST', headers, body: JSON.stringify({ password: 'x' }) });
  headers.cookie = login.headers.getSetCookie()[0].split(';')[0];
  const post = (p, body) => fetch(`${url}${p}`, { method: 'POST', headers, body: JSON.stringify(body ?? {}) });

  const order = await (await post('/orders', { title: 'Im lặng', brief: 'MODE_HANG' })).json();
  const form = new FormData();
  form.append('files', new Blob(['x']), 'nguon.mp4');
  await fetch(`${url}/orders/${order.id}/files`, { method: 'POST', headers: { 'x-app-request': '1', cookie: headers.cookie }, body: form });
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
  const order = { title: 'Cũ', style: 'auto', brief: 'cắt 60 giây', session_id: null, result_text: 'báo cáo cũ' };
  const prompt = buildRevisionPrompt(order, [], 'out', 'nhạc nhỏ lại');
  for (const part of ['cắt 60 giây', 'báo cáo cũ', 'nhạc nhỏ lại']) assert.ok(prompt.includes(part));
  const resumed = buildRevisionPrompt({ ...order, session_id: 's' }, [], 'out', 'nhạc nhỏ lại');
  assert.ok(resumed.includes('nhạc nhỏ lại'));
  assert.ok(!resumed.includes('cắt 60 giây'));
});

test('a Gemini report without the standard headings keeps only the last message', () => {
  assert.equal(geminiReport('Waiting for render.\nĐã xong video.', 'Đã xong video.'), 'Đã xong video.');
  assert.equal(geminiReport('Đã xong bằng agy', 'Đang dựng'), 'Đã xong bằng agy', 'a response that is not the joined messages stays whole');
  assert.equal(geminiReport('Chạy xong [TIEN_DO 90% | Xuất]', ''), 'Chạy xong');
});

test('every run asks for the same report: a short part for users, then the technical part', () => {
  const order = { title: 'Mới', style: 'auto', brief: '', session_id: 's' };
  const first = buildPrompt(order, [], 'out');
  const revision = buildRevisionPrompt(order, [], 'out', 'nhạc nhỏ lại');
  for (const prompt of [first, revision]) {
    assert.ok(prompt.includes(REPORT_SEPARATOR));
    assert.ok(prompt.includes('**Cần xem lại:**'));
  }
  assert.ok(first.includes('**Kết quả:**') && !first.includes('**Đã sửa:**'));
  assert.ok(revision.includes('**Đã sửa:**') && !revision.includes('**Kết quả:**'));
  const page = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'), 'utf8');
  assert.ok(page.includes(`const REPORT_SEPARATOR = '${REPORT_SEPARATOR}';`), 'the page splits reports on the same line');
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

test('deleting an order removes its uploads', async () => {
  const order = await createOrder('MODE_OK');
  const dir = path.join(dataDir, 'orders', String(order.id));
  assert.equal((await call(`/api/orders/${order.id}`, { method: 'DELETE' })).status, 200);
  assert.equal(fs.existsSync(dir), false);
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

test('per-order AI runner supports claude and gemini (agy) on the same server', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-order-runners-'));
  const fakeAgy = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-agy.js');
  const created = createApp({
    password: 'x',
    dataDir: dir,
    runner: 'agy',
    claudeBin: FAKE,
    agyBin: fakeAgy,
    agyModel: 'Gemini 4 Hydrogen (High)',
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
  const createWithSource = async (body) => {
    const { data } = await reqJson('/orders', 'POST', body);
    const form = new FormData();
    form.append('files', new Blob(['src']), 'nguon.mp4');
    await fetch(`${url}/orders/${data.id}/files`, { method: 'POST', headers: { 'x-app-request': '1', cookie: headers.cookie }, body: form });
    return data;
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
    assert.deepEqual(Object.keys(runnersResp.data.runners), ['claude', 'gemini']);

    const badRunner = await reqJson('/orders', 'POST', { title: 'Bad', runner: 'unknown' });
    assert.equal(badRunner.status, 400);

    // 1. Gemini (Antigravity) order
    const gemOrder = await createWithSource({ title: 'Gemini Order', runner: 'gemini', brief: 'cắt nhanh' });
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
    const gemProg = await createWithSource({ title: 'Gemini Progress Drop', runner: 'gemini', brief: 'MODE_PROGRESS_ONLY' });
    await reqJson(`/orders/${gemProg.id}/approve`, 'POST', {});
    const gemProgDone = await wait(gemProg.id, 'done');
    assert.equal(gemProgDone.outputs[0].path, 'ket-qua.mp4');
    assert.match(gemProgDone.log, /tự động tiếp tục/);

    const gemEmpty = await createWithSource({ title: 'Gemini Empty', runner: 'gemini', brief: 'MODE_EMPTY' });
    await reqJson(`/orders/${gemEmpty.id}/approve`, 'POST', {});
    const gemEmptyFailed = await wait(gemEmpty.id, 'failed');
    assert.match(gemEmptyFailed.error, /không tạo video demo và câu trả lời/);
    assert.equal(gemEmptyFailed.session_id, 'agy-conv-1');
    assert.equal(gemEmptyFailed.capcut_status, null);

    await reqJson(`/orders/${gemEmpty.id}/messages`, 'POST', { text: 'làm nốt đi' });
    const gemRecovered = await wait(gemEmpty.id, 'done');
    assert.equal(gemRecovered.outputs[0].path, 'ket-qua.mp4');
    assert.equal(gemRecovered.messages.at(-1).text, 'Đã sửa bằng agy');

    const gemNoVid = await createWithSource({ title: 'Gemini No Video', runner: 'gemini', brief: 'MODE_NO_VIDEO' });
    await reqJson(`/orders/${gemNoVid.id}/approve`, 'POST', {});
    const gemNoVidFailed = await wait(gemNoVid.id, 'failed');
    assert.match(gemNoVidFailed.error, /không tạo video demo/);
    assert.equal(gemNoVidFailed.result_text, 'Chưa render video demo');

    const gemNarrate = await createWithSource({ title: 'Gemini Narrate', runner: 'gemini', brief: 'MODE_NARRATE' });
    await reqJson(`/orders/${gemNarrate.id}/approve`, 'POST', {});
    const narrated = await wait(gemNarrate.id, 'done');
    assert.equal(narrated.result_text, '**Kết quả:** Video 22 giây.\n--- Chi tiết kỹ thuật ---\nKiểm duyệt: đã xem 3 ảnh.', 'the narration before the report is dropped');

    // 2. Claude order on the same server
    const claudeOrder = await createWithSource({ title: 'Claude Order', runner: 'claude', brief: 'MODE_OK' });
    await reqJson(`/orders/${claudeOrder.id}/approve`, 'POST', {});
    const claudeDone = await wait(claudeOrder.id, 'done');
    assert.equal(claudeDone.runner, 'claude');
    assert.equal(claudeDone.result_text, 'Đã xong order');

    const { data: sessions } = await reqJson('/sessions');
    assert.equal(sessions.find((s) => s.id === gemOrder.id).runner, 'gemini');
    assert.equal(sessions.find((s) => s.id === claudeOrder.id).runner, 'claude');
  } finally {
    created.close();
    await new Promise((resolve) => plain.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('worker runs up to maxConcurrent orders at once and keeps the rest queued', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-order-par-'));
  const db = openDb(dir);
  const add = db.prepare(`INSERT INTO orders (title, brief, status, approved_at) VALUES ('x', 'MODE_HANG', 'queued', datetime('now'))`);
  for (let i = 0; i < 3; i++) add.run();
  const worker = createWorker(db, { dataDir: dir, claudeBin: FAKE, allowedTools: 'Read', orderTimeoutMs: 60_000, preprocess: false, maxConcurrent: 2 });
  worker.tick();
  const counts = () => Object.fromEntries(db.prepare('SELECT status, COUNT(*) n FROM orders GROUP BY status').all().map((r) => [r.status, r.n]));
  assert.deepEqual(counts(), { running: 2, queued: 1 });
  worker.cancelRunning(1);
  const deadline = Date.now() + 15_000;
  while (counts().queued && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(counts(), { cancelled: 1, running: 2 });
  worker.stop();
  await new Promise((r) => setTimeout(r, 300));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('admin can change source library and password live from settings; clients cannot', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-order-set-'));
  const libDir = path.join(dir, 'kho-mau');
  fs.mkdirSync(libDir, { recursive: true });
  fs.writeFileSync(path.join(libDir, 'clip.mp4'), 'video');
  const startServer = async () => {
    const created = createApp({ password: '123456', dataDir: dir, claudeBin: FAKE, allowedTools: 'Read', orderTimeoutMs: 60_000, maxUploadBytes: 1024 });
    const srv = await new Promise((resolve) => { const s = created.app.listen(0, '127.0.0.1', () => resolve(s)); });
    return { created, srv, base: `http://127.0.0.1:${srv.address().port}/api` };
  };
  let run = await startServer();
  try {
    const req = async (base, p, { method = 'GET', body, cookie } = {}) => {
      const headers = { 'x-app-request': '1', ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
      const res = await fetch(`${base}${p}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
      return { status: res.status, data: await res.json(), setCookie: res.headers.getSetCookie()[0]?.split(';')[0] };
    };

    // 1. Login with default 123456
    const login1 = await req(run.base, '/login', { method: 'POST', body: { username: 'admin', password: '123456' } });
    assert.equal(login1.status, 200);
    const adminCookie = login1.setCookie;

    const s0 = await req(run.base, '/settings', { cookie: adminCookie });
    assert.equal(s0.data.isAdmin, true);
    assert.equal(s0.data.local, true);
    assert.equal(s0.data.usingDefaultPassword, true);
    assert.equal(s0.data.sourceLibrary, '');

    // 2. Change source library live (reject invalid path, accept real dir, clear)
    const badLib = await req(run.base, '/settings/library', { method: 'PATCH', cookie: adminCookie, body: { path: path.join(dir, 'khong-ton-tai') } });
    assert.equal(badLib.status, 400);

    const okLib = await req(run.base, '/settings/library', { method: 'PATCH', cookie: adminCookie, body: { path: libDir } });
    assert.equal(okLib.status, 200);
    assert.equal(okLib.data.configured, true);

    const browse = await req(run.base, '/library', { cookie: adminCookie });
    assert.equal(browse.data.configured, true);
    assert.equal(browse.data.items.length, 1);
    assert.equal(browse.data.items[0].name, 'clip.mp4');

    const cleared = await req(run.base, '/settings/library', { method: 'PATCH', cookie: adminCookie, body: { path: '' } });
    assert.equal(cleared.data.configured, false);
    const browse2 = await req(run.base, '/library', { cookie: adminCookie });
    assert.equal(browse2.data.configured, false);

    // 3. Change admin password live
    const badPw = await req(run.base, '/settings/password', { method: 'POST', cookie: adminCookie, body: { currentPassword: 'wrong', newPassword: 'newpass' } });
    assert.equal(badPw.status, 400);
    const shortPw = await req(run.base, '/settings/password', { method: 'POST', cookie: adminCookie, body: { currentPassword: '123456', newPassword: '123' } });
    assert.equal(shortPw.status, 400);
    const okPw = await req(run.base, '/settings/password', { method: 'POST', cookie: adminCookie, body: { currentPassword: '123456', newPassword: 'matkhau-moi' } });
    assert.equal(okPw.status, 200);

    // 4. Non-admin client is blocked from changing library/password
    const db2 = openDb(dir);
    try {
      db2.prepare('INSERT INTO clients (username, name, password_hash) VALUES (?, ?, ?)').run('khach1', 'Khach 1', hashPassword('khachpass'));
    } finally {
      db2.close();
    }
    const clientLogin = await req(run.base, '/login', { method: 'POST', body: { username: 'khach1', password: 'khachpass' } });
    assert.equal(clientLogin.status, 200);
    const clientCookie = clientLogin.setCookie;
    assert.equal((await req(run.base, '/settings/library', { method: 'PATCH', cookie: clientCookie, body: { path: libDir } })).status, 403);
    assert.equal((await req(run.base, '/settings/pick-folder', { method: 'POST', cookie: clientCookie, body: {} })).status, 403);
    assert.equal((await req(run.base, '/settings/password', { method: 'POST', cookie: clientCookie, body: { currentPassword: 'matkhau-moi', newPassword: 'hacked' } })).status, 403);

    // 5. New password persists across server restart and replaces default 123456
    run.created.close();
    run.srv.closeAllConnections?.();
    await new Promise((resolve) => run.srv.close(resolve));
    run = await startServer();

    assert.equal((await req(run.base, '/login', { method: 'POST', body: { username: 'admin', password: '123456' } })).status, 401);
    const login2 = await req(run.base, '/login', { method: 'POST', body: { username: 'admin', password: 'matkhau-moi' } });
    assert.equal(login2.status, 200);
    const s1 = await req(run.base, '/settings', { cookie: login2.setCookie });
    assert.equal(s1.data.usingDefaultPassword, false);
  } finally {
    run.created.close();
    run.srv.closeAllConnections?.();
    await new Promise((resolve) => run.srv.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
