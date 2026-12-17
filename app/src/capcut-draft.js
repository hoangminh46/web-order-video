// Reads, checks and edits a CapCut project that already exists (one the editor made, or an order's installed project).
// capcut.js builds projects from plan.json; this file changes existing ones in place without rebuilding them.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDraft, probeMedia, validatePlan } from './capcut.js';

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

// Position (CapCut units: x = px/(W/2), y = -px/(H/2)), zoom and keyframes: what editors most often retouch by hand.
function pose(seg) {
  const out = [];
  const { x = 0, y = 0 } = seg.clip?.transform ?? {};
  if (Math.abs(x) > 1e-3 || Math.abs(y) > 1e-3) out.push(`vị trí ${num(x)},${num(y)}`);
  const scale = seg.clip?.scale?.x ?? 1;
  if (Math.abs(scale - 1) > 1e-3) out.push(`phóng ${num(scale)}`);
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
  if (fs.existsSync(full)) return full;
  const nfc = full.normalize('NFC');
  if (nfc !== full && fs.existsSync(nfc)) return nfc;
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
function mediaPanel(projectDir, data) {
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

export function styleText(data, refs, { font, color, size } = {}) {
  if (font === undefined && color === undefined && size === undefined) throw new DraftError('Cần ít nhất một trong --font, --color, --size.');
  if (font !== undefined && (!/\.(ttf|otf)$/i.test(font) || !fs.existsSync(font))) throw new DraftError(`Không thấy file font ${font} (.ttf/.otf).`);
  const fill = color === undefined ? null : rgb(color);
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
  if (bad.length) throw new DraftError(`Lệnh add chỉ thêm track text, audio, image, video (không thêm được: ${bad.map((t) => t.type).join(', ')}).`);
  const cc = data.canvas_config ?? {};
  const full = { ...plan, canvas: [cc.width, cc.height] };
  const errors = validatePlan(full, probe);
  if (errors.length) throw new DraftError(`Plan có lỗi:\n${errors.map((e) => `- ${e}`).join('\n')}`);
  // An empty first video track takes the main-track slot, so added clips stay overlays (no gap fillers, flag 2).
  const mini = buildDraft({ ...full, tracks: [{ type: 'video', items: [] }, ...tracks] }, probe);
  const index = materialIndex(mini);
  for (const track of mini.tracks) {
    if (track.type === 'adjust' || track.type === 'effect' || !track.segments.length) continue;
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
