// Reads, checks and edits a CapCut project that already exists (one the editor made, or an order's installed project).
// capcut.js builds projects from plan.json; this file changes existing ones in place without rebuilding them.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDraft, forCapcut, probeMedia, validatePlan } from './capcut.js';

const DRAFT_FILES = ['draft_content.json', 'draft_info.json'];
const US = 1_000_000;
const TOLERANCE = 1000; // 1 ms: CapCut itself leaves sub-frame rounding between clips.
const ADDABLE = new Set(['text', 'audio', 'image', 'video']);

export class DraftError extends Error {}

// CapCut on macOS saves into draft_info.json (root, or Timelines/<id>/) and can leave draft_content.json stale.
// Reading the stale copy and syncing it back would wipe the editor's latest edits, so take the newest copy.
export function findDraftFile(projectDir) {
  if (!projectDir || !fs.existsSync(projectDir)) return null;
  const isFile = (f) => fs.existsSync(f) && fs.statSync(f).isFile();
  const files = DRAFT_FILES.map((n) => path.join(projectDir, n)).filter(isFile);
  if (!files.length) return null;
  const timelines = path.join(projectDir, 'Timelines');
  if (fs.existsSync(timelines)) {
    let id = null;
    try { id = JSON.parse(fs.readFileSync(files[0], 'utf8')).id; } catch { /* encrypted or broken: root copies only */ }
    if (id) files.push(...DRAFT_FILES.map((n) => path.join(timelines, String(id), n)).filter(isFile));
  }
  // Ties keep list order, so an untouched project still opens the platform's usual file first.
  return files.reduce((best, f) => (fs.statSync(f).mtimeMs > fs.statSync(best).mtimeMs ? f : best));
}

// Newer CapCut builds can save the draft encrypted; such a file is not JSON and must never be rewritten by us.
export function isEncryptedDraft(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(64);
    const n = fs.readSync(fd, buf, 0, 64, 0);
    return !buf.subarray(0, n).toString('utf8').replace(/^\uFEFF/, '').trimStart().startsWith('{');
  } finally {
    fs.closeSync(fd);
  }
}

export function readDraft(projectDir) {
  const file = findDraftFile(projectDir);
  if (!file) throw new DraftError(`Không thấy file draft trong ${projectDir}.`);
  if (isEncryptedDraft(file)) throw new DraftError('File project CapCut này bị mã hoá (CapCut bản mới), không đọc hay sửa được.');
  try {
    return { file, data: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (err) {
    throw new DraftError(`File draft không phải JSON hợp lệ: ${err.message}`);
  }
}

const sec = (us) => (us / US).toFixed(2);
const toUs = (s, what) => {
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) throw new DraftError(`${what} phải là số giây ≥ 0.`);
  return Math.round(n * US);
};
const hex = (rgb) => (Array.isArray(rgb) ? `#${rgb.map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}` : '');
const rgb = (color) => {
  if (!/^#[0-9a-f]{6}$/i.test(String(color))) throw new DraftError(`Màu phải dạng #RRGGBB, nhận được "${color}".`);
  return [1, 3, 5].map((i) => Math.round((parseInt(color.slice(i, i + 2), 16) / 255) * 1000) / 1000);
};

function materialIndex(data) {
  const index = new Map();
  for (const [key, list] of Object.entries(data.materials ?? {})) {
    if (!Array.isArray(list)) continue;
    for (const m of list) if (m && typeof m === 'object' && m.id) index.set(m.id, { key, mat: m });
  }
  return index;
}

const segEnd = (s) => s.target_timerange.start + s.target_timerange.duration;
const allSegments = (data) => (data.tracks ?? []).flatMap((t) => t.segments ?? []);
const updateDuration = (data) => { data.duration = Math.max(0, ...allSegments(data).map(segEnd)); };

function parseContent(mat) {
  try {
    const c = JSON.parse(mat.content || '{}');
    return c && typeof c === 'object' ? c : null;
  } catch {
    return null;
  }
}

// Only breakage CapCut cannot open or silently drops. Every rule held on the 38 real projects it was tried on.
export function checkDraft(data) {
  const errors = [];
  if (!Array.isArray(data?.tracks)) return ['thiếu danh sách tracks'];
  const index = materialIndex(data);
  data.tracks.forEach((track, ti) => {
    const segs = [...(track.segments ?? [])].sort((a, b) => (a.target_timerange?.start ?? 0) - (b.target_timerange?.start ?? 0));
    let prevEnd = null;
    for (const s of segs) {
      const where = `track ${ti} (${track.type}) đoạn ${s.id}`;
      const tr = s.target_timerange;
      if (!tr || !Number.isFinite(tr.start) || !Number.isFinite(tr.duration)) { errors.push(`${where}: thiếu target_timerange`); continue; }
      if (tr.start < 0 || tr.duration <= 0) errors.push(`${where}: thời gian không hợp lệ (start ${tr.start}, duration ${tr.duration})`);
      if (!index.has(s.material_id)) errors.push(`${where}: material_id ${s.material_id} không tồn tại`);
      for (const ref of s.extra_material_refs ?? []) if (!index.has(ref)) errors.push(`${where}: extra_material_refs ${ref} không tồn tại`);
      if (prevEnd !== null && tr.start < prevEnd - TOLERANCE) errors.push(`${where}: chồng lên đoạn trước trong cùng track`);
      prevEnd = tr.start + tr.duration;
      const m = index.get(s.material_id);
      if (m?.key === 'texts') {
        const c = parseContent(m.mat);
        if (!c || typeof c.text !== 'string') errors.push(`${where}: nội dung chữ không đọc được`);
        else if ((c.styles ?? []).some((st) => !Array.isArray(st.range) || st.range[0] < 0 || st.range[1] > c.text.length || st.range[0] > st.range[1])) {
          errors.push(`${where}: range định dạng chữ vượt độ dài chữ`);
        }
      }
    }
  });
  const end = Math.max(0, ...allSegments(data).filter((s) => s.target_timerange).map(segEnd));
  if (!Number.isFinite(data.duration) || data.duration + TOLERANCE < end) errors.push(`duration ${data.duration} ngắn hơn đoạn cuối (${end})`);
  return errors;
}

const CAPCUT_CACHE_RE = /[\\/]CapCut[\\/]User Data[\\/]Cache[\\/]/i;
const DRAFT_PLACEHOLDER_RE = /^##_draftpath_placeholder_[^#]+_##[\\/]?/;

// Finds referenced video/audio files whose path does not exist on this machine, separating CapCut Cloud cache from dead local paths.
export function checkMissingMedia(data, projectDir = null) {
  const index = materialIndex(data);
  const seen = new Set();
  const local = [];
  const cache = [];
  for (const track of data.tracks ?? []) {
    for (const seg of track.segments ?? []) {
      const entry = index.get(seg.material_id);
      if (!entry || (entry.key !== 'videos' && entry.key !== 'audios')) continue;
      const raw = typeof entry.mat.path === 'string' ? entry.mat.path.trim() : '';
      if (!raw) continue;
      const resolved = DRAFT_PLACEHOLDER_RE.test(raw) && projectDir
        ? path.join(projectDir, raw.replace(DRAFT_PLACEHOLDER_RE, ''))
        : raw;
      if (fs.existsSync(resolved)) continue;
      const key = `${entry.key}:${raw}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const item = { kind: entry.key === 'audios' ? 'âm thanh' : 'video/ảnh', name: entry.mat.name || entry.mat.material_name || path.basename(raw), path: raw };
      if (CAPCUT_CACHE_RE.test(raw)) cache.push(item);
      else local.push(item);
    }
  }
  return { local, cache };
}

function describe(seg, entry) {
  if (!entry) return 'không rõ';
  const { key, mat } = entry;
  if (key === 'texts') {
    const c = parseContent(mat) ?? {};
    const st = c.styles?.[0] ?? {};
    const font = st.font?.path ? (mat.fonts?.find((f) => f.path === st.font.path)?.title || path.basename(st.font.path)) : '';
    const color = hex(st.fill?.content?.solid?.color);
    return `chữ "${String(c.text ?? '').replace(/\s+/g, ' ')}" · ${[font, color, st.size ? `cỡ ${st.size}` : ''].filter(Boolean).join(' · ')}${(c.styles?.length ?? 0) > 1 ? ` · ${c.styles.length} đoạn định dạng` : ''}${mat.type === 'subtitle' ? ' · phụ đề' : ''}`;
  }
  const name = mat.material_name || mat.name || (mat.path ? path.basename(mat.path) : '') || mat.type || key;
  if (key === 'videos') {
    const src = seg.source_timerange ? `, lấy từ ${sec(seg.source_timerange.start)}s` : '';
    return `${mat.type === 'photo' ? 'ảnh' : 'video'} ${name}${src}${seg.speed && seg.speed !== 1 ? `, tốc độ ${seg.speed}x` : ''}${seg.volume !== undefined && mat.type !== 'photo' ? `, âm lượng ${seg.volume}` : ''}`;
  }
  if (key === 'audios') return `âm thanh ${name}${seg.source_timerange ? `, lấy từ ${sec(seg.source_timerange.start)}s` : ''}${seg.volume !== undefined ? `, âm lượng ${seg.volume}` : ''}`;
  return `${key} ${name}`;
}

const num = (v) => String(Math.round(v * 1000) / 1000);

// Position (CapCut units: x = px/(W/2), y = -px/(H/2)), zoom, rotation and keyframes: what editors most often retouch by hand.
function pose(seg) {
  const out = [];
  const { x = 0, y = 0 } = seg.clip?.transform ?? {};
  if (Math.abs(x) > 1e-3 || Math.abs(y) > 1e-3) out.push(`vị trí ${num(x)},${num(y)}`);
  const scale = seg.clip?.scale?.x ?? 1;
  if (Math.abs(scale - 1) > 1e-3) out.push(`phóng ${num(scale)}`);
  const rot = seg.clip?.rotation ?? 0;
  if (Math.abs(rot) > 1e-3) out.push(`xoay ${num(rot)}°`);
  const kf = (seg.common_keyframes ?? []).reduce((n, k) => n + (k.keyframe_list?.length ?? 0), 0);
  if (kf) out.push(`${kf} keyframe`);
  return out;
}

// Lines of the timeline that differ between two states of a draft: '-' only before, '+' only now.
export function timelineDiff(before, now) {
  const a = timelineText(before).split('\n');
  const b = timelineText(now).split('\n');
  const inA = new Set(a);
  const inB = new Set(b);
  const out = [...a.filter((l) => !inB.has(l)).map((l) => `- ${l.trim()}`), ...b.filter((l) => !inA.has(l)).map((l) => `+ ${l.trim()}`)];
  return out.length ? out.join('\n') : 'Không có khác biệt trên timeline.';
}

// The first video track: CapCut can pull its clips edge to edge, unlike every other layer.
const mainClips = (data) => [...((data.tracks ?? []).find((t) => t.type === 'video')?.segments ?? [])]
  .filter((s) => s.target_timerange)
  .sort((a, b) => a.target_timerange.start - b.target_timerange.start);

// Edits to the main track that leave the text, sound and overlays after them out of step with the picture.
export function mainTrackWarnings(before, now) {
  const old = mainClips(before);
  const clips = mainClips(now);
  if (!old.length || !clips.length) return [];
  const gapsOf = (list) => new Map(list.map((s, i) => [s.id, s.target_timerange.start - (i ? segEnd(list[i - 1]) : 0)]));
  const oldGaps = gapsOf(old);
  const main = new Set(clips);
  const others = allSegments(now).filter((s) => !main.has(s) && s.visible !== false && s.target_timerange);
  const out = [];
  for (const [id, gap] of gapsOf(clips)) {
    if (gap <= Math.max(0, oldGaps.get(id) ?? 0) + TOLERANCE) continue;
    const at = clips.find((s) => s.id === id).target_timerange.start;
    const after = others.filter((s) => s.target_timerange.start >= at - TOLERANCE).length;
    out.push(`Track chính hở ${sec(gap)}s tại ${sec(at - gap)}s. ${now.config?.maintrack_adsorb === false
      ? 'Chỗ hở sẽ không có hình của track chính.'
      : `CapCut có thể kéo các clip sau sát lại, khi đó ${after} đoạn ở lớp khác phía sau bị lệch.`}`);
  }
  const oldStart = new Map(allSegments(before).filter((s) => s.target_timerange).map((s) => [s.id, s.target_timerange.start]));
  const moved = (s) => s.target_timerange.start - oldStart.get(s.id);
  const kept = clips.filter((s) => oldStart.has(s.id));
  const by = kept.length ? moved(kept.at(-1)) : 0;
  if (Math.abs(by) > TOLERANCE) {
    const from = Math.min(...kept.filter((s) => Math.abs(moved(s) - by) <= TOLERANCE).map((s) => oldStart.get(s.id)));
    const left = others.filter((s) => oldStart.get(s.id) >= from - TOLERANCE && Math.abs(moved(s)) <= TOLERANCE).length;
    if (left) out.push(`Track chính từ ${sec(from)}s đã dời ${by > 0 ? '+' : ''}${sec(by)}s nhưng ${left} đoạn ở lớp khác phía sau vẫn đứng yên nên có thể lệch hình.`);
  }
  return out;
}

const CHANGE_LINES = 20;

// What really changed on the timeline, for the editor to compare with what they asked for.
// Whole segments and their materials are compared, so a change timelineText does not print is still reported.
export function changeList(before, now) {
  const read = (data) => {
    const index = materialIndex(data);
    const map = new Map();
    for (const track of data.tracks ?? []) {
      for (const seg of track.segments ?? []) {
        const { target_timerange: tr, track_render_index: _order, ...rest } = seg;
        const mat = index.get(seg.material_id);
        const extras = (seg.extra_material_refs ?? []).map((id) => index.get(id)?.mat);
        map.set(seg.id, {
          start: tr?.start ?? 0, dur: tr?.duration ?? 0, seg, mat, track: track.id,
          text: mat?.key === 'texts' ? String(parseContent(mat.mat)?.text ?? '') : null,
          fx: JSON.stringify(attached(seg, index)),
          sig: JSON.stringify([tr?.duration, track.id, rest, mat?.mat, extras]),
        });
      }
    }
    return map;
  };
  const quote = (t) => `"${t.replace(/\s+/g, ' ').slice(0, 60)}"`;
  const name = (x) => (x.text !== null ? `chữ ${quote(x.text)}` : describe({}, x.mat));
  const at = (x) => `${sec(x.start)}s`;
  const a = read(before);
  const b = read(now);
  const edited = [];
  const added = [];
  const shifts = new Map();
  for (const [id, y] of b) {
    const x = a.get(id);
    if (!x) { added.push(y); continue; }
    const by = y.start - x.start;
    if (x.sig === y.sig) {
      if (by) shifts.set(by, [...(shifts.get(by) ?? []), x]);
      continue;
    }
    const what = [];
    const cmp = (label, p, q) => { if (p !== q) what.push(`${label} ${p} → ${q}`); };
    if (by) what.push(`dời từ ${at(x)}`);
    if (x.text !== y.text) what.push(`đổi thành ${quote(y.text ?? '')}`);
    cmp('dài', `${sec(x.dur)}s`, `${sec(y.dur)}s`);
    cmp('lấy từ', `${sec(x.seg.source_timerange?.start ?? 0)}s`, `${sec(y.seg.source_timerange?.start ?? 0)}s`);
    cmp('tốc độ', x.seg.speed ?? 1, y.seg.speed ?? 1);
    cmp('âm lượng', num(x.seg.volume ?? 1), num(y.seg.volume ?? 1));
    cmp('vị trí/phóng', pose(x.seg).join(', ') || 'gốc', pose(y.seg).join(', ') || 'gốc');
    if ((x.seg.visible === false) !== (y.seg.visible === false)) what.push(y.seg.visible === false ? 'ẩn' : 'hiện lại');
    if (x.fx !== y.fx) what.push('đổi chuyển cảnh/animation/hiệu ứng');
    if (x.track !== y.track) what.push('chuyển sang track khác');
    if (x.text !== null && x.text === y.text && JSON.stringify(x.mat.mat) !== JSON.stringify(y.mat?.mat)) what.push('đổi kiểu chữ');
    edited.push(`Sửa ${at(y)} ${name(x)}: ${what.join('; ') || 'đổi thuộc tính khác'}`);
  }
  const removed = [...a].filter(([id]) => !b.has(id)).map(([, x]) => x);
  const lines = [...edited, ...removed.map((x) => `Xoá ${at(x)} ${name(x)}`)];
  for (const [by, list] of shifts) {
    const from = Math.min(...list.map((x) => x.start));
    lines.push(`Dời ${list.length === 1 ? name(list[0]) : `${list.length} đoạn`} từ ${sec(from)}s: ${by > 0 ? '+' : ''}${sec(by)}s`);
  }
  lines.push(...added.map((y) => `Thêm ${at(y)} ${name(y)}`));
  const frame = (d) => `${d.canvas_config?.width}x${d.canvas_config?.height}`;
  if (frame(before) !== frame(now)) lines.unshift(`Khung hình ${frame(before)} → ${frame(now)}`);
  const order = (d, other) => (d.tracks ?? []).map((t) => t.id).filter((id) => (other.tracks ?? []).some((t) => t.id === id)).join();
  if (order(before, now) !== order(now, before)) lines.unshift('Đổi thứ tự các track (lớp trên/dưới)');
  const movedCount = [...shifts.values()].reduce((n, l) => n + l.length, 0);
  const counts = [[edited.length, 'sửa'], [removed.length, 'xoá'], [movedCount, 'dời'], [added.length, 'thêm']].filter(([n]) => n).map(([n, k]) => `${k} ${n}`);
  return { counts: counts.join(', '), lines: lines.slice(0, CHANGE_LINES), more: Math.max(0, lines.length - CHANGE_LINES) };
}

// from/to (giây) keep only segments overlapping that span, so checking one spot does not dump the whole edit.
export function timelineText(data, { from, to } = {}) {
  const index = materialIndex(data);
  const lo = from == null ? -Infinity : Number(from) * 1e6;
  const hi = to == null ? Infinity : Number(to) * 1e6;
  const cc = data.canvas_config ?? {};
  const lines = [`Khung ${cc.width}x${cc.height} · ${data.fps ?? '?'}fps · dài ${sec(data.duration ?? 0)}s · ${data.tracks?.length ?? 0} track. Track sau nằm trên track trước.`];
  let seenVideo = false;
  (data.tracks ?? []).forEach((track, ti) => {
    const main = track.type === 'video' && !seenVideo;
    if (track.type === 'video') seenVideo = true;
    lines.push(`[track ${ti}] ${track.type}${track.name ? ` "${track.name}"` : ''}${main ? ' (track chính: CapCut tự kéo các clip sát nhau, không để khoảng trống)' : ''}`);
    const segs = [...(track.segments ?? [])]
      .filter((s) => s.target_timerange.start < hi && s.target_timerange.start + s.target_timerange.duration > lo)
      .sort((a, b) => a.target_timerange.start - b.target_timerange.start);
    for (const s of segs) {
      const tr = s.target_timerange;
      const extras = attached(s, index).map((a) => `${a.kind} "${a.name}"`);
      const shape = pose(s);
      lines.push(`  ${s.id.slice(0, 8)}  ${sec(tr.start)}–${sec(tr.start + tr.duration)}s  ${describe(s, index.get(s.material_id))}${extras.length ? ` · ${extras.join(' · ')}` : ''}${shape.length ? ` · ${shape.join(' · ')}` : ''}${s.visible === false ? ' (đang ẩn)' : ''}`);
    }
  });
  return lines.join('\n');
}

const ANIM_KIND = { in: 'animation vào', out: 'animation ra', loop: 'animation lặp' };
const HASH_NAME = /^[0-9a-f]{32}$/i;

// What CapCut hangs on a segment besides its own material: transition, text/clip animations, effects.
function attached(seg, index) {
  const out = [];
  for (const id of seg.extra_material_refs ?? []) {
    const e = index.get(id);
    if (!e) continue;
    if (e.key === 'transitions' && e.mat.name) out.push({ kind: 'chuyển cảnh', name: e.mat.name });
    else if (e.key === 'material_animations') for (const a of e.mat.animations ?? []) out.push({ kind: ANIM_KIND[a.type] ?? `animation ${a.type}`, name: a.name });
    else if (e.key === 'video_effects' && e.mat.name) out.push({ kind: 'hiệu ứng', name: e.mat.name });
    else if (e.key === 'effects' && e.mat.type === 'filter' && e.mat.name) out.push({ kind: 'bộ lọc', name: e.mat.name });
  }
  return out;
}

const OWN_KIND = { audios: 'âm thanh', stickers: 'sticker', video_effects: 'hiệu ứng' };
// Sound pulled out of the editor's own clips is footage, not a reusable SFX or music pick.
const CLIP_SOUND = new Set(['extract_music', 'video_original_sound']);

// Every reusable resource of a draft, with the first segment that carries it (the sample to clone).
function inventory(data) {
  const index = materialIndex(data);
  const items = new Map();
  const note = (kind, name, seg, file = '') => {
    if (!name) return;
    const key = `${kind}\u0000${name}`;
    const item = items.get(key) ?? { kind, name, seg: seg.id.slice(0, 8), file, count: 0 };
    item.count += 1;
    items.set(key, item);
  };
  for (const track of data.tracks ?? []) {
    for (const seg of track.segments ?? []) {
      const e = index.get(seg.material_id);
      if (e?.key === 'texts') {
        const font = parseContent(e.mat)?.styles?.[0]?.font?.path;
        if (font) note('font', path.basename(font), seg, font);
      } else if (e && OWN_KIND[e.key] && !CLIP_SOUND.has(e.mat.type)) {
        const name = e.mat.name || (e.mat.path ? path.basename(e.mat.path) : '') || e.mat.resource_id;
        if (!HASH_NAME.test(name ?? '')) note(OWN_KIND[e.key], name, seg, e.mat.path ?? '');
      }
      for (const a of attached(seg, index)) note(a.kind, a.name, seg);
    }
  }
  return [...items.values()];
}

const MEDIA_TYPES = new Set(['video', 'photo', 'music', 'extract_music', 'video_original_sound', 'sound', 'audio']);
const MEDIA_LIST_LIMIT = 80;

const isWinAbs = (p) => /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\');
const isPosixAbs = (p) => p.startsWith('/') && !p.startsWith('//');

const DRAFT_PLACEHOLDER = /^##_draftpath_placeholder_[^#]+_##[\\/]?/;

// Relative paths (./materials/...) and CapCut's ##_draftpath_placeholder_..._## belong to the project folder.
function resolveMediaPath(projectDir, filePath) {
  const s = String(filePath ?? '').trim();
  if (!s) return '';
  if (DRAFT_PLACEHOLDER.test(s)) return path.resolve(projectDir, s.replace(DRAFT_PLACEHOLDER, ''));
  if (isWinAbs(s) || s.startsWith('/') || path.isAbsolute(s)) return s;
  return path.resolve(projectDir, s);
}

// Normalizes Windows/macOS paths consistently (including macOS NFD Vietnamese filenames).
function normMediaPath(projectDir, filePath) {
  const full = resolveMediaPath(projectDir, filePath);
  if (!full) return '';
  let clean = full;
  if (process.platform === 'win32' && isPosixAbs(full)) clean = path.posix.normalize(full);
  else if (process.platform !== 'win32' && isWinAbs(full)) clean = path.win32.normalize(full);
  else clean = path.resolve(full);
  return clean.replaceAll('\\', '/').normalize('NFC').toLowerCase();
}

// Returns the real on-disk path (checking NFC/NFD for projects moved between macOS and Windows), or null.
function existingPath(projectDir, filePath) {
  const full = resolveMediaPath(projectDir, filePath);
  if (!full) return null;
  if (process.platform !== 'win32' && isWinAbs(full)) return null;
  if (process.platform === 'win32' && isPosixAbs(full)) return null;
  // NFC first: APFS matches either form, so checking `full` first would hand back macOS's NFD spelling.
  const nfc = full.normalize('NFC');
  if (fs.existsSync(nfc)) return nfc;
  if (nfc !== full && fs.existsSync(full)) return full;
  const nfd = full.normalize('NFD');
  if (nfd !== full && fs.existsSync(nfd)) return nfd;
  return null;
}

// CapCut stores Media panel folders separately from draft_meta_info.json in draft_virtual_store.json.
function virtualFolders(projectDir) {
  let vs;
  try { vs = JSON.parse(fs.readFileSync(path.join(projectDir, 'draft_virtual_store.json'), 'utf8')); } catch { return () => ''; }
  const names = new Map();
  const parentOf = new Map();
  for (const g of vs?.draft_virtual_store ?? []) {
    if (g.type === 0) {
      for (const d of g.value ?? []) if (d?.id) names.set(String(d.id).toLowerCase(), String(d.display_name ?? '').normalize('NFC').trim());
    } else if (g.type === 1) {
      for (const l of g.value ?? []) if (l?.child_id) parentOf.set(String(l.child_id).toLowerCase(), String(l.parent_id ?? '').toLowerCase());
    }
  }
  return (id) => {
    const parts = [];
    const seen = new Set();
    let cur = parentOf.get(String(id ?? '').toLowerCase());
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const name = names.get(cur);
      if (name) parts.unshift(name);
      cur = parentOf.get(cur);
    }
    return parts.join('/');
  };
}

// Media imported into the project's Media panel (including nested folders), whether or not it reached the timeline.
export function mediaPanel(projectDir, data) {
  let meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(projectDir, 'draft_meta_info.json'), 'utf8')); } catch { return []; }
  const used = new Set(['videos', 'audios'].flatMap((k) => (data.materials?.[k] ?? []).map((m) => normMediaPath(projectDir, m.path))));
  const folderOf = virtualFolders(projectDir);
  const byKey = new Map();
  for (const g of meta.draft_materials ?? []) {
    for (const v of g.value ?? []) {
      if (!v?.file_Path || !MEDIA_TYPES.has(v.metetype)) continue;
      const file = resolveMediaPath(projectDir, v.file_Path);
      const key = normMediaPath(projectDir, file);
      const folder = folderOf(v.id);
      const prev = byKey.get(key);
      // Groups 1 and 2 repeat group 0's extracted audio without virtual-folder links; keep the entry that has one.
      if (prev) {
        if (!prev.folder && folder) prev.folder = folder;
        continue;
      }
      const found = existingPath(projectDir, file);
      byKey.set(key, {
        file: found ?? file,
        type: v.metetype,
        folder,
        used: used.has(key),
        exists: Boolean(found),
      });
    }
  }
  return [...byKey.values()];
}

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Visible camera footage or sound on the timeline: what makes a project already edited, as opposed to one
// holding only the editor's set pieces (logo, Adjust, text, stickers) around which a new edit can be built.
export function footageSegments(data) {
  const kind = new Map();
  for (const m of data.materials?.videos ?? []) if (m?.id) kind.set(m.id, m.type === 'photo' ? 'photo' : 'video');
  for (const m of data.materials?.audios ?? []) if (m?.id) kind.set(m.id, 'audio');
  return (data.tracks ?? [])
    .filter((t) => t.type === 'video' || t.type === 'audio')
    .flatMap((t) => (t.segments ?? []).map((s) => ({ s, type: t.type })))
    .filter(({ s, type }) => s.visible !== false && (type === 'audio' || kind.get(s.material_id) !== 'photo')).length;
}

export const footagePaths = (data) => (data.materials?.videos ?? []).map((m) => m.path).filter(Boolean);

// Editing a project, footage comes only from what the editor put in it: the timeline before this edit, the
// Media panel, the project folder, or extraDirs (chat uploads and the assistant's own renders).
export function foreignFootage(data, before, projectDir, extraDirs = []) {
  const norm = (p) => normMediaPath(projectDir, p);
  const ok = new Set([...before, ...mediaPanel(projectDir, data).map((m) => m.file)].map(norm));
  const roots = [projectDir, ...extraDirs].filter(Boolean).map((d) => `${norm(d)}/`);
  return [...new Set(footagePaths(data))].filter((p) => !ok.has(norm(p)) && !roots.some((r) => norm(p).startsWith(r)));
}

// Projects this app built point at files inside the app folder: their picks are the system's, not the editor's.
function builtByApp(data, appRoot) {
  const root = appRoot.replaceAll('\\', '/').toLowerCase();
  return Object.values(data.materials ?? {}).some((list) => Array.isArray(list)
    && list.some((m) => typeof m?.path === 'string' && m.path.replaceAll('\\', '/').toLowerCase().startsWith(root)));
}

const mediaKindLabel = (t) => (t === 'video' || t === 'photo' ? t : 'audio');

function formatMediaPanel(panel, projectDir, folderQuery) {
  const lines = [];
  const labelOf = (f) => f || '(Thư mục gốc)';
  const groupByFolder = (items) => {
    const map = new Map();
    for (const m of items) {
      const list = map.get(m.folder) ?? [];
      list.push(m);
      map.set(m.folder, list);
    }
    return [...map.entries()].sort(([a], [b]) => (!a && b ? -1 : a && !b ? 1 : a.localeCompare(b, 'vi')));
  };
  const itemLine = (m, indent = '') => {
    const tags = [m.used && 'đang dùng', !m.exists && 'thiếu trên máy'].filter(Boolean);
    return `${indent}- [${m.type}] ${m.file}${tags.length ? ` (${tags.join(', ')})` : ''}`;
  };

  if (folderQuery) {
    const want = String(folderQuery).normalize('NFC').trim().toLowerCase();
    const isRootQuery = want === 'root' || want === '(thư mục gốc)' || want === 'thư mục gốc';
    const hits = panel.filter((m) => (isRootQuery ? !m.folder : m.folder.normalize('NFC').toLowerCase().includes(want)));
    const online = hits.filter((m) => m.exists).length;
    lines.push(`== Bảng Media khớp thư mục "${folderQuery}": ${hits.length} file (${online} có trên máy) ==`);
    if (!hits.length) {
      const allFolders = [...new Set(panel.map((m) => labelOf(m.folder)))].sort((a, b) => a.localeCompare(b, 'vi'));
      lines.push('(không khớp thư mục nào)', `Các thư mục đang có: ${allFolders.join(', ') || '(chưa có)'}`);
      return lines;
    }
    for (const [folder, items] of groupByFolder(hits)) {
      const ok = items.filter((m) => m.exists);
      const miss = items.filter((m) => !m.exists);
      lines.push(`- ${labelOf(folder)} (${items.length} file, ${ok.length} có trên máy):`);
      for (const m of ok) lines.push(itemLine(m, '  '));
      const shownMiss = miss.slice(0, 50);
      for (const m of shownMiss) lines.push(itemLine(m, '  '));
      if (miss.length > shownMiss.length) lines.push(`  ... và ${miss.length - shownMiss.length} file khác thiếu trên máy này`);
    }
    return lines;
  }

  const unused = panel.filter((m) => !m.used);
  const onlineTotal = panel.filter((m) => m.exists).length;
  const onlineUnused = unused.filter((m) => m.exists);
  lines.push(`== 2. Bảng Media của project: ${panel.length} file, ${unused.length} file chưa kéo vào timeline (${onlineTotal} có trên máy) ==`);
  if (!unused.length) return lines;

  const hasFolders = panel.some((m) => m.folder);
  const printGrouped = (items) => {
    if (!hasFolders) {
      for (const m of items) lines.push(itemLine(m));
      return;
    }
    for (const [folder, list] of groupByFolder(items)) {
      lines.push(`- ${labelOf(folder)} (${list.length} file chưa dùng):`);
      for (const m of list) lines.push(itemLine(m, '  '));
    }
  };

  if (unused.length <= MEDIA_LIST_LIMIT) {
    printGrouped(unused);
  } else if (onlineUnused.length > 0 && onlineUnused.length <= MEDIA_LIST_LIMIT) {
    printGrouped(onlineUnused);
    lines.push(`- (Đã ẩn ${unused.length - onlineUnused.length} file thiếu đường dẫn trên máy này; xem theo thư mục: assets "${projectDir}" --folder "<tên>")`);
  } else {
    for (const [folder, items] of groupByFolder(panel)) {
      const u = items.filter((m) => !m.used).length;
      const ok = items.filter((m) => m.exists).length;
      const counts = { video: 0, photo: 0, audio: 0 };
      for (const m of items) counts[mediaKindLabel(m.type)] += 1;
      const kinds = Object.entries(counts).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`).join(', ');
      lines.push(`- ${labelOf(folder)}: ${items.length} file (${u} chưa dùng, ${ok} có trên máy · ${kinds})`);
    }
    lines.push(`(Danh sách quá dài; xem file trong một thư mục bằng: assets "${projectDir}" --folder "<tên thư mục>")`);
  }
  return lines;
}

export function assetsText(projectDir, { appRoot = APP_ROOT, top = 10, folder = null } = {}) {
  const { data } = readDraft(projectDir);
  const panel = mediaPanel(projectDir, data);
  if (folder) return formatMediaPanel(panel, projectDir, folder).join('\n');

  const lines = [];
  const own = inventory(data);
  lines.push('== 1. Tài nguyên đang có trong project này (ưu tiên dùng lại; "mẫu" là mã đoạn để clone) ==');
  if (!own.length) lines.push('(chưa có)');
  for (const kind of [...new Set(own.map((i) => i.kind))]) {
    lines.push(`- ${kind}: ${own.filter((i) => i.kind === kind).map((i) => `"${i.name}" ×${i.count} (mẫu ${i.seg})`).join(', ')}`);
  }

  lines.push('', ...formatMediaPanel(panel, projectDir, null));

  // Sibling projects in the same CapCut folder show what this editor reaches for across videos.
  const root = path.dirname(path.resolve(projectDir));
  const tally = new Map();
  let read = 0;
  let skipped = 0;
  for (const name of fs.readdirSync(root)) {
    const dir = path.join(root, name);
    if (path.resolve(dir) === path.resolve(projectDir)) continue;
    let other;
    try {
      const file = findDraftFile(dir);
      if (!file || isEncryptedDraft(file)) continue;
      other = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { continue; }
    if (builtByApp(other, appRoot)) { skipped += 1; continue; }
    read += 1;
    for (const item of inventory(other)) {
      const key = `${item.kind}\u0000${item.name}`;
      const t = tally.get(key) ?? { ...item, projects: 0, from: name };
      t.projects += 1;
      tally.set(key, t);
    }
  }
  lines.push('', `== 3. Bộ hay dùng: thống kê ${read} project CapCut khác trên máy (bỏ qua ${skipped} project do hệ thống dựng) ==`);
  const all = [...tally.values()].sort((a, b) => b.projects - a.projects);
  if (!all.length) lines.push('(chưa có)');
  for (const kind of [...new Set(all.map((i) => i.kind))]) {
    lines.push(`- ${kind}:`);
    for (const i of all.filter((x) => x.kind === kind).slice(0, top)) lines.push(`    "${i.name}" — ${i.projects} project · mẫu: --from "${i.from}" ${i.seg}`);
  }
  const presets = textPresets(projectDir);
  lines.push('', `== 4. Preset chữ editor đã lưu trong CapCut: ${presets.length} preset (áp bằng lệnh preset) ==`);
  for (const p of presets) lines.push(`- ${presetLine(p)}`);
  return lines.join('\n');
}

// Resolves --from: a folder path, or a project name in the same CapCut folder as the project being edited.
export function sourceProject(projectDir, from) {
  if (!from) return null;
  const dir = fs.existsSync(from) ? from : path.join(path.dirname(path.resolve(projectDir)), from);
  return readDraft(dir).data;
}

const newId = () => {
  const id = randomUUID().toUpperCase();
  return id.slice(0, 14) + id.slice(14).toLowerCase();
};

// Copies a material into data under a new id, so the copy never shares state with the sample.
function copyMaterial(data, entry) {
  const mat = structuredClone(entry.mat);
  mat.id = newId();
  (data.materials[entry.key] ??= []).push(mat);
  return mat;
}

// Loops that ran the whole sample run the whole new segment; in/out never outlast it.
function fitAnimations(mat, sampleDur, dur) {
  for (const a of mat.animations ?? []) {
    a.duration = a.type === 'loop' && a.duration >= sampleDur - TOLERANCE ? dur : Math.min(a.duration, dur);
  }
}

const missingFiles = (mats) => mats.filter((m) => typeof m.path === 'string' && m.path && !fs.existsSync(m.path)).map((m) => m.name || path.basename(m.path));

// A copy of a segment with everything hung on it (font, colours, animations, effects), placed at a new time.
export function cloneSegment(data, src, ref, { start, dur, text } = {}) {
  const source = src ?? data;
  const { track: srcTrack, seg } = findSegment(source, ref);
  if (start === undefined) throw new DraftError('clone cần --start (giây đặt đoạn mới).');
  const srcIndex = materialIndex(source);
  const copies = [];
  const copyRef = (id) => {
    const entry = srcIndex.get(id);
    if (!entry) throw new DraftError(`Đoạn mẫu ${ref} tham chiếu material ${id} không tồn tại.`);
    const mat = copyMaterial(data, entry);
    copies.push(mat);
    return mat.id;
  };
  const copy = structuredClone(seg);
  copy.id = newId();
  copy.visible = true; // a clone of a hidden sample piece is new content meant to be seen
  copy.material_id = copyRef(seg.material_id);
  copy.extra_material_refs = (seg.extra_material_refs ?? []).map(copyRef);
  copy.target_timerange = { start: toUs(start, '--start'), duration: seg.target_timerange.duration };

  // The main video track packs clips edge to edge, so a copy goes to an overlay track of the same type.
  const mainVideo = (data.tracks ?? []).find((t) => t.type === 'video');
  const s = copy.target_timerange.start;
  const e = s + (dur === undefined ? copy.target_timerange.duration : toUs(dur, '--dur'));
  const free = (t) => (t.segments ?? []).every((x) => segEnd(x) <= s + TOLERANCE || x.target_timerange.start >= e - TOLERANCE);
  // Same project: stay on the sample's own track (SFX with SFX, titles with titles) when there is room.
  let track = source === data && srcTrack !== mainVideo && free(srcTrack) ? srcTrack : null;
  track ??= data.tracks.find((t) => t.type === srcTrack.type && t !== mainVideo && free(t));
  if (!track) {
    const { segments, ...rest } = srcTrack;
    track = { ...structuredClone(rest), id: newId(), segments: [] };
    data.tracks.push(track);
  }
  copy.track_render_index = data.tracks.indexOf(track);
  track.segments.push(copy);

  if (dur !== undefined) setTime(data, copy.id, { dur });
  for (const mat of copies) if (mat.animations) fitAnimations(mat, seg.target_timerange.duration, copy.target_timerange.duration);
  const notes = [];
  if (text !== undefined) notes.push(...setText(data, copy.id, text));
  updateDuration(data);
  const missing = missingFiles(copies);
  if (missing.length) notes.push(`Máy này chưa có file của: ${missing.join(', ')} (CapCut có thể báo thiếu hoặc tự tải lại).`);
  return { id: copy.id.slice(0, 8), track: data.tracks.indexOf(track), notes };
}

const ATTACH_KEY = { transition: 'transitions', animation: 'material_animations' };

// Puts the sample segment's transition (or animation set) on the target, replacing the one it had.
export function attachFrom(data, src, targetRef, sampleRef, what) {
  const key = ATTACH_KEY[what];
  const source = src ?? data;
  const { track: tTrack, seg: target } = findSegment(data, targetRef);
  const { track: sTrack, seg: sample } = findSegment(source, sampleRef);
  const srcIndex = materialIndex(source);
  const entry = (sample.extra_material_refs ?? []).map((id) => srcIndex.get(id)).find((x) => x?.key === key);
  if (!entry) throw new DraftError(`Đoạn mẫu ${sampleRef} không có ${what === 'transition' ? 'chuyển cảnh' : 'animation'}.`);
  if (what === 'transition' && tTrack.type !== 'video') throw new DraftError('Chuyển cảnh chỉ gắn vào đoạn video/ảnh.');
  if (what === 'animation' && tTrack.type !== sTrack.type) throw new DraftError(`Animation của đoạn ${sTrack.type} không gắn được vào đoạn ${tTrack.type}.`);
  const index = materialIndex(data);
  target.extra_material_refs = (target.extra_material_refs ?? []).filter((id) => index.get(id)?.key !== key);
  const mat = copyMaterial(data, entry);
  if (mat.animations) fitAnimations(mat, sample.target_timerange.duration, target.target_timerange.duration);
  target.extra_material_refs.push(mat.id);
  const notes = [];
  if (what === 'transition' && !tTrack.segments.some((x) => x.target_timerange.start >= segEnd(target) - TOLERANCE)) {
    notes.push('Đoạn này là đoạn cuối track: chuyển cảnh chỉ hiện khi có đoạn liền sau.');
  }
  const missing = missingFiles([mat]);
  if (missing.length) notes.push(`Máy này chưa có file của: ${missing.join(', ')} (CapCut có thể tự tải lại).`);
  const names = mat.animations ? mat.animations.map((a) => a.name).join(', ') : mat.name;
  return [`Đã gắn ${what === 'transition' ? 'chuyển cảnh' : 'animation'} "${names}" vào đoạn ${targetRef}.`, ...notes].join(' ');
}

function findSegment(data, ref) {
  const want = String(ref ?? '').trim().toLowerCase();
  if (want.length < 4) throw new DraftError(`Mã đoạn "${ref}" quá ngắn, dùng ít nhất 4 ký tự đầu như trong timeline.`);
  const hits = [];
  for (const track of data.tracks ?? []) {
    for (const seg of track.segments ?? []) if (String(seg.id).toLowerCase().startsWith(want)) hits.push({ track, seg });
  }
  if (!hits.length) throw new DraftError(`Không có đoạn nào mã ${ref}. Chạy lệnh timeline để xem mã.`);
  if (hits.length > 1) throw new DraftError(`Mã ${ref} trùng ${hits.length} đoạn, hãy ghi dài hơn.`);
  return hits[0];
}

function textMaterial(data, seg) {
  const mat = (data.materials?.texts ?? []).find((m) => m.id === seg.material_id);
  if (!mat) throw new DraftError(`Đoạn ${seg.id.slice(0, 8)} không phải chữ.`);
  const content = parseContent(mat);
  if (!content) throw new DraftError(`Không đọc được nội dung chữ của đoạn ${seg.id.slice(0, 8)}.`);
  return { mat, content };
}

// Word timings (ms inside the segment) drive CapCut's word-by-word caption animations.
function retimeWords(words, text) {
  if (!words?.text?.length) return words;
  const tokens = text.split(/(\s+)/).filter(Boolean);
  const oldWords = words.text.map((t, i) => ({ t, s: words.start_time[i], e: words.end_time[i] })).filter((w) => w.t.trim());
  const newWords = tokens.filter((t) => t.trim());
  const from = Math.min(...words.start_time);
  const to = Math.max(...words.end_time);
  const step = (to - from) / Math.max(1, newWords.length);
  const out = { start_time: [], end_time: [], text: [] };
  let wi = 0;
  let lastEnd = from;
  for (const tok of tokens) {
    if (!tok.trim()) {
      out.text.push(tok); out.start_time.push(lastEnd); out.end_time.push(lastEnd);
      continue;
    }
    // Same word count keeps CapCut's own timings; otherwise spread the words evenly over the same span.
    const s = newWords.length === oldWords.length ? oldWords[wi].s : Math.round(from + step * wi);
    const e = newWords.length === oldWords.length ? oldWords[wi].e : Math.round(from + step * (wi + 1));
    out.text.push(tok); out.start_time.push(s); out.end_time.push(e);
    lastEnd = e;
    wi += 1;
  }
  return out;
}

// Carries colour/size ranges over to a new text. Ranges outside the changed words keep their exact place; a border
// inside them moves to the same share of the new words (exact when the word count is unchanged).
function remapStyles(styles, from, to) {
  let head = 0;
  while (head < Math.min(from.length, to.length) && from[head] === to[head]) head += 1;
  let tail = 0;
  while (tail < Math.min(from.length, to.length) - head && from.at(-1 - tail) === to.at(-1 - tail)) tail += 1;
  const [same, sameTail] = [head, tail]; // characters left untouched at each end
  // The changed part is mapped by whole words, so a guessed border never lands inside one.
  while (head > 0 && /\S/.test(from[head - 1])) head -= 1;
  while (tail > 0 && /\S/.test(from[from.length - tail])) tail -= 1;
  const starts = (s) => [...s.matchAll(/\S+/g)].map((m) => m.index);
  const oldEnd = from.length - tail;
  const newEnd = to.length - tail;
  const oldWords = starts(from.slice(head, oldEnd));
  const newWords = starts(to.slice(head, newEnd));
  let guessed = false;
  const move = (p) => {
    if (p >= from.length) return to.length;
    // Words inserted right at a border take the style before it, as when typing.
    const inserted = p === same && same === from.length - sameTail;
    if (p === 0 || (p <= same && !inserted)) return p;
    if (p >= from.length - sameTail) return p + to.length - from.length;
    if (oldWords.length !== newWords.length) guessed = true;
    const passed = oldWords.filter((w) => w < p - head).length;
    const k = Math.round((passed * newWords.length) / Math.max(1, oldWords.length));
    return k >= newWords.length ? newEnd : head + newWords[k];
  };
  const out = styles.map((st) => ({ ...st, range: st.range.map(move) })).filter((st) => st.range[1] > st.range[0]);
  return { styles: out.length ? out : [{ ...styles[0], range: [0, to.length] }], guessed: guessed || out.length < styles.length };
}

export function setText(data, ref, text) {
  const { seg } = findSegment(data, ref);
  const { mat, content } = textMaterial(data, seg);
  const value = String(text ?? '');
  if (!value.trim()) throw new DraftError('Chữ mới đang trống. Muốn bỏ chữ thì dùng lệnh delete.');
  const styles = content.styles?.length ? content.styles : [];
  const notes = [];
  if (styles.length > 1) {
    const moved = remapStyles(styles, String(content.text ?? ''), value);
    content.styles = moved.styles;
    if (moved.guessed) notes.push(`Đoạn ${seg.id.slice(0, 8)} có ${styles.length} kiểu định dạng, số từ đã đổi nên chỗ chuyển màu/kiểu là ước lượng: xem lại bằng preview và báo editor.`);
  } else content.styles = styles.length ? [{ ...styles[0], range: [0, value.length] }] : [];
  content.text = value;
  mat.content = JSON.stringify(content);
  if (mat.words?.text?.length) mat.words = retimeWords(mat.words, value);
  if (mat.current_words?.text?.length) mat.current_words = retimeWords(mat.current_words, value);
  return notes;
}

const textSegments = (data, refs) => (refs === 'all'
  ? (data.tracks ?? []).filter((t) => t.type === 'text').flatMap((t) => t.segments ?? [])
  : String(refs).split(',').map((r) => findSegment(data, r).seg));

// CapCut's "My presets" for text: flat JSON files it keeps in its cache folder, one per saved preset.
function userDataDirs(projectDir) {
  const dirs = [path.resolve(projectDir, '..', '..', '..')];
  if (process.env.LOCALAPPDATA) dirs.push(path.join(process.env.LOCALAPPDATA, 'CapCut', 'User Data'));
  dirs.push(path.join(os.homedir(), 'Movies', 'CapCut', 'User Data'));
  return [...new Set(dirs)];
}

export function textPresets(projectDir) {
  const seen = new Map();
  for (const root of userDataDirs(projectDir)) {
    for (const sub of ['Cache/onlineMaterial', 'Presets']) {
      const dir = path.join(root, sub);
      let names = [];
      try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.textpreset')); } catch { continue; }
      for (const n of names) {
        try {
          const preset = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
          if (preset?.name && preset.style && !seen.has(preset.name)) seen.set(preset.name, preset);
        } catch { /* a half-written or foreign file is not a preset */ }
      }
    }
  }
  return [...seen.values()];
}

const presetFont = (preset) => preset.resources?.find((r) => r.panel === 'fonts')?.file_path ?? '';

function presetLine(p) {
  const st = p.style;
  return [`"${p.name}"`, st.font_name || path.basename(presetFont(p)), st.color, st.font_size ? `cỡ ${st.font_size}` : '',
    st.border_item_checked ? `viền ${st.border_color}` : '', st.shadow_checked ? `bóng ${st.shadow_color}` : '',
    p.content ? `chữ mẫu "${String(p.content).replace(/\s+/g, ' ').slice(0, 40)}"` : ''].filter(Boolean).join(' · ');
}

// A preset as CapCut saved it, mapped onto the same style fields the order builder writes and CapCut opens.
export function applyPreset(data, refs, preset, { keepPosition = false } = {}) {
  const st = preset?.style;
  if (!st) throw new DraftError('Preset không có phần style.');
  const font = presetFont(preset).replaceAll('\\', '/');
  const notes = [];
  if (font && !fs.existsSync(font)) notes.push(`Máy này chưa có font của preset (${st.font_name || font}), giữ font cũ.`);
  const useFont = font && fs.existsSync(font) ? font : null;
  const fontRes = preset.resources?.find((r) => r.panel === 'fonts');
  const color = /^#[0-9a-f]{6}$/i.test(st.color ?? '') ? st.color.toUpperCase() : null;
  const alpha = (st.text_alpha ?? 1) * (st.global_alpha ?? 1);
  const segs = textSegments(data, refs);
  for (const seg of segs) {
    const { mat, content } = textMaterial(data, seg);
    for (const s of content.styles ?? []) {
      if (color) s.fill = { alpha, content: { render_type: 'solid', solid: { color: rgb(color), alpha } } };
      if (st.font_size > 0) s.size = st.font_size;
      if (useFont) s.font = { ...s.font, id: '', path: useFont };
      if (st.border_item_checked && /^#[0-9a-f]{6}$/i.test(st.border_color ?? '')) {
        s.strokes = [{ content: { render_type: 'solid', solid: { color: rgb(st.border_color) } }, mode: 0, width: st.border_width || 0.06 }];
      } else delete s.strokes;
      if (st.shadow_checked) {
        s.shadows = [{
          thickness_projection_distance: 0, diffuse: 0.025, angle: st.shadow_angle ?? -45, thickness_projection_enable: false,
          content: { render_type: 'solid', solid: { color: rgb(/^#[0-9a-f]{6}$/i.test(st.shadow_color ?? '') ? st.shadow_color : '#000000') } },
          distance: st.shadow_distance ?? 5, thickness_projection_angle: -45, alpha: st.shadow_alpha ?? 0.75,
        }];
      } else delete s.shadows;
      if (st.has_underline) s.underline = true; else delete s.underline;
    }
    mat.content = JSON.stringify(content);
    Object.assign(mat, {
      ...(color ? { text_color: color, text_alpha: alpha } : {}),
      ...(st.font_size > 0 ? { font_size: st.font_size } : {}),
      // CapCut names downloaded fonts plain font.ttf; the title and resource id say which font it is.
      ...(useFont ? { font_path: useFont, font_id: '', font_resource_id: fontRes?.resource_id ?? '', fonts: [{ id: '', path: useFont, resource_id: fontRes?.resource_id ?? '', title: st.font_name || path.basename(useFont, path.extname(useFont)) }] } : {}),
      alignment: st.alignment ?? mat.alignment,
      letter_spacing: st.letter_spacing ?? mat.letter_spacing,
      line_spacing: st.line_spacing ?? mat.line_spacing,
      has_shadow: Boolean(st.shadow_checked),
      shadow_color: st.shadow_checked ? (st.shadow_color || '#000000') : mat.shadow_color,
      shadow_alpha: st.shadow_checked ? (st.shadow_alpha ?? 0.75) : 0,
      underline: Boolean(st.has_underline),
      italic_degree: st.italic_degree ?? mat.italic_degree,
    });
    if (st.position_size_checked && !keepPosition && seg.clip) {
      seg.clip.scale = { x: st.scale_x ?? 1, y: st.scale_y ?? 1 };
      seg.clip.transform = { x: st.transform_x ?? 0, y: st.transform_y ?? 0 };
      seg.clip.rotation = st.rotation ?? 0;
    }
  }
  if (st.frame_item_checked) notes.push('Preset có khung nền: chưa áp phần này.');
  return { count: segs.length, notes };
}

export function styleText(data, refs, { font, color, size, bgColor, bgAlpha } = {}) {
  if (font === undefined && color === undefined && size === undefined && bgColor === undefined && bgAlpha === undefined) {
    throw new DraftError('Cần ít nhất một trong --font, --color, --size, --bg-color, --bg-alpha.');
  }
  if (font !== undefined && (!/\.(ttf|otf)$/i.test(font) || !fs.existsSync(font))) throw new DraftError(`Không thấy file font ${font} (.ttf/.otf).`);
  const fill = color === undefined ? null : rgb(color);
  const bgRgb = bgColor === undefined ? null : rgb(bgColor);
  const bgA = bgAlpha === undefined ? null : Number(bgAlpha);
  if (bgA !== null && (!Number.isFinite(bgA) || bgA < 0 || bgA > 1)) throw new DraftError('--bg-alpha phải là số từ 0 đến 1.');
  const n = size === undefined ? null : Number(size);
  if (n !== null && !(n > 0)) throw new DraftError('--size phải là số > 0 (cùng đơn vị cỡ chữ hiện trong CapCut).');
  const fontPath = font === undefined ? null : path.resolve(font).replaceAll('\\', '/');
  const segs = textSegments(data, refs);
  for (const seg of segs) {
    const { mat, content } = textMaterial(data, seg);
    for (const st of content.styles ?? []) {
      if (fill) st.fill = { ...st.fill, content: { ...st.fill?.content, render_type: 'solid', solid: { ...st.fill?.content?.solid, color: fill } } };
      if (n !== null) st.size = n;
      if (fontPath) st.font = { ...st.font, id: '', path: fontPath };
    }
    mat.content = JSON.stringify(content);
    if (fill) mat.text_color = color.toUpperCase();
    if (n !== null) mat.font_size = n;
    if (fontPath) Object.assign(mat, { font_path: fontPath, font_id: '', font_resource_id: '', fonts: [] });
    if (bgRgb || bgA !== null) {
      const baseFlag = Number.isInteger(mat.check_flag) ? mat.check_flag : 39;
      if (bgRgb) mat.background_color = bgColor.toLowerCase();
      const nextAlpha = bgA !== null ? bgA : (mat.background_alpha > 0 ? mat.background_alpha : 1);
      mat.background_alpha = nextAlpha;
      mat.background_style = nextAlpha > 0 ? (mat.background_style || 1) : 0;
      mat.check_flag = nextAlpha > 0 ? (baseFlag | 16) : (baseFlag & ~16);
    }
  }
  return segs.length;
}

export function moveTrack(data, fromIdx, toIdx) {
  const tracks = data.tracks ?? [];
  const from = Number(fromIdx);
  const to = Number(toIdx);
  if (!Number.isInteger(from) || from < 0 || from >= tracks.length) throw new DraftError(`Chỉ số track nguồn không hợp lệ: ${fromIdx} (có 0..${tracks.length - 1}).`);
  if (!Number.isInteger(to) || to < 0 || to >= tracks.length) throw new DraftError(`Chỉ số track đích không hợp lệ: ${toIdx} (có 0..${tracks.length - 1}).`);
  const hasMain = tracks[0]?.type === 'video' && (tracks[0].flag ?? 0) === 0;
  if (hasMain && from === 0 && to !== 0) throw new DraftError('Không dời track chính (track 0) ra khỏi vị trí 0.');
  if (hasMain && to === 0 && from !== 0) throw new DraftError('Không dời track khác lên vị trí 0 (đang là track video chính).');
  const [moved] = tracks.splice(from, 1);
  tracks.splice(to, 0, moved);
  tracks.forEach((t, ti) => {
    for (const seg of t.segments ?? []) seg.track_render_index = ti;
  });
  return { type: moved.type, name: moved.name || '', from, to };
}

export function setTime(data, ref, { start, dur, from } = {}) {
  const { seg } = findSegment(data, ref);
  const tr = seg.target_timerange;
  if (start !== undefined) tr.start = toUs(start, '--start');
  if (dur !== undefined) {
    tr.duration = toUs(dur, '--dur');
    if (tr.duration <= 0) throw new DraftError('--dur phải > 0.');
  }
  if (seg.source_timerange) {
    if (from !== undefined) seg.source_timerange.start = toUs(from, '--from');
    seg.source_timerange.duration = Math.round(tr.duration * (seg.speed ?? 1));
    const entry = materialIndex(data).get(seg.material_id);
    const length = entry && entry.mat.type !== 'photo' ? entry.mat.duration : null;
    if (Number.isFinite(length) && length > 0 && seg.source_timerange.start + seg.source_timerange.duration > length + TOLERANCE) {
      throw new DraftError(`File nguồn chỉ dài ${sec(length)}s, không đủ cho đoạn từ ${sec(seg.source_timerange.start)}s dài ${sec(seg.source_timerange.duration)}s.`);
    }
  } else if (from !== undefined) {
    throw new DraftError('Đoạn này không có file nguồn, --from không áp dụng.');
  }
  updateDuration(data);
}

export function removeSegment(data, ref) {
  const { track, seg } = findSegment(data, ref);
  track.segments = track.segments.filter((s) => s !== seg);
  updateDuration(data);
}

const resolveRefs = (data, refs) => String(refs ?? '')
  .split(',')
  .map((r) => r.trim())
  .filter(Boolean)
  .map((r) => findSegment(data, r));

export function setVisible(data, refs, visible = false) {
  const hits = resolveRefs(data, refs);
  if (!hits.length) throw new DraftError('Cần ít nhất một mã đoạn.');
  for (const { seg } of hits) seg.visible = Boolean(visible);
  return hits.length;
}

export function setVolume(data, refs, { level, db } = {}) {
  if (level === undefined && db === undefined) throw new DraftError('Cần --level (0..10) hoặc --db (ví dụ -6, +3).');
  if (level !== undefined && db !== undefined) throw new DraftError('Chỉ truyền một trong --level hoặc --db.');
  let gain;
  if (db !== undefined) {
    const n = Number(db);
    if (!Number.isFinite(n) || n > 20) throw new DraftError('--db phải là số ≤ 20.');
    gain = n <= -60 ? 0 : Math.round((10 ** (n / 20)) * 1000) / 1000;
  } else {
    const n = Number(level);
    if (!Number.isFinite(n) || n < 0 || n > 10) throw new DraftError('--level phải là số từ 0 đến 10 (1 = mặc định, 0 = tắt tiếng).');
    gain = Math.round(n * 1000) / 1000;
  }
  const index = materialIndex(data);
  const hits = resolveRefs(data, refs);
  if (!hits.length) throw new DraftError('Cần ít nhất một mã đoạn.');
  for (const { track, seg } of hits) {
    const entry = index.get(seg.material_id);
    if ((track.type !== 'audio' && track.type !== 'video') || entry?.mat?.type === 'photo') {
      throw new DraftError(`Đoạn ${seg.id.slice(0, 8)} không có âm thanh.`);
    }
    seg.volume = gain;
    if (gain > 0) seg.last_nonzero_volume = gain;
  }
  return { count: hits.length, gain };
}

export function setTransform(data, refs, { x, y, scale, rotation, pxX, pxY } = {}) {
  if (x === undefined && y === undefined && scale === undefined && rotation === undefined && pxX === undefined && pxY === undefined) {
    throw new DraftError('Cần ít nhất một trong --x, --y, --px-x, --px-y, --scale, --rotation.');
  }
  const cc = data.canvas_config ?? {};
  const W = cc.width || 1080;
  const H = cc.height || 1920;
  const toNum = (v, flag) => {
    const n = Number(v);
    if (!Number.isFinite(n)) throw new DraftError(`${flag} phải là số hợp lệ.`);
    return n;
  };
  const nextX = x !== undefined ? toNum(x, '--x') : (pxX !== undefined ? (toNum(pxX, '--px-x') - W / 2) / (W / 2) : undefined);
  const nextY = y !== undefined ? toNum(y, '--y') : (pxY !== undefined ? (H / 2 - toNum(pxY, '--px-y')) / (H / 2) : undefined);
  const nextScale = scale !== undefined ? toNum(scale, '--scale') : undefined;
  if (nextScale !== undefined && !(nextScale > 0)) throw new DraftError('--scale phải > 0.');
  const nextRot = rotation !== undefined ? toNum(rotation, '--rotation') : undefined;

  const hits = resolveRefs(data, refs);
  if (!hits.length) throw new DraftError('Cần ít nhất một mã đoạn.');
  for (const { track, seg } of hits) {
    if (track.type === 'audio') throw new DraftError(`Đoạn âm thanh ${seg.id.slice(0, 8)} không có khung hình để đặt vị trí/phóng to.`);
    if (!seg.clip) {
      seg.clip = { alpha: 1, flip: { horizontal: false, vertical: false }, rotation: 0, scale: { x: 1, y: 1 }, transform: { x: 0, y: 0 } };
    }
    seg.clip.transform ??= { x: 0, y: 0 };
    seg.clip.scale ??= { x: 1, y: 1 };
    if (nextX !== undefined) seg.clip.transform.x = Math.round(nextX * 10000) / 10000;
    if (nextY !== undefined) seg.clip.transform.y = Math.round(nextY * 10000) / 10000;
    if (nextScale !== undefined) seg.clip.scale = { x: nextScale, y: nextScale };
    if (nextRot !== undefined) seg.clip.rotation = nextRot;
  }
  return hits.length;
}

export function setSpeed(data, ref, speedVal, { keepDuration = false } = {}) {
  const sp = Number(speedVal);
  if (!Number.isFinite(sp) || sp < 0.1 || sp > 100) throw new DraftError('Tốc độ phải là số từ 0.1 đến 100.');
  const { seg } = findSegment(data, ref);
  const index = materialIndex(data);
  const entry = index.get(seg.material_id);
  if (!seg.source_timerange || entry?.mat?.type === 'photo') {
    throw new DraftError(`Đoạn ${seg.id.slice(0, 8)} không hỗ trợ đổi tốc độ (chỉ áp dụng cho video/âm thanh).`);
  }
  const tr = seg.target_timerange;
  const sr = seg.source_timerange;
  if (keepDuration) {
    const needed = Math.max(1, Math.round(tr.duration * sp));
    const length = entry?.mat?.duration;
    if (Number.isFinite(length) && length > 0 && sr.start + needed > length + TOLERANCE) {
      throw new DraftError(`File nguồn chỉ dài ${sec(length)}s, không đủ để giữ thời lượng ${sec(tr.duration)}s ở tốc độ ${sp}x.`);
    }
    sr.duration = needed;
  } else {
    tr.duration = Math.max(1, Math.round(sr.duration / sp));
  }
  seg.speed = sp;
  // Update or attach dedicated speed material (clone if shared with another segment).
  const speedRefs = (seg.extra_material_refs ?? []).filter((id) => index.get(id)?.key === 'speeds');
  if (speedRefs.length) {
    const speedId = speedRefs[0];
    const shared = allSegments(data).filter((s) => (s.extra_material_refs ?? []).includes(speedId)).length > 1;
    if (shared) {
      const mat = copyMaterial(data, index.get(speedId));
      mat.speed = sp;
      seg.extra_material_refs = seg.extra_material_refs.map((id) => (id === speedId ? mat.id : id));
    } else {
      index.get(speedId).mat.speed = sp;
    }
  } else {
    const mat = { curve_speed: null, id: newId(), mode: 0, speed: sp, type: 'speed' };
    (data.materials.speeds ??= []).push(mat);
    (seg.extra_material_refs ??= []).push(mat.id);
  }
  updateDuration(data);
  return { id: seg.id.slice(0, 8), speed: sp, durationSec: sec(tr.duration) };
}

export function splitSegment(data, ref, atSec) {
  const atUs = toUs(atSec, '--at');
  const { track, seg } = findSegment(data, ref);
  const start = seg.target_timerange.start;
  const dur = seg.target_timerange.duration;
  const end = start + dur;
  if (atUs <= start + TOLERANCE || atUs >= end - TOLERANCE) {
    throw new DraftError(`Mốc cắt ${sec(atUs)}s phải nằm giữa đoạn ${seg.id.slice(0, 8)} (${sec(start)}–${sec(end)}s).`);
  }
  const leftDur = atUs - start;
  const rightDur = end - atUs;
  const index = materialIndex(data);
  const right = structuredClone(seg);
  right.id = newId();
  const cloneRef = (id) => {
    const entry = index.get(id);
    if (!entry) throw new DraftError(`Đoạn ${ref} tham chiếu material ${id} không tồn tại.`);
    return copyMaterial(data, entry).id;
  };
  right.material_id = cloneRef(seg.material_id);
  right.extra_material_refs = (seg.extra_material_refs ?? []).map(cloneRef);

  // Transitions live at the tail of a clip: keep on right half, drop from left half.
  seg.extra_material_refs = (seg.extra_material_refs ?? []).filter((id) => index.get(id)?.key !== 'transitions');

  seg.target_timerange.duration = leftDur;
  right.target_timerange = { start: atUs, duration: rightDur };

  if (seg.source_timerange) {
    const speed = seg.speed ?? 1;
    const origSrcStart = seg.source_timerange.start;
    const origSrcDur = seg.source_timerange.duration;
    const leftSrcDur = Math.max(1, Math.min(origSrcDur - 1, Math.round(leftDur * speed)));
    seg.source_timerange.duration = leftSrcDur;
    right.source_timerange = { start: origSrcStart + leftSrcDur, duration: Math.max(1, origSrcDur - leftSrcDur) };
  }

  // Fit animations on both halves.
  const freshIndex = materialIndex(data);
  for (const id of seg.extra_material_refs ?? []) {
    const m = freshIndex.get(id)?.mat;
    if (m?.animations) fitAnimations(m, dur, leftDur);
  }
  for (const id of right.extra_material_refs ?? []) {
    const m = freshIndex.get(id)?.mat;
    if (m?.animations) fitAnimations(m, dur, rightDur);
  }

  // Partition segment keyframes cleanly if present.
  if (Array.isArray(seg.common_keyframes) && seg.common_keyframes.length) {
    const splitOffset = seg.source_timerange ? seg.source_timerange.duration : leftDur;
    for (const kf of seg.common_keyframes) {
      if (Array.isArray(kf.keyframe_list)) kf.keyframe_list = kf.keyframe_list.filter((p) => (p.time_offset ?? 0) <= splitOffset);
    }
    for (const kf of right.common_keyframes ?? []) {
      if (Array.isArray(kf.keyframe_list)) {
        kf.keyframe_list = kf.keyframe_list
          .filter((p) => (p.time_offset ?? 0) >= splitOffset)
          .map((p) => ({ ...p, id: newId(), time_offset: Math.max(0, (p.time_offset ?? 0) - splitOffset) }));
      }
    }
  }

  const idx = track.segments.indexOf(seg);
  track.segments.splice(idx + 1, 0, right);
  updateDuration(data);
  return { leftId: seg.id.slice(0, 8), rightId: right.id.slice(0, 8) };
}

export function shiftSegments(data, { after, by, track = null, type = null } = {}) {
  if (after === undefined || by === undefined) throw new DraftError('shift cần --after (giây) và --by (độ lệch giây, dương hoặc âm).');
  const afterUs = toUs(after, '--after');
  const byNum = Number(by);
  if (!Number.isFinite(byNum) || byNum === 0) throw new DraftError('--by phải là số giây khác 0.');
  const byUs = Math.round(byNum * US);
  const trackIdx = track !== null && track !== undefined && track !== '' ? Number(track) : null;
  if (trackIdx !== null && (!Number.isInteger(trackIdx) || trackIdx < 0 || trackIdx >= (data.tracks ?? []).length)) {
    throw new DraftError(`--track ${track} không hợp lệ (có ${(data.tracks ?? []).length} track).`);
  }

  const targets = [];
  (data.tracks ?? []).forEach((tr, ti) => {
    if (trackIdx !== null && ti !== trackIdx) return;
    if (type && tr.type !== type) return;
    for (const seg of tr.segments ?? []) {
      if ((seg.target_timerange?.start ?? 0) >= afterUs - TOLERANCE) targets.push(seg);
    }
  });
  for (const seg of targets) {
    if (seg.target_timerange.start + byUs < 0) {
      throw new DraftError(`Dời ${byNum}s làm đoạn ${seg.id.slice(0, 8)} (mốc ${sec(seg.target_timerange.start)}s) bị âm.`);
    }
  }
  for (const seg of targets) seg.target_timerange.start += byUs;
  updateDuration(data);
  return targets.length;
}

const CANVAS_PRESETS = {
  '9:16': [1080, 1920, '9:16'],
  '16:9': [1920, 1080, '16:9'],
  '1:1': [1080, 1080, '1:1'],
  '4:5': [1080, 1350, '4:5'],
  '3:4': [1080, 1440, '3:4'],
  '4:3': [1440, 1080, '4:3'],
};

export function setCanvas(data, spec) {
  let width; let height; let ratio;
  if (typeof spec === 'string') {
    const s = spec.trim().toLowerCase();
    if (CANVAS_PRESETS[s]) {
      [width, height, ratio] = CANVAS_PRESETS[s];
    } else {
      const m = s.match(/^(\d+)\s*[x×]\s*(\d+)$/);
      if (!m) throw new DraftError(`Khung hình "${spec}" không hợp lệ. Dùng dạng 1080x1920, 1920x1080, 9:16, 16:9, 1:1 hoặc 4:5.`);
      width = Number(m[1]);
      height = Number(m[2]);
    }
  } else if (spec && typeof spec === 'object') {
    if (spec.size) return setCanvas(data, spec.size);
    width = Number(spec.width);
    height = Number(spec.height);
    ratio = spec.ratio;
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 64 || height < 64 || width > 7680 || height > 7680) {
    throw new DraftError('Kích thước khung hình phải là số nguyên từ 64 đến 7680.');
  }
  if (!ratio) {
    const gcd = (a, b) => (b ? gcd(b, a % b) : a);
    const g = gcd(width, height);
    const rw = width / g;
    const rh = height / g;
    ratio = rw <= 21 && rh <= 21 ? `${rw}:${rh}` : (width === height ? '1:1' : width > height ? '16:9' : '9:16');
  }
  data.canvas_config = { ...data.canvas_config, width, height, ratio };
  return { width, height, ratio };
}

export function runBatch(data, rawOps, { projectDir = null, probe = probeMedia } = {}) {
  const ops = Array.isArray(rawOps) ? rawOps : rawOps?.ops;
  if (!Array.isArray(ops) || !ops.length) throw new DraftError('File batch cần mảng thao tác (hoặc { "ops": [...] }) không rỗng.');
  const vars = new Map();
  const resolveRef = (val) => {
    if (val === undefined || val === null) return val;
    return String(val).split(',').map((part) => {
      const t = part.trim();
      if (t.startsWith('$')) {
        const key = t.slice(1);
        if (!vars.has(key)) throw new DraftError(`Không thấy biến "${t}" (chưa được gán bằng "as" ở bước trước).`);
        return vars.get(key);
      }
      return t;
    }).join(',');
  };
  const log = [];
  const srcCache = new Map();
  const loadSrc = (from) => {
    if (!from) return null;
    if (!projectDir) throw new DraftError('Không có thư mục project để mở --from.');
    if (!srcCache.has(from)) srcCache.set(from, sourceProject(projectDir, from));
    return srcCache.get(from);
  };
  let presetsCache = null;

  ops.forEach((item, idx) => {
    const step = idx + 1;
    const op = String(item?.op ?? '').trim().toLowerCase();
    try {
      if (op === 'canvas') {
        const r = setCanvas(data, item.size ?? { width: item.width, height: item.height, ratio: item.ratio });
        log.push(`#${step} canvas ${r.width}x${r.height} (${r.ratio})`);
      } else if (op === 'text') {
        const id = resolveRef(item.id);
        setText(data, id, item.text);
        log.push(`#${step} text ${id}`);
      } else if (op === 'style') {
        const id = resolveRef(item.id);
        const n = styleText(data, id, {
          font: item.font,
          color: item.color,
          size: item.size,
          bgColor: item.bgColor ?? item.bg_color,
          bgAlpha: item.bgAlpha ?? item.bg_alpha,
        });
        log.push(`#${step} style ${n} đoạn`);
      } else if (op === 'move-track' || op === 'movetrack') {
        const r = moveTrack(data, item.from, item.to);
        log.push(`#${step} move-track ${r.type} ${r.from} → ${r.to}`);
      } else if (op === 'time') {
        const id = resolveRef(item.id);
        setTime(data, id, { start: item.start, dur: item.dur, from: item.from });
        log.push(`#${step} time ${id}`);
      } else if (op === 'hide') {
        const id = resolveRef(item.id);
        const visible = item.show !== undefined ? Boolean(item.show) : (item.visible !== undefined ? Boolean(item.visible) : false);
        const n = setVisible(data, id, visible);
        log.push(`#${step} ${visible ? 'show' : 'hide'} ${n} đoạn`);
      } else if (op === 'volume') {
        const id = resolveRef(item.id);
        const r = setVolume(data, id, { level: item.level ?? item.volume, db: item.db });
        log.push(`#${step} volume ${r.count} đoạn → ${r.gain}`);
      } else if (op === 'transform') {
        const id = resolveRef(item.id);
        const n = setTransform(data, id, { x: item.x, y: item.y, scale: item.scale, rotation: item.rotation, pxX: item.pxX ?? item.px_x, pxY: item.pxY ?? item.px_y });
        log.push(`#${step} transform ${n} đoạn`);
      } else if (op === 'speed') {
        const id = resolveRef(item.id);
        const r = setSpeed(data, id, item.speed, { keepDuration: Boolean(item.keepDur ?? item.keepDuration) });
        log.push(`#${step} speed ${r.id} → ${r.speed}x (${r.durationSec}s)`);
      } else if (op === 'split') {
        const id = resolveRef(item.id);
        const r = splitSegment(data, id, item.at);
        if (item.as) vars.set(String(item.as), r.rightId);
        log.push(`#${step} split ${r.leftId} | ${r.rightId}`);
      } else if (op === 'shift') {
        const n = shiftSegments(data, { after: item.after, by: item.by, track: item.track, type: item.type });
        log.push(`#${step} shift ${n} đoạn (${item.by > 0 ? '+' : ''}${item.by}s)`);
      } else if (op === 'delete') {
        const id = resolveRef(item.id);
        removeSegment(data, id);
        log.push(`#${step} delete ${id}`);
      } else if (op === 'clone') {
        const r = cloneSegment(data, loadSrc(item.from), resolveRef(item.id), { start: item.start, dur: item.dur, text: item.text });
        if (item.as) vars.set(String(item.as), r.id);
        log.push(`#${step} clone → ${r.id}${r.notes.length ? ` — ${r.notes.join(' ')}` : ''}`);
      } else if (op === 'transition' || op === 'animation') {
        const msg = attachFrom(data, loadSrc(item.from), resolveRef(item.id), resolveRef(item.sample), op);
        log.push(`#${step} ${msg}`);
      } else if (op === 'preset') {
        if (!projectDir) throw new DraftError('Không có thư mục project để tìm preset.');
        presetsCache ??= textPresets(projectDir);
        const want = String(item.name ?? '').trim().toLowerCase();
        const preset = presetsCache.find((p) => p.name.toLowerCase() === want);
        if (!preset) throw new DraftError(`Không có preset "${item.name}".`);
        const r = applyPreset(data, resolveRef(item.id), preset, { keepPosition: Boolean(item.keepPosition ?? item.keep_position) });
        log.push(`#${step} preset "${preset.name}" (${r.count} đoạn)${r.notes.length ? ` — ${r.notes.join(' ')}` : ''}`);
      } else if (op === 'add') {
        const n = addTracks(data, item.plan ?? item, probe);
        log.push(`#${step} add ${n} track`);
      } else {
        throw new DraftError(`Thao tác "${op}" không được hỗ trợ.`);
      }
    } catch (err) {
      throw new DraftError(`Bước ${step} (${op || '?'}): ${err.message}`);
    }
  });
  return { count: ops.length, log };
}

// The system's own CapCut transitions and text animations, so the core works with no skill installed.
const DEFAULT_EFFECT_TEMPLATE = path.join(APP_ROOT, 'assets', 'shared', 'capcut', 'tpl.json');

// Collect reusable transitions and text animations already present in the target draft (matched case-insensitively by name).
function draftEffectCatalog(data) {
  const index = materialIndex(data);
  const transitions = new Map();
  const textAnims = new Map();
  for (const m of data.materials?.transitions ?? []) {
    if (m?.name && !transitions.has(m.name.trim().toLowerCase())) transitions.set(m.name.trim().toLowerCase(), m);
  }
  for (const track of data.tracks ?? []) {
    if (track.type !== 'text') continue;
    for (const seg of track.segments ?? []) {
      for (const ref of seg.extra_material_refs ?? []) {
        const entry = index.get(ref);
        if (entry?.key !== 'material_animations') continue;
        for (const a of entry.mat.animations ?? []) {
          const key = a?.name?.trim().toLowerCase();
          const kind = a?.type || 'in';
          if (key && !textAnims.has(`${kind}:${key}`)) textAnims.set(`${kind}:${key}`, a);
        }
      }
    }
  }
  return { transitions, textAnims };
}

// New layers are built by the same builder as orders, then moved over: CapCut gets segments shaped exactly like the ones it already opens.
// withFx keeps the adjust and effect tracks the plan's grade and effects build: a whole edit applied to a project needs them.
export function addTracks(data, plan, probe = probeMedia, { withFx = false } = {}) {
  const tracks = plan?.tracks;
  if (!Array.isArray(tracks) || !tracks.length) throw new DraftError('plan cần "tracks".');
  const bad = tracks.filter((t) => !ADDABLE.has(t.type));
  if (bad.length) throw new DraftError(`Lệnh add chỉ thêm track text, audio, image, video (không thêm được: ${bad.map((t) => t.type).join(', ')}).`);
  const empty = tracks.findIndex((t) => !Array.isArray(t.items) || !t.items.length);
  if (empty !== -1) throw new DraftError(`Plan có lỗi:\n- track ${empty} (${tracks[empty].name || tracks[empty].type}): chưa có item`);

  const cc = data.canvas_config ?? {};
  const { transitions: draftTrans, textAnims: draftAnims } = draftEffectCatalog(data);
  const pendingTrans = new Map(); // `${trackIdx}:${sortedItemIdx}` -> { mat, dur }
  const pendingAnims = new Map(); // `${trackIdx}:${sortedItemIdx}` -> [{ anim, kind, ownDur }]
  let needsTransitionTpl = false;

  const preparedTracks = tracks.map((track, ti) => {
    const sorted = [...track.items].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    const items = sorted.map((raw, ii) => {
      const item = { ...raw };
      if (track.type === 'video' && item.transition) {
        const tName = typeof item.transition === 'string' ? item.transition : item.transition.name;
        const tDur = typeof item.transition === 'object' ? item.transition.dur : undefined;
        const hit = tName ? draftTrans.get(String(tName).trim().toLowerCase()) : null;
        if (hit) {
          pendingTrans.set(`${ti}:${ii}`, { mat: hit, dur: tDur });
          delete item.transition;
        } else {
          needsTransitionTpl = true;
        }
      } else if (track.type === 'text') {
        const picked = [];
        for (const [key, ownKey] of [['in', 'inDur'], ['out', 'outDur'], ['loop', null]]) {
          const val = item[key];
          if (!val) continue;
          const hit = draftAnims.get(`${key}:${String(val).trim().toLowerCase()}`);
          if (hit) {
            picked.push({ anim: hit, kind: key, ownDur: ownKey ? item[ownKey] : undefined });
            delete item[key];
          }
        }
        if (picked.length) pendingAnims.set(`${ti}:${ii}`, picked);
      }
      return item;
    });
    return { ...track, items, _ti: ti };
  });

  const full = { ...plan, canvas: [cc.width, cc.height], tracks: preparedTracks };
  if (!full.template && needsTransitionTpl && fs.existsSync(DEFAULT_EFFECT_TEMPLATE)) {
    full.template = DEFAULT_EFFECT_TEMPLATE;
    if (full.grade === true) full.grade = false; // its grade values are one style's own look
  }
  const { plan: mapped } = forCapcut(full);
  const errors = validatePlan(mapped, probe);
  if (errors.length) throw new DraftError(`Plan có lỗi:\n${errors.map((e) => `- ${e}`).join('\n')}`);
  // If the draft has no populated video track yet and the first added track is video, let it become the real main track (flag 0)
  // instead of leaving an empty main track and pushing A-roll onto an overlay (flag 2).
  const hasMainVideo = (data.tracks ?? []).some((t) => t.type === 'video' && (t.segments?.length ?? 0) > 0);
  const promoteMain = !hasMainVideo && mapped.tracks[0]?.type === 'video';
  if (promoteMain && data.tracks?.[0]?.type === 'video' && !(data.tracks[0].segments?.length)) {
    data.tracks.shift();
  }
  const mini = buildDraft(
    promoteMain ? mapped : { ...mapped, tracks: [{ type: 'video', items: [] }, ...mapped.tracks] },
    probe,
  );
  const index = materialIndex(mini);
  let addedIdx = 0;
  let placedMain = false;
  for (const track of mini.tracks) {
    const isFx = track.type === 'adjust' || track.type === 'effect';
    if ((isFx && !withFx) || !track.segments.length) continue;
    const isPromotedMain = promoteMain && !placedMain && track.type === 'video';
    // Grade and effect tracks come from plan-level settings, not from a plan track, so they do not advance the plan's track count.
    const srcTrackIdx = isFx ? -1 : (mapped.tracks[addedIdx]?._ti ?? addedIdx);
    if (!isFx) addedIdx += 1;
    track.segments.forEach((seg, ii) => {
      for (const id of [seg.material_id, ...(seg.extra_material_refs ?? [])]) {
        const entry = index.get(id);
        if (!entry) continue;
        index.delete(id);
        (data.materials[entry.key] ??= []).push(entry.mat);
      }
      const pTrans = pendingTrans.get(`${srcTrackIdx}:${ii}`);
      if (pTrans) {
        const trMat = structuredClone(pTrans.mat);
        trMat.id = newId();
        if (typeof pTrans.dur === 'number' && Number.isFinite(pTrans.dur) && pTrans.dur > 0) {
          trMat.duration = Math.max(100_000, Math.round(pTrans.dur * 10) * 100_000);
        }
        (data.materials.transitions ??= []).push(trMat);
        (seg.extra_material_refs ??= []).push(trMat.id);
      }
      const pAnims = pendingAnims.get(`${srcTrackIdx}:${ii}`);
      if (pAnims?.length) {
        const trDur = seg.target_timerange.duration;
        const built = pAnims.map(({ anim, kind, ownDur }) => {
          const a = structuredClone(anim);
          a.start = 0;
          const share = kind === 'loop' ? 1.0 : kind === 'out' ? 0.3 : 0.5;
          a.duration = share >= 1
            ? trDur
            : Math.floor(Math.min(typeof ownDur === 'number' && ownDur > 0 ? Math.round(ownDur * US) : a.duration, trDur * share));
          return a;
        });
        const existingHolderId = (seg.extra_material_refs ?? []).find((id) => (data.materials.material_animations ?? []).some((m) => m.id === id));
        if (existingHolderId) {
          const holder = data.materials.material_animations.find((m) => m.id === existingHolderId);
          holder.animations.push(...built);
        } else {
          const holder = { id: newId(), multi_language_current: 'none', type: 'sticker_animation', animations: built };
          (data.materials.material_animations ??= []).push(holder);
          (seg.extra_material_refs ??= []).push(holder.id);
        }
      }
    });
    if (isPromotedMain) {
      data.tracks.unshift(track);
      placedMain = true;
    } else {
      data.tracks.push(track);
    }
  }
  data.tracks.forEach((t, ti) => {
    for (const seg of t.segments ?? []) seg.track_render_index = ti;
  });
  updateDuration(data);
  return tracks.length;
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// CapCut keeps identical copies of the timeline (root, Timelines/<id>/, template-2.tmp) and may open any of them.
export function syncCopies(projectDir) {
  const file = findDraftFile(projectDir);
  if (!file || isEncryptedDraft(file)) return [];
  const text = fs.readFileSync(file, 'utf8');
  let id = null;
  try { id = JSON.parse(text).id; } catch { return []; }
  const targets = [...DRAFT_FILES, 'template-2.tmp'].map((n) => path.join(projectDir, n));
  if (id) targets.push(...[...DRAFT_FILES, 'template-2.tmp'].map((n) => path.join(projectDir, 'Timelines', String(id), n)));
  const written = [];
  for (const target of targets) {
    if (path.resolve(target) === path.resolve(file) || !fs.existsSync(target)) continue;
    if (fs.readFileSync(target, 'utf8') === text) continue;
    writeAtomic(target, text);
    written.push(path.relative(projectDir, target));
  }
  return written;
}

export function writeDraft(projectDir, file, data) {
  writeAtomic(file, JSON.stringify(data));
  return syncCopies(projectDir);
}
