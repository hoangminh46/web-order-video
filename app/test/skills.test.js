import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { buildDraft, buildStage, validatePlan } from '../src/capcut.js';
import { buildArgs, buildPrompt, resolveSkillForOrder } from '../src/claude.js';
import { basicStyle, syncSkillsToHomes } from '../src/skills.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.js');
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON_BIN = (() => {
  const venv = path.join(APP_ROOT, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python');
  return fs.existsSync(venv) ? venv : (process.platform === 'win32' ? 'python' : 'python3');
})();

let dataDir;
let skillsDir;
let draftsDir;
let base;
let server;
let close;
let adminCookie = '';

const cookieOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

async function call(url, { method = 'GET', body, cookie = adminCookie } = {}) {
  const headers = { 'x-app-request': '1', cookie };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}

async function uploadMedia(orderId) {
  const form = new FormData();
  form.append('files', new Blob([Buffer.alloc(2048, 1)]), 'real_like.mp4');
  const res = await fetch(`${base}/api/orders/${orderId}/files`, { method: 'POST', headers: { 'x-app-request': '1', cookie: adminCookie }, body: form });
  assert.equal(res.status, 201);
}

function seedSkill(id, meta, skillMd = '# ' + id, styleMd = '# style ' + id) {
  const dir = path.join(skillsDir, id);
  fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skill.json'), JSON.stringify({ id, ...meta }, null, 2));
  fs.writeFileSync(path.join(dir, 'SKILL.md'), skillMd);
  fs.writeFileSync(path.join(dir, 'references', 'style.md'), styleMd);
  return dir;
}

function createSampleCapcutProject(name, { encrypted = false } = {}) {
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
  const draft = buildDraft({
    canvas: [1080, 1920],
    font: fontFile,
    tracks: [
      { type: 'video', name: 'A-roll', items: [{ file: videoFile, at: 0, dur: 3, from: 0 }] },
      { type: 'image', name: 'Logo', items: [{ file: imgFile, at: 0, dur: 3, x: 540, y: 200, width: 200, keyframes: { x: [[0, 140], [0.5, 540]] } }] },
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
    hint: 'Mô tả gói một',
    capcutMode: 'native',
    allowWebImages: false,
  });
  seedSkill('admin-only', {
    enabled: true,
    adminLabel: 'Admin Only',
    hint: 'Chỉ admin thấy',
    capcutMode: 'plan',
    allowWebImages: true,
  });
  seedSkill('hidden-one', {
    enabled: false,
    adminLabel: 'Hidden One',
    hint: 'Đang tắt',
  });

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
  // spawnSync can block this process past the 5 s idle limit; the next fetch would then reuse a connection being closed.
  server.keepAliveTimeout = 0;
  base = `http://127.0.0.1:${server.address().port}`;

  adminCookie = cookieOf((await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'x-app-request': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'admin-pass' }),
  })));
});

after(async () => {
  close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(path.dirname(dataDir), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('styles and hints list the enabled skills, and a disabled skill cannot be ordered', async () => {
  const styles = (await call('/api/styles')).data;
  assert.deepEqual(Object.keys(styles), ['auto', 'basic', 'active-one', 'admin-only', 'learn']);
  const hints = (await call('/api/style-hints')).data;
  assert.equal(hints['active-one'], 'Mô tả gói một');
  assert.equal((await call('/api/orders', { method: 'POST', body: { title: 'X', style: 'hidden-one' } })).status, 400);
});

test('all AI runners receive the central skills directory and exact SKILL.md path', () => {
  const order = { id: 1, title: 'Test', style: 'active-one', brief: '' };
  const prompt = buildPrompt(order, [], path.join(dataDir, 'orders', '1', 'output'), { skillsDir });
  assert.ok(prompt.includes(path.join(skillsDir, 'active-one', 'SKILL.md')));

  const autoPrompt = buildPrompt({ ...order, style: 'auto' }, [], path.join(dataDir, 'orders', '1', 'output'), { skillsDir });
  assert.ok(autoPrompt.includes('active-one'));
  assert.ok(!autoPrompt.includes('hidden-one'));

  for (const runner of ['claude', 'gemini']) {
    const args = buildArgs(order, [], { allowedTools: 'Read', skillsDir, runner }, path.join(dataDir, 'orders', '1'), false, runner);
    assert.ok(args.includes(skillsDir), runner);
  }
});

test('admin can manage, edit, toggle and delete skills from one place', async () => {
  const list = (await call('/api/skills')).data;
  assert.equal(list.skills.length, 3);

  const patched = await call('/api/skills/hidden-one', {
    method: 'PATCH',
    body: { enabled: true, adminLabel: 'Now Visible', skillMd: '# updated skill' },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.enabled, true);
  assert.match(patched.data.skillMd, /\nlabel: Now Visible\n[\s\S]*# updated skill$/);
  assert.ok((await call('/api/styles')).data['hidden-one']);

  assert.equal((await call('/api/skills/hidden-one', { method: 'DELETE' })).status, 200);
  assert.equal((await call('/api/skills/hidden-one')).status, 404);
  assert.equal((await call('/api/styles')).data['hidden-one'], undefined);
});

test('editors create, copy, import, edit and put back skills, and every version has a name on it', async () => {
  const send = (method, url, body) => call(`/api/skills${url}`, { method, body });
  assert.equal((await send('POST', '', { label: 'Shop Hoa' })).status, 400, 'a skill needs the description "auto" chooses by');
  const made = (await send('POST', '', { label: 'Shop Hoa', hint: 'Shop hoa tươi' })).data;
  assert.deepEqual([made.id, made.enabled, made.adminLabel, made.hint], ['shop-hoa', false, 'Shop Hoa', 'Shop hoa tươi']);
  assert.ok(!made.body.startsWith('---') && made.body.endsWith('## Thói quen đã học\n'));

  const edit = await send('PATCH', '/shop-hoa', {
    rev: made.rev, enabled: true, skillMd: '# Shop Hoa\n\n- Cắt chậm\n',
    settings: { layout: 'editorial', font: 'UTM-Bebas.ttf', max_shot: '2,5', text_anim: '' },
    colors: [{ key: 'accent', default: '#ff00aa', label: 'Màu hộp' }],
  });
  assert.equal(edit.status, 200);
  assert.deepEqual([edit.data.layout, edit.data.settings, edit.data.colors], ['editorial', { font: 'UTM-Bebas.ttf', max_shot: '2.5' }, [{ key: 'accent', label: 'Màu hộp', default: '#FF00AA' }]]);
  assert.ok((await call('/api/style-colors')).data['shop-hoa'], 'the order form offers it');

  // Someone who opened the form before that save cannot overwrite it.
  const late = await send('PATCH', '/shop-hoa', { rev: made.rev, skillMd: '# cũ' });
  assert.equal(late.status, 409);
  assert.match(late.data.error, /^Admin vừa sửa/);
  for (const bad of [{ settings: { layout: 'x' } }, { settings: { la: 'x' } }, { settings: { max_shot: 'nhanh' } }, { colors: [{ key: 'accent', default: 'red' }] }, { skillMd: '  ' }]) {
    assert.equal((await send('PATCH', '/shop-hoa', bad)).status, 400, JSON.stringify(bad));
  }

  const copy = (await send('POST', '', { from: 'shop-hoa' })).data;
  assert.deepEqual([copy.id, copy.enabled, copy.layout, copy.body], ['shop-hoa-ban-sao', false, 'editorial', '# Shop Hoa\n\n- Cắt chậm\n']);
  const imported = (await send('POST', '', { skillMd: edit.data.skillMd })).data;
  assert.deepEqual([imported.id, imported.adminLabel, imported.hint], ['shop-hoa-2', 'Shop Hoa', 'Shop hoa tươi'], 'an import never replaces a skill');
  assert.equal((await send('POST', '', { from: 'khong-co' })).status, 404);

  const history = (await call('/api/skills/shop-hoa/history')).data;
  assert.deepEqual(history.map((v) => v.by), ['Admin', 'Admin']);
  assert.match((await call(`/api/skills/shop-hoa/history/${history[1].file}`)).data.skillMd, /## Nhận diện/);
  assert.equal((await call(`/api/skills/shop-hoa/history/${encodeURIComponent('../../shop-hoa/SKILL.md')}`)).status, 404);
  assert.equal((await send('POST', '/shop-hoa/restore', { file: history[1].file })).data.skillMd, made.skillMd);
  assert.equal((await call('/api/skills/shop-hoa/history')).data.length, 3, 'the version it replaced is still there');

  await send('DELETE', '/shop-hoa');
  const gone = (await call('/api/skills')).data.deleted.find((s) => s.id === 'shop-hoa');
  assert.deepEqual([gone.adminLabel, gone.by, gone.deleted], ['Shop Hoa', 'Admin', true]);
  assert.equal((await send('POST', '/shop-hoa/restore', { file: gone.file })).status, 200);

  // The common rules are edited the same way and cannot be deleted.
  const common = (await call('/api/skills/chung')).data;
  assert.equal((await send('PATCH', '/chung', { rev: common.rev, skillMd: '# Chung\n- luật mới\n' })).data.body, '# Chung\n- luật mới\n');
  assert.equal((await send('DELETE', '/chung')).status, 404);
  for (const id of ['shop-hoa', 'shop-hoa-2', 'shop-hoa-ban-sao']) await send('DELETE', `/${id}`);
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
  assert.ok(learned.data.skill.skillMd.includes('Luôn giữ logo góc trên'));
  assert.ok(learned.data.skill.assetFiles.includes('tpl.json'));
  assert.ok(learned.data.skill.assetFiles.includes('el/logo.png'));
  assert.ok(learned.data.skill.assetFiles.includes('fonts/DemoFont.ttf'));
  assert.ok(learned.data.skill.assetFiles.includes('sfx/pop.mp3'));

  // Learned skill in plan mode receives plan.json + template instructions in buildPrompt
  const learnedPrompt = buildPrompt(
    { id: 77, title: 'Test Learned', style: 'shop-phone', brief: '' },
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

test('buildPrompt uses prep_summary.md fast-path and worker runs skill preprocess.py before agent', async () => {
  const prepSkillDir = seedSkill('prep-skill', {
    enabled: true,
    adminLabel: 'Prep Skill',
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

  // Verify buildPrompt detects prep_summary.md when present.
  const workDir = path.join(dataDir, 'orders', '999', 'work');
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(path.join(workDir, 'prep_summary.md'), '# Ready');
  const fastPrompt = buildPrompt(
    { id: 999, title: 'T', style: 'prep-skill', brief: '' },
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
    { id: 999, title: 'T', style: 'prep-skill', brief: '' },
    [],
    path.join(dataDir, 'orders', '999', 'output'),
    { skillsDir, pythonBin: 'python', runner: 'gemini' },
  );
  assert.ok(geminiPrompt.includes('DUYỆT ÂM THANH GỐC'));
  assert.ok(geminiPrompt.includes(path.join(workDir, 'audio.wav')));
  assert.ok(geminiPrompt.includes('TỰ KIỂM DUYỆT THÀNH PHẨM'));
  assert.ok(geminiPrompt.includes(path.join(dataDir, 'orders', '999', 'output', 'demo.mp4')));
  assert.ok(geminiPrompt.includes('tối đa 2 vòng'));
  assert.ok(geminiPrompt.includes('`Kiểm duyệt:`'));
  assert.ok(!geminiPrompt.includes('bề mặt sản phẩm trên B-roll có sạch không'));

  // A storyboard-review order must not be told to audit a demo it is forbidden to render, but still listens to the audio.
  const storyboardPrompt = buildPrompt(
    { id: 999, title: 'T', style: 'prep-skill', brief: '', storyboard_review: 1 },
    [],
    path.join(dataDir, 'orders', '999', 'output'),
    { skillsDir, pythonBin: 'python', runner: 'gemini' },
  );
  assert.ok(storyboardPrompt.includes('DỪNG SAU KỊCH BẢN'));
  assert.ok(!storyboardPrompt.includes('TỰ KIỂM DUYỆT THÀNH PHẨM'));
  assert.ok(storyboardPrompt.includes('DUYỆT ÂM THANH GỐC'));
  assert.ok(storyboardPrompt.includes('`Kiểm duyệt:`'));

  // Verify worker runs preprocess.py on real-sized source before spawning agent.
  const { data: order } = await call('/api/orders', {
    method: 'POST',
    body: { title: 'Prep Order', style: 'prep-skill', brief: 'MODE_OK' },
  });
  await uploadMedia(order.id);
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
  assert.ok(learnedDetail.skillMd.includes('render.mjs --draft'));

  const { data: orderShared } = await call('/api/orders', {
    method: 'POST',
    body: { title: 'Shared Prep', style: 'active-one', brief: 'MODE_OK' },
  });
  await uploadMedia(orderShared.id);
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
      { type: 'video', name: 'Main', items: [{ file: videoFile, at: 0, dur: 3.5, from: 0 }] },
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
  assert.equal(res.data.analysis.beautyCount, undefined);
  assert.equal(res.data.analysis.textSamples.length, 1);
  assert.equal(res.data.analysis.textSamples[0].atS, 0.5);
  assert.equal(res.data.analysis.textSamples[0].hasBg, true);
  assert.equal(res.data.analysis.textSamples[0].yPx, 1450);

  // Now verify plan.json can use the learned skill's tpl.json custom animation, transition, grade, beauty, bg, and mixed-size runs
  const learnedFont = path.join(res.data.skill.kitDir, 'assets', 'fonts', 'CustomFont.ttf');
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
  assert.equal(built.materials.effects.length, 1, 'grade only: beauty is no longer exported');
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

test('learned skill generates plancore plan_template.py and PIPELINE.md pointer', async () => {
  const learnedDetail = (await call('/api/skills/shop-phone')).data;
  const tplPy = path.join(learnedDetail.kitDir, 'scripts', 'plan_template.py');
  assert.ok(fs.existsSync(tplPy), 'learn-capcut.py should scaffold scripts/plan_template.py');
  const tplSrc = fs.readFileSync(tplPy, 'utf8');
  assert.ok(tplSrc.includes('from plancore import *'));
  assert.ok(tplSrc.includes('Plan('));
  assert.ok(learnedDetail.skillMd.includes('PIPELINE.md'));
});

test('syncSkillsToHomes prunes removed or disabled managed skills while preserving unrelated skills', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-skills-'));
  const srcSkills = path.join(tmp, 'src-skills');
  const homeRoot = path.join(tmp, 'home-skills');
  fs.mkdirSync(path.join(srcSkills, 'alpha'), { recursive: true });
  fs.writeFileSync(path.join(srcSkills, 'alpha', 'skill.json'), JSON.stringify({ id: 'alpha', enabled: true }));
  fs.writeFileSync(path.join(srcSkills, 'alpha', 'SKILL.md'), '# alpha');
  fs.mkdirSync(path.join(srcSkills, 'beta'), { recursive: true });
  fs.writeFileSync(path.join(srcSkills, 'beta', 'skill.json'), JSON.stringify({ id: 'beta', enabled: true }));
  fs.writeFileSync(path.join(srcSkills, 'beta', 'SKILL.md'), '# beta');
  fs.mkdirSync(path.join(homeRoot, 'user-custom-skill'), { recursive: true });
  fs.writeFileSync(path.join(homeRoot, 'user-custom-skill', 'SKILL.md'), '# keep me');

  syncSkillsToHomes(srcSkills, [homeRoot]);
  assert.ok(fs.existsSync(path.join(homeRoot, 'alpha', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(homeRoot, 'beta', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(homeRoot, 'user-custom-skill', 'SKILL.md')));

  // Disable beta and remove alpha; re-sync must prune both without touching user-custom-skill
  fs.rmSync(path.join(srcSkills, 'alpha'), { recursive: true, force: true });
  fs.writeFileSync(path.join(srcSkills, 'beta', 'skill.json'), JSON.stringify({ id: 'beta', enabled: false }));
  syncSkillsToHomes(srcSkills, [homeRoot]);
  assert.equal(fs.existsSync(path.join(homeRoot, 'alpha')), false);
  assert.equal(fs.existsSync(path.join(homeRoot, 'beta')), false);
  assert.ok(fs.existsSync(path.join(homeRoot, 'user-custom-skill', 'SKILL.md')));

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('audit flags a transition no one sees and text left hanging over one, not deliberate or partial layers', () => {
  const code = `import sys
sys.path.insert(0, ${JSON.stringify(path.join(APP_ROOT, 'scripts', 'skillkit'))})
sys.path.insert(0, ${JSON.stringify(path.join(APP_ROOT, 'scripts'))})
from audit import audit_plan
tr = {"name": "Glare II", "dur": 0.4}
def run(over=(), texts=(), trans=tr, name="Chữ", last=False):
    base = [dict(file="a.mp4", at=0, dur=3, transition=trans)] + ([] if last else [dict(file="b.mp4", at=3, dur=3)])
    plan = {"canvas": [1080, 1920], "tracks": [{"type": "video", "name": "A-roll", "items": base}]}
    if over: plan["tracks"].append({"type": "video", "name": "B-roll", "items": list(over)})
    plan["tracks"].append({"type": "text", "name": name, "items": [dict(text="GIA TOT", x=540, y=900, size=60, at=a, dur=b - a) for a, b in texts]})
    return [i["kind"] for i in audit_plan(plan, check_frames=False, check_audio=False) if i["kind"] in ("hidden-transition", "text-over-cut")]
cover = dict(file="c.mp4", at=2, dur=2)
assert run() == []
assert run([cover]) == ["hidden-transition"]
assert run([dict(cover, dur=1), dict(cover, at=3, dur=1)]) == ["hidden-transition"]  # two clips meeting at the cut
assert run([dict(cover, scale=0.4)]) == [] and run([dict(cover, partial=True)]) == [] and run([dict(cover, keyframes={"opacity": [[0, 0.5]]})]) == []
assert run([dict(cover, at=3)]) == []  # the upper clip starts at the cut: the transition leads into it
assert run(texts=[(1, 3.4)]) == ["text-over-cut"] and run(texts=[(2.6, 5)]) == ["text-over-cut"]
assert run(texts=[(1, 3.4), (1.5, 3.4)]) == ["text-over-cut"]  # one warning a cut
assert run(texts=[(1, 5)]) == [] and run(texts=[(1, 3)]) == [] and run(texts=[(1, 3.1)]) == []
assert run(texts=[(1, 3.4)], name="Phụ đề") == [] and run(texts=[(1, 3.4)], last=True) == []
assert run(texts=[(1, 3.4)], trans="Glare II") == ["text-over-cut"]  # a bare name has a length too
assert run([cover], texts=[(1, 3.4)]) == ["hidden-transition"]  # no visible transition, nothing to hang over

import draft_audit as da
def seg(mat, at, dur, refs=(), scale=1.0, alpha=1.0):
    return {"material_id": mat, "target_timerange": {"start": int(at * 1e6), "duration": int(dur * 1e6)}, "extra_material_refs": list(refs),
            "clip": {"scale": {"x": scale, "y": scale}, "alpha": alpha}}
def draft(up):
    vid = [dict(id=i, type="video", path=i + ".mp4", width=w, height=h) for i, w, h in (("p", 1080, 1920), ("wide", 1920, 1080))]
    return {"canvas_config": {"width": 1080, "height": 1920}, "duration": 6000000,
            "materials": {"videos": vid, "transitions": [{"id": "t", "name": "Glare II", "duration": 400000}]},
            "tracks": [{"type": "video", "segments": [seg("p", 0, 3, ["t"]), seg("p", 3, 3)]}, {"type": "video", "segments": [up]}]}
def kinds(up):
    return [i["kind"] for i in audit_plan(da.to_plan(draft(up), ".")[0], check_frames=False, check_audio=False) if i["kind"] == "hidden-transition"]
assert kinds(seg("p", 2, 2)) == ["hidden-transition"]
assert kinds(seg("wide", 2, 2)) == [] and kinds(seg("wide", 2, 2, scale=3.2)) == ["hidden-transition"]
assert kinds(seg("p", 2, 2, scale=0.4)) == [] and kinds(seg("p", 2, 2, alpha=0.5)) == []`;
  const res = spawnSync(PYTHON_BIN, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
  assert.equal(res.status, 0, res.stderr);
});

test('shared skillkit/audit.py catches Safe-Zone, collisions, gaps, SFX stack and low contrast across any plan.json', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-test-'));
  const brightVid = path.join(tmp, 'bright.mp4');
  const ff = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=270x480:r=30:d=4', '-pix_fmt', 'yuv420p', brightVid]);
  assert.equal(ff.status, 0, String(ff.stderr));

  const plan = {
    canvas: [1080, 1920],
    tracks: [
      { type: 'video', name: 'Main', items: [{ file: brightVid, at: 0.0, dur: 1.5, from: 0.0 }, { file: brightVid, at: 2.0, dur: 2.0, from: 0.0 }] },
      { type: 'image', name: 'Glass', items: [{ file: path.join(tmp, 'glass.png'), at: 0.2, dur: 1.0, x: 540, y: 700, width: 320, backdrop: true }] },
      {
        type: 'text',
        name: 'Text',
        items: [
          { text: 'COVER OK', at: 0.0, dur: 0.1, x: 540, y: 450, size: 80, color: '#FFFFFF' }, // cover inside Safe-Zone: skip too-short & low-contrast
          { text: 'COVER HIGH', at: 0.0, dur: 0.1, x: 540, y: 270, size: 86, color: '#FFFFFF' }, // cover above SAFE_TOP (285): must catch safe-zone
          { text: 'TOO HIGH', at: 0.2, dur: 1.0, x: 540, y: 250, size: 80, color: '#FFFFFF' }, // safe-zone (<285) + low-contrast
          { text: 'ON GLASS', at: 0.2, dur: 1.0, x: 540, y: 700, size: 70, color: '#FFFFFF' }, // inside backdrop: no collision or low-contrast
          { text: 'HIT A', at: 2.1, dur: 1.0, x: 540, y: 500, size: 80, color: '#000000' },
          { text: 'HIT B', at: 2.2, dur: 1.0, x: 540, y: 510, size: 80, color: '#000000' }, // collides with HIT A
        ],
      },
      { type: 'audio', name: 'SFX', items: [{ file: path.join(tmp, 'a.mp3'), at: 1.0, dur: 0.3 }, { file: path.join(tmp, 'b.mp3'), at: 1.05, dur: 0.3 }] },
    ],
  };
  const code = `import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(APP_ROOT, 'scripts', 'skillkit'))})
from audit import audit_plan
issues = audit_plan(json.loads(sys.argv[1]), check_frames=True, skip_cover=True)
print(json.dumps(issues, ensure_ascii=False))`;
  const res = spawnSync(PYTHON_BIN, ['-c', code, JSON.stringify(plan)], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
  assert.equal(res.status, 0, res.stderr);
  const issues = JSON.parse(res.stdout.trim().split('\n').pop());
  const kinds = new Set(issues.map((i) => i.kind));
  assert.ok(kinds.has('video-gap'), 'should catch 1.5->2.0 video gap');
  assert.ok(kinds.has('safe-zone'), 'should catch TOO HIGH text above SAFE_TOP');
  assert.ok(kinds.has('low-contrast'), 'should catch white text on white frame');
  assert.ok(kinds.has('collision'), 'should catch HIT A <-> HIT B text collision');
  assert.ok(kinds.has('sfx-stack'), 'should catch SFX stack at 1.05s');
  assert.ok(!issues.some((i) => i.detail.includes('COVER OK')), 'should skip too-short/low-contrast on cover text inside Safe-Zone');
  assert.ok(issues.some((i) => i.detail.includes('COVER HIGH') && i.kind === 'safe-zone'), 'should catch cover text above SAFE_TOP=285');
  assert.ok(!issues.some((i) => i.detail.includes('COVER HIGH') && i.kind !== 'safe-zone'), 'cover text should only trigger vertical safe-zone, not too-short/low-contrast');
  assert.ok(!issues.some((i) => i.detail.includes('ON GLASS') && i.kind === 'collision'), 'backdrop image should not collide with text');
  assert.ok(!issues.some((i) => i.detail.includes('ON GLASS') && i.kind === 'low-contrast'), 'text on backdrop should skip raw frame contrast');

  // Overlay micro-gap (0.02s flash on B-roll) and Hình chính gap must trigger video-flash without flagging intentional 1.5s A-roll openings
  const flashPlan = {
    canvas: [1080, 1920],
    tracks: [
      { type: 'video', name: 'A-roll', items: [{ file: brightVid, at: 0.0, dur: 6.0, from: 0.0 }] },
      {
        type: 'video',
        name: 'B-roll',
        items: [
          { file: brightVid, at: 0.0, dur: 1.5, from: 0.0 },
          { file: brightVid, at: 1.52, dur: 1.0, from: 0.0 }, // 0.02s flash -> must catch
          { file: brightVid, at: 4.0, dur: 2.0, from: 0.0 },  // 1.48s intentional A-roll opening -> must NOT flag
        ],
      },
    ],
  };
  const flashRes = spawnSync(PYTHON_BIN, ['-c', code, JSON.stringify(flashPlan)], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
  assert.equal(flashRes.status, 0, flashRes.stderr);
  const flashIssues = JSON.parse(flashRes.stdout.trim().split('\n').pop());
  assert.equal(flashIssues.filter((i) => i.kind === 'video-flash').length, 1, `Expected 1 video-flash, got: ${JSON.stringify(flashIssues)}`);
  assert.equal(flashIssues.find((i) => i.kind === 'video-flash').at, 1.5);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('learn-capcut.py reads macOS draft_info.json projects and preprocess contact sheets work cross-platform', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-compat-'));
  try {
    // 1. macOS CapCut project with only draft_info.json (no draft_content.json)
    const macDrafts = path.join(tmp, 'mac-drafts');
    const proj = path.join(macDrafts, 'MacSample');
    fs.mkdirSync(proj, { recursive: true });
    const dummy = path.join(tmp, 'a.mp4');
    fs.writeFileSync(dummy, 'dummy');
    const draft = buildDraft({
      canvas: [1080, 1920],
      tracks: [{ type: 'video', name: 'A-roll', items: [{ file: dummy, at: 0, dur: 2, from: 0 }] }],
    }, () => ({ duration: 10, width: 1080, height: 1920, hasAudio: true }), 'darwin');
    fs.writeFileSync(path.join(proj, 'draft_info.json'), JSON.stringify(draft));

    const learnScript = path.join(APP_ROOT, 'scripts', 'learn-capcut.py');
    const listed = spawnSync(PYTHON_BIN, [learnScript, '--list', macDrafts], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
    assert.equal(listed.status, 0, listed.stderr);
    const projects = JSON.parse(listed.stdout);
    assert.equal(projects.length, 1);
    assert.equal(projects[0].name, 'MacSample');
    assert.equal(projects[0].encrypted, false);

    const outSkill = path.join(tmp, 'mac-skill');
    fs.mkdirSync(outSkill);
    const learned = spawnSync(PYTHON_BIN, [learnScript, '--learn', '--project-dir', proj, '--out-dir', outSkill, '--skill-id', 'mac-sample'], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
    assert.equal(learned.status, 0, learned.stderr);
    assert.ok(fs.existsSync(path.join(outSkill, 'SKILL.md')));

    // 2. prepare_media.py & catalog_media.py generate contact sheets cleanly without Windows-only arial.ttf crashes
    const vid = path.join(tmp, 'clip.mp4');
    const ff = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=270x480:r=30:d=2', '-f', 'lavfi', '-i', 'sine=f=440:d=2', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', vid]);
    assert.equal(ff.status, 0, String(ff.stderr));

    const capcutDir = path.join(tmp, 'capcut');
    const seed = spawnSync(process.execPath, [path.join(APP_ROOT, 'scripts', 'capcut.mjs'), 'seed', capcutDir, vid], { encoding: 'utf8' });
    assert.equal(seed.status, 0, seed.stderr);

    const workDir = path.join(tmp, 'work');
    fs.mkdirSync(workDir);
    const prep = spawnSync(PYTHON_BIN, [path.join(APP_ROOT, 'scripts', 'preprocess', 'prepare_media.py'), '--drafts-dir', capcutDir, '--project', 'order'], { cwd: workDir, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
    assert.equal(prep.status, 0, prep.stderr);
    assert.ok(fs.existsSync(path.join(workDir, 'sheet_0.jpg')));

    const brollDir = path.join(workDir, 'broll');
    fs.mkdirSync(brollDir);
    const cat = spawnSync(PYTHON_BIN, [path.join(APP_ROOT, 'scripts', 'preprocess', 'catalog_media.py'), vid], { cwd: brollDir, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
    assert.equal(cat.status, 0, cat.stderr);
    assert.ok(fs.existsSync(path.join(brollDir, 'sheet_0.jpg')));

    const grids = spawnSync(PYTHON_BIN, [path.join(APP_ROOT, 'scripts', 'preprocess', 'catalog_media.py'), '--grids'], { cwd: brollDir, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
    assert.equal(grids.status, 0, grids.stderr);
    assert.ok(fs.existsSync(path.join(brollDir, 'grids', 'clip_000.jpg')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('an order learns its style from several CapCut projects, saves it, reuses it, and the system scores the edit', async () => {
  const projA = createSampleCapcutProject('Style Mau A');
  const projB = createSampleCapcutProject('Style Mau B');
  const locked = createSampleCapcutProject('Style Mau Khoa', { encrypted: true });
  const order = (body) => call('/api/orders', { method: 'POST', body: { title: 'Học style', style: 'learn', brief: 'MODE_STYLE_PLAN', ...body } });

  assert.equal((await order({})).status, 400, 'style learn needs at least one project');
  assert.match((await order({ learn: { projects: [locked] } })).data.error, /mã hoá/);
  assert.equal((await order({ learn: { projects: [path.join(draftsDir, 'khong-co')] } })).status, 400);

  const runToEnd = async (id) => {
    await uploadMedia(id);
    assert.equal((await call(`/api/orders/${id}/approve`, { method: 'POST' })).status, 200);
    const deadline = Date.now() + 60_000;
    let detail;
    while (Date.now() < deadline) {
      detail = (await call(`/api/orders/${id}`)).data;
      if (['done', 'failed'].includes(detail.status)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return detail;
  };

  const created = await order({ learn: { projects: [projA, projB], save: true, label: 'Style Test Hoc' } });
  assert.equal(created.status, 201);
  assert.equal(created.data.style_learn.projects.length, 2);
  const first = await runToEnd(created.data.id);
  assert.equal(first.status, 'done', first.error ?? first.log);
  assert.equal(first.style, 'style-test-hoc', 'a saved style becomes the order style');
  const skillDir = path.join(skillsDir, '.kits', 'style-test-hoc');
  const profile = JSON.parse(fs.readFileSync(path.join(skillDir, 'references', 'style_profile.json'), 'utf8'));
  assert.equal(profile.samples.length, 2);
  assert.ok(profile.rules['brand.size'].fixed, 'both samples share the text size, so it is a fixed rule');
  const meta = JSON.parse(fs.readFileSync(path.join(skillDir, 'skill.json'), 'utf8'));
  assert.ok(meta.learnedHash);
  assert.ok((await call('/api/styles')).data['style-test-hoc'], 'the saved style is offered on the form');
  assert.match(fs.readFileSync(path.join(skillDir, 'scripts', 'plan_template.py'), 'utf8'), /STYLE = \{\r?\n {4}"brand": dict\(size=100/);
  // The logo flies in from the left in both samples: a learned motion, applied with plancore.motion().
  assert.deepEqual(profile.motions.image_1.keys.x, [[0, -400], [0.5, 0]]);
  assert.equal(profile.motions.image_1.count, 2);
  assert.ok(profile.rules.motion_image.fixed);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(skillDir, 'assets', 'tpl.json'), 'utf8')).motion.image_1.keys.x, [[0, -400], [0.5, 0]]);
  assert.match(fs.readFileSync(path.join(skillDir, 'scripts', 'plan_template.py'), 'utf8'), /MOTION = load_motions\(TPL\)/);
  assert.deepEqual(profile.rules.sfx_vocab.value, ['pop']);
  const prompt = fs.readFileSync(path.join(dataDir, 'orders', String(first.id), 'prompt.txt'), 'utf8');
  assert.ok(prompt.includes('ĐỐI CHỨNG STYLE'));
  assert.ok(prompt.includes(path.join(skillsDir, path.basename(skillDir), 'SKILL.md')));
  // The fake agent rebuilt the sample's own edit, so the system's check must call it the same style.
  const note = first.messages.find((m) => m.text.startsWith('Đối chứng style:'));
  assert.ok(note, 'the system adds its own style score');
  assert.ok(Number(note.text.match(/(\d+)\/100/)[1]) >= 80, note.text);

  // Same projects again: the saved style is reused, not learned twice; not saved: it stays inside the order.
  const again = await runToEnd((await order({ learn: { projects: [projB, projA] } })).data.id);
  assert.equal(again.status, 'done');
  assert.match(again.log, /Dùng lại style đã học "style-test-hoc"/);
  const once = await runToEnd((await order({ learn: { projects: [projA] } })).data.id);
  assert.equal(once.status, 'done', once.error ?? once.log);
  assert.equal(once.style, 'learn');
  assert.ok(fs.existsSync(path.join(dataDir, 'orders', String(once.id), 'style', '.kits', 'learned-style', 'references', 'style_profile.json')));
  assert.equal(fs.readdirSync(skillsDir).filter((d) => d.startsWith('style-test-hoc')).length, 1);
});

test('an order learns its style from several uploaded sample videos', { timeout: 120000 }, async () => {
  // Two short videos of three moving pictures each: cuts at 1.5 s and 2.5 s.
  const makeVideo = (name, seed) => {
    const file = path.join(dataDir, name);
    const res = spawnSync('ffmpeg', ['-v', 'error', '-y',
      '-f', 'lavfi', '-i', `testsrc2=s=180x320:r=30:d=1.5`,
      '-f', 'lavfi', '-i', 'mandelbrot=s=180x320:r=30',
      '-f', 'lavfi', '-i', `life=s=180x320:r=30:mold=10:ratio=0.5:seed=${seed}`,
      '-filter_complex', '[1]trim=duration=1,setpts=PTS-STARTPTS[b];[2]trim=duration=2,setpts=PTS-STARTPTS,format=yuv420p[c];[0]format=yuv420p[a];[a][b][c]concat=n=3:v=1[v]',
      '-map', '[v]', '-c:v', 'libx264', '-crf', '35', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    return file;
  };
  const videos = [makeVideo('mẫu một.mp4', 1), makeVideo('mau-hai.mp4', 2)];
  const sendSamples = async (id, files) => {
    const form = new FormData();
    for (const file of files) form.append('files', new Blob([fs.readFileSync(file)]), path.basename(file));
    form.append('files', new Blob(['x']), 'ghi-chu.txt');
    const res = await fetch(`${base}/api/orders/${id}/style-samples`, { method: 'POST', headers: { 'x-app-request': '1', cookie: adminCookie }, body: form });
    return { status: res.status, data: await res.json() };
  };

  const created = await call('/api/orders', { method: 'POST', body: { title: 'Học style video', style: 'learn', brief: 'dựng thử', learn: { source: 'video', save: true, label: 'Style Video Test' } } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.id;
  await uploadMedia(id);
  assert.match((await call(`/api/orders/${id}/approve`, { method: 'POST' })).data.error, /video mẫu/, 'no sample yet');

  const sent = await sendSamples(id, [...videos, videos[0]]);
  assert.equal(sent.status, 201, JSON.stringify(sent.data));
  const names = sent.data.style_learn.videos;
  assert.equal(names.length, 3, 'only the videos are kept, not the text file');
  assert.equal((await call(`/api/orders/${id}/style-samples/${encodeURIComponent(names[2])}`, { method: 'DELETE' })).status, 200);
  assert.ok(!fs.existsSync(path.join(dataDir, 'orders', String(id), 'style_samples', names[2])));
  assert.equal((await call(`/api/orders/${id}`)).data.files.length, 1, 'samples are not footage');

  assert.equal((await call(`/api/orders/${id}/approve`, { method: 'POST' })).status, 200);
  const deadline = Date.now() + 90_000;
  let detail;
  while (Date.now() < deadline) {
    detail = (await call(`/api/orders/${id}`)).data;
    if (['done', 'failed'].includes(detail.status)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(detail.status, 'done', detail.error ?? detail.log);
  assert.match(detail.log, /Đang học style từ 2 video mẫu/);
  assert.equal(detail.style, 'style-video-test');
  const skillDir = path.join(skillsDir, '.kits', 'style-video-test');
  const profile = JSON.parse(fs.readFileSync(path.join(skillDir, 'references', 'style_profile.json'), 'utf8'));
  assert.equal(profile.samples.length, 2);
  assert.equal(profile.rules.shot_median.value, 1.5);
  assert.ok(profile.rules.shot_median.fixed, 'both samples cut at the same rhythm');
  assert.ok(fs.existsSync(path.join(skillDir, 'references', 'frames', 'v2_cut01_1.50s.jpg')));
  assert.ok(JSON.parse(fs.readFileSync(path.join(skillDir, 'skill.json'), 'utf8')).learnedHash);
  assert.match(fs.readFileSync(path.join(skillsDir, path.basename(skillDir), 'SKILL.md'), 'utf8'), /cần điền/);
});

test('audit flags another voice at the edge of a speech piece, and CapCut track names set audio roles', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-edge-'));
  const kit = path.join(APP_ROOT, 'scripts', 'skillkit');
  const code = `import json, sys, os
import numpy as np, soundfile as sf
sys.path.insert(0, ${JSON.stringify(kit)})
sys.path.insert(0, ${JSON.stringify(path.join(APP_ROOT, 'scripts'))})
from audit import audit_plan
from style_profile import _audio_role
sr, tmp = 16000, ${JSON.stringify(tmp)}
def take(name, cue_hz):
    x = np.zeros(int(4.0 * sr), dtype=np.float32)
    for hz, a, b in ((cue_hz, 0.5, 0.8), (260, 0.95, 3.5)):
        t = np.arange(int(a * sr), int(b * sr)) / sr
        x[int(a * sr):int(b * sr)] = 0.3 * (np.sin(2 * np.pi * hz * t) + 0.5 * np.sin(4 * np.pi * hz * t))
    p = os.path.join(tmp, name)
    sf.write(p, x, sr)
    return p
cue, own = take("cue.wav", 150), take("own.wav", 250)
plan = lambda f: {"canvas": [1080, 1920], "tracks": [{"type": "audio", "name": "Giọng A-roll", "items": [{"file": f, "at": 10.0, "dur": 3.1, "from": 0.4}]}]}
hit = [i for i in audit_plan(plan(cue), check_frames=False) if i["kind"] == "foreign-voice"]
assert len(hit) == 1 and hit[0]["at"] == 10.0 and "10.00–10.50" in hit[0]["detail"], hit
assert not [i for i in audit_plan(plan(own), check_frames=False) if i["kind"] == "foreign-voice"]
assert not [i for i in audit_plan(plan(cue), check_frames=False, check_audio=False) if i["kind"] == "foreign-voice"]

segs = [{"at": 0.0, "dur": 3.3, "vol": 1.0, "src": 1.2}, {"at": 3.3, "dur": 1.3, "vol": 1.0, "src": 4.9}]
assert _audio_role(segs, "sound", "IMG_3834_voice.wav", 34.7, "Giọng A-roll") == "voice"
assert _audio_role([dict(segs[0], dur=6.0)], "sound", "IMG_3841_voice.wav", 34.7, "Giọng A-roll") == "voice"
assert _audio_role(segs, "sound", "whoosh.mp3", 34.7, "SFX 1") == "sfx"
assert _audio_role([dict(segs[0], dur=34.7)], "extract_music", "x.mp3", 34.7, "BGM") == "music"
# Unnamed tracks (most editors' own projects) keep the old guess from the clips.
assert _audio_role(segs, "sound", "IMG_3834_voice.wav", 34.7, "") == "sfx"
print("OK")`;
  const res = spawnSync(PYTHON_BIN, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
  fs.rmSync(tmp, { recursive: true, force: true });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.match(res.stdout, /OK/);
});

test('with no skill at all, orders and chat fall back to the basic style of the core', async () => {
  const empty = path.join(dataDir, 'no-skills');
  fs.mkdirSync(empty, { recursive: true });
  const out = path.join(dataDir, 'orders', '1', 'output');
  const basic = basicStyle();
  for (const style of ['auto', 'basic']) {
    assert.equal(resolveSkillForOrder({ style }, { skillsDir: empty }).skill.id, 'basic');
    const prompt = buildPrompt({ id: 1, title: 'T', style, brief: '' }, [], out, { skillsDir: empty });
    assert.ok(prompt.includes(basic.skillMdPath));
    assert.ok(prompt.includes('không dùng skill nào'));
  }
  // With skills on, "auto" leaves the choice to the agent and offers the basic style too.
  assert.equal(resolveSkillForOrder({ style: 'auto' }, { skillsDir }).skill, null);
  const auto = buildPrompt({ id: 1, title: 'T', style: 'auto', brief: '' }, [], out, { skillsDir });
  assert.ok(auto.includes('active-one') && auto.includes(basic.skillMdPath));
  assert.ok(!auto.includes('draft_analysis.json'));
  assert.equal((await call('/api/style-colors')).data.basic.font, 'Montserrat-Bold.otf');

  const taken = await call('/api/skills/learn', { method: 'POST', body: { projectDir: createSampleCapcutProject('Mau Basic'), skillId: 'basic' } });
  assert.equal(taken.status, 400);
});

test('the basic plan template builds a CapCut project from the core alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basic-style-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  fs.mkdirSync(path.join(dir, 'capcut'));
  const clip = path.join(work, 'a.mp4').replaceAll('\\', '/');
  const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=gray:s=270x480:r=30:d=8', '-f', 'lavfi', '-i', 'sine=300:d=8', '-shortest', '-pix_fmt', 'yuv420p', clip]);
  assert.equal(made.status, 0, String(made.stderr));
  fs.writeFileSync(path.join(work, 'clips.json'), JSON.stringify([{ name: 'a.mp4', path: clip, offset: 0, src: 0, dur: 8 }]));
  fs.writeFileSync(path.join(work, 'transcript.json'), JSON.stringify([{ s: 0, e: 8, onset_s: 0, onset_e: 8, t: 'xin chào' }]));
  const scripts = path.join(basicStyle().dir, 'scripts');
  const plan = fs.readFileSync(path.join(scripts, 'plan_template.py'), 'utf8')
    .replaceAll('__SCRIPTS__', scripts.replaceAll('\\', '/'))
    .replace('<B-roll folder>/', '').replaceAll('clip01.mp4', clip).replaceAll('clip02.mp4', clip)
    .replace('(C(A, 3.40), C(A, 12.00))', '(C(A, 3.40), C(A, 8.00))');
  fs.writeFileSync(path.join(work, 'plan.py'), plan);
  const env = { ...process.env, PYTHONUTF8: '1' };
  delete env.SKILLKIT_DIR;
  delete env.SHARED_ASSETS_DIR;
  const run = spawnSync(PYTHON_BIN, ['plan.py'], { cwd: work, encoding: 'utf8', env });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(!/MISSING|TOO WIDE|SAFE_ZONE/.test(run.stdout), run.stdout);
  const { errors } = buildStage(path.join(dir, 'capcut', 'plan.json'));
  assert.deepEqual(errors, []);
  fs.rmSync(dir, { recursive: true, force: true });
});
