import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { buildDraft, stageDraft, stagedDraftFile } from '../src/capcut.js';
import { buildArgs, buildPrompt } from '../src/claude.js';
import { openDb } from '../src/db.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.js');

let dataDir;
let skillsDir;
let draftsDir;
let base;
let server;
let close;
let adminCookie = '';
let clientCookie = '';

const cookieOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

async function call(url, { method = 'GET', body, cookie = adminCookie } = {}) {
  const headers = { 'x-app-request': '1', cookie };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}

function seedSkill(id, meta, skillMd = '# ' + id, styleMd = '# style ' + id) {
  const dir = path.join(skillsDir, id);
  fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skill.json'), JSON.stringify({ id, ...meta }, null, 2));
  fs.writeFileSync(path.join(dir, 'SKILL.md'), skillMd);
  fs.writeFileSync(path.join(dir, 'references', 'style.md'), styleMd);
  return dir;
}

function createSampleCapcutProject(name, { encrypted = false, extraText = null } = {}) {
  const projDir = path.join(draftsDir, name);
  fs.mkdirSync(projDir, { recursive: true });
  if (encrypted) {
    fs.writeFileSync(path.join(projDir, 'draft_content.json'), 'ZW5jcnlwdGVkLWNhcGN1dC1kcmFmdA==');
    return projDir;
  }
  const probe = () => ({ duration: 30, width: 1080, height: 1920, hasAudio: true });
  const fontFile = path.join(dataDir, 'DemoFont.ttf');
  const videoFile = path.join(dataDir, 'clip.mp4');
  const imgFile = path.join(dataDir, 'logo.png');
  const sfxFile = path.join(dataDir, 'pop.mp3');
  for (const f of [fontFile, videoFile, imgFile, sfxFile]) {
    if (!fs.existsSync(f)) fs.writeFileSync(f, 'dummy');
  }
  const items = [
    { text: 'Mở đầu cực cháy', at: 0, dur: 1.5, x: 540, y: 400, size: 100, color: '#FFEE00', in: 'Bật lên' },
  ];
  if (extraText) {
    items.push({ text: extraText, at: 1.6, dur: 1.4, x: 540, y: 1400, size: 80, color: '#FFFFFF' });
  }
  const draft = buildDraft({
    canvas: [1080, 1920],
    font: fontFile,
    tracks: [
      { type: 'video', name: 'A-roll', items: [{ file: videoFile, at: 0, dur: 3, from: 0 }] },
      { type: 'image', name: 'Logo', items: [{ file: imgFile, at: 0, dur: 3, x: 540, y: 200, width: 200 }] },
      { type: 'text', name: 'Text', items },
      { type: 'audio', name: 'SFX', items: [{ file: sfxFile, at: 0, dur: 0.5, volume: 0.6 }] },
    ],
  }, probe);
  fs.writeFileSync(path.join(projDir, 'draft_content.json'), JSON.stringify(draft));
  return projDir;
}

before(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'web-skills-'));
  dataDir = path.join(root, 'data');
  skillsDir = path.join(root, 'skills');
  draftsDir = path.join(root, 'capcut-drafts');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.mkdirSync(draftsDir, { recursive: true });

  seedSkill('active-one', {
    enabled: true,
    adminLabel: 'Active One',
    clientLabel: 'Gói Một',
    hint: 'Mô tả gói một',
    capcutMode: 'native',
    allowWebImages: false,
  });
  seedSkill('admin-only', {
    enabled: true,
    adminLabel: 'Admin Only',
    clientLabel: null,
    hint: 'Chỉ admin thấy',
    capcutMode: 'plan',
    allowWebImages: true,
  });
  seedSkill('hidden-one', {
    enabled: false,
    adminLabel: 'Hidden One',
    clientLabel: 'Ẩn',
    hint: 'Đang tắt',
  });

  const db = openDb(dataDir);
  db.prepare('INSERT INTO clients (username, name, password_hash) VALUES (?, ?, ?)').run('khach', 'Khách', hashPassword('pass-khach'));
  db.close();

  const created = createApp({
    password: 'admin-pass',
    dataDir,
    skillsDir,
    capcutDrafts: draftsDir,
    claudeBin: FAKE,
    allowedTools: 'Read,Write',
    orderTimeoutMs: 60_000,
    maxUploadBytes: 1024 * 1024,
  });
  close = created.close;
  await new Promise((resolve) => { server = created.app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;

  adminCookie = cookieOf((await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'x-app-request': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'admin-pass' }),
  })));
  clientCookie = cookieOf((await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'x-app-request': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'khach', password: 'pass-khach' }),
  })));
});

after(async () => {
  close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(path.dirname(dataDir), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('styles and hints reflect enabled skills and respect admin vs client visibility', async () => {
  const adminStyles = (await call('/api/styles')).data;
  assert.deepEqual(Object.keys(adminStyles), ['auto', 'active-one', 'admin-only']);
  const adminHints = (await call('/api/style-hints')).data;
  assert.equal(adminHints['active-one'], 'Mô tả gói một');

  const clientStyles = (await call('/api/client/styles', { cookie: clientCookie })).data;
  assert.deepEqual(Object.keys(clientStyles), ['auto', 'active-one']);

  // Client cannot order disabled or admin-only skill
  assert.equal((await call('/api/client/orders', { method: 'POST', body: { title: 'X', style: 'admin-only' }, cookie: clientCookie })).status, 400);
  assert.equal((await call('/api/client/orders', { method: 'POST', body: { title: 'X', style: 'hidden-one' }, cookie: clientCookie })).status, 400);

  // Client cannot access admin skill endpoints
  assert.equal((await call('/api/skills', { cookie: clientCookie })).status, 401);
});

test('all AI runners receive the central skills directory and exact SKILL.md path', () => {
  const order = { id: 1, title: 'Test', style: 'active-one', brief: '', source_paths: '[]', broll_paths: '[]' };
  const prompt = buildPrompt(order, [], path.join(dataDir, 'orders', '1', 'output'), { skillsDir });
  assert.ok(prompt.includes(path.join(skillsDir, 'active-one', 'SKILL.md')));

  const autoPrompt = buildPrompt({ ...order, style: 'auto' }, [], path.join(dataDir, 'orders', '1', 'output'), { skillsDir });
  assert.ok(autoPrompt.includes('active-one'));
  assert.ok(!autoPrompt.includes('hidden-one'));

  for (const runner of ['claude', 'gemini', 'codex']) {
    const args = buildArgs(order, [], { allowedTools: 'Read', skillsDir, runner }, path.join(dataDir, 'orders', '1'), false, runner);
    assert.ok(args.includes(skillsDir), runner);
  }
});

test('admin can manage, edit, toggle and delete skills from one place', async () => {
  const list = (await call('/api/skills')).data;
  assert.equal(list.skills.length, 3);

  const patched = await call('/api/skills/hidden-one', {
    method: 'PATCH',
    body: { enabled: true, adminLabel: 'Now Visible', skillMd: '# updated skill', styleMd: '# updated style' },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.enabled, true);
  assert.equal(patched.data.skillMd, '# updated skill');
  assert.ok((await call('/api/styles')).data['hidden-one']);

  assert.equal((await call('/api/skills/hidden-one', { method: 'DELETE' })).status, 200);
  assert.equal((await call('/api/skills/hidden-one')).status, 404);
  assert.equal((await call('/api/styles')).data['hidden-one'], undefined);
});

test('system lists CapCut projects, rejects encrypted drafts, and learns a new skill from a CapCut project', async () => {
  const plainProj = createSampleCapcutProject('Mau Shop Phone');
  const encryptedProj = createSampleCapcutProject('Mau Bi Ma Hoa', { encrypted: true });

  const listed = (await call('/api/capcut/projects')).data;
  assert.equal(listed.projects.length, 2);
  assert.equal(listed.projects.find((p) => p.name === 'Mau Bi Ma Hoa').encrypted, true);
  assert.equal(listed.projects.find((p) => p.name === 'Mau Shop Phone').encrypted, false);

  const badLearn = await call('/api/skills/learn', {
    method: 'POST',
    body: { projectDir: encryptedProj, skillId: 'bad-skill', mode: 'extract' },
  });
  assert.equal(badLearn.status, 400);
  assert.match(badLearn.data.error, /mã hoá/);

  const learned = await call('/api/skills/learn', {
    method: 'POST',
    body: {
      projectDir: plainProj,
      skillId: 'shop-phone',
      label: 'Shop Phone Học Mẫu',
      hint: 'Style học từ Mau Shop Phone',
      fixedRules: 'Luôn giữ logo góc trên',
      notes: 'Cắt nhanh',
      mode: 'extract',
    },
  });
  assert.equal(learned.status, 201);
  assert.equal(learned.data.skill.id, 'shop-phone');
  assert.equal(learned.data.skill.enabled, false);
  assert.equal(learned.data.skill.hasTpl, true);
  assert.equal(learned.data.skill.hasAnalysis, true);
  assert.equal(learned.data.analysis.canvas.width, 1080);
  assert.equal(learned.data.analysis.fonts[0].name, 'DemoFont.ttf');
  assert.ok(learned.data.skill.copiedElements?.length !== 0);
  assert.ok(learned.data.skill.styleMd.includes('Luôn giữ logo góc trên'));
  assert.ok(learned.data.skill.assetFiles.includes('tpl.json'));
  assert.ok(learned.data.skill.assetFiles.includes('el/logo.png'));

  // AI refinement mode starts a background job and finishes cleanly
  const aiLearned = await call('/api/skills/learn', {
    method: 'POST',
    body: {
      projectDir: plainProj,
      skillId: 'shop-phone-ai',
      label: 'Shop Phone AI',
      mode: 'ai',
    },
  });
  assert.equal(aiLearned.status, 201);
  assert.equal(aiLearned.data.job.skillId, 'shop-phone-ai');

  const deadline = Date.now() + 10_000;
  let job;
  while (Date.now() < deadline) {
    job = (await call('/api/skills')).data.jobs.find((j) => j.id === aiLearned.data.job.id);
    if (job.status !== 'running') break;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.equal(job.status, 'done');
});

test('learning from a hand-edited CapCut order records differences into references/style.md', async () => {
  const source = path.join(dataDir, 'clip.mp4');
  const { data: order } = await call('/api/orders', {
    method: 'POST',
    body: { title: 'Order Diff', style: 'active-one', brief: 'MODE_OK', source_paths: [source] },
  });
  // Stage a baseline CapCut draft inside the order and an edited version in draftsDir
  const stageRoot = path.join(dataDir, 'orders', String(order.id), 'capcut');
  const probe = () => ({ duration: 30, width: 1080, height: 1920, hasAudio: true });
  const fontFile = path.join(dataDir, 'DemoFont.ttf');
  const baseDraft = buildDraft({
    canvas: [1080, 1920],
    font: fontFile,
    tracks: [
      { type: 'video', name: 'A-roll', items: [{ file: source, at: 0, dur: 3, from: 0 }] },
      { type: 'text', name: 'Text', items: [{ text: 'Câu gốc', at: 0, dur: 2, x: 540, y: 1400, size: 80 }] },
    ],
  }, probe);
  stageDraft(stageRoot, baseDraft);
  assert.ok(fs.existsSync(stagedDraftFile(stageRoot)));

  const editedDir = createSampleCapcutProject('Edited Order', { extraText: 'Chữ thêm bằng tay' });
  const res = await call(`/api/orders/${order.id}/learn-capcut`, {
    method: 'POST',
    body: { skillId: 'active-one', projectDir: editedDir },
  });
  assert.equal(res.status, 200);
  assert.ok(res.data.diff.addedAnimations.includes('Bật lên'));
  assert.ok(res.data.skill.styleMd.includes('Cập nhật học từ bản sửa'));
  assert.ok(res.data.skill.styleMd.includes('Bật lên'));
});

test('buildPrompt uses prep_summary.md fast-path and worker runs skill preprocess.py before agent', async () => {
  const prepSkillDir = seedSkill('prep-skill', {
    enabled: true,
    adminLabel: 'Prep Skill',
    clientLabel: 'Prep',
    hint: 'Has preprocess',
    capcutMode: 'native',
  });
  fs.mkdirSync(path.join(prepSkillDir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(prepSkillDir, 'scripts', 'preprocess.py'), [
    'import json',
    'inp = json.load(open("prep_input.json", encoding="utf-8"))',
    'print("[TIEN_DO 30% | Tiền xử lý thử nghiệm]", flush=True)',
    'print("PREPROCESS_TEST_OK", flush=True)',
    'open("prep_summary.md", "w", encoding="utf-8").write("# Ready\\nClips: " + str(len(inp["a_roll"])))',
  ].join('\n'), 'utf8');

  const mediaFile = path.join(dataDir, 'real_like.mp4');
  fs.writeFileSync(mediaFile, Buffer.alloc(2048, 1));

  // Verify buildPrompt detects prep_summary.md when present.
  const workDir = path.join(dataDir, 'orders', '999', 'work');
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(path.join(workDir, 'prep_summary.md'), '# Ready');
  const fastPrompt = buildPrompt(
    { id: 999, title: 'T', style: 'prep-skill', brief: '', source_paths: '[]', broll_paths: '[]' },
    [],
    path.join(dataDir, 'orders', '999', 'output'),
    { skillsDir, pythonBin: 'python' },
  );
  assert.ok(fastPrompt.includes('prep_summary.md'));
  assert.ok(fastPrompt.includes('DỮ LIỆU ĐÃ TIỀN XỬ LÝ XONG'));
  assert.ok(fastPrompt.includes('KHÔNG tạo `.venv`'));

  // Verify worker runs preprocess.py on real-sized source before spawning agent.
  const { data: order } = await call('/api/orders', {
    method: 'POST',
    body: { title: 'Prep Order', style: 'prep-skill', brief: 'MODE_OK', source_paths: [mediaFile] },
  });
  assert.equal((await call(`/api/orders/${order.id}/approve`, { method: 'POST' })).status, 200);
  const deadline = Date.now() + 15_000;
  let detail;
  while (Date.now() < deadline) {
    detail = (await call(`/api/orders/${order.id}`)).data;
    if (['done', 'failed'].includes(detail.status)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(detail.status, 'done');
  assert.match(detail.log, /tiền xử lý media/i);
  assert.match(detail.log, /\[prep\] PREPROCESS_TEST_OK/);
  const orderWork = path.join(dataDir, 'orders', String(order.id), 'work');
  assert.ok(fs.existsSync(path.join(orderWork, 'prep_input.json')));
  assert.match(fs.readFileSync(path.join(orderWork, 'prep_summary.md'), 'utf8'), /^# Ready\r?\nClips: 1$/);

  // Verify a skill WITHOUT its own preprocess.py falls back to shared preprocess/run.py cleanly.
  const learnedDetail = (await call('/api/skills/shop-phone')).data;
  assert.ok(learnedDetail.skillMd.includes('prep_summary.md'));
  assert.ok(learnedDetail.skillMd.includes('render_plan_demo.py'));

  const { data: orderShared } = await call('/api/orders', {
    method: 'POST',
    body: { title: 'Shared Prep', style: 'active-one', brief: 'MODE_OK', source_paths: [mediaFile] },
  });
  assert.equal((await call(`/api/orders/${orderShared.id}/approve`, { method: 'POST' })).status, 200);
  let sharedDetail;
  const deadline2 = Date.now() + 15_000;
  while (Date.now() < deadline2) {
    sharedDetail = (await call(`/api/orders/${orderShared.id}`)).data;
    if (['done', 'failed'].includes(sharedDetail.status)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(sharedDetail.status, 'done');
  assert.match(sharedDetail.log, /SKIP_PREPROCESS/);
  const sharedInput = JSON.parse(fs.readFileSync(path.join(dataDir, 'orders', String(orderShared.id), 'work', 'prep_input.json'), 'utf8'));
  assert.equal(sharedInput.skill_id, 'active-one');
});
