import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildDraft } from '../src/capcut.js';
import { addTracks, checkDraft, DraftError, isEncryptedDraft, readDraft, removeSegment, setText, setTime, styleText, syncCopies, timelineText, writeDraft } from '../src/capcut-draft.js';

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
  assert.throws(() => addTracks(d, { tracks: [{ type: 'video', items: [] }] }, probe), /chỉ thêm track text, audio, image/);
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
