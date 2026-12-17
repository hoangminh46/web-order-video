import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildDraft } from '../src/capcut.js';
import { addTracks, applyPreset, assetsText, attachFrom, checkDraft, cloneSegment, DraftError, findDraftFile, footagePaths, foreignFootage, isEncryptedDraft, readDraft, removeSegment, setText, setTime, styleText, syncCopies, textPresets, timelineDiff, timelineText, writeDraft } from '../src/capcut-draft.js';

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
    { type: 'audio', items: [{ file: path.join(APP, 'assets', 'shared', 'sfx', 'bltk', 'bonk.mp3'), at: 5, dur: 0.5 }] },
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
  const again = cloneSegment(d, null, sfx.id.slice(0, 8), { start: 3 });
  assert.equal(d.tracks[again.track], d.tracks.find((t) => t.type === 'audio'), 'same-project SFX stays on its own track');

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
