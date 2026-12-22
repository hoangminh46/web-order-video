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

// Timeline pictures, made once per file version and kept on disk: a waveform (100 peaks/s, 0-255) and a strip of frames.
const making = new Map();
function cached(file, cacheDir, ext, make) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return Promise.resolve(null);
  }
  const out = path.join(cacheDir, `${sha(`${path.resolve(file)}|${st.size}|${st.mtimeMs}`).slice(0, 24)}${ext}`);
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (!making.has(out)) {
    fs.mkdirSync(cacheDir, { recursive: true });
    const part = `${out}.part${ext}`;
    making.set(out, make(part).then(() => (fs.renameSync(part, out), out), () => null).finally(() => making.delete(out)));
  }
  return making.get(out);
}

const run = (args, opts = {}) => new Promise((ok, fail) => {
  execFile('ffmpeg', ['-v', 'error', '-y', ...args], { windowsHide: true, timeout: 120_000, maxBuffer: 256 << 20, encoding: 'buffer', ...opts }, (err, out) => (err ? fail(err) : ok(out)));
});

export const PEAKS_PER_SEC = 100;
export function peaks(file, cacheDir) {
  return cached(file, cacheDir, '.peaks', async (part) => {
    const pcm = await run(['-i', file, '-vn', '-ac', '1', '-ar', String(PEAKS_PER_SEC * 40), '-f', 's16le', 'pipe:1']);
    const n = Math.floor(pcm.length / 2);
    const out = new Uint8Array(Math.ceil(n / 40));
    let top = 1;
    const raw = new Float32Array(out.length);
    for (let i = 0; i < n; i++) {
      const v = Math.abs(pcm.readInt16LE(i * 2));
      const j = (i / 40) | 0;
      if (v > raw[j]) raw[j] = v;
      if (v > top) top = v;
    }
    // Scaled to the file's own loudest point, so a quiet SFX still shows its shape.
    for (let j = 0; j < out.length; j++) out[j] = Math.round((raw[j] / top) * 255);
    fs.writeFileSync(part, out);
  });
}

export const STRIP_H = 72;
const STRIP_MAX = 600;
/** One row of frames spread evenly over the video; the frame count is ceil(duration), at most STRIP_MAX. */
export async function strip(file, cacheDir) {
  const dur = (await probe(file))?.dur;
  if (!dur) return null;
  const frames = Math.min(STRIP_MAX, Math.max(1, Math.ceil(dur)));
  const out = await cached(file, cacheDir, '.jpg', (part) => run(['-i', file, '-an', '-frames:v', '1', '-vf', `fps=${frames}/${dur},scale=-2:${STRIP_H},tile=${frames}x1`, '-q:v', '5', part]));
  return out && { file: out, frames, dur };
}

/** A small still of a video (at 0.5s, as the library tiles showed), so the library needs no <video> per file. */
export async function poster(file, cacheDir) {
  const dur = (await probe(file))?.dur;
  if (!dur) return null;
  const at = Math.min(0.5, dur / 2).toFixed(3);
  return cached(file, cacheDir, '.poster.jpg', (part) => run(['-ss', at, '-i', file, '-an', '-frames:v', '1', '-vf', 'scale=w=320:h=320:force_original_aspect_ratio=decrease', '-q:v', '4', part]));
}

// The same limits preprocess uses for "heavy" footage (scripts/preprocess/run.py: needs_edit_proxy); keep them in step.
const MAX_SHORT_SIDE = 1080;
const MAX_LONG_SIDE = 1920;
const MAX_FPS = 31;
const HEAVY_BITRATE_BPS = 20_000_000;

// HDR10 / Dolby Vision (PQ) and iPhone HDR (HLG) look grey on SDR screens; keep in step with run.py HDR_TRANSFERS / hdr_to_sdr.
const HDR_TRANSFERS = new Set(['smpte2084', 'arib-std-b67']);
const hdrToSdr = (transfer) => `zscale=tin=${transfer}:pin=bt2020:min=bt2020nc:t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,`
  + 'tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,';
let zscale;
const hasZscale = () => (zscale ??= new Promise((ok) => {
  execFile('ffmpeg', ['-hide_banner', '-filters'], { windowsHide: true, timeout: 20_000, maxBuffer: 8 << 20 }, (err, out) => ok(!err && / zscale /.test(out)));
}));

const videoStream = (file, entries) => new Promise((ok) => {
  execFile('ffprobe', ['-v', 'error', '-show_entries', entries, '-of', 'json', file], { windowsHide: true, timeout: 20_000 }, (err, out) => {
    try {
      ok(err ? null : JSON.parse(out));
    } catch {
      ok(null);
    }
  });
});

const fpsOf = (r) => {
  const [a, b] = String(r ?? '').split('/').map(Number);
  return b ? a / b : Number(a) || 0;
};

/** True when a video is over 1080p, 30fps or 20Mbps, not 8-bit 4:2:0, or HDR: slow to scrub or wrong colours in the editor. */
export async function isHeavyVideo(file) {
  const j = await videoStream(file, 'format=bit_rate:stream=codec_type,pix_fmt,width,height,bit_rate,r_frame_rate,avg_frame_rate,color_transfer');
  const v = j?.streams?.find((s) => s.codec_type === 'video');
  if (!v?.width || !v?.height) return false;
  if (HDR_TRANSFERS.has(String(v.color_transfer ?? '').toLowerCase())) return true;
  const pix = String(v.pix_fmt ?? '').toLowerCase();
  if (['422', '444', '10', '12', '16'].some((t) => pix.includes(t))) return true;
  if (Math.min(v.width, v.height) > MAX_SHORT_SIDE || Math.max(v.width, v.height) > MAX_LONG_SIDE) return true;
  if ((fpsOf(v.avg_frame_rate) || fpsOf(v.r_frame_rate)) > MAX_FPS) return true;
  return Number(v.bit_rate || j.format?.bit_rate || 0) > HEAVY_BITRATE_BPS;
}

/**
 * Writes a heavy video as 1080p 30fps 8-bit H.264 with a keyframe every second (as preprocess does), so it scrubs
 * smoothly; hardware encoder first (VideoToolbox on macOS, NVENC on Windows/Linux), then libx264. HDR is tone-mapped to SDR.
 */
export async function toEditMp4(src, out) {
  const v = (await videoStream(src, 'stream=codec_type,color_transfer'))?.streams?.find((s) => s.codec_type === 'video');
  const transfer = String(v?.color_transfer ?? '').toLowerCase();
  const hdr = HDR_TRANSFERS.has(transfer) && await hasZscale();
  const tags = hdr ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'] : [];
  const vf = `${hdr ? hdrToSdr(transfer) : ''}fps=30,scale='if(gte(ih,iw),min(${MAX_SHORT_SIDE},iw),min(${MAX_LONG_SIDE},iw))':'if(gte(ih,iw),min(${MAX_LONG_SIDE},ih),min(${MAX_SHORT_SIDE},ih))':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`;
  const hw = process.platform === 'darwin'
    ? ['-c:v', 'h264_videotoolbox', '-b:v', '8M']
    : ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '21'];
  let last;
  for (const vcodec of [hw, ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20']]) {
    try {
      await run(['-i', src, '-vf', vf, '-pix_fmt', 'yuv420p', ...vcodec, ...tags, '-g', '30', '-keyint_min', '30', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-f', 'mp4', out], { timeout: 0 });
      return;
    } catch (err) {
      last = err;
      fs.rmSync(out, { force: true });
    }
  }
  throw last;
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
      video: [['Hoạt họa AI', path.join(dir, 'work', 'motion_media')], ['Video của order', path.join(dir, 'work', 'edit_media')], ['Lấy từ kho', path.join(dir, 'work', 'editor_media')], ['File gốc', path.join(dir, 'input')]],
      image: [['Ảnh của style', asset('el')], ['Ảnh của order', path.join(dir, 'input')], ['Logo dùng chung', path.join(SHARED_ASSETS, 'logos')], ['Sticker dùng chung', path.join(SHARED_ASSETS, 'stickers')], ['Lấy từ kho', path.join(dir, 'work', 'editor_media')]],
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
        for (const k of ['from', 'x', 'y', 'size', 'width', 'scale', 'opacity', 'volume', 'fadeIn', 'fadeOut', 'inDur', 'outDur', 'tracking', 'punch', 'rotate']) num(it[k], k);
        if (it.textCase !== undefined && !['upper', 'lower', 'title'].includes(it.textCase)) throw new Error('Kiểu chữ hoa/thường không hợp lệ.');
        if (it.transparent !== undefined && typeof it.transparent !== 'boolean') throw new Error('Thuộc tính nền trong suốt không hợp lệ.');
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
