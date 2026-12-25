import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { crc32, inflateRawSync } from 'node:zlib';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { openDb } from '../src/db.js';
import { locateFolder } from '../src/folder-locate.js';

const PASSWORD = 'chat-test-password';

let tmpDir;
let capcutDrafts;
let fakeRunner;
let base;
let server;
let close;
let cookie = '';
let capcutOpen = false;
// What the stand-in for the after-turn audit reports, and what it was asked to check.
let auditIssues = [];
const auditCalls = [];

async function call(url, { method = 'GET', body } = {}) {
  const headers = { 'x-app-request': '1', cookie };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, data: ct.includes('json') ? await res.json() : await res.text() };
}

async function waitIdle(threadId) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const { data } = await call(`/api/chats/${threadId}`);
    if (data.status !== 'running') return data;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.fail(`chat ${threadId} did not finish in time`);
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-order-chat-'));
  process.env.HEAVY_QUEUE_DIR = path.join(tmpDir, 'heavy');
  capcutDrafts = path.join(tmpDir, 'capcut-drafts');
  const projDir = path.join(capcutDrafts, 'DemoProject');
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(path.join(capcutDrafts, 'EncProject'), { recursive: true });
  fs.writeFileSync(path.join(capcutDrafts, 'EncProject', 'draft_content.json'), Buffer.from([0x8a, 0x01, 0x7f, 0x22, 0x10]));
  fs.writeFileSync(path.join(projDir, 'draft_content.json'), JSON.stringify({
    canvas_config: { width: 1080, height: 1920 },
    duration: 15_000_000,
    tracks: [{ type: 'video', segments: [{ id: 's1' }] }, { type: 'text', segments: [{ id: 't1', material_id: 't1' }] }],
    materials: { texts: [{ id: 't1', content: JSON.stringify({ text: 'Tiêu đề gốc' }) }] },
  }));
  // Only the editor's logo laid out: still a new edit.
  fs.mkdirSync(path.join(capcutDrafts, 'LogoProject'), { recursive: true });
  fs.writeFileSync(path.join(capcutDrafts, 'LogoProject', 'draft_content.json'), JSON.stringify({
    canvas_config: { width: 1080, height: 1920 }, duration: 4_000_000,
    tracks: [{ type: 'video', segments: [{ id: 'p1', material_id: 'm1', target_timerange: { start: 0, duration: 4_000_000 } }] }],
    materials: { videos: [{ id: 'm1', type: 'photo', path: 'logo.png' }] },
  }));
  // A project as editors hand it over: sources in the Media panel, nothing on the timeline yet.
  fs.mkdirSync(path.join(capcutDrafts, 'EmptyProject'), { recursive: true });
  fs.writeFileSync(path.join(capcutDrafts, 'EmptyProject', 'draft_content.json'), JSON.stringify({
    canvas_config: { width: 1920, height: 1080 }, duration: 0, tracks: [], materials: {},
  }));

  // Fake Claude CLI that supports partial streaming deltas, attachment reading, and draft editing.
  fakeRunner = path.join(tmpDir, 'fake-chat-claude.js');
  fs.writeFileSync(fakeRunner, `
import fs from 'node:fs';
import path from 'node:path';
let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const resumed = process.argv.includes('--resume');
const sid = resumed ? 'chat-sess-2' : 'chat-sess-1';
const emit = (e) => console.log(JSON.stringify(e));
emit({ type: 'system', subtype: 'init', session_id: sid });
const build = path.join(process.env.CAPCUT_DRAFT_MEDIA_DIRS.split(path.delimiter)[0], 'build');
if (prompt.includes('sau lần render demo cuối')) {
  const mode = fs.readFileSync(path.join(build, 'mode'), 'utf8');
  if (mode === 'RECHECK_CRASH') process.exit(3);
  if (mode === 'RECHECK_HANG') await new Promise((r) => setTimeout(r, 10_000));
  const { createHash } = await import('node:crypto');
  const plan = fs.readFileSync(path.join(build, 'capcut', 'plan.json'));
  fs.writeFileSync(path.join(build, 'work', 'demo_plan.sha256'), createHash('sha256').update(plan).digest('hex'));
  emit({ type: 'result', is_error: false, session_id: sid, result: 'Báo cáo sau khi soát lại.' });
} else if (prompt.includes('STALE_BUILD')) {
  for (const d of ['capcut', 'output', 'work']) fs.mkdirSync(path.join(build, d), { recursive: true });
  fs.writeFileSync(path.join(build, 'mode'), prompt.match(/RECHECK_[A-Z]+/)[0]);
  fs.writeFileSync(path.join(build, 'output', 'demo.mp4'), 'demo');
  fs.writeFileSync(path.join(build, 'work', 'demo_plan.sha256'), 'an older plan');
  fs.writeFileSync(path.join(build, 'capcut', 'plan.json'), JSON.stringify({ at: Date.now() }));
  const draft = path.join(process.cwd(), 'draft_content.json');
  const data = JSON.parse(fs.readFileSync(draft, 'utf8'));
  data.materials.texts[0].content = JSON.stringify({ text: 'Bản dựng xong' });
  fs.writeFileSync(draft, JSON.stringify(data));
  emit({ type: 'result', is_error: false, session_id: sid, result: 'Báo cáo lần đầu.' });
} else if (prompt.includes('BREAK_DRAFT')) {
  fs.writeFileSync(path.join(process.cwd(), 'draft_content.json'), '{"tracks": [');
  emit({ type: 'result', is_error: false, session_id: sid, result: 'Đã sửa xong.' });
} else if (prompt.includes('SLOW_OK')) {
  // Before SLOW_EDIT: the turn after a cancelled SLOW_EDIT still carries it in the prompt's history.
  await new Promise((r) => setTimeout(r, 400));
  emit({ type: 'result', is_error: false, session_id: sid, result: 'Xong chậm' });
} else if (prompt.includes('SLOW_EDIT')) {
  fs.writeFileSync(path.join(process.cwd(), 'draft_content.json'), '{"half": true}');
  emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Đang sửa' } } });
  await new Promise((r) => setTimeout(r, 10_000));
} else if (prompt.includes('EXPIRED')) {
  const draft = path.join(process.cwd(), 'draft_content.json');
  const data = JSON.parse(fs.readFileSync(draft, 'utf8'));
  data.materials.texts[0].content = JSON.stringify({ text: resumed ? 'Sửa dở' : 'Tiêu đề đã sửa' });
  fs.writeFileSync(draft, JSON.stringify(data));
  if (resumed) {
    emit({ type: 'result', is_error: true, session_id: sid, result: 'No conversation found with session ID' });
    process.exit(1);
  }
  emit({ type: 'result', is_error: false, session_id: sid, result: 'Đã sửa sau khi nối lại.' });
} else if (prompt.includes('TOOLS_TEST')) {
  emit({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 'tu_1', name: 'Bash', input: {} } } });
  emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'node capcut-draft.mjs timeline .' } }] } });
  emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu_2', name: 'Read', input: { file_path: '/tmp/kichban.txt' } }] } });
  emit({ type: 'result', is_error: false, session_id: sid, result: 'Đã xong 2 bước.' });
} else if (prompt.includes('HEAVY_WAIT')) {
  // Someone else renders; this turn's own render waits behind it, then gets its turn.
  const dir = process.env.HEAVY_QUEUE_DIR;
  fs.mkdirSync(dir, { recursive: true });
  const other = path.join(dir, '1000000000000-1-render-other');
  fs.writeFileSync(other, '');
  fs.writeFileSync(path.join(dir, '1000000000001-2-render-' + process.env.HEAVY_OWNER), '');
  await new Promise((r) => setTimeout(r, 2500));
  fs.rmSync(other);
  await new Promise((r) => setTimeout(r, 2500));
  emit({ type: 'result', is_error: false, session_id: sid, result: 'limit ' + process.env.BASH_MAX_TIMEOUT_MS });
} else if (prompt.includes('LATE_RESULT')) {
  emit({ type: 'result', is_error: false, session_id: sid, result: 'Báo cáo thật: dài 53 giây.' });
  emit({ type: 'result', is_error: false, session_id: sid, result: 'Lệnh chạy nền vừa kết thúc.' });
} else if (prompt.includes('ECHO_PROMPT')) {
  emit({ type: 'result', is_error: false, session_id: sid, result: prompt });
} else if (prompt.includes('STREAM_TEST')) {
  for (const piece of ['Xin ', 'chào ', 'editor!']) {
    emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: piece } } });
    await new Promise((r) => setTimeout(r, 25));
  }
  emit({ type: 'result', is_error: false, session_id: sid, result: 'Xin chào editor!', total_cost_usd: 0.01 });
} else if (prompt.includes('EDIT_DRAFT')) {
  const draft = path.join(process.cwd(), 'draft_content.json');
  const data = JSON.parse(fs.readFileSync(draft, 'utf8'));
  data.materials.texts[0].content = JSON.stringify({ text: 'Tiêu đề đã sửa' });
  fs.writeFileSync(draft, JSON.stringify(data));
  emit({ type: 'result', is_error: false, session_id: sid, result: 'Đã đổi chữ thành Tiêu đề đã sửa.', total_cost_usd: 0.02 });
} else if (prompt.includes('kichban.txt')) {
  emit({ type: 'result', is_error: false, session_id: sid, result: 'Đã nhận file kichban.txt', total_cost_usd: 0.01 });
} else {
  emit({ type: 'result', is_error: false, session_id: sid, result: resumed ? 'Trả lời lượt 2 (resumed)' : 'Trả lời lượt 1', total_cost_usd: 0.01 });
}
`);

  const created = createApp({
    dataDir: path.join(tmpDir, 'data'),
    password: PASSWORD,
    claudeBin: fakeRunner,
    capcutDrafts,
    isCapcutRunning: () => capcutOpen,
    auditDraft: (args) => {
      auditCalls.push(args);
      return { child: null, done: Promise.resolve(auditIssues) };
    },
  });
  close = created.close;
  server = created.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  const login = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-app-request': '1' },
    body: JSON.stringify({ username: 'admin', password: PASSWORD }),
  });
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
});

after(async () => {
  await new Promise((r) => server.close(r));
  close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('free-form multi-turn chat resumes session across turns', async () => {
  const created = await call('/api/chats', { method: 'POST', body: {} });
  assert.equal(created.status, 201);
  const id = created.data.id;

  const t1 = await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'Viết hook giúp mình' } });
  assert.equal(t1.status, 202);
  const after1 = await waitIdle(id);
  assert.equal(after1.status, 'idle');
  assert.equal(after1.session_id, 'chat-sess-1');
  assert.equal(after1.messages.length, 2);
  assert.equal(after1.messages[1].text, 'Trả lời lượt 1');
  assert.equal(after1.messages[1].can_undo, false);
  assert.equal(after1.title, 'Viết hook giúp mình');

  const t2 = await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'Ngắn hơn nữa' } });
  assert.equal(t2.status, 202);
  const after2 = await waitIdle(id);
  assert.equal(after2.session_id, 'chat-sess-2');
  assert.equal(after2.messages[3].text, 'Trả lời lượt 2 (resumed)');
});

test('CapCut project chat rejects traversal, auto-backups edits, guards CapCut open, and undoes cleanly', async () => {
  const bad = await call('/api/chats', { method: 'POST', body: { projectPath: tmpDir } });
  assert.equal(bad.status, 400);

  const projDir = path.join(capcutDrafts, 'DemoProject');
  const draftFile = path.join(projDir, 'draft_content.json');

  const created = await call('/api/chats', { method: 'POST', body: { projectPath: projDir } });
  assert.equal(created.status, 201);
  assert.equal(created.data.project_name, 'DemoProject');
  assert.equal(created.data.project_summary.width, 1080);
  assert.equal(created.data.project_summary.durationSec, 15);
  assert.equal(created.data.project_summary.textCount, 1);

  const id = created.data.id;

  // Read-only question should NOT keep a backup / undo button.
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'Project có mấy chữ?' } });
  const afterRead = await waitIdle(id);
  assert.equal(afterRead.messages.at(-1).can_undo, false);

  // Edit turn modifies draft_content.json -> keeps backup and exposes can_undo.
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'EDIT_DRAFT đổi tiêu đề' } });
  const afterEdit = await waitIdle(id);
  const editMsg = afterEdit.messages.at(-1);
  assert.equal(editMsg.can_undo, true);
  assert.match(fs.readFileSync(draftFile, 'utf8'), /Tiêu đề đã sửa/);

  // Undo blocked while CapCut is open.
  capcutOpen = true;
  const blocked = await call(`/api/chats/${id}/messages/${editMsg.id}/undo`, { method: 'POST' });
  assert.equal(blocked.status, 409);

  // Close CapCut -> Undo succeeds and restores original draft.
  capcutOpen = false;
  const undone = await call(`/api/chats/${id}/messages/${editMsg.id}/undo`, { method: 'POST' });
  assert.equal(undone.status, 200);
  assert.match(fs.readFileSync(draftFile, 'utf8'), /Tiêu đề gốc/);
  assert.equal(undone.data.messages.at(-1).can_undo, false);
  assert.ok(undone.data.messages.at(-1).restored_at);
  assert.ok(undone.data.session_id, 'undo keeps the session: no full prompt and history resent');

  // The resumed turn after undo is told to re-read; the one after that is told nothing changed.
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'ECHO_PROMPT sau hoàn tác' } });
  const afterUndo = (await waitIdle(id)).messages.at(-1).text;
  assert.match(afterUndo, /vừa bấm Hoàn tác/);
  assert.ok(!afterUndo.includes('Bạn là Trợ lý AI'), 'resumed, not a fresh prompt');
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'ECHO_PROMPT lượt tiếp' } });
  const next = (await waitIdle(id)).messages.at(-1).text;
  assert.ok(!next.includes('vừa bấm Hoàn tác'));
  assert.match(next, /Project không đổi từ cuối lượt trước/);

  // Deleting thread removes it from list.
  const del = await call(`/api/chats/${id}`, { method: 'DELETE' });
  assert.equal(del.status, 204);
  const list = await call('/api/chats');
  assert.ok(!list.data.threads.some((t) => t.id === id));
});

test('SSE stream delivers partial token deltas and done event', async () => {
  const created = await call('/api/chats', { method: 'POST', body: {} });
  const id = created.data.id;

  const ctrl = new AbortController();
  const streamRes = await fetch(`${base}/api/chats/${id}/stream`, {
    headers: { cookie },
    signal: ctrl.signal,
  });
  assert.equal(streamRes.status, 200);

  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'STREAM_TEST' } });

  const reader = streamRes.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let streamed = '';
  let sawDone = false;
  while (!sawDone) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    for (const chunk of buf.split('\n\n')) {
      if (chunk.includes('event: delta')) {
        const m = chunk.match(/data: (.*)/);
        if (m) streamed += JSON.parse(m[1]).delta;
      }
      if (chunk.includes('event: done')) sawDone = true;
    }
    const lastSep = buf.lastIndexOf('\n\n');
    if (lastSep >= 0) buf = buf.slice(lastSep + 2);
  }
  ctrl.abort();
  assert.equal(streamed, 'Xin chào editor!');
});

test('multipart file attachments reach the prompt, serve safely, and block traversal', async () => {
  const created = await call('/api/chats', { method: 'POST', body: {} });
  const id = created.data.id;

  const form = new FormData();
  form.append('text', 'Đọc kịch bản này giúp mình');
  form.append('files', new Blob(['Hook 3 giây đầu cực cuốn'], { type: 'text/plain' }), 'kichban.txt');

  const sendRes = await fetch(`${base}/api/chats/${id}/messages`, {
    method: 'POST',
    headers: { 'x-app-request': '1', cookie },
    body: form,
  });
  assert.equal(sendRes.status, 202);

  const after = await waitIdle(id);
  const userMsg = after.messages[0];
  assert.equal(userMsg.attachments.length, 1);
  assert.equal(userMsg.attachments[0].name, 'kichban.txt');
  assert.equal(after.messages[1].text, 'Đã nhận file kichban.txt');

  // Attachment endpoint serves the uploaded file.
  const dl = await fetch(`${base}/api/chats/${id}/attachments/${encodeURIComponent(userMsg.attachments[0].stored)}`, {
    headers: { cookie },
  });
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-security-policy') || '', /img-src[^;]*blob:/);
  assert.equal(await dl.text(), 'Hook 3 giây đầu cực cuốn');

  // Traversal attempt is blocked.
  const bad = await fetch(`${base}/api/chats/${id}/attachments/..%2F..%2Fapp.db`, {
    headers: { cookie },
  });
  assert.equal(bad.status, 404);
});

test('a folder is attached by its real path and found from a dropped name, never copied', async () => {
  const created = await call('/api/chats', { method: 'POST', body: {} });
  const id = created.data.id;
  const linkedDir = path.join(tmpDir, 'Đơn 12');
  fs.mkdirSync(path.join(linkedDir, 'video'), { recursive: true });
  fs.writeFileSync(path.join(linkedDir, 'kichban.txt'), 'abc');

  const form = new FormData();
  form.append('text', 'Xem thư mục này');
  form.append('folders', JSON.stringify([linkedDir]));
  const sendRes = await fetch(`${base}/api/chats/${id}/messages`, { method: 'POST', headers: { 'x-app-request': '1', cookie }, body: form });
  assert.equal(sendRes.status, 202);
  const atts = (await waitIdle(id)).messages[0].attachments;
  assert.deepEqual(atts.map((a) => [a.name, a.kind]), [['Đơn 12', 'folder']]);
  assert.ok(!fs.existsSync(path.join(tmpDir, 'data', 'chat-uploads', `thread-${id}`)), 'nothing is uploaded');

  const missing = new FormData();
  missing.append('folders', JSON.stringify([path.join(tmpDir, 'khong-co')]));
  const bad = await fetch(`${base}/api/chats/${id}/messages`, { method: 'POST', headers: { 'x-app-request': '1', cookie }, body: missing });
  assert.equal(bad.status, 400);

  // A namesake with different contents is told apart by the fingerprint.
  fs.mkdirSync(path.join(tmpDir, 'khac', 'Đơn 12'), { recursive: true });
  const roots = [{ dir: tmpDir, depth: 3 }];
  const fingerprint = [{ name: 'kichban.txt', dir: false, size: 3 }, { name: 'video', dir: true }];
  assert.deepEqual(await locateFolder({ name: 'Đơn 12', children: fingerprint }, roots), [linkedDir]);
  assert.equal((await locateFolder({ name: 'Đơn 12', children: [] }, roots)).length, 2);
  assert.deepEqual(await locateFolder({ name: 'Đơn 12', children: [{ name: 'kichban.txt', dir: false, size: 99 }] }, roots), []);

  const located = await call('/api/chats/locate-folder', { method: 'POST', body: { name: '../x', children: [] } });
  assert.equal(located.status, 400);
});

test('every account can use the assistant, not only the admin', async () => {
  const db = openDb(path.join(tmpDir, 'data'));
  db.prepare('INSERT INTO clients (username, name, password_hash) VALUES (?, ?, ?)').run('editor1', 'Editor 1', hashPassword('editor-pass'));
  db.close();
  const login = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-app-request': '1' },
    body: JSON.stringify({ username: 'editor1', password: 'editor-pass' }),
  });
  assert.equal(login.status, 200);
  const editorCookie = login.headers.get('set-cookie').split(';')[0];
  const res = await fetch(`${base}/api/chats`, { method: 'POST', headers: { 'x-app-request': '1', cookie: editorCookie, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 201);
});

test('each turn tells the AI when the draft was edited by hand or CapCut is open', async () => {
  const projDir = path.join(capcutDrafts, 'DemoProject');
  const draftFile = path.join(projDir, 'draft_content.json');
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: projDir } })).data.id;

  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'ECHO_PROMPT 1' } });
  const t1 = (await waitIdle(id)).messages.at(-1).text;
  assert.ok(!t1.includes('sửa tay') && !t1.includes('ĐANG MỞ'));

  const data = JSON.parse(fs.readFileSync(draftFile, 'utf8'));
  data.duration = 16_000_000;
  fs.writeFileSync(draftFile, JSON.stringify(data));
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'ECHO_PROMPT 2' } });
  const t2 = (await waitIdle(id)).messages.at(-1).text;
  assert.ok(t2.includes('sửa tay'), 'a hand edit is reported on the resumed turn');
  const base = path.join(tmpDir, 'data', 'chat-backups', `thread-${id}`, 'after-turn');
  assert.ok(t2.includes(`diff "${base}" "${projDir}"`), 'a hand edit asks the AI to diff and learn the habit');
  assert.ok(t2.includes('Đề xuất ghi vào skill') && t2.includes('KHÔNG tự ghi'), 'habits are proposed, never written on their own');
  assert.ok(!t1.includes(' diff "'), 'nothing to learn before the editor touched the project');
  // The snapshot is the draft as this turn left it, i.e. with the editor's edit, so the next diff starts from here.
  assert.equal(JSON.parse(fs.readFileSync(path.join(base, 'draft_content.json'), 'utf8')).duration, 16_000_000);

  capcutOpen = true;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'ECHO_PROMPT 3' } });
  const t3 = (await waitIdle(id)).messages.at(-1).text;
  capcutOpen = false;
  assert.ok(t3.includes('CapCut ĐANG MỞ'));
  assert.ok(!t3.includes('sửa tay'), 'an unchanged draft is not reported');
  assert.ok(!t3.includes(' diff "'), 'an unchanged draft has nothing to learn');
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('assistant reads the same skills as orders, listed for every client, without a skill tied to the chat', async () => {
  const projDir = path.join(capcutDrafts, 'DemoProject');
  // The AI picks the skill from the project, so a skill field on the chat is ignored.
  const created = await call('/api/chats', { method: 'POST', body: { projectPath: projDir, skill: 'bltk-01' } });
  assert.equal(created.status, 201);
  assert.equal(created.data.skill, null);
  const id = created.data.id;

  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'ECHO_PROMPT kiểm tra quy tắc' } });
  const t1 = (await waitIdle(id)).messages.at(-1).text;
  assert.ok(!t1.includes('Editor đã chọn style'), 'chat prompt must not inject skill override');
  assert.ok(t1.includes('chung.md'), 'chat prompt lists chung.md');
  assert.ok(t1.includes('skill của khách → `chung.md`'), 'the skill ranks above the common rules');
  for (const s of ['bltk-01', 'namkhanh-01']) assert.ok(t1.includes(path.join(tmpDir, 'data', 'skills', s, 'SKILL.md')), s);
  assert.ok(t1.includes('skill.mjs" learn '), 'approved habits go in through the tool');
  assert.ok(t1.includes('batch <project> <ops.json>'), 'chat prompt advertises batch command');
  assert.ok(t1.includes('preview '), 'chat prompt advertises visual preview command');
  assert.ok(t1.includes('`logos`, `stickers`'), 'chat prompt points to shared logos and stickers');
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('a video attachment comes with instructions to sample frames', async () => {
  const id = (await call('/api/chats', { method: 'POST', body: {} })).data.id;
  const form = new FormData();
  form.append('text', 'ECHO_PROMPT xem video mẫu');
  form.append('files', new Blob(['x'], { type: 'video/mp4' }), 'mau.mp4');
  await fetch(`${base}/api/chats/${id}/messages`, { method: 'POST', headers: { 'x-app-request': '1', cookie }, body: form });
  const reply = (await waitIdle(id)).messages.at(-1).text;
  assert.ok(reply.includes('ffprobe') && reply.includes(path.join('chat-work', `thread-${id}`, 'frames')));
});

test('an expired session retries once and undo still returns the draft from before the first try', async () => {
  const projDir = path.join(capcutDrafts, 'DemoProject');
  const draftFile = path.join(projDir, 'draft_content.json');
  const original = fs.readFileSync(draftFile, 'utf8');
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: projDir } })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'Chào' } });
  await waitIdle(id);

  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'EXPIRED sửa tiêu đề' } });
  const done = await waitIdle(id);
  const msg = done.messages.at(-1);
  assert.ok(msg.text.startsWith('Đã sửa sau khi nối lại.'));
  assert.equal(msg.can_undo, true);
  const undone = await call(`/api/chats/${id}/messages/${msg.id}/undo`, { method: 'POST' });
  assert.equal(undone.status, 200);
  assert.equal(fs.readFileSync(draftFile, 'utf8'), original);
});

test('an encrypted CapCut project cannot be attached', async () => {
  const res = await call('/api/chats', { method: 'POST', body: { projectPath: path.join(capcutDrafts, 'EncProject') } });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /mã hoá/);
});

test('free chat without a project gets a plain agent prompt', async () => {
  const id = (await call('/api/chats', { method: 'POST', body: {} })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'ECHO_PROMPT xin chào' } });
  const prompt = (await waitIdle(id)).messages.at(-1).text;
  assert.ok(prompt.includes('xin chào'));
  for (const s of ['capcut-draft.mjs', 'chung.md', 'Quy tắc bắt buộc', 'transcribe_media.py', 'CapCut']) assert.ok(!prompt.includes(s), s);
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('the first prompt points the AI at the CapCut and media tools', async () => {
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: path.join(capcutDrafts, 'DemoProject') } })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'ECHO_PROMPT' } });
  const prompt = (await waitIdle(id)).messages.at(-1).text;
  for (const tool of ['capcut-draft.mjs', 'timeline', 'assets', 'clone', 'bộ hay dùng', 'preset', 'transcribe_media.py', 'catalog_media.py', 'hyperframes-render.mjs', 'MOTION.md']) assert.ok(prompt.includes(tool), tool);
  // Skills are seeded into the data folder and listed with how to recognise the client.
  const skillsDir = path.join(tmpDir, 'data', 'skills');
  for (const f of ['chung.md', 'bltk-inax', 'melia', 'bltk-01', 'ke-chuyen']) assert.ok(prompt.includes(path.join(skillsDir, f)), f);
  assert.match(prompt, /Melia – Khóa thông minh\..*vân tay/);
  assert.match(prompt, /Không xoá thứ editor đã đặt trên timeline/);
  assert.match(prompt, /lời editor ở lượt này → skill editor đưa vào cuộc trò chuyện → .*skill của khách → `chung\.md`/);
  assert.match(prompt, /onset_s.*onset_e/);
  assert.match(prompt, /chừa đệm an toàn/);
  assert.doesNotMatch(prompt, /không chừa đuôi/i);
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('a turn that breaks the project is rolled back automatically and the editor is told', async () => {
  const draftFile = path.join(capcutDrafts, 'DemoProject', 'draft_content.json');
  const original = fs.readFileSync(draftFile, 'utf8');
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: path.join(capcutDrafts, 'DemoProject') } })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'BREAK_DRAFT' } });
  const msg = (await waitIdle(id)).messages.at(-1);
  assert.equal(fs.readFileSync(draftFile, 'utf8'), original);
  assert.match(msg.text, /tự khôi phục/);
  assert.equal(msg.can_undo, false);
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('stopping mid-edit restores the project', async () => {
  const draftFile = path.join(capcutDrafts, 'DemoProject', 'draft_content.json');
  const original = fs.readFileSync(draftFile, 'utf8');
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: path.join(capcutDrafts, 'DemoProject') } })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'SLOW_EDIT' } });
  const deadline = Date.now() + 5000;
  while (fs.readFileSync(draftFile, 'utf8') === original && Date.now() < deadline) await new Promise((r) => setTimeout(r, 30));
  await call(`/api/chats/${id}/cancel`, { method: 'POST' });
  let restored = false;
  for (let i = 0; i < 100 && !restored; i += 1) {
    await new Promise((r) => setTimeout(r, 50));
    restored = fs.readFileSync(draftFile, 'utf8') === original;
  }
  assert.ok(restored, 'the half-done edit is undone');
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('an AI edit is copied to every timeline copy CapCut keeps', async () => {
  const dir = path.join(capcutDrafts, 'SyncProject');
  const draft = JSON.parse(fs.readFileSync(path.join(capcutDrafts, 'DemoProject', 'draft_content.json'), 'utf8'));
  draft.id = 'TL-1';
  const text = JSON.stringify(draft);
  fs.mkdirSync(path.join(dir, 'Timelines', 'TL-1'), { recursive: true });
  for (const f of ['draft_content.json', 'template-2.tmp', path.join('Timelines', 'TL-1', 'draft_content.json')]) fs.writeFileSync(path.join(dir, f), text);
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: dir } })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'EDIT_DRAFT' } });
  await waitIdle(id);
  const root = fs.readFileSync(path.join(dir, 'draft_content.json'), 'utf8');
  assert.match(root, /Tiêu đề đã sửa/);
  assert.equal(fs.readFileSync(path.join(dir, 'template-2.tmp'), 'utf8'), root);
  assert.equal(fs.readFileSync(path.join(dir, 'Timelines', 'TL-1', 'draft_content.json'), 'utf8'), root);
});

test('regenerate and edit-last replace the old answer and undo its project change first', async () => {
  const draftFile = path.join(capcutDrafts, 'DemoProject', 'draft_content.json');
  const original = fs.readFileSync(draftFile, 'utf8');
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: path.join(capcutDrafts, 'DemoProject') } })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'EDIT_DRAFT đổi tiêu đề' } });
  assert.equal((await waitIdle(id)).messages.at(-1).can_undo, true);

  capcutOpen = true;
  assert.equal((await call(`/api/chats/${id}/retry`, { method: 'POST', body: {} })).status, 409, 'cannot undo under an open CapCut');
  capcutOpen = false;

  const edited = await call(`/api/chats/${id}/retry`, { method: 'POST', body: { text: 'ECHO_PROMPT chỉ hỏi thôi' } });
  assert.equal(edited.status, 202);
  assert.equal(fs.readFileSync(draftFile, 'utf8'), original, 'the old edit is undone before the new run');
  const afterEdit = await waitIdle(id);
  assert.equal(afterEdit.messages.length, 2);
  assert.equal(afterEdit.messages[0].text, 'ECHO_PROMPT chỉ hỏi thôi');
  assert.ok(!afterEdit.messages[1].text.includes('EDIT_DRAFT'), 'the replaced request is gone from the new prompt');

  await call(`/api/chats/${id}/retry`, { method: 'POST', body: {} });
  assert.equal((await waitIdle(id)).messages.length, 2);
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('an AI binary that cannot start leaves the chat in an error state, not stuck running', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-badbin-'));
  const bad = path.join(dir, 'runner.mjs');
  fs.writeFileSync(bad, 'console.log(1)');
  const created = createApp({ dataDir: path.join(dir, 'data'), password: PASSWORD, claudeBin: bad });
  const srv = created.app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    const login = await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-app-request': '1' }, body: JSON.stringify({ username: 'admin', password: PASSWORD }) });
    const headers = { 'content-type': 'application/json', 'x-app-request': '1', cookie: login.headers.get('set-cookie').split(';')[0] };
    const thread = await (await fetch(`${url}/api/chats`, { method: 'POST', headers, body: '{}' })).json();
    await fetch(`${url}/api/chats/${thread.id}/messages`, { method: 'POST', headers, body: JSON.stringify({ text: 'Chào' }) });
    let state;
    for (let i = 0; i < 100; i += 1) {
      state = await (await fetch(`${url}/api/chats/${thread.id}`, { headers })).json();
      if (state.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(state.status, 'error');
  } finally {
    await new Promise((r) => srv.close(r));
    created.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Gemini (Antigravity) stream emits granular status updates, deltas, and saves conversation_id', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-agy-'));
  const fakeAgy = path.join(dir, 'fake-chat-agy.js');
  fs.writeFileSync(fakeAgy, `
const emit = (e) => console.log(JSON.stringify(e));
for await (const _ of process.stdin) { /* drain */ }
const cid = 'agy-chat-1';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
emit({ event: 'init', conversation_id: cid, init: { model: 'Gemini' } });
await wait(25);
emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'ACTIVE', step_type: 'thinking', thought_delta: '...' } });
await wait(25);
emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'node capcut-draft.mjs timeline "proj"' } } } });
await wait(25);
emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'run_command' } });
await wait(25);
emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Đã kiểm ' } });
await wait(25);
emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: 'tra xong!' } });
emit({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: 'Đã kiểm tra xong!' } });
`);
  const created = createApp({ dataDir: path.join(dir, 'data'), password: PASSWORD, agyBin: fakeAgy });
  const srv = created.app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    const login = await fetch(`${url}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-app-request': '1' },
      body: JSON.stringify({ username: 'admin', password: PASSWORD }),
    });
    const agyCookie = login.headers.get('set-cookie').split(';')[0];
    const headers = { 'content-type': 'application/json', 'x-app-request': '1', cookie: agyCookie };

    const thread = await (await fetch(`${url}/api/chats`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ runner: 'gemini' }),
    })).json();

    const ctrl = new AbortController();
    const streamRes = await fetch(`${url}/api/chats/${thread.id}/stream`, { headers: { cookie: agyCookie }, signal: ctrl.signal });
    await fetch(`${url}/api/chats/${thread.id}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'Kiểm tra timeline' }),
    });

    const reader = streamRes.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const statuses = [];
    let streamed = '';
    let sawDone = false;
    while (!sawDone) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      for (const chunk of buf.split('\n\n')) {
        const m = chunk.match(/data: (.*)/);
        if (!m) continue;
        if (chunk.includes('event: status')) statuses.push(JSON.parse(m[1]).status_label);
        if (chunk.includes('event: delta')) streamed += JSON.parse(m[1]).delta;
        if (chunk.includes('event: done')) sawDone = true;
      }
      const lastSep = buf.lastIndexOf('\n\n');
      if (lastSep >= 0) buf = buf.slice(lastSep + 2);
    }
    ctrl.abort();

    assert.deepEqual(statuses, [
      'AI đang phân tích…',
      'AI đang suy nghĩ…',
      'Đang đọc timeline CapCut…',
      'AI đang tổng hợp kết quả…',
      'AI đang trả lời…',
    ]);
    assert.equal(streamed, 'Đã kiểm tra xong!');

    const finalThread = await (await fetch(`${url}/api/chats/${thread.id}`, { headers })).json();
    assert.equal(finalThread.session_id, 'agy-chat-1');
    assert.equal(finalThread.messages.at(-1).text, 'Đã kiểm tra xong!');
    assert.equal(finalThread.messages.at(-1).runner, 'gemini');
    assert.deepEqual(finalThread.messages.at(-1).steps, ['Đọc timeline CapCut']);
  } finally {
    await new Promise((r) => srv.close(r));
    created.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pinning orders threads first, renaming updates title, and Claude tool steps deduplicate and persist', async () => {
  const first = (await call('/api/chats', { method: 'POST', body: { title: 'Chat 1' } })).data;
  const second = (await call('/api/chats', { method: 'POST', body: { title: 'Chat 2' } })).data;

  // Rename and pin first thread -> should sort above second.
  const updated = await call(`/api/chats/${first.id}`, { method: 'PATCH', body: { title: 'Kịch bản chốt', pinned: true } });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.title, 'Kịch bản chốt');
  assert.equal(updated.data.pinned, true);

  const listPinned = (await call('/api/chats')).data.threads;
  const idxFirst = listPinned.findIndex((t) => t.id === first.id);
  const idxSecond = listPinned.findIndex((t) => t.id === second.id);
  assert.ok(idxFirst < idxSecond, 'pinned thread should appear before unpinned thread');

  // Tool steps from Claude update in-place by tool_use id (no duplicate "Chạy script xử lý") and save runner.
  await call(`/api/chats/${first.id}/messages`, { method: 'POST', body: { text: 'TOOLS_TEST' } });
  const afterTools = await waitIdle(first.id);
  const reply = afterTools.messages.at(-1);
  assert.equal(reply.runner, 'claude');
  assert.deepEqual(reply.steps, ['Đọc timeline CapCut', 'Đọc kichban.txt']);
});

test('switching runner mid-thread preserves recent messages and prior attachment paths in handoff prompt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-order-chat-switch-'));
  const fakeAgy = path.join(dir, 'fake-agy-echo.js');
  fs.writeFileSync(fakeAgy, `
let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const prompt = JSON.parse(raw.trim()).message.content;
console.log(JSON.stringify({ event: 'init', conversation_id: 'agy-switch-1' }));
console.log(JSON.stringify({ event: 'result', result: { status: 'OK', conversation_id: 'agy-switch-1', response: prompt } }));
`);
  const created = createApp({
    dataDir: path.join(dir, 'data'),
    password: PASSWORD,
    claudeBin: fakeRunner,
    agyBin: fakeAgy,
    isCapcutRunning: () => false,
  });
  const srv = created.app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    const login = await fetch(`${url}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-app-request': '1' },
      body: JSON.stringify({ username: 'admin', password: PASSWORD }),
    });
    const c = login.headers.get('set-cookie').split(';')[0];
    const jsonHeaders = { 'content-type': 'application/json', 'x-app-request': '1', cookie: c };
    const wait = async (id) => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const t = await (await fetch(`${url}/api/chats/${id}`, { headers: jsonHeaders })).json();
        if (t.status !== 'running') return t;
        await new Promise((r) => setTimeout(r, 30));
      }
      assert.fail('timed out');
    };

    const thread = await (await fetch(`${url}/api/chats`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ runner: 'claude' }) })).json();

    // Turn 1 with Claude + attachment
    const form = new FormData();
    form.append('text', 'Xem giúp mình file kịch bản này');
    form.append('files', new Blob(['Hook 3s'], { type: 'text/plain' }), 'kichban.txt');
    const r1 = await fetch(`${url}/api/chats/${thread.id}/messages`, {
      method: 'POST',
      headers: { 'x-app-request': '1', cookie: c },
      body: form,
    });
    assert.equal(r1.status, 202);
    const after1 = await wait(thread.id);
    assert.equal(after1.messages[1].runner, 'claude');

    // Switch runner to Gemini
    const sw = await fetch(`${url}/api/chats/${thread.id}`, {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ runner: 'gemini' }),
    });
    assert.equal(sw.status, 200);
    const switched = await sw.json();
    assert.equal(switched.runner, 'gemini');
    assert.equal(switched.session_id, null);

    // Turn 2 with Gemini -> prompt must contain prior conversation AND prior attachment path
    const r2 = await fetch(`${url}/api/chats/${thread.id}/messages`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ text: 'Sửa lại hook ngắn hơn nữa' }),
    });
    assert.equal(r2.status, 202);
    const after2 = await wait(thread.id);
    const geminiMsg = after2.messages.at(-1);
    assert.equal(geminiMsg.runner, 'gemini');
    assert.match(geminiMsg.text, /Xem giúp mình file kịch bản này/);
    assert.match(geminiMsg.text, /Đã nhận file kichban\.txt/);
    assert.match(geminiMsg.text, /File đính kèm ở lượt này:.*kichban\.txt/);
  } finally {
    await new Promise((r) => srv.close(r));
    created.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CapCut project registered in root_meta_info.json outside capcutDrafts is accepted, while unregistered outside path is rejected', async () => {
  const siblingDir = path.join(tmpDir, 'CapCut Drafts', 'SiblingProject');
  const rogueDir = path.join(tmpDir, 'CapCut Drafts', 'NotInMeta');
  fs.mkdirSync(siblingDir, { recursive: true });
  fs.mkdirSync(rogueDir, { recursive: true });
  const draftJson = JSON.stringify({
    canvas_config: { width: 1080, height: 1920 },
    duration: 5_000_000,
    tracks: [],
    materials: { texts: [] },
  });
  fs.writeFileSync(path.join(siblingDir, 'draft_content.json'), draftJson);
  fs.writeFileSync(path.join(rogueDir, 'draft_content.json'), draftJson);
  const metaFile = path.join(capcutDrafts, 'root_meta_info.json');
  fs.writeFileSync(metaFile, JSON.stringify({
    all_draft_store: [{ draft_name: 'Dự án ngoài thư mục gốc', draft_fold_path: siblingDir.replace(/\\/g, '/') }],
  }));
  try {
    const ok = await call('/api/chats', { method: 'POST', body: { projectPath: siblingDir.replace(/\\/g, '/') } });
    assert.equal(ok.status, 201);
    assert.equal(ok.data.project_name, 'Dự án ngoài thư mục gốc');
    assert.equal(ok.data.project_path, path.resolve(siblingDir));

    const blocked = await call('/api/chats', { method: 'POST', body: { projectPath: rogueDir } });
    assert.equal(blocked.status, 400);
  } finally {
    fs.rmSync(metaFile, { force: true });
  }
});

test('messages sent while AI runs are queued, merged into the next turn, and kept after Stop', async () => {
  const id = (await call('/api/chats', { method: 'POST', body: {} })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'SLOW_OK' } });
  assert.equal((await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'ECHO_PROMPT thêm việc A' } })).status, 202);
  const q = await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'thêm việc B' } });
  assert.equal(q.data.status, 'running');
  assert.equal(q.data.messages.filter((m) => m.queued).length, 2);

  const done = await waitIdle(id);
  assert.ok(!done.messages.some((m) => m.queued));
  assert.deepEqual(done.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.equal(done.messages[2].text, 'ECHO_PROMPT thêm việc A\n\nthêm việc B');
  assert.match(done.messages[3].text, /thêm việc A[\s\S]*thêm việc B/);

  // Stop keeps the queue; the user removes or sends it by hand.
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'SLOW_EDIT' } });
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'giữ lại' } });
  const extra = await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'bỏ đi' } });
  const extraId = extra.data.messages.find((m) => m.queued && m.text === 'bỏ đi').id;
  assert.equal((await call(`/api/chats/${id}/queue/${extraId}`, { method: 'DELETE' })).status, 200);
  assert.equal((await call(`/api/chats/${id}/queue/${extraId}`, { method: 'DELETE' })).status, 404);
  await call(`/api/chats/${id}/cancel`, { method: 'POST' });
  const stopped = await waitIdle(id);
  assert.deepEqual(stopped.messages.filter((m) => m.queued).map((m) => m.text), ['giữ lại']);

  assert.equal((await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: '' } })).status, 202);
  const sent = await waitIdle(id);
  assert.ok(!sent.messages.some((m) => m.queued));
  assert.equal(sent.messages.at(-2).text, 'giữ lại');
  assert.equal(sent.messages.at(-1).role, 'assistant');
  assert.equal((await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: '' } })).status, 400);
});

test('work-file serves preview images inside thread workDir safely and blocks traversal or non-images', async () => {
  const id = (await call('/api/chats', { method: 'POST', body: {} })).data.id;
  const dataRoot = path.join(tmpDir, 'data');
  const workDir = path.join(dataRoot, 'chat-work', `thread-${id}`);
  const gridsDir = path.join(workDir, 'grids');
  fs.mkdirSync(gridsDir, { recursive: true });
  const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  fs.writeFileSync(path.join(workDir, 'preview_sheet.jpg'), fakeJpg);
  fs.writeFileSync(path.join(gridsDir, 'clip_001.jpg'), fakeJpg);
  fs.writeFileSync(path.join(workDir, 'transcript.json'), '{}');
  fs.writeFileSync(path.join(dataRoot, 'outside.png'), fakeJpg);

  const fetchRaw = (rel) => fetch(`${base}/api/chats/${id}/work-file?path=${encodeURIComponent(rel)}`, { headers: { cookie } });

  const r1 = await fetchRaw('preview_sheet.jpg');
  assert.equal(r1.status, 200);
  assert.deepEqual(Buffer.from(await r1.arrayBuffer()), fakeJpg);

  // Nested path works with both POSIX '/' and Windows '\'
  assert.equal((await fetchRaw('grids/clip_001.jpg')).status, 200);
  assert.equal((await fetchRaw('grids\\clip_001.jpg')).status, 200);

  // Non-image, traversal, and missing files are refused.
  assert.equal((await fetchRaw('transcript.json')).status, 400);
  assert.equal((await fetchRaw('../../outside.png')).status, 404);
  assert.equal((await fetchRaw('missing.jpg')).status, 404);
});

// The build procedure is a file the prompt points to; read it in so the checks see what the model would.
function withPipeline(prompt) {
  const file = prompt.match(/`([^`]*QUY_TRINH_DUNG\.md)`/)?.[1];
  assert.ok(file && fs.existsSync(file), 'the prompt names the build procedure file');
  return `${prompt}\n${fs.readFileSync(file, 'utf8')}`;
}

test('a late background result is added to the report instead of replacing it', async () => {
  const id = (await call('/api/chats', { method: 'POST', body: {} })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'LATE_RESULT' } });
  assert.equal((await waitIdle(id)).messages.at(-1).text, 'Báo cáo thật: dài 53 giây.\n\nLệnh chạy nền vừa kết thúc.');
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('an empty project gets the order pipeline: prep, storyboard check, skill plan, style check, demo QA, apply', async () => {
  const projDir = path.join(capcutDrafts, 'EmptyProject');
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: projDir } })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'ECHO_PROMPT edit video cho dự án này' } });
  const t1 = withPipeline((await waitIdle(id)).messages.at(-1).text);
  assert.ok(t1.includes('QUY TRÌNH DỰNG MỚI'), 'an empty timeline is a new edit');
  for (const piece of [` footage "${projDir}"`, ` prep "${projDir}"`, 'storyboard.py', 'broll_index.json', 'style_profile.py', 'render.mjs', ` apply "${projDir}"`, path.join('bltk-01', 'SKILL.md'), path.join('basic', 'SKILL.md')]) {
    assert.ok(t1.includes(piece), `the pipeline names ${piece}`);
  }
  assert.ok(t1.includes(` audit "${projDir}"`), 'every edit ends with the audit');
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('a project with the editor\'s sample follows the sample over notes and reviews every cut like a demo', async () => {
  const projDir = path.join(capcutDrafts, 'DemoProject');
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: projDir } })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'ECHO_PROMPT edit video cho dự án này' } });
  const t1 = withPipeline((await waitIdle(id)).messages.at(-1).text);
  assert.ok(t1.includes('ĐÃ CÓ PHẦN EDITOR LÀM SẴN'), 'footage on the timeline is built from the sample');
  const order = ['lời editor ở lượt này', 'phần mẫu editor làm sẵn trên timeline', 'skill của khách', '`chung.md` → mặc định'].map((p) => t1.indexOf(p));
  assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])), 'editor turn → sample → skill → chung.md → layout defaults');
  const build = t1.slice(t1.indexOf('ĐÃ CÓ PHẦN EDITOR LÀM SẴN (chuẩn'));
  assert.ok(build.includes(` footage "${projDir}"`) && build.indexOf(` footage "${projDir}"`) < build.indexOf(` prep "${projDir}"`), 'clips are chosen before prep');
  assert.ok(t1.includes('kể cả khi skill của khách nói khác'), 'the sample\'s fixed rules beat the skill');
  assert.ok(t1.includes(`preview "${projDir}"`) && t1.includes('--qa') && t1.includes('qa_sheet_'), 'the finished edit gets the demo-style review');
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('after a turn that changed the project, the system audit adds only its new warnings to the reply', async () => {
  const projDir = path.join(capcutDrafts, 'DemoProject');
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: projDir } })).data.id;

  auditCalls.length = 0;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'xin chào' } });
  assert.equal((await waitIdle(id)).messages.at(-1).text, 'Trả lời lượt 1');
  assert.equal(auditCalls.length, 0, 'a turn that changed nothing is not audited');

  auditIssues = [{ kind: 'person-overlap', at: 1.5, detail: 'Chữ "GIÁ TỐT" đè lên người nói (80%)' }];
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'EDIT_DRAFT' } });
  const reply = (await waitIdle(id)).messages.at(-1).text;
  auditIssues = [];
  assert.ok(reply.startsWith('Đã đổi chữ thành Tiêu đề đã sửa.'));
  assert.match(reply, /📋 Thay đổi thật trên timeline \(sửa 1 đoạn\):\n- Sửa 0\.00s chữ "Tiêu đề gốc": đổi thành "Tiêu đề đã sửa"/);
  assert.ok(reply.includes('1.50s: Chữ "GIÁ TỐT" đè lên người nói (80%)'), reply);
  assert.equal(auditCalls.length, 1);
  assert.equal(auditCalls[0].projectPath, projDir);
  assert.ok(fs.existsSync(auditCalls[0].beforeFile), 'the audit compares against the draft from before the turn');
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('a project with the editor rough cut or sample is built from that sample with the order checks, never a skill', async () => {
  const projDir = path.join(capcutDrafts, 'DemoProject');
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: projDir } })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'ECHO_PROMPT dựng video từ bản ráp thô' } });
  const t1 = withPipeline((await waitIdle(id)).messages.at(-1).text);
  assert.ok(t1.includes('PHẦN EDITOR LÀM SẴN'));
  for (const piece of [` footage "${projDir}"`, ` prep "${projDir}"`, 'storyboard.py', `learn --project "${projDir}@`, `--draft "${projDir}@0-`, '--to <giây hết bản mới>']) {
    assert.ok(t1.includes(piece), `the in-project pipeline names ${piece}`);
  }
  assert.ok(!t1.includes(' --skill <id>') && !t1.includes(' apply "'), 'the look comes from the sample, not a skill plan');
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('a project holding only the editor set pieces is still a new edit that keeps them', async () => {
  const projDir = path.join(capcutDrafts, 'LogoProject');
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: projDir } })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'ECHO_PROMPT edit video' } });
  const t1 = withPipeline((await waitIdle(id)).messages.at(-1).text);
  assert.ok(t1.includes('QUY TRÌNH DỰNG MỚI') && t1.includes('apply tự ẩn các lớp đó'));
  assert.ok(t1.includes(` apply "${projDir}"`));
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('a turn cut off by the server stopping is restored on the next start', async () => {
  const dataDir = path.join(tmpDir, 'data-recover');
  const proj = path.join(capcutDrafts, 'RecoverProject');
  fs.mkdirSync(proj, { recursive: true });
  const draftFile = path.join(proj, 'draft_content.json');
  const original = fs.readFileSync(path.join(capcutDrafts, 'EmptyProject', 'draft_content.json'), 'utf8');
  fs.writeFileSync(draftFile, original);

  // The state a hard kill (taskkill /F) leaves: thread running, marker and backup on disk, project half-edited.
  const db = openDb(dataDir);
  const threadId = Number(db.prepare("INSERT INTO chat_threads (project_path, project_name, status) VALUES (?, 'RecoverProject', 'running')").run(proj).lastInsertRowid);
  db.close();
  const backups = path.join(dataDir, 'chat-backups', `thread-${threadId}`);
  fs.mkdirSync(backups, { recursive: true });
  const backupFile = path.join(backups, '1-draft_content.json');
  fs.writeFileSync(backupFile, original);
  const { sha256File } = await import('../src/capcut.js');
  fs.writeFileSync(path.join(backups, 'inflight.json'), JSON.stringify({ backupFile, beforeHash: sha256File(draftFile) }));
  fs.writeFileSync(draftFile, '{"half": true}');

  const restarted = createApp({ dataDir, password: PASSWORD, claudeBin: fakeRunner, capcutDrafts, isCapcutRunning: () => false });
  try {
    assert.equal(fs.readFileSync(draftFile, 'utf8'), original, 'the half-done edit is undone');
    assert.ok(!fs.existsSync(path.join(backups, 'inflight.json')));
    const check = openDb(dataDir);
    assert.equal(check.prepare('SELECT status FROM chat_threads WHERE id = ?').get(threadId).status, 'idle');
    assert.match(check.prepare('SELECT text FROM chat_messages WHERE thread_id = ?').get(threadId).text, /Server đã tắt[\s\S]*khôi phục project/);
    check.close();
  } finally {
    restarted.close();
  }
});

test('Stop restores the project at once, so a turn sent right after starts from the clean draft', async () => {
  const draftFile = path.join(capcutDrafts, 'DemoProject', 'draft_content.json');
  const original = fs.readFileSync(draftFile, 'utf8');
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: path.join(capcutDrafts, 'DemoProject') } })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'SLOW_EDIT' } });
  const deadline = Date.now() + 5000;
  while (fs.readFileSync(draftFile, 'utf8') === original && Date.now() < deadline) await new Promise((r) => setTimeout(r, 30));
  await call(`/api/chats/${id}/cancel`, { method: 'POST' });
  assert.equal(fs.readFileSync(draftFile, 'utf8'), original, 'restored before cancel returns');
  assert.equal((await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'SLOW_OK' } })).status, 202);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await call(`/api/chats/${id}`)).data.status, 'running', 'the old run closing late does not clear the new one');
  await waitIdle(id);
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('redo after the editor changed the project by hand warns and keeps a copy of that work', async () => {
  const dir = path.join(capcutDrafts, 'HandEditProject');
  fs.mkdirSync(dir, { recursive: true });
  const draftFile = path.join(dir, 'draft_content.json');
  const original = fs.readFileSync(path.join(capcutDrafts, 'DemoProject', 'draft_content.json'), 'utf8').replace('Tiêu đề đã sửa', 'Tiêu đề gốc');
  fs.writeFileSync(draftFile, original);
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: dir } })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'EDIT_DRAFT' } });
  assert.equal((await waitIdle(id)).hand_edited, false);
  const byHand = fs.readFileSync(draftFile, 'utf8').replace('Tiêu đề đã sửa', 'Editor tự sửa');
  fs.writeFileSync(draftFile, byHand);
  assert.equal((await call(`/api/chats/${id}`)).data.hand_edited, true);

  await call(`/api/chats/${id}/retry`, { method: 'POST', body: { text: 'chỉ hỏi' } });
  await waitIdle(id);
  assert.equal(fs.readFileSync(draftFile, 'utf8'), original);
  const backups = path.join(tmpDir, 'data', 'chat-backups', `thread-${id}`);
  const kept = fs.readdirSync(backups).filter((f) => f.startsWith('pre-redo-'));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(backups, kept[0]), 'utf8'), byHand);
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('switching project drops the old build, backups and hand-edit baseline', async () => {
  const demo = path.join(capcutDrafts, 'SwitchProject');
  fs.mkdirSync(demo, { recursive: true });
  fs.writeFileSync(path.join(demo, 'draft_content.json'), fs.readFileSync(path.join(capcutDrafts, 'DemoProject', 'draft_content.json'), 'utf8').replace('Tiêu đề đã sửa', 'Tiêu đề gốc'));
  const id = (await call('/api/chats', { method: 'POST', body: { projectPath: demo } })).data.id;
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'EDIT_DRAFT' } });
  assert.equal((await waitIdle(id)).messages.at(-1).can_undo, true);
  const build = path.join(tmpDir, 'data', 'chat-work', `thread-${id}`, 'build', 'work');
  fs.mkdirSync(build, { recursive: true });
  fs.writeFileSync(path.join(build, 'transcript.json'), '[]');

  const moved = await call(`/api/chats/${id}`, { method: 'PATCH', body: { projectPath: path.join(capcutDrafts, 'LogoProject') } });
  assert.equal(moved.status, 200);
  assert.ok(moved.data.messages.every((m) => !m.can_undo), 'the old project backup never lands in the new project');
  assert.equal(moved.data.hand_edited, false);
  assert.ok(!fs.existsSync(path.join(tmpDir, 'data', 'chat-work', `thread-${id}`, 'build')));
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

function unzip(buf) {
  const files = {};
  const end = buf.length - 22;
  let at = buf.readUInt32LE(end + 16);
  for (let i = 0; i < buf.readUInt16LE(end + 10); i += 1) {
    const nameLen = buf.readUInt16LE(at + 28);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    const local = buf.readUInt32LE(at + 42);
    const start = local + 30 + buf.readUInt16LE(local + 26);
    const data = inflateRawSync(buf.subarray(start, start + buf.readUInt32LE(at + 20)));
    assert.equal(crc32(data), buf.readUInt32LE(at + 16));
    files[name] = data.toString('utf8');
    at += 46 + nameLen;
  }
  return files;
}

test('each turn is logged, stopped ones too, and exported as one zip without media', async () => {
  const { data: { id } } = await call('/api/chats', { method: 'POST', body: { projectPath: path.join(capcutDrafts, 'DemoProject') } });
  const url = `/api/chats/${id}`;
  await call(`${url}/messages`, { method: 'POST', body: { text: 'TOOLS_TEST' } });
  await waitIdle(id);
  const waitFor = async (until) => {
    const deadline = Date.now() + 5000;
    while (!(await until())) {
      assert.ok(Date.now() < deadline, 'timed out');
      await new Promise((r) => setTimeout(r, 30));
    }
  };
  await call(`${url}/messages`, { method: 'POST', body: { text: 'SLOW_EDIT' } });
  await waitFor(async () => (await call(url)).data.live_text === 'Đang sửa');
  await call(`${url}/cancel`, { method: 'POST' });
  const logFile = path.join(tmpDir, 'data', 'chat-logs', `thread-${id}.jsonl`);
  await waitFor(() => fs.readFileSync(logFile, 'utf8').includes('"stopped_by":"editor"'));

  const work = path.join(tmpDir, 'data', 'chat-work', `thread-${id}`);
  fs.writeFileSync(path.join(work, 'plan có dấu.json'), '{"a":1}');
  fs.writeFileSync(path.join(work, 'demo.mp4'), 'video');
  const res = await fetch(`${base}${url}/support-log`, { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /log-chat-.*\.zip/);
  const files = unzip(Buffer.from(await res.arrayBuffer()));

  const events = files['log.jsonl'].trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(events[0].message, 'TOOLS_TEST');
  assert.ok(events[0].prompt.includes('TOOLS_TEST'));
  assert.ok(files['log.jsonl'].includes('node capcut-draft.mjs timeline .'), 'the real command, not only its label');
  assert.ok(!events.some((e) => e.event?.type === 'stream_event'), 'no word-by-word pieces');
  assert.equal(events.find((e) => e.type === 'turn_end').reply, 'Đã xong 2 bước.');
  assert.equal(events.find((e) => e.stopped_by === 'editor').live_text, 'Đang sửa');
  assert.ok(events.some((e) => e.type === 'turn_end' && e.status === 'stopped'));
  assert.equal(files['chat-work/plan có dấu.json'], '{"a":1}');
  assert.ok(files['project/draft_content.json']);
  assert.ok(!('chat-work/demo.mp4' in files));
  const info = JSON.parse(files['thong-tin.json']);
  assert.equal(info.files.find((f) => f.name === 'chat-work/demo.mp4').included, false);
  assert.equal(info.messages[0].text, 'TOOLS_TEST');

  assert.equal((await fetch(`${base}${url}/support-log`)).status, 401);
  await call(url, { method: 'DELETE' });
  assert.ok(fs.existsSync(logFile), 'the log outlives the chat');
  assert.equal((await call(`${url}/support-log`)).status, 404);
});

test('logs drop image data and secrets, and expire 30 days after their chat is deleted', async () => {
  process.env.FAKE_API_KEY = 'super-secret-value';
  const { createChatLog } = await import('../src/chat-log.js?secrets');
  const dir = path.join(tmpDir, 'log-data', 'chat-logs');
  fs.mkdirSync(dir, { recursive: true });
  const old = new Date(Date.now() - 31 * 24 * 3600_000);
  for (const n of [1, 2, 3]) fs.writeFileSync(path.join(dir, `thread-${n}.jsonl`), '');
  for (const n of [1, 2]) fs.utimesSync(path.join(dir, `thread-${n}.jsonl`), old, old);
  const log = createChatLog(path.join(tmpDir, 'log-data'), [1]);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['thread-1.jsonl', 'thread-3.jsonl']);
  log.write(1, 'ai', { event: { data: 'iVBORw0K'.repeat(500), text: 'key=super-secret-value', tool_use_result: 'x' } });
  const line = fs.readFileSync(path.join(dir, 'thread-1.jsonl'), 'utf8');
  assert.ok(line.length < 300 && !line.includes('super-secret-value') && !line.includes('tool_use_result'));
  delete process.env.FAKE_API_KEY;
});

test('a turn whose render waits in the machine queue says so, then goes on', async () => {
  const { data: { id } } = await call('/api/chats', { method: 'POST', body: {} });
  await call(`/api/chats/${id}/messages`, { method: 'POST', body: { text: 'HEAVY_WAIT' } });
  const labels = [];
  let chat;
  const deadline = Date.now() + 15_000;
  do {
    assert.ok(Date.now() < deadline, 'timed out');
    chat = (await call(`/api/chats/${id}`)).data;
    if (chat.status_label && chat.status_label !== labels.at(-1)) labels.push(chat.status_label);
    await new Promise((r) => setTimeout(r, 50));
  } while (chat.status === 'running');
  const at = labels.indexOf('Đang chờ tới lượt render, còn 1 việc nặng phía trước…');
  assert.ok(at >= 0 && at < labels.length - 1, labels.join(' | '));
  assert.equal(chat.messages.at(-1).text, 'limit 7200000');
  assert.deepEqual(fs.readdirSync(process.env.HEAVY_QUEUE_DIR), [], 'a finished turn leaves nothing in the queue');
  await call(`/api/chats/${id}`, { method: 'DELETE' });
});

test('two chats cannot edit the same project at the same time', async () => {
  const demo = path.join(capcutDrafts, 'DemoProject');
  const a = (await call('/api/chats', { method: 'POST', body: { projectPath: demo } })).data.id;
  const b = (await call('/api/chats', { method: 'POST', body: { projectPath: demo } })).data.id;
  const free = (await call('/api/chats', { method: 'POST', body: {} })).data.id;
  await call(`/api/chats/${a}/messages`, { method: 'POST', body: { text: 'SLOW_EDIT' } });
  const blocked = await call(`/api/chats/${b}/messages`, { method: 'POST', body: { text: 'sửa tiếp' } });
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /cuộc trò chuyện khác/);
  assert.equal((await call(`/api/chats/${free}/messages`, { method: 'POST', body: { text: 'hỏi chung' } })).status, 202, 'chats without that project are not blocked');
  await call(`/api/chats/${a}/cancel`, { method: 'POST' });
  assert.equal((await call(`/api/chats/${b}/messages`, { method: 'POST', body: { text: 'sửa tiếp' } })).status, 202);
  await waitIdle(b);
  await waitIdle(free);
  for (const t of [a, b, free]) await call(`/api/chats/${t}`, { method: 'DELETE' });
});

test('a build changed after its last demo render is checked again, and a failed or stopped re-check keeps the work', async () => {
  const projDir = path.join(capcutDrafts, 'StaleProject');
  const draftFile = path.join(projDir, 'draft_content.json');
  fs.cpSync(path.join(capcutDrafts, 'DemoProject'), projDir, { recursive: true });
  const original = fs.readFileSync(draftFile, 'utf8');
  const run = async (mode, during) => {
    fs.writeFileSync(draftFile, original);
    const { data } = await call('/api/chats', { method: 'POST', body: { projectPath: projDir } });
    await call(`/api/chats/${data.id}/messages`, { method: 'POST', body: { text: `STALE_BUILD ${mode}` } });
    await during?.(data.id);
    const chat = await waitIdle(data.id);
    assert.equal(chat.status, 'idle', chat.error);
    assert.equal(chat.messages.length, 2, 'one reply for the turn and its re-check');
    assert.match(fs.readFileSync(draftFile, 'utf8'), /Bản dựng xong/);
    assert.equal(chat.messages[1].can_undo, true);
    const undone = await call(`/api/chats/${data.id}/messages/${chat.messages[1].id}/undo`, { method: 'POST' });
    assert.equal(undone.status, 200);
    assert.match(fs.readFileSync(draftFile, 'utf8'), /Tiêu đề/, 'undo goes back to before the whole turn');
    return chat.messages[1].text;
  };

  const ok = await run('RECHECK_OK');
  assert.match(ok, /^Báo cáo sau khi soát lại\./);
  assert.ok(!ok.includes('chưa được soát trên video'));

  const crashed = await run('RECHECK_CRASH');
  assert.match(crashed, /^Báo cáo lần đầu\./);
  assert.match(crashed, /chưa được soát trên video/);

  const stopped = await run('RECHECK_HANG', async (id) => {
    const deadline = Date.now() + 10_000;
    while (!(await call(`/api/chats/${id}`)).data.status_label?.includes('render lại')) {
      assert.ok(Date.now() < deadline, 're-check never started');
      await new Promise((r) => setTimeout(r, 30));
    }
    await call(`/api/chats/${id}/cancel`, { method: 'POST' });
  });
  assert.match(stopped, /^Báo cáo lần đầu\./);
  assert.match(stopped, /chưa được soát trên video/);
});
