import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { buildDraft, capcutFontScale, caseOf, draftFileName, forCapcut, installedDraftFile, installStage, planWarnings, projectName, seedPlan, stageDraft, stagedDraftFile, validatePlan } from '../src/capcut.js';
import { buildArgs, buildPrompt, buildRevisionPrompt } from '../src/claude.js';
import { adminStylesMap } from '../src/skills.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.js');
const probe = () => ({ duration: 60, width: 1080, height: 1920, hasAudio: true });
const ROOT = process.platform === 'win32' ? 'C:' : '';
const anyFile = `${ROOT}/nguon/a.mp4`;
const exists = () => true;

const samplePlan = () => ({
  canvas: [1080, 1920],
  font: `${ROOT}/fonts/Demo Bold.ttf`,
  tracks: [
    { type: 'video', name: 'A-roll', items: [{ file: anyFile, at: 0, dur: 3, from: 10 }, { file: anyFile, at: 3, dur: 2, from: 20 }] },
    { type: 'image', name: 'Đồ hoạ', items: [{ file: `${ROOT}/nguon/sticker.png`, at: 1, dur: 2, x: 540, y: 960, width: 540, keyframes: { opacity: [[0, 0], [0.5, 1]], scale: [[0, 1], [2, 1.2]] } }] },
    { type: 'text', name: 'Phụ đề', items: [{ runs: [{ text: 'chữ ', color: '#FFFFFF' }, { text: 'vàng', color: '#FFEE00' }], at: 0, dur: 2, x: 540, y: 1500, size: 136, in: 'Bật lên' }] },
    { type: 'audio', name: 'SFX', items: [{ file: `${ROOT}/nguon/pop.mp3`, at: 1, dur: 0.5, volume: 0.5 }] },
    { type: 'audio', name: 'Nhạc', music: true, items: [{ file: `${ROOT}/nguon/nhac.mp3`, at: 0, dur: 5, fadeOut: 1, volume: 0.2 }] },
  ],
});

test('every plan item becomes its own segment in CapCut draft format', () => {
  assert.deepEqual(validatePlan(samplePlan(), probe, exists), []);
  const draft = buildDraft(samplePlan(), probe);
  const ids = new Set(Object.values(draft.materials).flat().filter((m) => m?.id).map((m) => m.id));

  assert.deepEqual(draft.tracks.map((t) => [t.type, t.name, t.segments.length]), [
    ['video', 'A-roll', 2], ['video', 'Đồ hoạ', 1], ['text', 'Phụ đề', 1], ['audio', 'SFX', 1], ['audio', 'Nhạc', 1],
  ]);
  assert.equal(draft.duration, 5_000_000);
  assert.equal(draft.canvas_config.ratio, '9:16');
  assert.equal(draft.materials.videos.filter((m) => m.type === 'video').length, 1, 'cuts of one file share one material');
  for (const track of draft.tracks) {
    for (const segment of track.segments) {
      for (const ref of [segment.material_id, ...segment.extra_material_refs]) assert.ok(ids.has(ref), `${track.name} refers to a missing material`);
    }
  }
  const allIds = draft.tracks.flatMap((t) => t.segments.map((s) => s.id));
  assert.equal(new Set(allIds).size, allIds.length);

  const [cut] = draft.tracks[0].segments;
  assert.deepEqual(cut.source_timerange, { start: 10_000_000, duration: 3_000_000 });
  assert.deepEqual(cut.common_keyframes, []);

  // Half the canvas wide on a 1080 canvas, whatever the PNG's own size.
  const sticker = draft.tracks[1].segments[0];
  const picture = draft.materials.videos.find((m) => m.type === 'photo');
  assert.equal(picture.path, `${ROOT}/nguon/sticker.png`);
  assert.equal(sticker.clip.scale.x, 0.5);
  assert.equal(sticker.uniform_scale.value, 1, 'CapCut squashes the picture under scale keyframes otherwise');
  assert.equal(sticker.clip.alpha, 0);
  assert.deepEqual(sticker.common_keyframes.map((k) => k.property_type), ['KFTypeAlpha', 'KFTypeScaleX']);

  const textSegment = draft.tracks[2].segments[0];
  const text = draft.materials.texts.find((m) => m.id === textSegment.material_id);
  const content = JSON.parse(text.content);
  assert.equal(content.text, 'chữ vàng');
  assert.deepEqual(content.styles.map((s) => s.range), [[0, 4], [4, 8]]);
  assert.equal(content.styles[0].size, 20);
  assert.equal(content.styles[0].font.path, `${ROOT}/fonts/Demo Bold.ttf`);
  assert.equal(text.font_path, `${ROOT}/fonts/Demo Bold.ttf`);
  assert.ok(textSegment.render_index > sticker.render_index, 'text stacks above the layers before it');
  assert.equal(textSegment.clip.transform.y, (960 - 1500) / 960);
  assert.equal(draft.materials.material_animations.length, 1);

  const fade = draft.materials.audio_fades.find((f) => draft.tracks[4].segments[0].extra_material_refs.includes(f.id));
  assert.equal(fade.fade_out_duration, 1_000_000);
});

test('gaps on the magnetic main track are filled so CapCut cannot pull the CTA left', () => {
  const plan = samplePlan();
  plan.tracks[0].items = [{ file: anyFile, at: 0, dur: 5 }, { file: anyFile, at: 28, dur: 6 }, { file: anyFile, at: 34, dur: 2 }];
  const main = buildDraft(plan, probe).tracks[0].segments.map((s) => [s.target_timerange.start, s.target_timerange.duration]);
  assert.deepEqual(main, [[0, 5_000_000], [5_000_000, 23_000_000], [28_000_000, 6_000_000], [34_000_000, 2_000_000]]);
});

test('italic text slants every run the way CapCut stores it, and plain text stays upright', () => {
  const plan = samplePlan();
  plan.tracks[2].items.push({ text: 'NGHIÊNG', italic: true, at: 2, dur: 1, x: 540, y: 600, size: 90 });
  const draft = buildDraft(plan, probe);
  const [plain, slanted] = draft.tracks[2].segments.map((s) => draft.materials.texts.find((m) => m.id === s.material_id));
  assert.ok(JSON.parse(plain.content).styles.every((s) => !s.italic));
  assert.notEqual(plain.italic_degree, 10);
  assert.ok(JSON.parse(slanted.content).styles.every((s) => s.italic === true));
  assert.equal(slanted.italic_degree, 10);
});

test('bold, underline, letter case and rotation (text and video) reach the CapCut draft', () => {
  const plan = samplePlan();
  plan.tracks[0].items[0].rotate = 90;
  plan.tracks[0].items[1].keyframes = { rotate: [[0, -10], [1, 20]] };
  plan.tracks[2].items.push({ text: 'xin chào bạn', bold: true, underline: true, textCase: 'title', rotate: 15, at: 2, dur: 1, x: 540, y: 600, size: 90 });
  const draft = buildDraft(plan, probe);
  const seg = draft.tracks[2].segments[1];
  const mat = draft.materials.texts.find((m) => m.id === seg.material_id);
  const content = JSON.parse(mat.content);
  assert.equal(content.text, 'Xin Chào Bạn');
  assert.ok(content.styles.every((s) => s.bold === true && s.underline === true));
  assert.equal(seg.clip.rotation, 15);
  assert.equal(draft.tracks[0].segments[0].clip.rotation, 90);
  const spin = draft.tracks[0].segments[1];
  assert.equal(spin.clip.rotation, -10);
  assert.deepEqual(spin.common_keyframes.find((k) => k.property_type === 'KFTypeRotation').keyframe_list.map((k) => k.values[0]), [-10, 20]);
  assert.equal(draft.tracks[2].segments[0].clip.rotation, 0);
  assert.equal(caseOf('Đây Là', 'upper'), 'ĐÂY LÀ');
  assert.equal(caseOf('ĐÂY LÀ', 'lower'), 'đây là');
});

test('text must name the font the demo used, and a line too wide for the frame is flagged', () => {
  const textError = (change) => {
    const plan = samplePlan();
    change(plan, plan.tracks[2].items[0]);
    return validatePlan(plan, probe, exists).join('\n');
  };
  assert.match(textError((plan) => { delete plan.font; }), /thiếu font/);
  assert.match(textError((plan) => { plan.font = `${ROOT}/fonts/Demo.woff2`; }), /ttf hoặc \.otf/);
  assert.equal(textError((plan, item) => { delete plan.font; item.font = `${ROOT}/fonts/Rieng.otf`; }), '');
  const noFile = samplePlan();
  assert.match(validatePlan(noFile, probe, (file) => !file.endsWith('.ttf')).join(), /không thấy font/);

  const wide = samplePlan();
  assert.deepEqual(planWarnings(wide), []);
  wide.tracks[2].items[0] = { text: 'Thử nghiệm xuất CapCut', at: 0, dur: 1, size: 90 };
  assert.match(planWarnings(wide)[0], /tràn khung hình/);
  wide.tracks[2].items[0].text = 'Thử nghiệm\nxuất CapCut';
  assert.deepEqual(planWarnings(wide), []);
});

test('native styles start from all raw clips in order and keep their work inside the order', () => {
  const plan = seedPlan([`${ROOT}/nguon/1.mp4`, `${ROOT}/nguon/2.mp4`], null, (file) => ({ duration: file.endsWith('1.mp4') ? 10 : 5, width: 1080, height: 1920 }));
  assert.deepEqual(plan.canvas, [1080, 1920]);
  const seeded = buildDraft(plan, () => ({ duration: 10, width: 1080, height: 1920, hasAudio: true }));
  assert.deepEqual(seeded.tracks[0].segments.map((s) => s.target_timerange.start), [0, 10_000_000]);
  assert.equal(seeded.duration, 15_000_000);

  const defaultSkillsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'skills');
  assert.ok(adminStylesMap(defaultSkillsDir)['bltk-01']);

  const tempSkills = fs.mkdtempSync(path.join(os.tmpdir(), 'capcut-native-'));
  try {
    fs.mkdirSync(path.join(tempSkills, 'native-sample'));
    fs.writeFileSync(path.join(tempSkills, 'native-sample', 'skill.json'), JSON.stringify({ id: 'native-sample', enabled: true, capcutMode: 'native' }));
    fs.writeFileSync(path.join(tempSkills, 'native-sample', 'SKILL.md'), '# native-sample\n');

    const order = { id: 9, title: 'Shop', style: 'native-sample', brief: '' };
    const prompt = buildPrompt(order, [], path.join('C:/data/orders/9', 'output'), { skillsDir: tempSkills });
    assert.ok(prompt.includes('`native-sample`'));
    assert.ok(prompt.includes('SKILL.md'));
    assert.ok(prompt.includes('Với skill này: chạy'));
    assert.ok(prompt.includes('Không dùng new_project.py'));
    assert.ok(prompt.includes('`Shop`'), 'the report names the project as CapCut shows it');
    assert.ok(prompt.includes(path.join('C:/data/orders/9', 'work')));
    assert.ok(!prompt.includes('plan.json'));
    assert.ok(prompt.includes('1080x1920'), 'the demo matches the export');
  } finally {
    fs.rmSync(tempSkills, { recursive: true, force: true });
  }
});

test('a project installs through a junction, as the CapCut folder can be one', { skip: process.platform !== 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capcut-junction-'));
  const stage = path.join(dir, 'stage');
  stageDraft(stage, buildDraft(samplePlan(), () => ({ duration: 10, width: 1080, height: 1920, hasAudio: true })));
  const real = path.join(dir, 'real');
  fs.mkdirSync(real);
  fs.symlinkSync(real, path.join(dir, 'link'), 'junction');
  installStage(stage, path.join(dir, 'link'), 'Qua junction', path.join(dir, 'backups'));
  assert.ok(fs.existsSync(path.join(real, 'Qua junction', 'draft_content.json')));
  const entry = JSON.parse(fs.readFileSync(path.join(real, 'root_meta_info.json'), 'utf8')).all_draft_store[0];
  assert.ok(entry.draft_fold_path.includes('/link/Qua junction'), 'the index keeps the path CapCut uses');
});

test('orders may search the web, only when the user asks, unless their skill switched it off', () => {
  const tempSkills = fs.mkdtempSync(path.join(os.tmpdir(), 'capcut-skills-'));
  try {
    fs.mkdirSync(path.join(tempSkills, 'web-on'));
    fs.writeFileSync(path.join(tempSkills, 'web-on', 'skill.json'), JSON.stringify({ id: 'web-on', enabled: true, allowWebImages: true, capcutMode: 'native' }));
    fs.mkdirSync(path.join(tempSkills, 'web-off'));
    fs.writeFileSync(path.join(tempSkills, 'web-off', 'skill.json'), JSON.stringify({ id: 'web-off', enabled: true, allowWebImages: false, capcutMode: 'native' }));

    fs.mkdirSync(path.join(tempSkills, 'web-default'));
    fs.writeFileSync(path.join(tempSkills, 'web-default', 'SKILL.md'), '---\nname: web-default\nenabled: true\n---\n');

    const run = (style, client_id = null) => {
      const order = { id: 9, title: 'X', style, client_id, brief: '' };
      const args = buildArgs(order, [], { skillsDir: tempSkills }, 'C:/data/orders/9');
      return {
        args,
        blocked: args.includes('--disallowedTools') ? args[args.indexOf('--disallowedTools') + 1] : '',
        prompt: buildPrompt(order, [], 'C:/data/orders/9/output', { skillsDir: tempSkills }),
      };
    };
    const owner = run('web-on', null);
    assert.equal(owner.blocked, '');
    assert.ok(owner.args.includes('--dangerously-skip-permissions'));
    assert.ok(owner.args.includes(tempSkills));
    assert.match(owner.prompt, /CHỈ tìm khi người dùng yêu cầu rõ/);
    for (const style of ['web-default', 'auto', 'basic']) {
      assert.equal(run(style).blocked, '', `${style}: on by default`);
      assert.ok(run(style).prompt.includes('fetch_asset.py'), style);
    }
    const revision = buildRevisionPrompt({ id: 9, title: 'X', style: 'web-default', session_id: 's' }, [], 'C:/data/orders/9/output', 'Tìm video', { skillsDir: tempSkills });
    assert.ok(revision.includes('fetch_asset.py'), 'a resumed session hears the rule too');
    assert.equal(run('web-on', 3).blocked, '', 'an order made by another account gets the same rights');
    const other = run('web-off', null);
    assert.equal(other.blocked, 'WebSearch,WebFetch');
    assert.ok(!other.prompt.includes('fetch_asset.py'));
  } finally {
    fs.rmSync(tempSkills, { recursive: true, force: true });
  }
});

test('a bad plan reports every problem at once', () => {
  const plan = samplePlan();
  plan.tracks[0].items[1].at = 2; // overlaps the first cut
  plan.tracks[0].items[0].from = 59; // runs past the end of the file
  plan.tracks[2].items[0].in = 'Không có';
  plan.tracks[3].items[0].file = 'pop.mp3';
  plan.tracks[1].items[0].keyframes.opacity = [[0, 0], [9, 1]];
  const errors = validatePlan(plan, probe, exists).join('\n');
  assert.match(errors, /chồng nhau/);
  assert.match(errors, /vượt quá độ dài/);
  assert.match(errors, /không có animation/);
  assert.match(errors, /đường dẫn tuyệt đối/);
  assert.match(errors, /ngoài đoạn/);
  assert.match(validatePlan({ canvas: [1080, 1920], tracks: [] }).join(), /chưa có track/);
});

test('installing registers the project, keeps other projects and backs up what it replaces', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capcut-'));
  const stage = path.join(dir, 'stage');
  const drafts = path.join(dir, 'drafts');
  fs.mkdirSync(stage);
  fs.mkdirSync(drafts);
  const other = { draft_name: 'Của tôi', draft_fold_path: 'x' };
  fs.writeFileSync(path.join(drafts, 'root_meta_info.json'), JSON.stringify({ all_draft_store: [other], draft_ids: 5, root_path: 'r' }));

  const draft = buildDraft(samplePlan(), probe);
  stageDraft(stage, draft);
  for (const copy of ['draft_content.json', 'draft_content.json.bak', 'draft_info.json', 'draft_info.json.bak', 'template-2.tmp', `Timelines/${draft.id}/draft_content.json`, `Timelines/${draft.id}/draft_info.json`]) {
    assert.ok(fs.existsSync(path.join(stage, 'project', copy)), copy);
  }

  const name = projectName({ id: 7, title: 'Clip: "a/b"?' });
  assert.equal(name, 'Clip a b');
  installStage(stage, drafts, name, path.join(dir, 'backups'));
  let root = JSON.parse(fs.readFileSync(path.join(drafts, 'root_meta_info.json'), 'utf8'));
  assert.deepEqual(root.all_draft_store.map((e) => e.draft_name), [name, 'Của tôi']);
  assert.equal(root.draft_ids, 6);
  assert.equal(root.all_draft_store[0].tm_duration, 5_000_000);
  const meta = JSON.parse(fs.readFileSync(path.join(drafts, name, 'draft_meta_info.json'), 'utf8'));
  assert.equal(meta.draft_name, name);
  assert.equal(meta.draft_fold_path, path.join(drafts, name).replaceAll('\\', '/'));

  installStage(stage, drafts, name, path.join(dir, 'backups'));
  root = JSON.parse(fs.readFileSync(path.join(drafts, 'root_meta_info.json'), 'utf8'));
  assert.equal(root.all_draft_store.length, 2, 'a reinstall updates the entry');
  assert.equal(root.draft_ids, 6);
  assert.equal(fs.readdirSync(path.join(dir, 'backups')).length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

let dir;
let drafts;
let base;
let server;
let close;
let cookie;
const capcut = { open: false };

const call = async (url, { method = 'GET', body } = {}) => {
  const headers = { 'x-app-request': '1', cookie };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};

async function uploadSource(orderId) {
  const form = new FormData();
  form.append('files', new Blob(['x']), 'nguon.mp4');
  const res = await fetch(`${base}/api/orders/${orderId}/files`, { method: 'POST', headers: { 'x-app-request': '1', cookie }, body: form });
  assert.equal(res.status, 201);
}

async function waitUntil(id, check) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const { data } = await call(`/api/orders/${id}`);
    if (check(data)) return data;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.fail(`order ${id} never reached the expected state`);
}

async function startOrder(title, brief, capcutExport = true) {
  const { data: order } = await call('/api/orders', { method: 'POST', body: { title, brief, capcut_export: capcutExport } });
  await uploadSource(order.id);
  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  return order;
}

const stageOf = (id) => path.join(dir, 'orders', String(id), 'capcut');

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-capcut-'));
  drafts = path.join(dir, 'capcut-drafts');
  fs.mkdirSync(drafts);
  const created = createApp({
    password: 'x', dataDir: dir, claudeBin: FAKE, allowedTools: 'Read', orderTimeoutMs: 60_000, maxUploadBytes: 1024,
    capcutDrafts: drafts, capcutRunning: () => capcut.open, capcutPollMs: 30,
  });
  close = created.close;
  await new Promise((resolve) => { server = created.app.listen(0, '127.0.0.1', resolve); });
  // spawnSync can block this process past the 5 s idle limit; the next fetch would then reuse a connection being closed.
  server.keepAliveTimeout = 0;
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'x-app-request': '1', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'x' }) });
  cookie = login.headers.getSetCookie()[0].split(';')[0];
});

after(async () => {
  close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('a run that skips the project is asked once more, then reported as missing', async () => {
  const order = await startOrder('Không có project', 'MODE_OK');
  const done = await waitUntil(order.id, (o) => o.status === 'done' && o.capcut_status === 'missing');
  assert.equal(done.capcut_retried, 1);
  const { data: sessions } = await call('/api/sessions');
  const session = sessions.find((s) => s.id === order.id);
  assert.equal(session.runs.length, 2);
  assert.equal(session.capcut_status, 'missing');
  assert.match(session.runs[0].request, /chưa xuất project CapCut/);
  assert.match(fs.readFileSync(path.join(dir, 'orders', String(order.id), 'prompt.txt'), 'utf8'), /BẮT BUỘC với mọi style/);
});

test('an untouched pre-seeded draft does not count as a built CapCut project', async () => {
  const { data: order } = await call('/api/orders', { method: 'POST', body: { title: 'Seed thôi', brief: 'MODE_OK', capcut_export: true } });
  await uploadSource(order.id);
  const stage = stageOf(order.id);
  const { buildDraft, stageDraft } = await import('../src/capcut.js');
  stageDraft(stage, buildDraft({ canvas: [1080, 1920], font: 'C:/Windows/Fonts/arial.ttf', tracks: [{ type: 'video', name: 'A-roll', items: [] }] }));

  await call(`/api/orders/${order.id}/approve`, { method: 'POST' });
  const done = await waitUntil(order.id, (o) => o.status === 'done' && o.capcut_status === 'missing');
  assert.equal(done.capcut_retried, 1);
  assert.equal(fs.existsSync(path.join(drafts, 'Seed thôi', 'draft_content.json')), false);
});

test('the project waits for CapCut to close, and a hand-edited project is never replaced unasked', async () => {
  capcut.open = true;
  const order = await startOrder('Clip thử', 'MODE_CAPCUT');
  const waiting = await waitUntil(order.id, (o) => o.capcut_status === 'waiting');
  assert.equal(waiting.status, 'done');
  const name = 'Clip thử';
  const installedFile = installedDraftFile(drafts, name);
  assert.ok(!fs.existsSync(installedFile), 'nothing is written while CapCut is open');

  capcut.open = false;
  const installed = await waitUntil(order.id, (o) => o.capcut_status === 'installed');
  assert.equal(installed.capcut_name, name);
  assert.ok(fs.existsSync(installedFile));
  assert.ok(fs.readFileSync(path.join(drafts, 'root_meta_info.json'), 'utf8').includes(name));

  // The user opens and edits the project, then asks Claude for a change.
  fs.appendFileSync(installedFile, ' ');
  const handEdited = fs.readFileSync(installedFile, 'utf8');
  await call(`/api/orders/${order.id}/messages`, { method: 'POST', body: { text: 'MODE_CAPCUT sửa lại' } });
  const conflict = await waitUntil(order.id, (o) => o.status === 'done' && o.capcut_status === 'conflict');
  assert.equal(fs.readFileSync(installedFile, 'utf8'), handEdited);
  assert.equal(conflict.capcut_name, name);

  const replaced = await call(`/api/orders/${order.id}/capcut/overwrite`, { method: 'POST' });
  assert.equal(replaced.data.capcut_status, 'installed');
  assert.notEqual(fs.readFileSync(installedFile, 'utf8'), handEdited);
  assert.equal(fs.readdirSync(path.join(stageOf(order.id), 'backups')).length, 1);
  assert.equal((await call(`/api/orders/${order.id}/capcut/overwrite`, { method: 'POST' })).status, 409);
});

test('an unchanged project does not ask to overwrite again', async () => {
  const order = await startOrder('Giữ nguyên', 'MODE_CAPCUT');
  await waitUntil(order.id, (o) => o.capcut_status === 'installed');
  const before2 = fs.statSync(stagedDraftFile(stageOf(order.id))).size;
  await call(`/api/orders/${order.id}/messages`, { method: 'POST', body: { text: 'MODE_OK chỉ hỏi' } });
  const done = await waitUntil(order.id, (o) => o.status === 'done' && o.messages.length === 2);
  assert.equal(done.capcut_status, 'installed');
  assert.equal(fs.statSync(stagedDraftFile(stageOf(order.id))).size, before2);
});

test('a second order with the same title gets a unique suffix instead of colliding', async () => {
  const first = await startOrder('Trùng tiêu đề', 'MODE_CAPCUT');
  const installed1 = await waitUntil(first.id, (o) => o.capcut_status === 'installed');
  assert.equal(installed1.capcut_name, 'Trùng tiêu đề');

  const second = await startOrder('Trùng tiêu đề', 'MODE_CAPCUT');
  const installed2 = await waitUntil(second.id, (o) => o.capcut_status === 'installed');
  assert.equal(installed2.capcut_name, 'Trùng tiêu đề (2)');
  assert.ok(fs.existsSync(installedDraftFile(drafts, 'Trùng tiêu đề')));
  assert.ok(fs.existsSync(installedDraftFile(drafts, 'Trùng tiêu đề (2)')));
});

test('without the CapCut option nothing is asked of the agent or installed, and the project can be exported later', async () => {
  const order = await startOrder('Chỉ web', 'MODE_CAPCUT', false);
  const done = await waitUntil(order.id, (o) => o.status === 'done');
  assert.equal(done.capcut_export, 0);
  assert.equal(done.capcut_status, null);
  assert.equal(done.messages.length, 0, 'no retry asking for a CapCut project');
  const prompt = fs.readFileSync(path.join(dir, 'orders', String(order.id), 'prompt.txt'), 'utf8');
  assert.doesNotMatch(prompt, /BẮT BUỘC với mọi style/);
  assert.match(prompt, /không xuất project CapCut/);

  // Turned on afterwards: the server builds the project from plan.json itself, leaving hidden tracks out.
  const font = path.join(dir, 'demo.ttf');
  fs.writeFileSync(font, 'font');
  fs.writeFileSync(path.join(stageOf(order.id), 'plan.json'), JSON.stringify({
    canvas: [1080, 1920],
    font,
    tracks: [
      { type: 'text', name: 'Chữ', items: [{ text: 'xin chào', at: 0, dur: 1, in: 'letter-drop' }] },
      { type: 'text', name: 'Ẩn', hidden: true, items: [{ at: 0, dur: 1 }] },
    ],
  }));
  const exported = await call(`/api/orders/${order.id}/capcut/export`, { method: 'POST' });
  assert.equal(exported.status, 200, JSON.stringify(exported.data));
  assert.equal(exported.data.capcut_export, 1);
  assert.equal(exported.data.capcut_status, 'installed');
  const draft = JSON.parse(fs.readFileSync(path.join(drafts, 'Chỉ web', 'draft_content.json'), 'utf8'));
  assert.equal(draft.tracks.filter((t) => t.type === 'text').length, 1);

  // A plan CapCut cannot take leaves the option as it was.
  const other = await startOrder('Plan lỗi', 'MODE_OK', false);
  await waitUntil(other.id, (o) => o.status === 'done');
  fs.writeFileSync(path.join(stageOf(other.id), 'plan.json'), JSON.stringify({ canvas: [1080, 1920], tracks: [{ type: 'text', items: [{ text: 'x', at: 0, dur: 1 }] }] }));
  const failed = await call(`/api/orders/${other.id}/capcut/export`, { method: 'POST' });
  assert.equal(failed.status, 400);
  assert.match(failed.data.error, /font/);
  assert.equal((await call(`/api/orders/${other.id}`)).data.capcut_export, 0);
});

test('effects CapCut lacks become the nearest CapCut one, or are left out when there is none', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'capcut-map-'));
  try {
    const tplPath = path.join(tmp, 'tpl.json');
    fs.writeFileSync(tplPath, JSON.stringify({ anim: {}, trans: { 'Delay Zoom': { id: 'T', name: 'Delay Zoom', duration: 400000 } } }));
    const { plan, dropped } = forCapcut({
      canvas: [1080, 1920],
      template: tplPath,
      tracks: [
        { type: 'video', name: 'A-roll', items: [
          { file: anyFile, at: 0, dur: 2, transition: { name: 'iris', dur: 0.5 } },
          { file: anyFile, at: 2, dur: 2, transition: 'whip' },
          { file: anyFile, at: 4, dur: 2, transition: 'Delay Zoom' },
        ] },
        { type: 'text', name: 'Chữ', items: [{ text: 'a', at: 0, dur: 1, in: 'letter-drop', out: 'blur-slide', loop: 'karaoke' }, { text: 'b', at: 1, dur: 1, in: 'Thu nhỏ 2', out: 'gõ sai' }] },
        { type: 'audio', name: 'Ẩn', hidden: true, items: [{ file: anyFile, at: 0, dur: 1 }] },
        { type: 'image', name: 'Trống', items: [] },
        { type: 'audio', name: 'Tắt tiếng', muted: true, locked: true, items: [{ file: anyFile, at: 0, dur: 1, volume: 0.6 }] },
      ],
    });
    assert.deepEqual(plan.tracks.map((t) => t.name), ['A-roll', 'Chữ', 'Tắt tiếng']);
    assert.equal(plan.tracks[2].items[0].volume, 0, 'a muted track goes to CapCut silent');
    assert.ok(!('muted' in plan.tracks[2]) && !('locked' in plan.tracks[2]));
    const [a, b, c] = plan.tracks[0].items;
    assert.deepEqual(a.transition, { name: 'Delay Zoom', dur: 0.5 });
    assert.equal(b.transition, undefined, 'whip has nothing close in this template');
    assert.equal(c.transition, 'Delay Zoom');
    const [t1, t2] = plan.tracks[1].items;
    assert.equal(t1.in, 'Rơi hiện ra');
    assert.equal(t1.out, 'Mờ hiện ra', 'blur-slide falls back to Fade In, named in Vietnamese here');
    assert.equal(t1.loop, 'Phóng to chữ');
    assert.equal(t2.in, 'Thu nhỏ 2');
    assert.equal(t2.out, 'gõ sai', 'an unknown name is kept so validatePlan reports it');
    assert.deepEqual(dropped, ['whip']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('text background sets check_flag bit 16, writes style shadows, clears missing cache paths, ignores beauty, and sets 30fps', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'capcut-fix-'));
  try {
    const tplPath = path.join(tmp, 'tpl.json');
    fs.writeFileSync(tplPath, JSON.stringify({
      anim: {
        'Missing Anim': { id: 'A', name: 'Missing Anim', type: 'in', start: 0, duration: 500000, path: '/Users/someone/missing/anim' },
      },
      trans: {
        'Missing Trans': { id: 'T', name: 'Missing Trans', duration: 400000, path: '/Users/someone/missing/trans' },
      },
      grade: {
        contrast: { id: 'G', type: 'contrast', value: 0.1, path: '/Users/someone/missing/grade' },
      },
      beauty: [
        { id: 'B1', type: 'figure', name: 'Làm mịn', value: 0.3, path: '/Users/someone/missing/beauty' },
      ],
    }));

    const probe24 = () => ({ duration: 20, width: 1080, height: 1920, hasAudio: true, fps: 23.976 });
    const plan = {
      canvas: [1080, 1920],
      template: tplPath,
      grade: true,
      font: `${ROOT}/fonts/Demo Bold.ttf`,
      tracks: [
        {
          type: 'video',
          name: 'A-roll',
          items: [
            { file: anyFile, at: 0, dur: 2, from: 0, beauty: true, transition: 'Missing Trans' },
            { file: anyFile, at: 2, dur: 2, from: 2, beauty: true },
          ],
        },
        {
          type: 'video',
          name: 'B-roll',
          items: [
            { file: `${ROOT}/nguon/b.mp4`, at: 0, dur: 2, from: 0 },
          ],
        },
        {
          type: 'text',
          name: 'Labels',
          items: [
            { text: 'CÓ NỀN', at: 0, dur: 2, x: 540, y: 350, size: 42, bg: { color: '#ff3000', alpha: 1.0, radius: 0.15 }, shadow: false, in: 'Missing Anim' },
            { text: 'CÓ BÓNG', at: 2, dur: 2, x: 540, y: 250, size: 48, shadow: 0.8 },
          ],
        },
      ],
    };

    const draft = buildDraft(plan, probe24);
    assert.equal(draft.fps, 30, '24fps sources default timeline to 30fps instead of forcing 60fps');

    // Text background sets bit 16 on check_flag, clears residual words, and handles shadows inside styles[]
    const [bgText, shadowText] = draft.materials.texts;
    assert.equal(bgText.background_style, 1);
    assert.equal(bgText.background_color, '#ff3000');
    assert.equal((bgText.check_flag & 16), 16);
    assert.equal(bgText.has_shadow, false);
    assert.deepEqual(bgText.words, { start_time: [], end_time: [], text: [] });
    assert.equal(JSON.parse(bgText.content).styles[0].shadows, undefined);

    assert.equal(shadowText.background_style, 0);
    assert.equal((shadowText.check_flag & 16), 0);
    assert.equal(shadowText.has_shadow, true);
    assert.equal(shadowText.shadow_alpha, 0.8);
    assert.equal(JSON.parse(shadowText.content).styles[0].shadows[0].alpha, 0.8);

    // Dead cross-OS cache paths are stripped
    assert.equal(draft.materials.material_animations[0].animations[0].path, '');
    assert.equal(draft.materials.transitions[0].path, '');
    assert.ok(draft.materials.effects.every((e) => e.path === ''));

    // Beauty was removed: old plans and templates that still carry it get no face effect.
    assert.equal(draft.materials.effects.filter((e) => e.type === 'figure').length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('fetch_asset keeps sharp videos only, tells a video from a playlist and draws the sheet to check for text', (t) => {
  const appRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const py = [path.join(appRoot, '.venv', 'Scripts', 'python.exe'), path.join(appRoot, '.venv', 'bin', 'python')].find((p) => fs.existsSync(p)) ?? (process.platform === 'win32' ? 'python' : 'python3');
  if (spawnSync('ffmpeg', ['-version']).error) return t.skip('ffmpeg not installed');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-asset-'));
  try {
    const make = (name, filter) => spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', filter, '-c:v', 'libx264', '-preset', 'ultrafast', path.join(tmp, name)]);
    make('sharp.mp4', 'testsrc2=s=1080x1920:d=1:r=10');
    make('enlarged.mp4', 'testsrc2=s=270x480:d=1:r=10,scale=1080:1920:flags=bicubic');
    make('small.mp4', 'testsrc2=s=720x1280:d=1:r=10');
    const code = `import json, sys
sys.path.insert(0, sys.argv[1])
import fetch_asset as fa
out = {"playlist": fa.video_ext(b"#EXTM3U\\n#EXT-X-V"), "mp4": fa.video_ext(open("sharp.mp4", "rb").read(16))}
for n in ("sharp", "enlarged", "small"):
    try:
        out[n] = fa.check_video(n + ".mp4", "sheets/" + n + ".jpg")["dw"]
    except SystemExit as e:
        out[n] = str(e)
print(json.dumps(out))`;
    const res = spawnSync(py, ['-c', code, path.join(appRoot, 'scripts', 'skillkit')], { cwd: tmp, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.equal(out.playlist, null);
    assert.equal(out.mp4, '.mp4');
    assert.equal(out.sharp, 1080);
    assert.ok(fs.existsSync(path.join(tmp, 'sheets', 'sharp.jpg')));
    assert.match(out.enlarged, /Blurred or enlarged/);
    assert.match(out.small, /Too small/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('audio_master levels a quiet A-roll voice, the music bed and an SFX over speech to the house standard', (t) => {
  const appRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const py = [path.join(appRoot, '.venv', 'Scripts', 'python.exe'), path.join(appRoot, '.venv', 'bin', 'python')].find((p) => fs.existsSync(p)) ?? (process.platform === 'win32' ? 'python' : 'python3');
  const ff = (...args) => spawnSync('ffmpeg', ['-v', 'error', '-y', ...args]);
  if (ff('-version').error) return t.skip('ffmpeg not installed');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-master-'));
  try {
    const [aroll, sfx, music] = ['aroll.mp4', 'sfx.wav', 'music.wav'].map((f) => path.join(tmp, f).replaceAll('\\', '/'));
    ff('-f', 'lavfi', '-i', 'color=black:s=64x64:d=4', '-f', 'lavfi', '-i', 'sine=f=300:d=4,volume=0.03', '-shortest', '-c:v', 'libx264', '-c:a', 'aac', aroll);
    ff('-f', 'lavfi', '-i', 'sine=f=1000:d=0.6,volume=7', sfx);
    ff('-f', 'lavfi', '-i', 'sine=f=200:d=4,volume=7', music);
    const plan = { canvas: [1080, 1920], tracks: [
      { type: 'video', name: 'A-roll', items: [{ file: aroll, at: 0, dur: 4, from: 0, volume: 1 }] },
      { type: 'audio', name: 'SFX', items: [{ file: sfx, at: 1, dur: 0.6, volume: 1 }] },
      { type: 'audio', name: 'BGM', music: true, items: [{ file: music, at: 0, dur: 4, volume: 0.3 }] },
    ] };
    const code = `import json, sys
sys.path.insert(0, sys.argv[1])
from audio_master import master_plan, loudness, VOICE_LUFS
p = json.load(sys.stdin)
master_plan(p, sys.argv[2])
voice = next(t for t in p["tracks"] if t["name"] == "Giọng A-roll")["items"][0]["file"]
print(json.dumps({"plan": p, "voice_i": loudness(voice)[0], "target": VOICE_LUFS}))`;
    const res = spawnSync(py, ['-c', code, path.join(appRoot, 'scripts', 'preprocess'), path.join(tmp, 'audio')],
      { input: JSON.stringify(plan), encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout.trim().split('\n').pop());
    const byName = Object.fromEntries(out.plan.tracks.map((tr) => [tr.name, tr]));
    assert.equal(byName['A-roll'].items[0].volume, 0, 'camera sound is replaced by the processed voice');
    assert.ok(Math.abs(out.voice_i - out.target) < 0.6, `voice at ${out.voice_i} LUFS`);
    assert.ok(byName.SFX.items[0].volume < 0.3, 'a full-scale SFX over speech is turned down');
    assert.ok(byName.BGM.items[0].volume < 0.1, 'the music bed sits far under the voice');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('layouts/glass finish() writes a valid plan.json: mastered voice, glass layers, the hidden cut-out copy off in CapCut', (t) => {
  const appRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const py = [path.join(appRoot, '.venv', 'Scripts', 'python.exe'), path.join(appRoot, '.venv', 'bin', 'python')].find((p) => fs.existsSync(p)) ?? (process.platform === 'win32' ? 'python' : 'python3');
  const ff = (...args) => spawnSync('ffmpeg', ['-v', 'error', '-y', ...args]);
  if (ff('-version').error) return t.skip('ffmpeg not installed');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nk-plan-'));
  try {
    const work = path.join(tmp, 'work');
    fs.mkdirSync(work);
    const [aroll, broll, sfx] = ['aroll.mp4', 'broll.mp4', 'sfx.wav'].map((f) => path.join(tmp, f).replaceAll('\\', '/'));
    ff('-f', 'lavfi', '-i', 'color=gray:s=1080x1920:d=4', '-f', 'lavfi', '-i', 'sine=f=300:d=4,volume=0.03', '-shortest', '-c:v', 'libx264', '-c:a', 'aac', aroll);
    ff('-f', 'lavfi', '-i', 'color=blue:s=1920x1080:d=3', '-c:v', 'libx264', broll);
    ff('-f', 'lavfi', '-i', 'sine=f=1000:d=0.6,volume=7', sfx);
    fs.writeFileSync(path.join(work, 'clips.json'), JSON.stringify([{ name: 'a.mp4', path: aroll, offset: 0, src: 0, dur: 4 }]));
    const code = `import sys
sys.path.insert(0, sys.argv[1])
from layouts.glass import *
set_aroll([(0.0, 4.0, [(0, 1.0), (0.3, 1.2), (6.0, 1.0)])])
BROLL.append(dict(f=sys.argv[2], src=0.5, a=2.0, b=3.5, push=(1.0, 1.1)))
cover(1.0, LOGO, "Có đáng mua?", "iPhone 15")
product(LOGO, "iPhone 15", 0, 1.5)
sub(0.2, 1.8, "cầm 14 triệu trong tay")
pill("15 PLUS", 2.0, 3.8, 540, 400)
add_sfx(1.0, sys.argv[3])
music(0, total())
finish()`;
    const res = spawnSync(py, ['-c', code, path.join(appRoot, 'scripts', 'skillkit'), broll, sfx],
      { cwd: work, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
    assert.equal(res.status, 0, res.stderr);
    const plan = JSON.parse(fs.readFileSync(path.join(tmp, 'capcut', 'plan.json'), 'utf8'));
    const byName = Object.fromEntries(plan.tracks.map((tr) => [tr.name, tr]));
    assert.equal(byName['A-roll'].items[0].volume, 0, 'camera sound is replaced by the processed voice');
    assert.ok(byName['Giọng A-roll'].items[0].file.endsWith('_voice.wav'));
    assert.match(res.stdout, /\[AUDIO\] Nhạc nền: .* → -26\.5 LUFS/, 'the music bed is set 12 dB under the voice');
    assert.equal(byName['B-roll'].items[0].scale, 1, 'plan scale 1 fills the frame, as the renderer and web editor draw it');
    assert.ok(byName['Đồ hoạ'].items.some((it) => it.keyframes?.y?.length > 2), 'the glass pill floats');
    assert.ok(byName['Phụ đề'].items[0].bg, 'subtitles keep the caption box');
    assert.equal(byName['Tách nền'].hidden, true);
    // The cover moves the copy to 0.10 s, a third of the way into the 1.0 -> 1.2 zoom of the speaker below it.
    assert.deepEqual(byName['Tách nền'].items[0].keyframes.scale.map((k) => k.map((v) => Math.round(v * 1000) / 1000)), [[0, 1.067], [0.2, 1.2], [1.4, 1.158]]);
    assert.deepEqual(validatePlan(forCapcut(plan).plan), []);
    const draft = buildDraft(forCapcut(plan).plan);
    const cutout = draft.tracks.find((tr) => tr.name === 'Tách nền');
    assert.equal(cutout.segments[0].visible, false, 'the cut-out copy reaches CapCut switched off');
    const bseg = draft.tracks.find((tr) => tr.name === 'B-roll').segments[0];
    assert.ok(Math.abs(bseg.clip.scale.x - (16 / 9) ** 2) < 0.01, `a landscape B-roll fills the portrait frame in CapCut too (${bseg.clip.scale.x})`);
    const push = bseg.common_keyframes.find((k) => k.property_type === 'KFTypeScaleX').keyframe_list.map((k) => k.values[0]);
    assert.ok(Math.abs(push[1] / push[0] - 1.1) < 1e-6, 'the push keeps its ratio after the conversion');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('text size is scaled to the font metric CapCut uses, so CapCut matches the demo', () => {
  const fonts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'shared', 'fonts');
  assert.ok(Math.abs(capcutFontScale(path.join(fonts, 'UTM-Bebas.ttf')) - 0.7 / 1.254) < 0.01);
  assert.equal(capcutFontScale(path.join(fonts, 'Montserrat-Bold.otf')), 1);
  assert.equal(capcutFontScale(path.join(fonts, 'missing.ttf')), 1);
});

test('macOS CapCut drafts set platform.os to mac and index draft_info.json', () => {
  assert.equal(draftFileName('darwin'), 'draft_info.json');
  assert.equal(draftFileName('win32'), 'draft_content.json');
  const macDraft = buildDraft(samplePlan(), probe, 'darwin');
  assert.equal(macDraft.platform.os, 'mac');
  assert.equal(macDraft.last_modified_platform.os, 'mac');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'capcut-mac-'));
  try {
    const stage = path.join(tmp, 'stage');
    const macDrafts = path.join(tmp, 'drafts');
    fs.mkdirSync(stage);
    fs.mkdirSync(macDrafts);
    stageDraft(stage, macDraft, 'darwin');
    const stagedRoot = JSON.parse(fs.readFileSync(path.join(stage, 'root_meta_info.json'), 'utf8'));
    assert.ok(stagedRoot.all_draft_store[0].draft_json_file.endsWith('/draft_info.json'));

    installStage(stage, macDrafts, 'Mac Order', path.join(tmp, 'backups'), 'darwin');
    const root = JSON.parse(fs.readFileSync(path.join(macDrafts, 'root_meta_info.json'), 'utf8'));
    assert.ok(root.all_draft_store[0].draft_json_file.endsWith('/draft_info.json'));
    assert.ok(fs.existsSync(path.join(macDrafts, 'Mac Order', 'draft_info.json')));
    assert.ok(fs.existsSync(path.join(macDrafts, 'Mac Order', 'draft_content.json')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildDraft uses one shared Adjustment track for plan.grade, snaps to 30fps grid, and populates Media Bin', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'capcut-std-'));
  try {
    const tplPath = path.join(tmp, 'tpl.json');
    fs.writeFileSync(tplPath, JSON.stringify({
      anim: {},
      trans: { 'Blissful Flare': { id: 'T', name: 'Blissful Flare', duration: 450000, path: '' } },
      grade: {
        brightness: { id: 'G1', type: 'brightness', value: 0.2, path: '' },
        saturation: { id: 'G2', type: 'saturation', value: 0.15, path: '' },
      },
    }));
    const probe30 = () => ({ duration: 20, width: 1080, height: 1920, hasAudio: true, fps: 30 });
    const plan = {
      canvas: [1080, 1920],
      template: tplPath,
      grade: true,
      font: `${ROOT}/fonts/Demo Bold.ttf`,
      tracks: [
        { type: 'video', name: 'A-roll', items: [
          { file: anyFile, at: 0, dur: 1.4375, from: 0.3, keyframes: { scale: [[0, 1], [1.438, 1.06]] } },
          { file: anyFile, at: 1.4375, dur: 1.4375, from: 2.0, transition: { name: 'Blissful Flare', dur: 0.45 } },
        ] },
        { type: 'video', name: 'B-roll', items: [
          { file: `${ROOT}/nguon/b.mp4`, at: 1.4375, dur: 1.4375, from: 0.5 },
        ] },
        { type: 'image', name: 'Logo', items: [
          { file: `${ROOT}/nguon/logo.png`, at: 0, dur: 2.875, x: 540, y: 120, width: 300 },
        ] },
        { type: 'text', name: 'Chữ', items: [
          { text: 'CHUẨN', at: 0, dur: 2.875, x: 540, y: 400, size: 80 },
        ] },
      ],
    };

    const draft = buildDraft(plan, probe30);
    assert.equal(draft.fps, 30);
    // Track order: A-roll, B-roll, Chỉnh màu (adjust right after video tracks, before Logo/Text), Logo, Chữ
    assert.deepEqual(draft.tracks.map((t) => [t.type, t.name]), [
      ['video', 'A-roll'],
      ['video', 'B-roll'],
      ['adjust', 'Chỉnh màu'],
      ['video', 'Logo'],
      ['text', 'Chữ'],
    ]);
    assert.deepEqual(draft.tracks.map((t) => t.segments[0].track_render_index), [0, 1, 2, 3, 4]);

    // Grade effects live ONLY on the single Adjustment track segment (2 effects, not 2 × 3 video segments = 6)
    assert.equal(draft.materials.effects.length, 2);
    assert.equal(draft.materials.placeholders.length, 1);
    assert.equal(draft.materials.placeholders[0].type, 'adjust');
    const adjSeg = draft.tracks[2].segments[0];
    assert.equal(adjSeg.material_id, draft.materials.placeholders[0].id);
    assert.deepEqual(adjSeg.target_timerange, { start: 0, duration: draft.duration });
    assert.equal(adjSeg.extra_material_refs.length, 2);
    const effectIds = new Set(draft.materials.effects.map((e) => e.id));
    for (const vTrack of [draft.tracks[0], draft.tracks[1]]) {
      for (const seg of vTrack.segments) {
        assert.ok(!seg.extra_material_refs.some((id) => effectIds.has(id)), 'video segments carry no duplicated plan-level grade');
      }
    }

    // Exact 30fps grid alignment: zero gap/overlap between adjacent cuts, keyframes clamped within source_timerange
    const [s0, s1] = draft.tracks[0].segments;
    assert.equal(s0.target_timerange.start + s0.target_timerange.duration, s1.target_timerange.start);
    const kfPts = s0.common_keyframes[0].keyframe_list.map((p) => p.time_offset);
    assert.ok(kfPts[0] >= s0.source_timerange.start);
    assert.ok(kfPts[1] <= s0.source_timerange.start + s0.source_timerange.duration);

    // stageDraft populates Media Bin (draft_materials[0].value) with unique video/photo assets
    const stage = path.join(tmp, 'stage');
    fs.mkdirSync(stage);
    stageDraft(stage, draft);
    const meta = JSON.parse(fs.readFileSync(path.join(stage, 'project', 'draft_meta_info.json'), 'utf8'));
    const bin = meta.draft_materials.find((g) => g.type === 0).value;
    assert.deepEqual(bin.map((b) => [b.metetype, b.extra_info]), [
      ['video', 'a.mp4'],
      ['video', 'b.mp4'],
      ['photo', 'logo.png'],
    ]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('one plan can mix pieces of several layout libraries, whoever closes it', () => {
  const appRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const py = [path.join(appRoot, '.venv', 'Scripts', 'python.exe'), path.join(appRoot, '.venv', 'bin', 'python')].find((p) => fs.existsSync(p)) ?? (process.platform === 'win32' ? 'python' : 'python3');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mix-plan-'));
  try {
    const code = `import sys, json
sys.path.insert(0, sys.argv[1])
from plancore import *
from layouts import editorial, glass
CLIPS.append(dict(name="a", path="a.mp4", offset=0, src=0, dur=6))
set_aroll([(0.0, 6.0)])
p = Plan(template=SHARED_TPL, grade=False)
p.text("RIÊNG", 0, 1)
editorial.stack("GIÁ TẠI KHO", "4 TRIỆU", 1, 3)
glass.pill("PIN", 3, 5, 540, 600)
plan = p.to_plan()
glass.music(0, 6)
try:
    p.to_plan()
    sys.exit("music() of a library that does not close the plan must be refused, not dropped")
except SystemExit as e:
    assert "own finish()" in str(e), e
print(json.dumps(plan))`;
    const res = spawnSync(py, ['-c', code, path.join(appRoot, 'scripts', 'skillkit')], { cwd: tmp, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
    assert.equal(res.status, 0, res.stderr);
    const plan = JSON.parse(res.stdout);
    const texts = plan.tracks.filter((t) => t.type === 'text').flatMap((t) => t.items).map((i) => i.text ?? i.runs.map((r) => r.text).join(''));
    assert.deepEqual(texts.sort(), ['4 TRIỆU', 'GIÁ TẠI KHO', 'PIN', 'RIÊNG'].sort());
    assert.equal(plan.tracks.filter((t) => t.type === 'image').flatMap((t) => t.items).length, 1, 'the glass behind the pill');
    assert.equal(plan.tracks.filter((t) => t.name.startsWith('SFX')).flatMap((t) => t.items).length, 2, 'one sound from each library');
    const known = JSON.parse(fs.readFileSync(plan.template, 'utf8')).anim;
    assert.ok('Tiếng nhảy lên xuống' in known && 'Fade In' in known, 'the shared template knows the animations of both');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('editorial finish() follows Type A (A-roll main with face() cuts, B-roll overlay only, max 2 SFX lanes)', (t) => {
  const appRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const py = [path.join(appRoot, '.venv', 'Scripts', 'python.exe'), path.join(appRoot, '.venv', 'bin', 'python')].find((p) => fs.existsSync(p)) ?? (process.platform === 'win32' ? 'python' : 'python3');
  const ff = (...args) => spawnSync('ffmpeg', ['-v', 'error', '-y', ...args]);
  if (ff('-version').error) return t.skip('ffmpeg not installed');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bltk-plan-'));
  try {
    const work = path.join(tmp, 'work');
    fs.mkdirSync(work);
    const [aroll, broll, sfx1, sfx2, sfx3] = ['aroll.mp4', 'broll.mp4', 's1.wav', 's2.wav', 's3.wav'].map((f) => path.join(tmp, f).replaceAll('\\', '/'));
    ff('-f', 'lavfi', '-i', 'color=gray:s=1080x1920:d=6', '-f', 'lavfi', '-i', 'sine=f=300:d=6,volume=0.03', '-shortest', '-c:v', 'libx264', '-c:a', 'aac', aroll);
    ff('-f', 'lavfi', '-i', 'color=blue:s=1080x1920:d=4', '-c:v', 'libx264', broll);
    ff('-f', 'lavfi', '-i', 'sine=f=800:d=3.0,volume=0.5', sfx1);
    ff('-f', 'lavfi', '-i', 'sine=f=1000:d=1.2,volume=0.5', sfx2);
    ff('-f', 'lavfi', '-i', 'sine=f=1200:d=0.6,volume=0.5', sfx3);
    fs.writeFileSync(path.join(work, 'clips.json'), JSON.stringify([{ name: 'a.mp4', path: aroll, offset: 0, src: 0, dur: 6 }]));
    const code = `import sys
sys.path.insert(0, sys.argv[1])
from layouts.editorial import *
set_aroll([(0.0, 5.0)])
cover(sys.argv[2], 0.0, "TIÊU ĐỀ", "HỘP ĐỎ", show_logo=False)
face(0.0, 1.5)
face(1.5, 3.0, zoom=1.08)
broll(sys.argv[2], 0.2, 3.0, 5.0, transition="light-leak")
add_sfx(0.5, sys.argv[3])
add_sfx(2.2, sys.argv[4])
add_sfx(2.4, sys.argv[5])
finish()`;
    const res = spawnSync(py, ['-c', code, path.join(appRoot, 'scripts', 'skillkit'), broll, sfx1, sfx2, sfx3],
      { cwd: work, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
    assert.equal(res.status, 0, res.stderr);
    const plan = JSON.parse(fs.readFileSync(path.join(tmp, 'capcut', 'plan.json'), 'utf8'));
    const byName = Object.fromEntries(plan.tracks.map((tr) => [tr.name, tr]));
    assert.ok(byName['A-roll'], 'main track is A-roll');
    assert.equal(byName['Voice (A-roll)'], undefined, 'no dead Voice (A-roll) track');
    assert.equal(byName['Hình chính'], undefined, 'no full-coverage Hình chính overlay');
    // A-roll is split for the zoom=1.08 punch-in and holds the outgoing light-leak transition, while Giọng A-roll stays unbroken.
    assert.equal(byName['A-roll'].items.length, 3);
    assert.equal(byName['A-roll'].items[1].scale, 1.08);
    assert.equal(byName['A-roll'].items[1].transition.name, 'light-leak');
    assert.equal(byName['Giọng A-roll'].items.length, 1, 'speech audio is not split by visual punch-in cuts');
    // B-roll contains ONLY cover + broll (2 items, zero duplicated face clips)
    assert.equal(byName['B-roll'].items.length, 2);
    // 3 overlapping SFX pack into at most 2 SFX tracks by trimming sfx1's long tail
    const sfxTracks = plan.tracks.filter((tr) => tr.name.startsWith('SFX'));
    assert.equal(sfxTracks.length, 2);
    assert.deepEqual(validatePlan(forCapcut(plan).plan), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('video effects learned into a template become effect tracks above the footage, and unknown ones are refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capcut-fx-'));
  const tpl = path.join(dir, 'tpl.json');
  fs.writeFileSync(tpl, JSON.stringify({
    effect: { 'Zoom Lens': { mat: { id: 'old', name: 'Zoom Lens', type: 'video_effect', path: '/Users/x/gone', value: 1 }, seg: { id: 'old', render_index: 11000, target_timerange: {} } } },
  }));
  const plan = { ...samplePlan(), template: tpl, effects: [{ name: 'Zoom Lens', at: 0.5, dur: 0.6 }, { name: 'Zoom Lens', at: 0.8, dur: 0.6 }] };
  assert.deepEqual(validatePlan(plan, probe, exists), []);
  assert.match(validatePlan({ ...plan, effects: [{ name: 'Không có', at: 0, dur: 1 }] }, probe, exists).join('\n'), /không có hiệu ứng "Không có"/);
  const draft = buildDraft(plan, probe);
  const fx = draft.tracks.filter((t) => t.type === 'effect');
  assert.equal(fx.length, 2, 'overlapping effects go on separate effect tracks');
  assert.equal(draft.tracks.indexOf(fx[0]), 1, 'right above the main footage');
  assert.equal(draft.materials.video_effects.length, 2);
  assert.equal(draft.materials.video_effects[0].path, '', 'a dead cache path from another machine is cleared');
  assert.equal(fx[0].segments[0].material_id, draft.materials.video_effects[0].id);
  fs.rmSync(dir, { recursive: true, force: true });
});
