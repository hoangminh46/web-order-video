// Server side of the web editor: what it may load (media library, durations), and checks on the plan it saves.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SHARED_ASSETS = path.join(APP_ROOT, 'assets', 'shared');

export const EXT = {
  video: new Set(['.mp4', '.mov', '.m4v', '.webm']),
  image: new Set(['.png', '.jpg', '.jpeg', '.webp']),
  audio: new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg']),
  font: new Set(['.ttf', '.otf']),
};
const kindOf = (file) => Object.keys(EXT).find((k) => EXT[k].has(path.extname(file).toLowerCase())) ?? null;
const TRACK_TYPES = new Set(['video', 'image', 'text', 'audio']);

export const sha = (buf) => createHash('sha256').update(buf).digest('hex');
export const inside = (root, file) => {
  const rel = path.relative(path.resolve(root), path.resolve(file));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

function walk(dir, kind, depth = 3) {
  if (!dir || !fs.existsSync(dir) || depth < 0) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('.')) return [];
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return walk(full, kind, depth - 1);
    return e.isFile() && kindOf(e.name) === kind ? [full] : [];
  });
}

// ffprobe once per file version; durations let the editor stop a clip at the end of its source.
const probes = new Map();
export function probe(file) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return Promise.resolve(null);
  }
  const key = `${file}|${st.size}|${st.mtimeMs}`;
  if (!probes.has(key)) {
    probes.set(key, new Promise((ok) => {
      execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=width,height', '-of', 'json', file], { windowsHide: true, timeout: 20_000 }, (err, out) => {
        if (err) return ok(null);
        try {
          const j = JSON.parse(out);
          const v = (j.streams ?? []).find((s) => s.width);
          ok({ dur: Number(j.format?.duration) || null, w: v?.width ?? null, h: v?.height ?? null });
        } catch {
          ok(null);
        }
      });
    }));
  }
  return probes.get(key);
}

async function probeAll(files, parallel = 8) {
  const out = new Map();
  const queue = [...new Set(files)];
  await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, async () => {
    while (queue.length) {
      const f = queue.shift();
      out.set(f, await probe(f));
    }
  }));
  return out;
}

/** Every media file path a plan uses (item files and fonts, the default font). */
export function planFiles(plan) {
  const files = [];
  if (typeof plan?.font === 'string') files.push(plan.font);
  for (const t of plan?.tracks ?? []) for (const it of t.items ?? []) {
    if (typeof it.file === 'string') files.push(it.file);
    if (typeof it.font === 'string') files.push(it.font);
    for (const r of Array.isArray(it.runs) ? it.runs : []) if (typeof r?.font === 'string') files.push(r.font);
  }
  return files.map((f) => path.resolve(f));
}

export function createEditor({ config, skillDirOf, libraryRoot }) {
  const orderDir = (id) => path.join(config.dataDir, 'orders', String(id));

  /** Folders whose media the editor offers, by kind. */
  function sources(order) {
    const dir = orderDir(order.id);
    const skill = skillDirOf(order);
    const asset = (sub) => (skill ? path.join(skill, 'assets', sub) : null);
    return {
      video: [['Video của order', path.join(dir, 'work', 'edit_media')], ['Lấy từ kho', path.join(dir, 'work', 'editor_media')], ['File gốc', path.join(dir, 'input')]],
      image: [['Ảnh của style', asset('el')], ['Ảnh của order', path.join(dir, 'input')], ['Lấy từ kho', path.join(dir, 'work', 'editor_media')]],
      sfx: [['SFX của style', asset('sfx')], ['SFX dùng chung', path.join(SHARED_ASSETS, 'sfx')]],
      music: [['Nhạc của style', asset('music')], ['Nhạc dùng chung', path.join(SHARED_ASSETS, 'music')], ['Lấy từ kho', path.join(dir, 'work', 'editor_media')]],
      font: [['Font của style', asset('fonts')], ['Font dùng chung', path.join(SHARED_ASSETS, 'fonts')]],
    };
  }
  const kindForSource = { video: 'video', image: 'image', sfx: 'audio', music: 'audio', font: 'font' };

  /** Library items of one kind: [{ group, name, path, dur, w, h }]. */
  async function library(order, kind) {
    const fileKind = kindForSource[kind];
    if (!fileKind) return [];
    let entries = sources(order)[kind].flatMap(([group, dir]) => walk(dir, fileKind).map((file) => ({ group, file })));
    if (kind === 'video') {
      // A source already normalised into edit_media is offered once, from there.
      const edited = entries.filter((e) => e.group === 'Video của order').map((e) => path.parse(e.file).name);
      entries = entries.filter((e) => e.group !== 'File gốc' || !edited.some((n) => n.endsWith(path.parse(e.file).name)));
    }
    const info = fileKind === 'font' ? new Map() : await probeAll(entries.map((e) => e.file));
    return entries.map(({ group, file }) => ({ group, name: path.basename(file), path: file, ...(info.get(file) ?? {}) }));
  }

  /** May the plan point at this file? Only the order, the app's and skills' assets, the source library, or files it already used. */
  function allowedFile(order, file, already) {
    const abs = path.resolve(file);
    if (already.has(abs)) return true;
    const roots = [orderDir(order.id), SHARED_ASSETS, config.skillsDir, libraryRoot()].filter(Boolean);
    return roots.some((r) => inside(r, abs)) && Boolean(kindOf(abs)) && fs.existsSync(abs);
  }

  /** Checks a plan sent by the editor; returns it with the server's own top-level fields kept. Throws a message. */
  function validate(order, current, incoming) {
    if (!incoming || !Array.isArray(incoming.tracks)) throw new Error('Plan không hợp lệ.');
    const already = new Set(planFiles(current));
    const num = (v, name, { min = -1e6, max = 1e6 } = {}) => {
      if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max)) throw new Error(`Giá trị ${name} không hợp lệ.`);
    };
    for (const t of incoming.tracks) {
      if (!TRACK_TYPES.has(t?.type) || !Array.isArray(t.items)) throw new Error('Track không hợp lệ.');
      for (const it of t.items) {
        if (!it || typeof it !== 'object') throw new Error('Item không hợp lệ.');
        num(it.at, 'at', { min: 0, max: 36000 });
        num(it.dur, 'dur', { min: 1 / 60, max: 36000 });
        if (it.at === undefined || it.dur === undefined) throw new Error('Item thiếu thời gian.');
        for (const k of ['from', 'x', 'y', 'size', 'width', 'scale', 'opacity', 'volume', 'fadeIn', 'fadeOut', 'inDur', 'outDur', 'tracking', 'punch']) num(it[k], k);
        num(it.speed, 'speed', { min: 0.05, max: 20 });
        if (t.type !== 'text' && typeof it.file !== 'string') throw new Error('Clip thiếu file.');
        if (it.text !== undefined && typeof it.text !== 'string') throw new Error('Chữ không hợp lệ.');
      }
    }
    for (const f of planFiles(incoming)) {
      if (!allowedFile(order, f, already)) throw new Error(`Không dùng được file: ${path.basename(f)}`);
    }
    const { tracks } = incoming;
    return { ...current, tracks };
  }

  return { sources, library, validate, allowedFile, probeAll };
}

/** A short account, for the agent, of what changed in the plan since its own last run. */
export function editSummary(before, after) {
  if (!before || !after) return '';
  const lines = [];
  const end = (p) => Math.max(0, ...(p.tracks ?? []).flatMap((t) => (t.items ?? []).map((it) => it.at + it.dur)));
  const d0 = end(before);
  const d1 = end(after);
  if (Math.abs(d0 - d1) > 0.05) lines.push(`- Độ dài video: ${d0.toFixed(2)}s → ${d1.toFixed(2)}s.`);
  const textOf = (it) => it.text ?? (it.runs ?? []).map((r) => r.text).join('');
  const key = (t, i) => `${t.type}:${t.name ?? i}`;
  const oldTracks = new Map((before.tracks ?? []).map((t, i) => [key(t, i), t]));
  const newTracks = new Map((after.tracks ?? []).map((t, i) => [key(t, i), t]));
  for (const [k, t] of newTracks) {
    const o = oldTracks.get(k);
    const name = t.name ?? t.type;
    if (!o) {
      lines.push(`- Track mới "${name}" (${t.type}, ${t.items.length} mục).`);
      continue;
    }
    if (t.type === 'text') {
      const was = o.items.map(textOf);
      const now = t.items.map(textOf);
      const gone = was.filter((x) => !now.includes(x));
      const added = now.filter((x) => !was.includes(x));
      for (const x of gone.slice(0, 8)) lines.push(`- "${name}": bỏ/sửa chữ "${x}".`);
      for (const x of added.slice(0, 8)) {
        const it = t.items.find((i) => textOf(i) === x);
        lines.push(`- "${name}": chữ "${x}" ở ${it.at.toFixed(2)}s.`);
      }
    } else {
      const sig = (it) => `${path.basename(it.file ?? '')}@${(it.from ?? 0).toFixed(2)}`;
      const was = o.items.map(sig);
      const now = t.items.map(sig);
      const gone = was.filter((x) => !now.includes(x)).length;
      const added = now.filter((x) => !was.includes(x)).length;
      const moved = t.items.filter((it) => {
        const old = o.items.find((x) => sig(x) === sig(it));
        return old && (Math.abs(old.at - it.at) > 0.02 || Math.abs(old.dur - it.dur) > 0.02);
      }).length;
      if (gone || added || moved) lines.push(`- "${name}": ${[added && `${added} clip mới/thay`, gone && `${gone} clip bỏ/cắt`, moved && `${moved} clip đổi vị trí hoặc độ dài`].filter(Boolean).join(', ')}.`);
    }
  }
  for (const [k, t] of oldTracks) if (!newTracks.has(k)) lines.push(`- Bỏ track "${t.name ?? t.type}".`);
  return lines.slice(0, 40).join('\n');
}
