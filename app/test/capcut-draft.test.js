import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildDraft } from '../src/capcut.js';
import { addTracks, applyPreset, assetsText, attachFrom, changeList, checkDraft, checkMissingMedia, cloneSegment, DraftError, findDraftFile, footagePaths, foreignFootage, isEncryptedDraft, mainTrackWarnings, moveTrack, readDraft, removeSegment, runBatch, setCanvas, setSpeed, setText, setTime, setTransform, setVisible, setVolume, shiftSegments, splitSegment, styleText, syncCopies, textPresets, timelineDiff, timelineText, writeDraft } from '../src/capcut-draft.js';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FONT = path.join(APP, 'assets', 'shared', 'fonts', 'Montserrat-Bold.otf');
const CLI = path.join(APP, 'scripts', 'capcut-draft.mjs');
const probe = () => ({ duration: 20, width: 1080, height: 1920, hasAudio: true, fps: 30 });

// A draft made by the real builder, shaped like the projects CapCut opens.
function sampleDraft() {
  return buildDraft({
    canvas: [1080, 1920],
    font: FONT,
    tracks: [
      { type: 'video', items: [{ file: 'C:/media/a.mp4', at: 0, dur: 6 }] },
      { type: 'text', items: [{ text: 'Xin chào', at: 0, dur: 2, x: 540, y: 300 }, { text: 'Giá tốt', at: 2, dur: 2, x: 540, y: 300 }] },
      { type: 'audio', items: [{ file: 'C:/media/s.mp3', at: 1, dur: 1 }] },
    ],
  }, probe);
}

const textSegs = (d) => d.tracks.find((t) => t.type === 'text').segments;
const contentOf = (d, seg) => JSON.parse(d.materials.texts.find((m) => m.id === seg.material_id).content);

test('a builder draft passes the check and the timeline names every layer', () => {
  const d = sampleDraft();
  assert.deepEqual(checkDraft(d), []);
  const tl = timelineText(d);
  assert.match(tl, /Khung 1080x1920/);
  assert.match(tl, /chữ "Xin chào"/);
  assert.match(tl, /video a\.mp4/);
  assert.match(tl, /track chính/);
});

test('timeline --from/--to lists only segments touching that span', () => {
  const tl = timelineText(sampleDraft(), { from: 2.5, to: 3 });
  assert.match(tl, /chữ "Giá tốt"/);
  assert.match(tl, /video a\.mp4/);
  assert.ok(!tl.includes('Xin chào') && !tl.includes('s.mp3'), tl);
});

test('diff shows what the editor retouched by hand: zoom, position, keyframes, volume, hidden', () => {
  const before = sampleDraft();
  const now = structuredClone(before);
  const video = now.tracks.find((t) => t.type === 'video').segments[0];
  video.clip.scale = { x: 1.75, y: 1.75 };
  video.clip.transform = { x: 0, y: -0.29 };
  video.common_keyframes = [{ keyframe_list: [{}, {}] }];
  now.tracks.find((t) => t.type === 'audio').segments[0].volume = 2.35;
  textSegs(now)[1].visible = false;
  const diff = timelineDiff(before, now);
  const id = video.id.slice(0, 8);
  assert.match(diff, new RegExp(`^- ${id} .*video a\\.mp4`, 'm'));
  assert.match(diff, new RegExp(`^\\+ ${id} .*vị trí 0,-0\\.29 · phóng 1\\.75 · 2 keyframe`, 'm'));
  assert.match(diff, /^\+ .*âm lượng 2\.35/m);
  assert.match(diff, /^\+ .*"Giá tốt".*\(đang ẩn\)/m);
  assert.doesNotMatch(diff, /Xin chào/, 'untouched segments stay out of the diff');
  assert.equal(timelineDiff(before, structuredClone(before)), 'Không có khác biệt trên timeline.');
});

test('the check catches the breakage that makes CapCut drop or refuse a project', () => {
  const d = sampleDraft();
  textSegs(d)[1].target_timerange.start = 1_000_000;
  textSegs(d)[0].material_id = 'missing';
  d.duration = 1;
  const errors = checkDraft(d);
  assert.ok(errors.some((e) => e.includes('material_id missing')));
  assert.ok(errors.some((e) => e.includes('chồng lên')));
  assert.ok(errors.some((e) => e.includes('duration')));
});

test('text, style, time and delete edit in place and keep the draft valid', () => {
  const d = sampleDraft();
  const [first, second] = textSegs(d);
  setText(d, first.id.slice(0, 8), 'Giảm 50% 🔥');
  const c = contentOf(d, first);
  assert.equal(c.text, 'Giảm 50% 🔥');
  assert.deepEqual(c.styles[0].range, [0, 'Giảm 50% 🔥'.length], 'CapCut counts UTF-16 units, like JS length');

  assert.equal(styleText(d, 'all', { color: '#FF0000', size: 12, font: FONT }), 2);
  const st = contentOf(d, second).styles[0];
  assert.deepEqual(st.fill.content.solid.color, [1, 0, 0]);
  assert.equal(st.size, 12);
  assert.equal(st.font.path, FONT.replaceAll('\\', '/'));

  setTime(d, second.id.slice(0, 8), { dur: 1 });
  assert.equal(second.target_timerange.duration, 1_000_000);
  const video = d.tracks[0].segments[0];
  assert.throws(() => setTime(d, video.id.slice(0, 8), { from: 18 }), DraftError, 'source shorter than the clip is refused');

  removeSegment(d, d.tracks.find((t) => t.type === 'audio').segments[0].id.slice(0, 8));
  assert.deepEqual(checkDraft(d), []);
});

test('new text keeps the colours of a multi-colour title', () => {
  const styled = (from, to) => {
    const d = sampleDraft();
    const seg = textSegs(d)[0];
    const mat = d.materials.texts.find((m) => m.id === seg.material_id);
    const cut = from.indexOf('|');
    const old = from.replace('|', '');
    mat.content = JSON.stringify({ text: old, styles: [{ size: 1, range: [0, cut] }, { size: 2, range: [cut, old.length] }] });
    const notes = setText(d, seg.id, to);
    const c = contentOf(d, seg);
    assert.deepEqual(checkDraft(d), []);
    return { parts: c.styles.map((s) => [s.size, c.text.slice(...s.range)]), notes };
  };
  assert.deepEqual(styled('xả sạch với |2 cửa xả', 'xả sạch với 2 cửa xả!'), { parts: [[1, 'xả sạch với '], [2, '2 cửa xả!']], notes: [] });
  assert.deepEqual(styled('Giá chỉ |99K', 'Giá chỉ 120K').parts, [[1, 'Giá chỉ '], [2, '120K']]);
  assert.deepEqual(styled('Giá |99K', 'Giá sốc 99K').parts, [[1, 'Giá sốc '], [2, '99K']]);
  assert.deepEqual(styled('một hai |ba bốn', 'năm sáu bảy tám'), { parts: [[1, 'năm sáu '], [2, 'bảy tám']], notes: [] });
  assert.deepEqual(styled('Giá 99|K', 'Giá 99K!').parts, [[1, 'Giá 99'], [2, 'K!']], 'a border inside a word stays put');
  const guess = styled('một hai |ba bốn', 'năm sáu');
  assert.deepEqual(guess.parts, [[1, 'năm '], [2, 'sáu']]);
  assert.match(guess.notes[0], /ước lượng/);
});

test('the change list names every changed segment and only those', () => {
  const before = sampleDraft();
  const now = structuredClone(before);
  assert.deepEqual(changeList(before, now), { counts: '', lines: [], more: 0 });
  const [first, second] = textSegs(now);
  setText(now, first.id, 'Chào bạn');
  styleText(now, second.id, { color: '#FF0000' });
  shiftSegments(now, { after: 1, by: 0.5, type: 'audio' });
  const { counts, lines } = changeList(before, now);
  assert.equal(counts, 'sửa 2, dời 1');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /Sửa 0\.00s chữ "Xin chào": đổi thành "Chào bạn"$/);
  assert.match(lines[1], /"Giá tốt": đổi kiểu chữ$/);
  assert.match(lines[2], /Dời .*s\.mp3.* từ 1\.00s: \+0\.50s/);
  removeSegment(now, first.id);
  assert.match(changeList(before, now).lines.join('\n'), /Xoá 0\.00s chữ "Xin chào"/);
});

test('main-track edits that leave other layers behind are warned about, moving them together is not', () => {
  const before = sampleDraft();
  const { rightId } = splitSegment(before, before.tracks[0].segments[0].id, 1);
  const left = before.tracks[0].segments[0].id;
  const now = structuredClone(before);
  removeSegment(now, left);
  assert.match(mainTrackWarnings(before, now).join(), /hở 1\.00s tại 0\.00s.*2 đoạn ở lớp khác/);
  setTime(now, rightId, { start: 0 });
  assert.match(mainTrackWarnings(before, now).join(), /từ 1\.00s đã dời -1\.00s nhưng 2 đoạn/);
  const together = structuredClone(before);
  removeSegment(together, left);
  removeSegment(together, textSegs(together)[0].id);
  shiftSegments(together, { after: 1, by: -1 });
  assert.deepEqual(mainTrackWarnings(before, together), []);
});

test('caption word timings follow the new text', () => {
  const d = sampleDraft();
  const seg = textSegs(d)[0];
  const mat = d.materials.texts.find((m) => m.id === seg.material_id);
  mat.words = { start_time: [0, 400, 400], end_time: [400, 400, 900], text: ['Xin', ' ', 'chào'] };
  setText(d, seg.id.slice(0, 8), 'Hello world');
  assert.deepEqual(mat.words, { start_time: [0, 400, 400], end_time: [400, 400, 900], text: ['Hello', ' ', 'world'] });
  setText(d, seg.id.slice(0, 8), 'Một hai ba');
  assert.deepEqual(mat.words.text, ['Một', ' ', 'hai', ' ', 'ba']);
  assert.equal(mat.words.start_time[0], 0);
  assert.equal(mat.words.end_time.at(-1), 900);
});

test('add moves builder-made text and audio layers onto the existing timeline', () => {
  const d = sampleDraft();
  const before = d.tracks.length;
  addTracks(d, { font: FONT, tracks: [
    { type: 'text', items: [{ text: 'MỚI', at: 4, dur: 3, x: 540, y: 960 }] },
    { type: 'audio', items: [{ file: path.join(APP, 'assets', 'shared', 'sfx', 'bonk.mp3'), at: 5, dur: 0.5 }] },
  ] }, probe);
  assert.equal(d.tracks.length, before + 2);
  assert.deepEqual(checkDraft(d), []);
  assert.equal(d.duration, 7_000_000);
  assert.throws(() => addTracks(d, { tracks: [{ type: 'effect', items: [] }] }, probe), /chỉ thêm track text, audio, image, video/);
});

test('add puts a rotated camera clip on as a portrait overlay, not a landscape main track', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-rot-'));
  try {
    // Stored 64x36 with a 90° display tag, like portrait footage from a Sony camera.
    const clip = path.join(dir, 'rot.mp4');
    const flat = path.join(dir, 'flat.mp4');
    for (const args of [['-f', 'lavfi', '-i', 'color=red:s=64x36:d=1', flat], ['-display_rotation', '90', '-i', flat, '-c', 'copy', clip]]) {
      const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args]);
      assert.equal(r.status, 0, String(r.stderr));
    }
    const d = sampleDraft();
    const mainId = d.tracks[0].id;
    addTracks(d, { tracks: [{ type: 'video', items: [{ file: clip, at: 3, dur: 1 }] }] });
    const track = d.tracks.at(-1);
    assert.equal(track.type, 'video');
    assert.equal(track.flag, 2);
    assert.equal(track.segments.length, 1);
    assert.equal(d.tracks[0].id, mainId);
    const mat = d.materials.videos.find((m) => m.id === track.segments[0].material_id);
    assert.deepEqual([mat.width, mat.height], [36, 64]);
    assert.deepEqual(checkDraft(d), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writing keeps every timeline copy CapCut holds identical; encrypted files are refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-sync-'));
  try {
    const d = sampleDraft();
    const text = JSON.stringify(d);
    fs.mkdirSync(path.join(dir, 'Timelines', d.id), { recursive: true });
    for (const f of ['draft_content.json', 'template-2.tmp', path.join('Timelines', d.id, 'draft_content.json')]) fs.writeFileSync(path.join(dir, f), text);
    const { file, data } = readDraft(dir);
    setText(data, textSegs(data)[0].id.slice(0, 8), 'Đã sửa');
    assert.equal(writeDraft(dir, file, data).length, 2);
    const root = fs.readFileSync(file, 'utf8');
    assert.equal(fs.readFileSync(path.join(dir, 'template-2.tmp'), 'utf8'), root);
    assert.equal(fs.readFileSync(path.join(dir, 'Timelines', d.id, 'draft_content.json'), 'utf8'), root);
    assert.deepEqual(syncCopies(dir), []);

    fs.writeFileSync(file, Buffer.from([0x8a, 0x01, 0x7f, 0x22]));
    assert.equal(isEncryptedDraft(file), true);
    assert.throws(() => readDraft(dir), /mã hoá/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a stale copy never wins: the newest draft is read and synced over the others (macOS saves draft_info.json)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-newest-'));
  try {
    const d = sampleDraft();
    const stale = JSON.stringify(d);
    const tl = path.join(dir, 'Timelines', d.id);
    fs.mkdirSync(tl, { recursive: true });
    for (const f of ['draft_content.json', 'draft_info.json', path.join('Timelines', d.id, 'draft_info.json')]) fs.writeFileSync(path.join(dir, f), stale);
    const age = (f, sec) => fs.utimesSync(path.join(dir, f), new Date(Date.now() - sec * 1000), new Date(Date.now() - sec * 1000));

    // Untouched project: equal times keep the usual file.
    const now = new Date();
    for (const f of ['draft_content.json', 'draft_info.json', path.join('Timelines', d.id, 'draft_info.json')]) fs.utimesSync(path.join(dir, f), now, now);
    assert.equal(path.basename(findDraftFile(dir)), 'draft_content.json');

    // The editor's edit landed only in the Timelines copy; the root files are older.
    const edited = structuredClone(d);
    setText(edited, textSegs(edited)[0].id.slice(0, 8), 'Editor sửa trên Mac');
    fs.writeFileSync(path.join(tl, 'draft_info.json'), JSON.stringify(edited));
    age('draft_content.json', 60);
    age('draft_info.json', 60);
    assert.equal(findDraftFile(dir), path.join(tl, 'draft_info.json'));

    const { file, data } = readDraft(dir);
    assert.equal(contentOf(data, textSegs(data)[0]).text, 'Editor sửa trên Mac');
    setText(data, textSegs(data)[1].id.slice(0, 8), 'Trợ lý sửa');
    writeDraft(dir, file, data);
    for (const f of ['draft_content.json', 'draft_info.json']) {
      const copy = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      assert.equal(contentOf(copy, textSegs(copy)[0]).text, 'Editor sửa trên Mac');
      assert.equal(contentOf(copy, textSegs(copy)[1]).text, 'Trợ lý sửa');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI refuses an edit that would break the project and leaves the file untouched', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-cli-'));
  try {
    const d = sampleDraft();
    fs.writeFileSync(path.join(dir, 'draft_content.json'), JSON.stringify(d));
    const before = fs.readFileSync(path.join(dir, 'draft_content.json'), 'utf8');
    const env = { ...process.env, CAPCUT_DRAFT_SKIP_RUNNING: '1' };
    const second = textSegs(d)[1].id.slice(0, 8);
    const bad = spawnSync(process.execPath, [CLI, 'time', dir, second, '--start', '0'], { env, encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /Không lưu/);
    assert.equal(fs.readFileSync(path.join(dir, 'draft_content.json'), 'utf8'), before);

    const ok = spawnSync(process.execPath, [CLI, 'text', dir, second, 'Chữ mới'], { env, encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(spawnSync(process.execPath, [CLI, 'timeline', dir], { encoding: 'utf8' }).stdout, /chữ "Chữ mới"/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Two sibling projects: B carries the editor's transition and text animation, A borrows them.
function siblingProjects() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-assets-'));
  const b = buildDraft({
    canvas: [1080, 1920],
    font: FONT,
    tracks: [
      { type: 'video', items: [{ file: 'C:/media/a.mp4', at: 0, dur: 3 }, { file: 'C:/media/b.mp4', at: 3, dur: 3 }] },
      { type: 'text', items: [{ text: 'Tiêu đề', at: 0, dur: 2, x: 540, y: 300, in: 'Trượt lên', loop: 'Bật lên' }] },
      { type: 'audio', items: [{ file: 'C:/media/ting.mp3', at: 1, dur: 1 }] },
    ],
  }, probe);
  const tr = { id: 'TR-1', type: 'transition', name: 'Glare II', duration: 500000, is_overlap: true, path: '' };
  b.materials.transitions = [tr];
  b.tracks[0].segments[0].extra_material_refs.push(tr.id);
  b.materials.material_animations[0].animations[1].type = 'loop'; // the template only ships in-animations
  fs.mkdirSync(path.join(root, 'A'));
  fs.mkdirSync(path.join(root, 'B'));
  fs.writeFileSync(path.join(root, 'A', 'draft_content.json'), JSON.stringify(sampleDraft()));
  fs.writeFileSync(path.join(root, 'B', 'draft_content.json'), JSON.stringify(b));
  return { root, a: path.join(root, 'A'), b };
}

test('timeline and assets show transitions, animations and what other projects use', () => {
  const { root, a, b } = siblingProjects();
  try {
    const tl = timelineText(b);
    assert.match(tl, /chuyển cảnh "Glare II"/);
    assert.match(tl, /animation vào "Trượt lên" · animation lặp "Bật lên"/);
    const report = assetsText(a, { appRoot: path.join(root, 'no-app') });
    assert.match(report, /âm thanh: "s\.mp3" ×1/);
    assert.match(report, /thống kê 1 project/);
    assert.match(report, /"Glare II" — 1 project · mẫu: --from "B" /);
    // Projects pointing at files inside the app were built by it, so their picks are not the editor's.
    assert.match(assetsText(a, { appRoot: 'C:/media' }), /thống kê 0 project .*bỏ qua 1 project/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('clone copies a segment with its look to a new time; transition and animation attach from another project', () => {
  const d = sampleDraft();
  const { root, b } = siblingProjects();
  fs.rmSync(root, { recursive: true, force: true });
  const title = b.tracks[1].segments[0];
  const r = cloneSegment(d, b, title.id.slice(0, 8), { start: 4, dur: 1, text: 'Giảm 50%' });
  assert.deepEqual(checkDraft(d), []);
  const tl = timelineText(d);
  assert.match(tl, new RegExp(`${r.id}  4\\.00–5\\.00s  chữ "Giảm 50%".*animation vào "Trượt lên"`));
  const holder = d.materials.material_animations.find((m) => d.tracks.flatMap((t) => t.segments).find((s) => s.id.startsWith(r.id)).extra_material_refs.includes(m.id));
  assert.equal(holder.animations.find((x) => x.type === 'loop').duration, 1_000_000, 'a full-length loop follows the new length');
  assert.ok(!d.materials.material_animations.some((m, i, all) => all.indexOf(m) !== i));

  const sfx = d.tracks.find((t) => t.type === 'audio').segments[0];
  sfx.visible = false; // a hidden sample piece still clones into a visible one
  const again = cloneSegment(d, null, sfx.id.slice(0, 8), { start: 3 });
  assert.equal(d.tracks[again.track], d.tracks.find((t) => t.type === 'audio'), 'same-project SFX stays on its own track');
  assert.notEqual(d.tracks[again.track].segments.find((x) => x.id.startsWith(again.id)).visible, false);

  const clip = d.tracks[0].segments[0];
  attachFrom(d, b, clip.id.slice(0, 8), b.tracks[0].segments[0].id.slice(0, 8), 'transition');
  attachFrom(d, b, clip.id.slice(0, 8), b.tracks[0].segments[0].id.slice(0, 8), 'transition');
  assert.equal(clip.extra_material_refs.filter((id) => d.materials.transitions.some((m) => m.id === id)).length, 1, 'a second transition replaces the first');
  assert.deepEqual(checkDraft(d), []);
  assert.throws(() => attachFrom(d, b, clip.id.slice(0, 8), title.id.slice(0, 8), 'animation'), DraftError);
  attachFrom(d, b, textSegs(d)[0].id.slice(0, 8), title.id.slice(0, 8), 'animation');
  assert.match(timelineText(d), /chữ "Xin chào".*animation vào "Trượt lên"/);
});

test('text presets saved in CapCut are listed and applied: font, colour, size, stroke, shadow, position', () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-preset-'));
  try {
    const project = path.join(userData, 'Projects', 'com.lveditor.draft', 'A');
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(project, 'draft_content.json'), JSON.stringify(sampleDraft()));
    const cache = path.join(userData, 'Cache', 'onlineMaterial');
    fs.mkdirSync(cache, { recursive: true });
    const preset = {
      name: 'MÀU SHOP', content: 'REVIEW', type: 1,
      resources: [{ file_path: FONT.replaceAll('\\', '/'), panel: 'fonts', resource_id: '123' }],
      style: { font_name: 'Montserrat', color: '#ff3e00', font_size: 15, border_item_checked: true, border_color: '#ffffff', border_width: 0.06,
        shadow_checked: false, alignment: 1, letter_spacing: 0.1, position_size_checked: true, scale_x: 0.9, scale_y: 0.9, transform_x: 0, transform_y: 0.7 },
    };
    fs.writeFileSync(path.join(cache, '999MÀU SHOP.textpreset'), JSON.stringify(preset));
    fs.writeFileSync(path.join(cache, 'broken.textpreset'), '{');

    // The project's own CapCut folder comes first; this machine's real CapCut presets may follow.
    assert.equal(textPresets(project)[0].name, 'MÀU SHOP');
    assert.match(assetsText(project), /Preset chữ [\s\S]*"MÀU SHOP" · Montserrat · #ff3e00 · cỡ 15 · viền #ffffff/);

    const d = readDraft(project).data;
    const [first, second] = textSegs(d);
    const before = structuredClone(second.clip.transform);
    applyPreset(d, first.id.slice(0, 8), preset);
    applyPreset(d, second.id.slice(0, 8), preset, { keepPosition: true });
    assert.deepEqual(checkDraft(d), []);
    const st = contentOf(d, first).styles[0];
    assert.deepEqual(st.fill.content.solid.color, [1, 62 / 255, 0].map((c) => Math.round(c * 1000) / 1000));
    assert.equal(st.size, 15);
    assert.equal(st.strokes[0].width, 0.06);
    assert.equal(st.shadows, undefined);
    assert.deepEqual(first.clip.transform, { x: 0, y: 0.7 });
    assert.deepEqual(second.clip.transform, before, '--keep-position leaves the text where it was');
    assert.match(timelineText(d), /chữ "Xin chào" · Montserrat · #FF3E00 · cỡ 15/);
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('footage added from outside the project, its Media panel and the allowed dirs is reported', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-foreign-'));
  try {
    const dir = path.join(root, 'proj');
    const uploads = path.join(root, 'uploads');
    fs.mkdirSync(dir);
    const panelFile = path.join(root, 'ngay-12', 'panel.mp4');
    fs.writeFileSync(path.join(dir, 'draft_meta_info.json'), JSON.stringify({ draft_materials: [{ value: [{ file_Path: panelFile, metetype: 'video' }] }] }));
    const d = sampleDraft();
    const before = footagePaths(d);
    const outside = path.join(root, 'ngay-11', 'other.mp4');
    for (const p of [outside, panelFile, path.join(dir, 'x.png'), path.join(uploads, 'y.mp4')]) (d.materials.videos ??= []).push({ path: p });
    assert.deepEqual(foreignFootage(d, before, dir, [uploads]), [outside]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('assets reads nested Media panel folders, audio types, relative/placeholder paths and --folder filter', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-folders-'));
  try {
    const dir = path.join(root, 'proj');
    const audioDir = path.join(dir, 'materials', 'audio');
    const videoDir = path.join(dir, 'materials', 'video');
    fs.mkdirSync(audioDir, { recursive: true });
    fs.mkdirSync(videoDir, { recursive: true });
    const voiceFile = path.join(audioDir, 'giọng đọc.m4a'); // NFC on disk
    const usedVideo = path.join(videoDir, 'used.mp4');
    const unusedClip = path.join(videoDir, 'clip.mp4');
    for (const f of [voiceFile, usedVideo, unusedClip]) fs.writeFileSync(f, 'x');

    const d = sampleDraft();
    // CapCut stores project-local timeline clips with a draftpath placeholder.
    d.materials.videos.push({ id: 'V-LOCAL', path: '##_draftpath_placeholder_1234_##/materials/video/used.mp4' });
    fs.writeFileSync(path.join(dir, 'draft_content.json'), JSON.stringify(d));

    // Groups 0 and 1 repeat the same extracted audio; macOS may store NFD filenames/folder names.
    const voiceNfdRel = './materials/audio/' + 'giọng đọc.m4a'.normalize('NFD');
    fs.writeFileSync(path.join(dir, 'draft_meta_info.json'), JSON.stringify({
      draft_materials: [
        {
          type: 0,
          value: [
            { id: 'M-USED', file_Path: './materials/video/used.mp4', metetype: 'video' },
            { id: 'M-CLIP', file_Path: './materials/video/clip.mp4', metetype: 'video' },
            { id: 'M-VOICE', file_Path: voiceNfdRel, metetype: 'extract_music' },
            { id: 'M-OFFLINE', file_Path: '/Volumes/EXT/missing.mp3', metetype: 'music' },
          ],
        },
        {
          type: 1,
          value: [{ id: 'M-VOICE-DUP', file_Path: voiceNfdRel, metetype: 'extract_music' }],
        },
      ],
    }));
    fs.writeFileSync(path.join(dir, 'draft_virtual_store.json'), JSON.stringify({
      draft_virtual_store: [
        {
          type: 0,
          value: [
            { id: 'F-PARENT', display_name: 'Âm thanh'.normalize('NFD') },
            { id: 'F-CHILD', display_name: 'VOICE' },
            { id: 'F-VID', display_name: 'B-ROLL' },
            { id: 'F-CYCLE', display_name: 'Cycle' },
          ],
        },
        {
          type: 1,
          value: [
            { child_id: 'F-CHILD', parent_id: 'F-PARENT' },
            { child_id: 'm-voice', parent_id: 'f-child' }, // lowercase UUID still matches
            { child_id: 'M-CLIP', parent_id: 'F-VID' },
            { child_id: 'M-USED', parent_id: 'F-VID' },
            { child_id: 'F-CYCLE', parent_id: 'F-CYCLE' }, // cycle must not hang
          ],
        },
      ],
    }));

    const report = assetsText(dir, { appRoot: path.join(root, 'no-app') });
    assert.match(report, /Bảng Media của project: 4 file, 3 file chưa kéo vào timeline \(3 có trên máy\)/);
    assert.match(report, /- Âm thanh\/VOICE \(1 file chưa dùng\):/);
    assert.match(report, /\[extract_music\] .*giọng đọc\.m4a/);
    assert.doesNotMatch(report, /used\.mp4/, 'placeholder timeline clip counts as used');
    assert.match(report, /missing\.mp3 \(thiếu trên máy\)/);

    // Relative project path passes foreignFootage even when cwd is not projectDir.
    d.materials.videos.push({ id: 'V-NEW', path: './materials/video/clip.mp4' });
    assert.deepEqual(foreignFootage(d, [], dir), [
      'C:/media/a.mp4',
    ]);

    // CLI --folder matches Vietnamese NFC against NFD virtual folder and shows used + unused items.
    const byFolder = spawnSync(process.execPath, [CLI, 'assets', dir, '--folder', 'âm thanh'], { encoding: 'utf8' });
    assert.equal(byFolder.status, 0, byFolder.stderr);
    assert.match(byFolder.stdout, /khớp thư mục "âm thanh": 1 file \(1 có trên máy\)/);
    assert.match(byFolder.stdout, /giọng đọc\.m4a/);

    const byVid = assetsText(dir, { folder: 'B-ROLL' });
    assert.match(byVid, /used\.mp4 \(đang dùng\)/);
    assert.match(byVid, /clip\.mp4/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('large Media panels summarize by folder instead of dumping hundreds of lines', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-large-media-'));
  try {
    const dir = path.join(root, 'proj');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'draft_content.json'), JSON.stringify(sampleDraft()));
    const items = [];
    const links = [];
    for (let i = 0; i < 90; i += 1) {
      const id = `M-${i}`;
      items.push({ id, file_Path: `/Volumes/DISK/clip_${i}.mp4`, metetype: i < 10 ? 'music' : 'video' });
      links.push({ child_id: id, parent_id: i < 10 ? 'F-VOICE' : 'F-BROLL' });
    }
    fs.writeFileSync(path.join(dir, 'draft_meta_info.json'), JSON.stringify({ draft_materials: [{ type: 0, value: items }] }));
    fs.writeFileSync(path.join(dir, 'draft_virtual_store.json'), JSON.stringify({
      draft_virtual_store: [
        { type: 0, value: [{ id: 'F-VOICE', display_name: 'VOICE' }, { id: 'F-BROLL', display_name: 'B-ROLL' }] },
        { type: 1, value: links },
      ],
    }));

    const summary = assetsText(dir, { appRoot: path.join(root, 'no-app') });
    assert.match(summary, /90 file, 90 file chưa kéo vào timeline \(0 có trên máy\)/);
    assert.match(summary, /- VOICE: 10 file \(10 chưa dùng, 0 có trên máy · 10 audio\)/);
    assert.match(summary, /- B-ROLL: 80 file \(80 chưa dùng, 0 có trên máy · 80 video\)/);
    assert.match(summary, /--folder/);
    assert.doesNotMatch(summary, /clip_50\.mp4/, 'individual files stay collapsed in summary mode');

    const detail = assetsText(dir, { folder: 'VOICE' });
    assert.match(detail, /clip_0\.mp4 \(thiếu trên máy\)/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('hide, volume, transform, speed, split, shift, and canvas edit drafts cleanly and stay valid', () => {
  const d = sampleDraft();
  const video = d.tracks.find((t) => t.type === 'video').segments[0];
  const [t1, t2] = textSegs(d);
  const audio = d.tracks.find((t) => t.type === 'audio').segments[0];

  // hide / show
  assert.equal(setVisible(d, `${t1.id.slice(0, 8)},${t2.id.slice(0, 8)}`, false), 2);
  assert.equal(t1.visible, false);
  assert.equal(t2.visible, false);
  assert.match(timelineText(d), /\(đang ẩn\)/);
  assert.equal(setVisible(d, t1.id.slice(0, 8), true), 1);
  assert.equal(t1.visible, true);

  // volume (linear and dB)
  assert.deepEqual(setVolume(d, audio.id.slice(0, 8), { db: -6 }), { count: 1, gain: 0.501 });
  assert.equal(audio.volume, 0.501);
  assert.equal(audio.last_nonzero_volume, 0.501);
  assert.deepEqual(setVolume(d, video.id.slice(0, 8), { level: 0 }), { count: 1, gain: 0 });
  assert.equal(video.volume, 0);
  assert.throws(() => setVolume(d, t1.id.slice(0, 8), { level: 0.5 }), DraftError, 'text segments have no audio');

  // transform (normalized & pixel coordinates + scale + rotation)
  assert.equal(setTransform(d, t1.id.slice(0, 8), { x: 0.25, y: -0.5, scale: 1.2, rotation: -10 }), 1);
  assert.deepEqual(t1.clip.transform, { x: 0.25, y: -0.5 });
  assert.deepEqual(t1.clip.scale, { x: 1.2, y: 1.2 });
  assert.equal(t1.clip.rotation, -10);
  assert.match(timelineText(d), /xoay -10°/);
  assert.equal(setTransform(d, video.id.slice(0, 8), { pxX: 540, pxY: 480 }), 1);
  assert.deepEqual(video.clip.transform, { x: 0, y: 0.5 });
  assert.throws(() => setTransform(d, audio.id.slice(0, 8), { scale: 1.2 }), DraftError);

  // speed (default adjusts target_timerange; keepDuration adjusts source_timerange)
  const sp1 = setSpeed(d, video.id.slice(0, 8), 2);
  assert.equal(sp1.speed, 2);
  assert.equal(video.target_timerange.duration, 3_000_000);
  assert.equal(video.speed, 2);
  const speedMat = d.materials.speeds.find((m) => video.extra_material_refs.includes(m.id));
  assert.equal(speedMat.speed, 2);
  setSpeed(d, video.id.slice(0, 8), 1.5, { keepDuration: true });
  assert.equal(video.target_timerange.duration, 3_000_000);
  assert.equal(video.source_timerange.duration, 4_500_000);
  assert.throws(() => setSpeed(d, t1.id.slice(0, 8), 2), DraftError);

  // split
  const { leftId, rightId } = splitSegment(d, video.id.slice(0, 8), 1.5);
  assert.equal(leftId, video.id.slice(0, 8));
  const vidTrack = d.tracks.find((t) => t.type === 'video');
  assert.equal(vidTrack.segments.length, 2);
  assert.equal(vidTrack.segments[0].target_timerange.duration, 1_500_000);
  assert.equal(vidTrack.segments[1].target_timerange.start, 1_500_000);
  assert.equal(vidTrack.segments[1].target_timerange.duration, 1_500_000);
  assert.equal(vidTrack.segments[1].id.slice(0, 8), rightId);
  assert.notEqual(vidTrack.segments[0].material_id, vidTrack.segments[1].material_id);
  assert.throws(() => splitSegment(d, leftId, 99), DraftError);

  // shift (ripple edit, with type filter & negative guard)
  assert.equal(shiftSegments(d, { after: 1.5, by: 2, type: 'text' }), 1);
  assert.equal(t2.target_timerange.start, 4_000_000);
  assert.equal(t1.target_timerange.start, 0);
  assert.equal(shiftSegments(d, { after: 3, by: -1, type: 'text' }), 1);
  assert.equal(t2.target_timerange.start, 3_000_000);
  assert.throws(() => shiftSegments(d, { after: 0, by: -5 }), DraftError);

  // canvas
  assert.deepEqual(setCanvas(d, '16:9'), { width: 1920, height: 1080, ratio: '16:9' });
  assert.equal(d.canvas_config.width, 1920);
  assert.equal(d.canvas_config.height, 1080);
  assert.deepEqual(setCanvas(d, '1080x1350'), { width: 1080, height: 1350, ratio: '4:5' });
  assert.throws(() => setCanvas(d, 'bad'), DraftError);

  assert.deepEqual(checkDraft(d), []);
});

test('batch executes multi-step edits with $var references atomically and rolls back on error via CLI', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-batch-'));
  try {
    const dir = path.join(root, 'proj');
    fs.mkdirSync(dir);
    const initial = sampleDraft();
    fs.writeFileSync(path.join(dir, 'draft_content.json'), JSON.stringify(initial));
    const vidId = initial.tracks.find((t) => t.type === 'video').segments[0].id.slice(0, 8);
    const txtId = textSegs(initial)[0].id.slice(0, 8);

    const opsFile = path.join(root, 'ops.json');
    fs.writeFileSync(opsFile, JSON.stringify({
      ops: [
        { op: 'canvas', size: '9:16' },
        { op: 'clone', id: txtId, start: 4.5, dur: 1.5, text: 'Dòng mới', as: 'newTxt' },
        { op: 'transform', id: '$newTxt', y: -0.35, scale: 1.15 },
        { op: 'split', id: vidId, at: 3, as: 'vidRight' },
        { op: 'hide', id: '$vidRight' },
        { op: 'volume', id: vidId, db: -3 },
      ],
    }));

    const env = { ...process.env, CAPCUT_DRAFT_SKIP_RUNNING: '1' };
    const ok = spawnSync(process.execPath, [CLI, 'batch', dir, opsFile], { encoding: 'utf8', env });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /Đã chạy 6 thao tác/);

    const after = readDraft(dir).data;
    assert.deepEqual(checkDraft(after), []);
    const vidSegs = after.tracks.find((t) => t.type === 'video').segments;
    assert.equal(vidSegs.length, 2);
    assert.equal(vidSegs[1].visible, false);
    assert.equal(vidSegs[0].volume, 0.708);
    const allTexts = after.tracks.filter((t) => t.type === 'text').flatMap((t) => t.segments);
    assert.equal(allTexts.length, 3);
    assert.deepEqual(allTexts[2].clip.transform, { x: 0, y: -0.35 });

    // Failing step in batch must leave the file on disk untouched.
    const beforeFail = fs.readFileSync(path.join(dir, 'draft_content.json'), 'utf8');
    const badOps = path.join(root, 'bad.json');
    fs.writeFileSync(badOps, JSON.stringify([
      { op: 'canvas', size: '16:9' },
      { op: 'hide', id: 'deadbeef' },
    ]));
    const bad = spawnSync(process.execPath, [CLI, 'batch', dir, badOps], { encoding: 'utf8', env });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /Bước 2 \(hide\)/);
    assert.equal(fs.readFileSync(path.join(dir, 'draft_content.json'), 'utf8'), beforeFail);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('preview CLI renders visual frames and contact sheets from a CapCut draft', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-preview-'));
  try {
    const dir = path.join(root, 'proj');
    const outDir = path.join(root, 'out');
    fs.mkdirSync(dir);
    const photo = path.join(APP, 'assets', 'shared', 'black.png');
    const d = buildDraft({
      canvas: [1080, 1920],
      font: FONT,
      tracks: [
        { type: 'image', items: [{ file: photo, at: 0, dur: 4 }] },
        { type: 'text', items: [{ text: 'TIÊU ĐỀ TEST', at: 0, dur: 2, x: 540, y: 400 }, { text: 'PHỤ ĐỀ 2', at: 2, dur: 2, x: 540, y: 1400 }] },
      ],
    }, probe);
    fs.writeFileSync(path.join(dir, 'draft_content.json'), JSON.stringify(d));

    const sheetRun = spawnSync(process.execPath, [CLI, 'preview', dir, '--out', outDir, '--sheet'], { encoding: 'utf8' });
    assert.equal(sheetRun.status, 0, sheetRun.stderr);
    const sheetPath = path.join(outDir, 'preview_sheet.jpg');
    assert.ok(fs.existsSync(sheetPath), 'preview_sheet.jpg must exist');
    const jpgBuf = fs.readFileSync(sheetPath);
    assert.equal(jpgBuf[0], 0xff);
    assert.equal(jpgBuf[1], 0xd8, 'output must be a valid JPEG');

    // --qa looks at every cut and text entry, not the 16 picked for a quick look.
    const many = buildDraft({
      canvas: [1080, 1920], font: FONT,
      tracks: [
        { type: 'image', items: [{ file: photo, at: 0, dur: 20 }] },
        { type: 'text', items: Array.from({ length: 20 }, (_, i) => ({ text: `CHỮ ${i}`, at: i, dur: 1, x: 540, y: 800 })) },
      ],
    }, probe);
    const qaDir = path.join(root, 'qa-proj');
    fs.mkdirSync(qaDir);
    fs.writeFileSync(path.join(qaDir, 'draft_content.json'), JSON.stringify(many));
    const qaRun = spawnSync(process.execPath, [CLI, 'preview', qaDir, '--out', path.join(root, 'qa-out'), '--qa'], { encoding: 'utf8' });
    assert.equal(qaRun.status, 0, qaRun.stderr);
    const sheets = qaRun.stdout.trim().split(/\r?\n/).filter((l) => /qa_sheet_\d+\.jpg$/.test(l));
    assert.equal(sheets.length, 3, `20 entries make 3 sheets of 8, got ${qaRun.stdout}`);

    const singleRun = spawnSync(process.execPath, [CLI, 'preview', dir, '--out', outDir, '--at', '0.5,2.5'], { encoding: 'utf8' });
    assert.equal(singleRun.status, 0, singleRun.stderr);
    assert.ok(fs.existsSync(path.join(outDir, 'preview_01_0.50s.jpg')));
    assert.ok(fs.existsSync(path.join(outDir, 'preview_02_2.50s.jpg')));

    // Also test real video decoding (ffmpeg pipe) + CapCut placeholder path + macOS draft_info.json
    const mediaSub = path.join(dir, 'materials');
    fs.mkdirSync(mediaSub, { recursive: true });
    const mp4 = path.join(mediaSub, 'clip_mẫu.mp4');
    const mk = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=360x640:d=2', '-pix_fmt', 'yuv420p', mp4], { encoding: 'utf8' });
    if (mk.status === 0) {
      const vd = buildDraft({
        canvas: [1080, 1920],
        font: FONT,
        tracks: [
          { type: 'video', items: [{ file: mp4, at: 0, dur: 2 }] },
          { type: 'text', items: [{ text: 'VIDEO TEST', at: 0.2, dur: 1.5, x: 540, y: 960 }] },
        ],
      }, () => ({ duration: 2, width: 360, height: 640, hasAudio: false, fps: 30 }));
      // Store as CapCut placeholder path (with NFD form) to exercise cross-platform resolution.
      vd.materials.videos[0].path = `##_draftpath_placeholder_1234_##/materials/${'clip_mẫu.mp4'.normalize('NFD')}`;
      const macDir = path.join(root, 'macproj');
      fs.mkdirSync(path.join(macDir, 'materials'), { recursive: true });
      fs.copyFileSync(mp4, path.join(macDir, 'materials', 'clip_mẫu.mp4'));
      fs.writeFileSync(path.join(macDir, 'draft_info.json'), JSON.stringify(vd));
      const vidOut = path.join(root, 'vid-out');
      const vidRun = spawnSync(process.execPath, [CLI, 'preview', macDir, '--out', vidOut, '--at', '0.8', '--sheet'], { encoding: 'utf8' });
      assert.equal(vidRun.status, 0, vidRun.stderr);
      const vidSheet = path.join(vidOut, 'preview_sheet.jpg');
      assert.ok(fs.existsSync(vidSheet));
      assert.ok(fs.statSync(vidSheet).size > 2000);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('add CLI accepts images from app/assets/shared by default but still refuses app/skills/*/assets/el', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-shared-'));
  try {
    const dir = path.join(root, 'proj');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'draft_content.json'), JSON.stringify(sampleDraft()));
    const env = { ...process.env, CAPCUT_DRAFT_SKIP_RUNNING: '1' };
    delete env.CAPCUT_DRAFT_MEDIA_DIRS;

    const sharedLogo = path.join(APP, 'assets', 'shared', 'logos', 'bltk_cover.png');
    const sharedPlan = path.join(root, 'shared-plan.json');
    fs.writeFileSync(sharedPlan, JSON.stringify({
      tracks: [{ type: 'image', name: 'Logo', items: [{ file: sharedLogo, at: 0, dur: 0.1, x: 540, y: 130, width: 320 }] }],
    }));
    const ok = spawnSync(process.execPath, [CLI, 'add', dir, sharedPlan], { env, encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(spawnSync(process.execPath, [CLI, 'timeline', dir], { encoding: 'utf8' }).stdout, /bltk_cover\.png/);

    // Any file outside the project and the shared assets; it only has to exist.
    const skillLogo = path.join(root, 'skills', 'x', 'assets', 'el', 'logo.png');
    fs.mkdirSync(path.dirname(skillLogo), { recursive: true });
    fs.copyFileSync(sharedLogo, skillLogo);
    const skillPlan = path.join(root, 'skill-plan.json');
    fs.writeFileSync(skillPlan, JSON.stringify({
      tracks: [{ type: 'image', name: 'Logo', items: [{ file: skillLogo, at: 0, dur: 0.1, x: 540, y: 130, width: 320 }] }],
    }));
    const bad = spawnSync(process.execPath, [CLI, 'add', dir, skillPlan], { env, encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /nằm ngoài project/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('add maps registry and project transitions/animations directly without needing separate CLI calls', () => {
  const d = sampleDraft();
  // Seed one project-native transition & text animation so addTracks prefers them when matched by name.
  const customTrans = { id: 'TR-CUSTOM', type: 'transition', name: 'Chói lòa 2', duration: 466666, is_overlap: false, path: '' };
  d.materials.transitions = [customTrans];
  const customAnim = {
    id: 'AN-CUSTOM',
    multi_language_current: 'none',
    type: 'sticker_animation',
    animations: [{ id: 'A1', name: 'Fade Mẫu', type: 'in', start: 0, duration: 500000, path: '' }],
  };
  d.materials.material_animations = [customAnim];
  textSegs(d)[0].extra_material_refs.push(customAnim.id);

  const clipFile = path.join(APP, 'assets', 'shared', 'black.png'); // probed via mock below
  addTracks(d, {
    font: FONT,
    tracks: [
      {
        type: 'video',
        name: 'B-roll',
        items: [
          { file: clipFile, at: 0, dur: 2, transition: { name: 'light-leak', dur: 0.45 } },
          { file: clipFile, at: 2, dur: 2, transition: 'Chói lòa 2' },
          { file: clipFile, at: 4, dur: 2 },
        ],
      },
      {
        type: 'text',
        name: 'Tiêu đề',
        items: [
          { text: 'MỘT', at: 0, dur: 2, x: 540, y: 370, in: 'fade' },
          { text: 'HAI', at: 2, dur: 2, x: 540, y: 370, in: 'Fade Mẫu' },
        ],
      },
    ],
  }, probe);

  assert.deepEqual(checkDraft(d), []);
  const tl = timelineText(d);
  assert.match(tl, /chuyển cảnh "Blissful Flare"/, 'light-leak maps via registry + fallback template');
  assert.match(tl, /chuyển cảnh "Chói lòa 2"/, 'project-native transition is reused directly');
  assert.match(tl, /chữ "MỘT".*animation vào "(?:Fade In|Mờ dần)"/);
  assert.match(tl, /chữ "HAI".*animation vào "Fade Mẫu"/);

  assert.throws(() => addTracks(d, {
    font: FONT,
    tracks: [{ type: 'text', items: [{ text: 'LỖI', at: 0, dur: 1, in: 'không tồn tại' }] }],
  }, probe), /không có animation/);
});

test('layouts/editorial resolves shared cover logo, bans BOXING_BELL, and keeps white text on dark/busy backgrounds', () => {
  const py = fs.existsSync(path.join(APP, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python'))
    ? path.join(APP, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python')
    : (process.platform === 'win32' ? 'python' : 'python3');

  const checkCode = `
import os, sys
sys.path.insert(0, sys.argv[1])
import layouts.editorial as b

assert b.LOGO_COVER.replace('\\\\', '/').endswith('assets/shared/logos/bltk_cover.png'), b.LOGO_COVER
assert 'BOXING_BELL' not in b.S

# Verify BOXING_BELL and boxing_bell.mp3 are rejected
for bad in ('BOXING_BELL', 'boxing_bell.mp3'):
    blocked = False
    try:
        b.add_sfx(1.0, bad)
    except SystemExit:
        blocked = True
    assert blocked, f'{bad} must be blocked'

# Verify _resolve_auto_tone rejects busy mosaic & dark bars, accepts clean uniform bright tile across all shots
b.SHOTS[:] = [
    {'file': 'mosaic.mp4', 'at': 0.0, 'dur': 2.0, 'from': 0.0, 'speed': 1.0},
    {'file': 'striped.mp4', 'at': 2.0, 'dur': 2.0, 'from': 0.0, 'speed': 1.0},
    {'file': 'clean1.mp4', 'at': 4.0, 'dur': 1.5, 'from': 0.0, 'speed': 1.0},
    {'file': 'clean2.mp4', 'at': 5.5, 'dur': 1.5, 'from': 0.0, 'speed': 1.0},
    {'file': 'dark.mp4', 'at': 7.0, 'dur': 1.5, 'from': 0.0, 'speed': 1.0},
]
fake_stats = {
    'mosaic.mp4':  {'luma': 170.0, 'bright_pct': 0.38, 'dark_pct': 0.09, 'busy': 40.3},
    'striped.mp4': {'luma': 218.0, 'bright_pct': 0.81, 'dark_pct': 0.08, 'busy': 16.3},
    'clean1.mp4':  {'luma': 212.0, 'bright_pct': 0.86, 'dark_pct': 0.00, 'busy': 6.2},
    'clean2.mp4':  {'luma': 205.0, 'bright_pct': 0.78, 'dark_pct': 0.01, 'busy': 8.5},
    'dark.mp4':    {'luma': 72.0,  'bright_pct': 0.02, 'dark_pct': 0.71, 'busy': 30.0},
}
orig_exists = os.path.exists
os.path.exists = lambda p: p in fake_stats or orig_exists(p)
b.analyze_crop = lambda vp, vs, *box: fake_stats[vp]

t_mosaic  = b.clean('MOSAIC',  0.0, 2.0, y=370, tone='auto')
t_striped = b.clean('STRIPED', 2.0, 4.0, y=370, tone='auto')
t_clean   = b.clean('CLEAN',   4.0, 7.0, y=370, tone='auto')
t_mixed   = b.clean('MIXED',   5.5, 8.5, y=370, tone='auto')  # spans clean2 + dark
b._resolve_auto_tone()

assert t_mosaic['color']  == b.WHITE and t_mosaic.get('stroke'),  t_mosaic
assert t_striped['color'] == b.WHITE and t_striped.get('stroke'), t_striped
assert t_clean['color']   == b.BLACK and not t_clean.get('stroke') and not t_clean['shadow'], t_clean
assert t_mixed['color']   == b.WHITE and t_mixed.get('stroke'),   t_mixed
print('OK')
`;
  const res = spawnSync(py, ['-c', checkCode, path.join(APP, 'scripts', 'skillkit')], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', SHARED_ASSETS_DIR: path.join(APP, 'assets', 'shared') },
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.match(res.stdout, /OK/);
});

test('addTracks promotes first video track to main track (flag 0) on an empty draft, keeps second as overlay (flag 2)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-main-'));
  try {
    const a = path.join(dir, 'a.mp4');
    const b = path.join(dir, 'b.mp4');
    fs.writeFileSync(a, '');
    fs.writeFileSync(b, '');
    const empty = sampleDraft();
    empty.tracks = [];
    empty.materials.videos = [];
    empty.materials.texts = [];
    empty.materials.audios = [];
    empty.duration = 0;

    const probe = () => ({ duration: 10, width: 1080, height: 1920, audio: true });
    addTracks(empty, {
      tracks: [
        { type: 'video', name: 'A-roll', items: [{ file: a, at: 0, dur: 4 }] },
        { type: 'video', name: 'B-roll', items: [{ file: b, at: 1, dur: 2, volume: 0 }] },
      ],
    }, probe);

    assert.equal(empty.tracks.length, 2);
    assert.equal(empty.tracks[0].name, 'A-roll');
    assert.equal(empty.tracks[0].flag, 0);
    assert.equal(empty.tracks[1].name, 'B-roll');
    assert.equal(empty.tracks[1].flag, 2);
    assert.equal(empty.tracks[0].segments[0].track_render_index, 0);
    assert.equal(empty.tracks[1].segments[0].track_render_index, 1);
    assert.deepEqual(checkDraft(empty), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('styleText supports bgColor/bgAlpha, moveTrack reorders tracks safely, and checkMissingMedia + batch surface missing files', () => {
  const d = sampleDraft();
  const txtId = d.tracks.find((t) => t.type === 'text').segments[0].id.slice(0, 8);
  styleText(d, txtId, { bgColor: '#004599', bgAlpha: 1 });
  const txtMat = d.materials.texts.find((m) => m.id === d.tracks.find((t) => t.type === 'text').segments[0].material_id);
  assert.equal(txtMat.background_color, '#004599');
  assert.equal(txtMat.background_alpha, 1);
  assert.equal((txtMat.check_flag & 16), 16);

  // Add an adjust track at the end and move it below text via batch
  d.tracks.push({ id: 'ADJ-TRACK', type: 'adjust', name: 'Adjust4', flag: 0, attribute: 0, segments: [] });
  const textIdx = d.tracks.findIndex((t) => t.type === 'text');
  const adjIdx = d.tracks.length - 1;
  runBatch(d, [{ op: 'move-track', from: adjIdx, to: textIdx }]);
  assert.equal(d.tracks[textIdx].type, 'adjust');
  assert.throws(() => moveTrack(d, textIdx, 0), /track video chính/);

  // Missing media separates local dead paths from CapCut Cache paths
  const dMissing = sampleDraft();
  const mAudio = dMissing.materials.audios[0];
  mAudio.path = '/Volumes/KINGSTON/missing_sfx.mp3';
  const mCache = structuredClone(mAudio);
  mCache.id = 'CACHE-AUD-1';
  mCache.path = 'C:/Users/Admin/AppData/Local/CapCut/User Data/Cache/music/test_cache.mp3';
  dMissing.materials.audios.push(mCache);
  const aTrack = dMissing.tracks.find((t) => t.type === 'audio');
  aTrack.segments.push({ ...structuredClone(aTrack.segments[0]), id: 'SEG-CACHE-1', material_id: 'CACHE-AUD-1', target_timerange: { start: 5_000_000, duration: 1_000_000 } });
  const missing = checkMissingMedia(dMissing);
  assert.equal(missing.local.some((x) => x.path.includes('missing_sfx.mp3')), true);
  assert.equal(missing.cache.some((x) => x.path.includes('test_cache.mp3')), true);

  // Also verify runBatch surfaces clone missing-file notes in its log
  const r2 = runBatch(dMissing, [{ op: 'clone', id: aTrack.segments[0].id.slice(0, 8), start: 2 }]);
  assert.match(r2.log[0], /chưa có file/);
});

test('apply builds a whole plan into an empty project like an order, keeps made media, and guards a used timeline', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-apply-'));
  try {
    const dir = path.join(root, 'proj');
    fs.mkdirSync(dir);
    const empty = sampleDraft();
    empty.tracks = [];
    empty.canvas_config = { ...empty.canvas_config, width: 1920, height: 1080 };
    fs.writeFileSync(path.join(dir, 'draft_content.json'), JSON.stringify(empty));
    // Laid out like prep leaves it: <build>/work holds what the pipeline made, <build>/capcut/plan.json the edit.
    const build = path.join(root, 'build');
    fs.mkdirSync(path.join(build, 'work', 'cover'), { recursive: true });
    fs.mkdirSync(path.join(build, 'capcut'), { recursive: true });
    const made = path.join(build, 'work', 'cover', 'bia.png');
    fs.copyFileSync(path.join(APP, 'assets', 'shared', 'black.png'), made);
    // The grade goes on footage, so the plan needs a real clip (the CLI probes media with ffprobe).
    const clip = path.join(dir, 'aroll.mp4');
    const mk = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=360x640:d=2', '-pix_fmt', 'yuv420p', clip]);
    assert.equal(mk.status, 0, 'ffmpeg makes the sample clip');
    const planFile = path.join(build, 'capcut', 'plan.json');
    fs.writeFileSync(planFile, JSON.stringify({
      canvas: [1080, 1920],
      font: FONT,
      template: path.join(APP, 'assets', 'shared', 'capcut', 'tpl.json'),
      grade: true,
      tracks: [
        { type: 'video', name: 'A-roll', items: [{ file: clip, at: 0, dur: 2 }] },
        { type: 'image', name: 'Bìa', items: [{ file: made, at: 0, dur: 2, x: 540, y: 960, width: 1080 }] },
        { type: 'image', name: 'Logo', items: [{ file: path.join(APP, 'assets', 'shared', 'logos', 'bltk_cover.png'), at: 0, dur: 2, x: 540, y: 400, width: 320 }] },
        { type: 'text', name: 'Chữ', items: [{ text: 'TIÊU ĐỀ', at: 0, dur: 2, x: 540, y: 700 }] },
      ],
    }));
    const env = { ...process.env, CAPCUT_DRAFT_SKIP_RUNNING: '1' };
    delete env.CAPCUT_DRAFT_MEDIA_DIRS;

    const ok = spawnSync(process.execPath, [CLI, 'apply', dir, planFile], { env, encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    const { data } = readDraft(dir);
    assert.deepEqual([data.canvas_config.width, data.canvas_config.height], [1080, 1920], 'the canvas follows the plan');
    assert.ok(data.tracks.some((t) => t.type === 'adjust'), 'the skill grade is kept as an adjust track');
    const kept = path.join(dir, 'ai_media', 'work', 'cover', 'bia.png');
    assert.ok(fs.existsSync(kept), 'media the pipeline made is copied into the project');
    assert.ok(data.materials.videos.some((m) => path.resolve(m.path) === kept), 'and the project points at the copy');
    assert.deepEqual(checkDraft(data), []);

    const again = spawnSync(process.execPath, [CLI, 'apply', dir, planFile], { env, encoding: 'utf8' });
    assert.equal(again.status, 1, 'a used timeline is not built over');
    const redo = spawnSync(process.execPath, [CLI, 'apply', dir, planFile, '--replace'], { env, encoding: 'utf8' });
    assert.equal(redo.status, 0, redo.stderr);
    assert.equal(readDraft(dir).data.tracks.filter((t) => t.type === 'text').length, 1, 'replace rebuilds instead of stacking');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('audit runs the order checks on a draft, and --since keeps only what is new', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-audit-'));
  try {
    const dir = path.join(root, 'proj');
    fs.mkdirSync(dir);
    const d = buildDraft({
      canvas: [1080, 1920],
      font: FONT,
      tracks: [
        { type: 'image', items: [{ file: path.join(APP, 'assets', 'shared', 'black.png'), at: 0, dur: 4 }] },
        { type: 'text', items: [{ text: 'NGOÀI VÙNG AN TOÀN', at: 1, dur: 2, x: 540, y: 120 }] },
      ],
    }, probe);
    fs.writeFileSync(path.join(dir, 'draft_content.json'), JSON.stringify(d));
    const before = path.join(root, 'before.json');
    fs.copyFileSync(path.join(dir, 'draft_content.json'), before);

    const run = (...extra) => spawnSync(process.execPath, [CLI, 'audit', dir, '--no-frames', ...extra], { encoding: 'utf8' });
    const all = run();
    assert.equal(all.status, 0, all.stderr);
    assert.match(all.stdout, /Safe-Zone/, all.stdout);
    assert.match(run('--since', before).stdout, /AUDIT OK/, 'nothing new since the same draft');
    assert.match(run('--to', '0.5').stdout, /AUDIT OK/, 'outside --from/--to is not reported');
    const inTurn = (...extra) => spawnSync(process.execPath, [CLI, 'audit', dir, '--no-frames', ...extra], { encoding: 'utf8', env: { ...process.env, CAPCUT_DRAFT_BEFORE: before } });
    assert.match(inTurn().stdout, /AUDIT OK/, 'inside a chat turn the editor\'s own warnings are left out');
    assert.match(inTurn('--all').stdout, /Safe-Zone/, '--all brings them back');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('style_profile learns a sample project (or a part of it) and scores a draft against it', () => {
  const PY = [path.join(APP, '.venv', 'Scripts', 'python.exe'), path.join(APP, '.venv', 'bin', 'python')].find((p) => fs.existsSync(p))
    ?? (process.platform === 'win32' ? 'python' : 'python3');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-learn-'));
  try {
    const dir = path.join(root, 'mau');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'draft_content.json'), JSON.stringify(sampleDraft()));
    const profile = path.join(root, 'mau.json');
    const env = { ...process.env, PYTHONUTF8: '1' };
    const tool = path.join(APP, 'scripts', 'style_profile.py');
    const learn = spawnSync(PY, [tool, 'learn', '--project', `${dir}@0-4`, '--out', profile], { encoding: 'utf8', env });
    assert.equal(learn.status, 0, learn.stderr);
    assert.ok(JSON.parse(fs.readFileSync(profile, 'utf8')).samples[0].name.endsWith('@0-4'));
    const check = spawnSync(PY, [tool, 'check', '--profile', profile, '--draft', `${dir}@0-4`], { encoding: 'utf8', env });
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /ĐỐI CHỨNG STYLE: 100\/100/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('apply hides the editor set pieces above the new edit, replaces only its own tracks, and stops at footage', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-apply-keep-'));
  try {
    const dir = path.join(root, 'proj');
    fs.mkdirSync(dir);
    // The editor laid out only a logo: no footage or sound yet, so the project is still a new edit.
    const logo = path.join(APP, 'assets', 'shared', 'logos', 'bltk_cover.png');
    fs.writeFileSync(path.join(dir, 'draft_content.json'), JSON.stringify(buildDraft({
      canvas: [1080, 1920],
      font: FONT,
      tracks: [{ type: 'image', name: 'Logo editor', items: [{ file: logo, at: 0, dur: 4, x: 540, y: 200, width: 300 }] }],
    }, probe)));
    const logoTrack = readDraft(dir).data.tracks[0].id;
    const build = path.join(root, 'build');
    fs.mkdirSync(path.join(build, 'capcut'), { recursive: true });
    const clip = path.join(dir, 'aroll.mp4');
    assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=360x640:d=2', '-pix_fmt', 'yuv420p', clip]).status, 0);
    const planFile = path.join(build, 'capcut', 'plan.json');
    fs.writeFileSync(planFile, JSON.stringify({
      canvas: [1080, 1920],
      font: FONT,
      tracks: [
        { type: 'video', name: 'A-roll', items: [{ file: clip, at: 0, dur: 2 }] },
        { type: 'text', name: 'Chữ', items: [{ text: 'MỚI', at: 0, dur: 2, x: 540, y: 900 }] },
      ],
    }));
    const env = { ...process.env, CAPCUT_DRAFT_SKIP_RUNNING: '1' };
    const run = (...extra) => spawnSync(process.execPath, [CLI, 'apply', dir, planFile, ...extra], { env, encoding: 'utf8' });

    const ok = run();
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /ẩn 1 đoạn editor/);
    let tracks = readDraft(dir).data.tracks;
    assert.equal(tracks[0].name, 'A-roll', 'the new footage is the main track, at the bottom');
    assert.equal(tracks[0].flag, 0);
    const at = (id) => tracks.findIndex((t) => t.id === id);
    assert.ok(at(logoTrack) > 0, 'the editor logo stays above the new footage');
    assert.equal(tracks[at(logoTrack)].flag, 2);
    assert.equal(tracks[at(logoTrack)].segments[0].visible, false, 'the editor logo is hidden, not deleted');
    assert.ok(tracks.filter((t) => t.id !== logoTrack).every((t) => t.segments.every((s) => s.visible !== false)), 'the new edit shows');

    assert.equal(run().status, 1, 'once footage is on the timeline, apply does not build over it');
    const redo = run('--replace');
    assert.equal(redo.status, 0, redo.stderr);
    tracks = readDraft(dir).data.tracks;
    assert.ok(tracks.some((t) => t.id === logoTrack), 'replace never removes the editor layer');
    assert.equal(tracks.filter((t) => t.name === 'A-roll').length, 1, 'replace takes back only what apply built');
    assert.deepEqual(checkDraft(readDraft(dir).data), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an edit that takes media from the chat folders keeps a copy inside the project', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-keep-'));
  try {
    const dir = path.join(root, 'proj');
    const work = path.join(root, 'thread-9');
    fs.mkdirSync(dir);
    fs.mkdirSync(path.join(work, 'broll'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'draft_content.json'), JSON.stringify(sampleDraft()));
    const still = path.join(work, 'broll', 'canh.png');
    fs.copyFileSync(path.join(APP, 'assets', 'shared', 'black.png'), still);
    const planFile = path.join(root, 'add.json');
    fs.writeFileSync(planFile, JSON.stringify({ tracks: [{ type: 'image', items: [{ file: still, at: 1, dur: 1, x: 540, y: 960, width: 1080 }] }] }));
    const env = { ...process.env, CAPCUT_DRAFT_SKIP_RUNNING: '1', CAPCUT_DRAFT_MEDIA_DIRS: work, CAPCUT_DRAFT_KEEP_DIRS: work };
    const res = spawnSync(process.execPath, [CLI, 'add', dir, planFile], { env, encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    const kept = path.join(dir, 'ai_media', 'thread-9', 'broll', 'canh.png');
    assert.ok(fs.existsSync(kept));
    assert.ok(readDraft(dir).data.materials.videos.some((m) => path.resolve(m.path) === kept), 'the project points at its own copy');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
