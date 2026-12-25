import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { resolveGrade } from '../renderer/src/effects.ts';
import { createApp } from '../src/app.js';
import { buildPrompt, MOTION_GUIDE } from '../src/claude.js';
import { openDb } from '../src/db.js';
import { createEditor } from '../src/editor.js';
import { buildMotionPrompt, createMotionQueue } from '../src/motion.js';

const temps = [];
const mkTmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wov-motion-test-'));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop(), { recursive: true, force: true });
});

test('buildMotionPrompt switches instructions between full and transparent modes and revisions', () => {
  const config = { skillsDir: mkTmp(), runner: 'claude' };
  const order = { id: 1, title: 'Demo', style: 'auto', text_colors: '{}' };
  const baseClip = { id: 7, prompt: 'So sanh 3 tinh nang', duration: 4, project_dir: '/tmp/clip_7', output_path: '/tmp/motion_7.mp4' };

  const fullPrompt = buildMotionPrompt({ order, clip: { ...baseClip, mode: 'full' }, config, canvas: [1080, 1920], nearbyText: ['Chong tham 100%'] });
  assert.match(fullPrompt, /CHẾ ĐỘ KÍN MÀN HÌNH/);
  assert.match(fullPrompt, /--mode=full/);
  assert.match(fullPrompt, /Chong tham 100%/);
  assert.match(fullPrompt, /ambient float/);
  assert.match(fullPrompt, /renderScene\(state\.t\)/);
  assert.ok(fullPrompt.includes(fs.readFileSync(MOTION_GUIDE, 'utf8').trim()));

  // The clip must follow the customer's own rules, not just the style's name.
  assert.match(fullPrompt, /basic[\\/]SKILL\.md/);
  assert.match(fullPrompt, /Montserrat-Bold\.otf/);
  const skillDir = path.join(config.skillsDir, 'khach-a');
  fs.mkdirSync(skillDir);
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: khach-a\nenabled: true\nlayout: editorial\nfont: UTM-Bebas.ttf\ncolor_accent: #00AA55 Mau nhan\n---\n# Khach A\n');
  const branded = buildMotionPrompt({ order: { ...order, style: 'khach-a' }, clip: { ...baseClip, mode: 'full' }, config });
  assert.ok(branded.includes(path.join(skillDir, 'SKILL.md')));
  assert.match(branded, /UTM-Bebas\.ttf/);
  assert.match(branded, /#00AA55/);
  const auto = buildMotionPrompt({ order, clip: { ...baseClip, mode: 'full' }, config: { ...config, dataDir: config.skillsDir } });
  assert.match(auto, /Style để tự động/);
  assert.match(auto, /plan\.json/);

  const alphaPrompt = buildMotionPrompt({ order, clip: { ...baseClip, mode: 'transparent', output_path: '/tmp/motion_7.webm' }, config: { ...config, dataDir: config.skillsDir }, canvas: [1080, 1920] });
  assert.match(alphaPrompt, /CHẾ ĐỘ NỀN TRONG SUỐT/);
  assert.match(alphaPrompt, /background: transparent !important/);
  assert.match(alphaPrompt, /--mode=transparent/);

  const revPrompt = buildMotionPrompt({ order, clip: { ...baseClip, mode: 'full' }, config: { ...config, dataDir: config.skillsDir }, revision: 'Doi chu sang mau vang' });
  assert.match(revPrompt, /SỬA clip HyperFrames/);
  assert.match(revPrompt, /Doi chu sang mau vang/);
});

test('buildPrompt includes HyperFrames motion rules only when order.motion_graphics is enabled', () => {
  const dir = mkTmp();
  const outputDir = path.join(dir, 'output');
  fs.mkdirSync(outputDir, { recursive: true });
  const files = [{ stored_path: path.join(dir, 'a.mp4'), original_name: 'a.mp4', roll: 'a' }];

  const off = buildPrompt({ id: 1, title: 'T', style: 'auto', brief: '', motion_graphics: 0 }, files, outputDir, { skillsDir: dir });
  assert.doesNotMatch(off, /HOẠT HỌA MOTION GRAPHICS/);
  assert.doesNotMatch(off, /MOTION\.md/);

  const on = buildPrompt({ id: 1, title: 'T', style: 'auto', brief: '', motion_graphics: 1 }, files, outputDir, { skillsDir: dir });
  assert.match(on, /HOẠT HỌA MOTION GRAPHICS/);
  assert.match(on, /"transparent": true/);
  assert.match(on, /--mode=transparent/);
  assert.match(on, /MOTION\.md/);
});

test('createMotionQueue runs enqueue, revise, cancel and remove cleanly', async () => {
  const dataDir = mkTmp();
  const db = openDb(dataDir);
  db.prepare(`INSERT INTO orders (title, style, brief) VALUES ('Test', 'auto', '')`).run();
  const orderId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);

  const calls = [];
  const queue = createMotionQueue(db, { dataDir, skillsDir: dataDir, runner: 'claude' }, {
    runJob: async (clip, _order, revision) => {
      calls.push({ id: clip.id, mode: clip.mode, revision });
      fs.mkdirSync(clip.project_dir, { recursive: true });
      fs.mkdirSync(path.dirname(clip.output_path), { recursive: true });
      fs.writeFileSync(path.join(clip.project_dir, 'index.html'), '<html></html>');
      fs.writeFileSync(clip.output_path, Buffer.from('fake-video'));
      return { ok: true };
    },
  });

  try {
    const created = queue.enqueue(orderId, { prompt: 'Bieu do doanh thu', mode: 'transparent', duration: 5, at: 12.5 });
    assert.equal(created.mode, 'transparent');
    assert.ok(created.output_path.endsWith('.webm'));
    await new Promise((r) => setTimeout(r, 30));

    const done = queue.get(created.id);
    assert.equal(done.status, 'done');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].revision, null);
    assert.ok(fs.existsSync(done.output_path));

    queue.revise(created.id, 'Lam chu to hon', { mode: 'full', duration: 3.5 });
    await new Promise((r) => setTimeout(r, 30));
    const revised = queue.get(created.id);
    assert.equal(revised.status, 'done');
    assert.equal(revised.mode, 'full');
    assert.equal(revised.duration, 3.5);
    assert.ok(revised.output_path.endsWith('.mp4'));
    assert.equal(calls[1].revision, 'Lam chu to hon');

    assert.equal(queue.remove(created.id), true);
    assert.equal(queue.get(created.id), null);
    assert.equal(fs.existsSync(revised.output_path), false);
    assert.equal(fs.existsSync(revised.project_dir), false);
  } finally {
    queue.stop();
    db.close();
  }
});

test('a queued revision survives a server restart', async () => {
  const dataDir = mkTmp();
  const db = openDb(dataDir);
  const orderId = Number(db.prepare(`INSERT INTO orders (title, style, brief) VALUES ('Test', 'auto', '')`).run().lastInsertRowid);
  const config = { dataDir, skillsDir: dataDir, runner: 'claude' };
  const before = createMotionQueue(db, config, { runJob: (clip) => (clip.prompt === 'treo' ? new Promise(() => {}) : { ok: true }) });
  const clip = before.enqueue(orderId, { prompt: 'goc' });
  await new Promise((r) => setTimeout(r, 30));
  before.enqueue(orderId, { prompt: 'treo' });
  before.revise(clip.id, 'Doi mau vang');
  before.stop();

  const revisions = [];
  const after = createMotionQueue(db, config, { runJob: (c, _order, revision) => { revisions.push([c.id, revision]); return { ok: true }; } });
  try {
    after.tick();
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(revisions, [[clip.id, 'Doi mau vang']]);
    assert.equal(after.get(clip.id).revision, null);
  } finally {
    after.stop();
    db.close();
  }
});

test('the fallback render leaves the server responsive and can be cancelled', async () => {
  const dataDir = mkTmp();
  const db = openDb(dataDir);
  const orderId = Number(db.prepare(`INSERT INTO orders (title, style, brief) VALUES ('Test', 'auto', '')`).run().lastInsertRowid);
  const renderScript = path.join(dataDir, 'render.mjs');
  fs.writeFileSync(renderScript, `import fs from 'node:fs';
const [dir, out] = process.argv.slice(2);
fs.writeFileSync(dir + '/started', '');
setTimeout(() => fs.writeFileSync(out, 'video'), 1500);`);
  // node rejects the AI flags and exits at once, like an AI run that ends without rendering.
  const queue = createMotionQueue(db, { dataDir, skillsDir: dataDir, runner: 'claude', claudeBin: process.execPath }, { renderScript });
  const until = async (check) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(check());
  };
  const begin = async () => {
    const clip = queue.enqueue(orderId, { prompt: 'x' });
    fs.writeFileSync(path.join(clip.project_dir, 'index.html'), '<html></html>');
    await until(() => fs.existsSync(path.join(clip.project_dir, 'started')));
    assert.equal(queue.get(clip.id).status, 'running');
    return clip;
  };
  try {
    const first = await begin();
    await until(() => queue.get(first.id).status !== 'running');
    assert.equal(queue.get(first.id).status, 'done');

    const second = await begin();
    queue.cancel(second.id);
    await until(() => queue.get(second.id).status !== 'running');
    assert.equal(queue.get(second.id).status, 'cancelled');
    assert.equal(fs.existsSync(second.output_path), false);
  } finally {
    queue.stop();
    db.close();
  }
});

test('editor.validate accepts boolean transparent on video items and rejects invalid values', () => {
  const dataDir = mkTmp();
  const order = { id: 1 };
  const clipPath = path.join(dataDir, 'orders', '1', 'work', 'motion_media', 'motion_1.webm');
  fs.mkdirSync(path.dirname(clipPath), { recursive: true });
  fs.writeFileSync(clipPath, 'x');
  const ed = createEditor({ config: { dataDir, skillsDir: dataDir }, skillDirOf: () => null, libraryRoot: () => '', linked: () => ({ order: [], kho: [] }) });
  const base = { canvas: [1080, 1920], tracks: [] };

  const ok = ed.validate(order, base, { tracks: [{ type: 'video', items: [{ at: 1, dur: 3, file: clipPath, transparent: true }] }] });
  assert.equal(ok.tracks[0].items[0].transparent, true);

  assert.throws(
    () => ed.validate(order, base, { tracks: [{ type: 'video', items: [{ at: 1, dur: 3, file: clipPath, transparent: 'yes' }] }] }),
    /nền trong suốt không hợp lệ/,
  );
});

test('order API persists motion_graphics checkbox and motion clip delete guards plan references', async () => {
  const dataDir = mkTmp();
  const { app, close } = createApp({ dataDir, skillsDir: dataDir, password: 'pw', runner: 'claude', claudeBin: 'false' });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-app-request': '1' },
      body: JSON.stringify({ username: 'admin', password: 'pw' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const headers = { 'Content-Type': 'application/json', 'x-app-request': '1', Cookie: cookie };

    const createRes = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'Motion order', style: 'auto', brief: 'Test', motion_graphics: true }),
    });
    assert.equal(createRes.status, 201);
    const order = await createRes.json();
    assert.equal(order.motion_graphics, 1);

    const patchRes = await fetch(`${base}/api/orders/${order.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ motion_graphics: false }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal((await patchRes.json()).motion_graphics, 0);

    const badMotion = await fetch(`${base}/api/orders/${order.id}/motion`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Test', duration: 99 }),
    });
    assert.equal(badMotion.status, 400);

    const listRes = await fetch(`${base}/api/orders/${order.id}/motion`, { headers: { Cookie: cookie } });
    assert.equal(listRes.status, 200);
    assert.deepEqual((await listRes.json()).clips, []);
  } finally {
    await new Promise((r) => server.close(r));
    close();
  }
});

test('a grade written in the plan is drawn as is; only "grade: true" takes the template values', () => {
  const tpl = { brightness: 0.19, saturation: 0.16 };
  assert.deepEqual(resolveGrade({ contrast: 0.12 }, tpl), { contrast: 0.12 });
  assert.deepEqual(resolveGrade(true, tpl), tpl);
  assert.equal(resolveGrade(false, tpl), null);
});
