import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { buildDraft, stageDraft, stagedDraftFile, validatePlan } from '../src/capcut.js';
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
  assert.equal(learned.data.skill.capcutMode, 'plan');
  assert.equal(learned.data.skill.hasTpl, true);
  assert.equal(learned.data.skill.hasAnalysis, true);
  assert.equal(learned.data.analysis.canvas.width, 1080);
  assert.equal(learned.data.analysis.fonts[0].name, 'DemoFont.ttf');
  assert.ok(learned.data.analysis.copiedElements.includes('assets/el/logo.png'));
  assert.ok(learned.data.analysis.copiedFonts.includes('assets/fonts/DemoFont.ttf'));
  assert.ok(learned.data.analysis.copiedSfx.includes('assets/sfx/pop.mp3'));
  assert.ok(learned.data.analysis.textSamples[0].sizePx > 90);
  assert.ok(learned.data.analysis.textStyleGroups.length >= 1);
  assert.ok(learned.data.skill.styleMd.includes('Luôn giữ logo góc trên'));
  assert.ok(learned.data.skill.assetFiles.includes('tpl.json'));
  assert.ok(learned.data.skill.assetFiles.includes('el/logo.png'));
  assert.ok(learned.data.skill.assetFiles.includes('fonts/DemoFont.ttf'));
  assert.ok(learned.data.skill.assetFiles.includes('sfx/pop.mp3'));

  // Learned skill in plan mode receives plan.json + template instructions in buildPrompt
  const learnedPrompt = buildPrompt(
    { id: 77, title: 'Test Learned', style: 'shop-phone', brief: '', source_paths: '[]', broll_paths: '[]' },
    [],
    path.join(dataDir, 'orders', '77', 'output'),
    { skillsDir },
  );
  assert.ok(learnedPrompt.includes('plan.json'));
  assert.ok(learnedPrompt.includes(learned.data.skill.tplPath));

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
  assert.ok(!fastPrompt.includes('DUYỆT ÂM THANH GỐC'));

  // Verify Gemini runner receives multimodal audio.wav + demo.mp4 self-audit instructions when audio.wav exists.
  fs.writeFileSync(path.join(workDir, 'audio.wav'), Buffer.alloc(1024, 0));
  const geminiPrompt = buildPrompt(
    { id: 999, title: 'T', style: 'prep-skill', brief: '', source_paths: '[]', broll_paths: '[]' },
    [],
    path.join(dataDir, 'orders', '999', 'output'),
    { skillsDir, pythonBin: 'python', runner: 'gemini' },
  );
  assert.ok(geminiPrompt.includes('DUYỆT ÂM THANH GỐC'));
  assert.ok(geminiPrompt.includes(path.join(workDir, 'audio.wav')));
  assert.ok(geminiPrompt.includes('TỰ KIỂM DUYỆT THÀNH PHẨM'));
  assert.ok(geminiPrompt.includes(path.join(dataDir, 'orders', '999', 'output', 'demo.mp4')));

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

test('learns compound clips, custom animations, transitions, grade, music and builds plan.json from skill tpl.json', async () => {
  const projDir = path.join(draftsDir, 'Mau Thuc Te');
  fs.mkdirSync(projDir, { recursive: true });
  const fontFile = path.join(dataDir, 'CustomFont.ttf');
  const videoFile = path.join(dataDir, 'aroll.mp4');
  const musicFile = path.join(dataDir, 'bgm_track.mp3');
  for (const f of [fontFile, videoFile, musicFile]) fs.writeFileSync(f, 'dummy');
  const probe = () => ({ duration: 30, width: 1080, height: 1920, hasAudio: true });

  const innerDraft = buildDraft({
    canvas: [1080, 1920],
    font: fontFile,
    tracks: [
      { type: 'video', name: 'Inner A-roll', items: [{ file: videoFile, at: 0, dur: 1.5, from: 0 }, { file: videoFile, at: 1.5, dur: 2.0, from: 3 }] },
      {
        type: 'text',
        name: 'Inner Sub',
        items: [
          { text: 'Phụ đề trong clip ghép', at: 0.5, dur: 1.0, x: 540, y: 1450, size: 75, bg: { color: '#000000', alpha: 0.45 } },
          { text: 'Lớp ẩn mẫu cũ', at: 1.5, dur: 1.0, x: 540, y: 500, size: 60 },
        ],
      },
    ],
  }, probe);

  const outerDraft = buildDraft({
    canvas: [1080, 1920],
    font: fontFile,
    tracks: [
      { type: 'video', name: 'Main', items: [{ file: videoFile, at: 2.0, dur: 3.5, from: 0 }] },
      { type: 'audio', name: 'Music', music: true, items: [{ file: musicFile, at: 0, dur: 3.5, volume: 0.25 }] },
    ],
  }, probe);

  // Replace outer main segment with a compound clip referencing innerDraft
  outerDraft.materials.drafts = [{ id: 'CMP-1', draft: innerDraft }];
  outerDraft.tracks[0].segments[0].material_id = 'CMP-1';
  // Hide the second text layer and point macOS-style font path to test cross-OS fallback lookup
  innerDraft.tracks[1].segments[1].visible = false;
  const macTextMat = innerDraft.materials.texts.find((m) => JSON.parse(m.content).text === 'Phụ đề trong clip ghép');
  const macContent = JSON.parse(macTextMat.content);
  macContent.styles[0].font.path = '/Users/mac/Library/Fonts/Custom-Font.ttf';
  macTextMat.content = JSON.stringify(macContent);
  macTextMat.font_path = '/Users/mac/Library/Fonts/Custom-Font.ttf';

  // Inject custom animation, transition, grade, and beauty into innerDraft
  innerDraft.materials.material_animations.push({
    id: 'ANIM-CUSTOM',
    type: 'sticker_animation',
    animations: [{ id: 'A-1', name: 'Hiệu ứng Riêng', type: 'in', start: 0, duration: 500000 }],
  });
  innerDraft.tracks[1].segments[0].extra_material_refs.push('ANIM-CUSTOM');
  innerDraft.materials.transitions.push({ id: 'TR-CUSTOM', name: 'Chuyển cảnh Riêng', duration: 600000 });
  innerDraft.materials.effects = [
    { id: 'EFF-C', type: 'contrast', name: 'Contrast', value: 0.14 },
    { id: 'EFF-B', type: 'face_smooth', name: 'Làm mịn', value: 0.2 },
  ];
  innerDraft.tracks[0].segments[0].extra_material_refs.push('TR-CUSTOM', 'EFF-C', 'EFF-B');
  fs.writeFileSync(path.join(projDir, 'draft_content.json'), JSON.stringify(outerDraft));

  const prevFontDirs = process.env.CAPCUT_FONT_DIRS;
  process.env.CAPCUT_FONT_DIRS = dataDir;
  let res;
  try {
    res = await call('/api/skills/learn', {
      method: 'POST',
      body: { projectDir: projDir, skillId: 'thuc-te', label: 'Mẫu Thực Tế', mode: 'extract' },
    });
  } finally {
    if (prevFontDirs === undefined) delete process.env.CAPCUT_FONT_DIRS;
    else process.env.CAPCUT_FONT_DIRS = prevFontDirs;
  }
  assert.equal(res.status, 201);
  assert.equal(res.data.analysis.hasCompoundClips, true);
  assert.equal(res.data.analysis.hiddenTextCount, 1);
  assert.equal(res.data.analysis.cutting.mainSegments, 2);
  assert.equal(res.data.analysis.cutting.avgShotS, 1.75);
  assert.ok(res.data.analysis.copiedFonts.includes('assets/fonts/CustomFont.ttf'));
  assert.ok(res.data.analysis.copiedMusic.includes('assets/music/bgm_track.mp3'));
  assert.equal(res.data.analysis.grade.contrast, 0.14);
  assert.equal(res.data.analysis.beautyCount, 1);
  assert.equal(res.data.analysis.textSamples.length, 1);
  assert.equal(res.data.analysis.textSamples[0].atS, 2.5);
  assert.equal(res.data.analysis.textSamples[0].hasBg, true);
  assert.equal(res.data.analysis.textSamples[0].yPx, 1450);

  // Now verify plan.json can use the learned skill's tpl.json custom animation, transition, grade, beauty, bg, and mixed-size runs
  const learnedFont = path.join(res.data.skill.dir, 'assets', 'fonts', 'CustomFont.ttf');
  const learnedPlan = {
    canvas: [1080, 1920],
    template: res.data.skill.tplPath,
    font: learnedFont,
    tracks: [
      {
        type: 'video',
        name: 'A-roll',
        items: [
          { file: videoFile, at: 0, dur: 2, from: 0, transition: 'Chuyển cảnh Riêng', grade: true, beauty: true },
          { file: videoFile, at: 2, dur: 2, from: 2 },
        ],
      },
      {
        type: 'text',
        name: 'Sub',
        items: [
          {
            runs: [{ text: 'Giá ', size: 60, color: '#FFFFFF' }, { text: '18TR', size: 95, color: '#FFEE00', font: learnedFont }],
            at: 0,
            dur: 2,
            x: 540,
            y: 1450,
            bg: { color: '#000000', alpha: 0.45 },
            in: 'Hiệu ứng Riêng',
          },
        ],
      },
    ],
  };
  assert.deepEqual(validatePlan(learnedPlan, probe, fs.existsSync), []);
  const built = buildDraft(learnedPlan, probe);
  assert.equal(built.materials.transitions.length, 1);
  assert.equal(built.materials.transitions[0].name, 'Chuyển cảnh Riêng');
  assert.equal(built.materials.effects.length, 2);
  assert.equal(built.materials.material_animations[0].animations[0].name, 'Hiệu ứng Riêng');
  assert.equal(built.materials.texts[0].background_style, 1);
  assert.equal(built.materials.texts[0].background_alpha, 0.45);
});

test('learns skill with uploaded sample video via multipart form and cleans up temp file', async () => {
  const projDir = path.join(draftsDir, 'Mau Upload Video');
  fs.mkdirSync(projDir, { recursive: true });
  const videoFile = path.join(dataDir, 'aroll.mp4');
  const fontFile = path.join(dataDir, 'CustomFont.ttf');
  const probe = () => ({ duration: 10, width: 1080, height: 1920, hasAudio: true });
  const draft = buildDraft({
    canvas: [1080, 1920],
    font: fontFile,
    tracks: [{ type: 'video', name: 'Main', items: [{ file: videoFile, at: 0, dur: 2, from: 0 }] }],
  }, probe);
  fs.writeFileSync(path.join(projDir, 'draft_content.json'), JSON.stringify(draft));

  const form = new FormData();
  form.append('projectDir', projDir);
  form.append('skillId', 'mau-upload');
  form.append('label', 'Mẫu Upload');
  form.append('mode', 'extract');
  form.append('video', new Blob(['dummy-mp4-bytes'], { type: 'video/mp4' }), 'thanh-pham.mp4');

  const res = await fetch(`${base}/api/skills/learn`, {
    method: 'POST',
    headers: { 'x-app-request': '1', cookie: adminCookie },
    body: form,
  });
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.skill.id, 'mau-upload');

  const samplesDir = path.join(dataDir, 'skill-samples');
  if (fs.existsSync(samplesDir)) {
    assert.deepEqual(fs.readdirSync(samplesDir), []);
  }
});

test('worker updates order_files stored_path and size when preprocess replaces heavy uploads', async () => {
  const repSkillDir = seedSkill('replace-upload-skill', {
    enabled: true,
    adminLabel: 'Replace Upload',
    clientLabel: 'Replace Upload',
    hint: 'Replaces heavy upload',
    capcutMode: 'native',
  });
  fs.mkdirSync(path.join(repSkillDir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(repSkillDir, 'scripts', 'preprocess.py'), [
    'import json, os',
    'inp = json.load(open("prep_input.json", encoding="utf-8"))',
    'orig = inp["a_roll"][0]',
    'edit_dir = os.path.join(os.getcwd(), "edit_media")',
    'os.makedirs(edit_dir, exist_ok=True)',
    'proxy = os.path.join(edit_dir, "proxy-1080p.mp4")',
    'open(proxy, "wb").write(b"x" * 512)',
    'os.remove(orig)',
    'json.dump({os.path.abspath(orig): os.path.abspath(proxy)}, open("replaced_uploads.json", "w", encoding="utf-8"))',
    'open("prep_summary.md", "w", encoding="utf-8").write("# Ready")',
  ].join('\n'), 'utf8');

  const { data: order } = await call('/api/orders', {
    method: 'POST',
    body: { title: 'Heavy Upload', style: 'replace-upload-skill', brief: 'MODE_CAPCUT' },
  });
  const form = new FormData();
  form.append('files', new Blob([Buffer.alloc(4096, 2)], { type: 'video/mp4' }), 'heavy_4k.mov');
  const upRes = await fetch(`${base}/api/orders/${order.id}/files?roll=a`, {
    method: 'POST',
    headers: { 'x-app-request': '1', cookie: adminCookie },
    body: form,
  });
  assert.equal(upRes.status, 201);
  const upData = await upRes.json();
  assert.equal(upData.files[0].size, 4096);
  const inputDir = path.join(dataDir, 'orders', String(order.id), 'input');
  assert.equal(fs.readdirSync(inputDir).length, 1);

  assert.equal((await call(`/api/orders/${order.id}/approve`, { method: 'POST' })).status, 200);
  const deadline = Date.now() + 15_000;
  let detail;
  while (Date.now() < deadline) {
    detail = (await call(`/api/orders/${order.id}`)).data;
    if (['done', 'failed'].includes(detail.status)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(detail.status, 'done');
  assert.deepEqual(fs.readdirSync(inputDir), [], 'original heavy upload must be deleted');
  assert.equal(detail.files.length, 1);
  assert.equal(detail.files[0].size, 512);
  assert.ok(fs.existsSync(path.join(dataDir, 'orders', String(order.id), 'work', 'edit_media', 'proxy-1080p.mp4')));
  assert.match(fs.readFileSync(path.join(dataDir, 'orders', String(order.id), 'prompt.txt'), 'utf8'), /proxy-1080p\.mp4/);
});
