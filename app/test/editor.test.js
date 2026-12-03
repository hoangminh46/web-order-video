import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.js';
import { buildRevisionPrompt } from '../src/claude.js';
import { openDb } from '../src/db.js';
import { editSummary } from '../src/editor.js';

let dataDir;
let base;
let server;
let close;
let cookie;
let planFile;
let orderDir;

async function call(url, { method = 'GET', body } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { cookie, 'x-app-request': '1', ...(body !== undefined && { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-test-'));
  const db = openDb(dataDir);
  db.prepare(`INSERT INTO orders (title, status) VALUES ('Sửa tay', 'done')`).run();
  db.close();
  orderDir = path.join(dataDir, 'orders', '1');
  fs.mkdirSync(path.join(orderDir, 'capcut'), { recursive: true });
  fs.mkdirSync(path.join(orderDir, 'output'), { recursive: true });
  fs.mkdirSync(path.join(orderDir, 'input'), { recursive: true });
  fs.writeFileSync(path.join(orderDir, 'output', 'demo.mp4'), 'demo');
  fs.writeFileSync(path.join(orderDir, 'input', 'a.mp4'), 'not really a video');
  planFile = path.join(orderDir, 'capcut', 'plan.json');
  fs.writeFileSync(planFile, JSON.stringify({
    canvas: [1080, 1920],
    template: '/somewhere/tpl.json',
    tracks: [
      { type: 'video', name: 'A-roll', items: [{ file: path.join(orderDir, 'input', 'a.mp4'), at: 0, dur: 2, from: 1 }] },
      { type: 'text', name: 'Subtitles', items: [{ at: 0, dur: 2, text: 'xin chào' }] },
    ],
  }));
  ({ app: server, close } = createApp({ dataDir, password: 'pw' }));
  server = server.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const res = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-app-request': '1' }, body: JSON.stringify({ password: 'pw', name: 'Thu' }) });
  cookie = res.headers.get('set-cookie').split(';')[0];
});

after(() => {
  server.close();
  close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('editor: loads the plan with media URLs, saves with a version, refuses stale or foreign saves', async () => {
  const { status, data } = await call('/api/orders/1/editor');
  assert.equal(status, 200);
  assert.equal(data.plan.tracks.length, 2);
  const media = Object.values(data.media);
  assert.equal(media.length, 1);
  assert.match(media[0], /^\/api\/orders\/1\/media\/\w+\.mp4$/);
  assert.equal((await fetch(base + media[0], { headers: { cookie } })).status, 200);

  const plan = structuredClone(data.plan);
  plan.tracks[1].items[0].text = 'chào cả nhà';
  plan.template = '/evil/elsewhere.json'; // top-level fields stay the server's
  const saved = await call('/api/orders/1/editor', { method: 'PUT', body: { plan, base: data.hash, session: 's1' } });
  assert.equal(saved.status, 200);
  const disk = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  assert.equal(disk.tracks[1].items[0].text, 'chào cả nhà');
  assert.equal(disk.template, '/somewhere/tpl.json');
  assert.equal(fs.readdirSync(path.join(orderDir, 'versions')).length, 1, 'the first save keeps what was there');
  assert.ok(fs.existsSync(path.join(orderDir, 'work', 'plan.agent.json')));

  // A second save in the same session keeps no extra version.
  plan.tracks[1].items[0].text = 'chào nhé';
  const again = await call('/api/orders/1/editor', { method: 'PUT', body: { plan, base: saved.data.hash, session: 's1' } });
  assert.equal(again.status, 200);
  assert.equal(fs.readdirSync(path.join(orderDir, 'versions')).length, 1);

  // Saving over a plan that changed meanwhile is refused.
  const stale = await call('/api/orders/1/editor', { method: 'PUT', body: { plan, base: saved.data.hash, session: 's1' } });
  assert.equal(stale.status, 409);

  // Files outside the order, assets, skills and source library are refused.
  const foreign = structuredClone(plan);
  foreign.tracks[0].items[0].file = path.join(os.homedir(), '.ssh', 'id_rsa.mp4');
  const bad = await call('/api/orders/1/editor', { method: 'PUT', body: { plan: foreign, base: again.data.hash, session: 's1' } });
  assert.equal(bad.status, 400);
  const broken = structuredClone(plan);
  broken.tracks[1].items[0].dur = -1;
  assert.equal((await call('/api/orders/1/editor', { method: 'PUT', body: { plan: broken, base: again.data.hash, session: 's1' } })).status, 400);

  const db = openDb(dataDir);
  const order = db.prepare('SELECT * FROM orders WHERE id = 1').get();
  db.close();
  assert.ok(order.plan_edited_at, 'the order remembers it was edited by hand');

  // The agent's next revision is told what changed and not to rebuild the plan.
  const summary = editSummary(JSON.parse(fs.readFileSync(path.join(orderDir, 'work', 'plan.agent.json'), 'utf8')), JSON.parse(fs.readFileSync(planFile, 'utf8')));
  assert.match(summary, /chào nhé/);
  const prompt = buildRevisionPrompt({ ...order, session_id: 'x' }, [], path.join(orderDir, 'output'), 'đổi nhạc', { planEdits: summary });
  assert.match(prompt, /KHÔNG chạy lại `plan.py`/);
  assert.match(prompt, /chào nhé/);
});

test('editor: library lists shared SFX with durations and URLs', async () => {
  const { status, data } = await call('/api/orders/1/editor/library?kind=sfx');
  assert.equal(status, 200);
  assert.ok(data.items.length > 0);
  assert.ok(data.items.every((it) => it.url.startsWith('/api/orders/1/media/')));
  assert.ok(data.items.some((it) => it.dur > 0));
  assert.equal((await call('/api/orders/1/editor/library?kind=passwords')).status, 400);
});

test('editor: the page bundle builds', async () => {
  const res = await fetch(`${base}/editor.js`);
  assert.equal(res.status, 200);
  assert.ok((await res.text()).length > 100_000);
  assert.match(await (await fetch(`${base}/editor.css`)).text(), /\.ed-timeline/);
});
