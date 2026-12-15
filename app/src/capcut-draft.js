// Reads, checks and edits a CapCut project that already exists (one the editor made, or an order's installed project).
// capcut.js builds projects from plan.json; this file changes existing ones in place without rebuilding them.
import fs from 'node:fs';
import path from 'node:path';
import { buildDraft, probeMedia, validatePlan } from './capcut.js';

const DRAFT_FILES = ['draft_content.json', 'draft_info.json'];
const US = 1_000_000;
const TOLERANCE = 1000; // 1 ms: CapCut itself leaves sub-frame rounding between clips.
const ADDABLE = new Set(['text', 'audio', 'image']);

export class DraftError extends Error {}

export function findDraftFile(projectDir) {
  if (!projectDir || !fs.existsSync(projectDir)) return null;
  for (const name of DRAFT_FILES) {
    const file = path.join(projectDir, name);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
  }
  return null;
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

function describe(seg, entry) {
  if (!entry) return 'không rõ';
  const { key, mat } = entry;
  if (key === 'texts') {
    const c = parseContent(mat) ?? {};
    const st = c.styles?.[0] ?? {};
    const font = st.font?.path ? path.basename(st.font.path) : '';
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

export function timelineText(data) {
  const index = materialIndex(data);
  const cc = data.canvas_config ?? {};
  const lines = [`Khung ${cc.width}x${cc.height} · ${data.fps ?? '?'}fps · dài ${sec(data.duration ?? 0)}s · ${data.tracks?.length ?? 0} track. Track sau nằm trên track trước.`];
  let seenVideo = false;
  (data.tracks ?? []).forEach((track, ti) => {
    const main = track.type === 'video' && !seenVideo;
    if (track.type === 'video') seenVideo = true;
    lines.push(`[track ${ti}] ${track.type}${track.name ? ` "${track.name}"` : ''}${main ? ' (track chính: CapCut tự kéo các clip sát nhau, không để khoảng trống)' : ''}`);
    const segs = [...(track.segments ?? [])].sort((a, b) => a.target_timerange.start - b.target_timerange.start);
    for (const s of segs) {
      const tr = s.target_timerange;
      lines.push(`  ${s.id.slice(0, 8)}  ${sec(tr.start)}–${sec(tr.start + tr.duration)}s  ${describe(s, index.get(s.material_id))}${s.visible === false ? ' (đang ẩn)' : ''}`);
    }
  });
  return lines.join('\n');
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

export function setText(data, ref, text) {
  const { seg } = findSegment(data, ref);
  const { mat, content } = textMaterial(data, seg);
  const value = String(text ?? '');
  if (!value.trim()) throw new DraftError('Chữ mới đang trống. Muốn bỏ chữ thì dùng lệnh delete.');
  const styles = content.styles?.length ? content.styles : [];
  const notes = [];
  if (styles.length > 1) notes.push(`Đoạn ${seg.id.slice(0, 8)} có ${styles.length} kiểu định dạng, đã gộp theo kiểu của phần đầu.`);
  content.styles = styles.length ? [{ ...styles[0], range: [0, value.length] }] : [];
  content.text = value;
  mat.content = JSON.stringify(content);
  if (mat.words?.text?.length) mat.words = retimeWords(mat.words, value);
  if (mat.current_words?.text?.length) mat.current_words = retimeWords(mat.current_words, value);
  if (styles.length > 1) mat.is_rich_text = false;
  return notes;
}

export function styleText(data, refs, { font, color, size } = {}) {
  if (font === undefined && color === undefined && size === undefined) throw new DraftError('Cần ít nhất một trong --font, --color, --size.');
  if (font !== undefined && (!/\.(ttf|otf)$/i.test(font) || !fs.existsSync(font))) throw new DraftError(`Không thấy file font ${font} (.ttf/.otf).`);
  const fill = color === undefined ? null : rgb(color);
  const n = size === undefined ? null : Number(size);
  if (n !== null && !(n > 0)) throw new DraftError('--size phải là số > 0 (cùng đơn vị cỡ chữ hiện trong CapCut).');
  const fontPath = font === undefined ? null : path.resolve(font).replaceAll('\\', '/');
  const segs = refs === 'all'
    ? (data.tracks ?? []).filter((t) => t.type === 'text').flatMap((t) => t.segments ?? [])
    : String(refs).split(',').map((r) => findSegment(data, r).seg);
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
  }
  return segs.length;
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

// New layers are built by the same builder as orders, then moved over: CapCut gets segments shaped exactly like the ones it already opens.
export function addTracks(data, plan, probe = probeMedia) {
  const tracks = plan?.tracks;
  if (!Array.isArray(tracks) || !tracks.length) throw new DraftError('plan cần "tracks".');
  const bad = tracks.filter((t) => !ADDABLE.has(t.type));
  if (bad.length) throw new DraftError(`Lệnh add chỉ thêm track text, audio, image (không thêm được: ${bad.map((t) => t.type).join(', ')}).`);
  const cc = data.canvas_config ?? {};
  const full = { ...plan, canvas: [cc.width, cc.height] };
  const errors = validatePlan(full, probe);
  if (errors.length) throw new DraftError(`Plan có lỗi:\n${errors.map((e) => `- ${e}`).join('\n')}`);
  const mini = buildDraft(full, probe);
  const index = materialIndex(mini);
  for (const track of mini.tracks) {
    if (track.type === 'adjust' || track.type === 'effect') continue;
    const ti = data.tracks.length;
    for (const seg of track.segments) {
      seg.track_render_index = ti;
      for (const id of [seg.material_id, ...(seg.extra_material_refs ?? [])]) {
        const entry = index.get(id);
        if (!entry) continue;
        index.delete(id);
        (data.materials[entry.key] ??= []).push(entry.mat);
      }
    }
    data.tracks.push(track);
  }
  updateDuration(data);
  return mini.tracks.length;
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
