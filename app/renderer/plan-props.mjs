// Turns a capcut/plan.json into the props the Remotion composition draws, for the MP4 render (render.mjs)
// and for the web preview (src/app.js). File paths stay paths here; the caller maps them to URLs.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveLoop, resolveTextAnim, resolveTransition } from './src/registry.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');
export const FPS = 30;

export const planDuration = (plan) => Math.max(1 / FPS, ...plan.tracks.flatMap((t) => t.items.map((it) => it.at + it.dur)));

/** tpl.json of the skill: animation and transition lengths in seconds, grade values. */
export function readTpl(plan) {
  const tpl = { anim: {}, trans: {}, grade: {} };
  if (!plan.template || !fs.existsSync(plan.template)) return tpl;
  const raw = JSON.parse(fs.readFileSync(plan.template, 'utf8'));
  for (const [name, entry] of Object.entries(raw.anim ?? {})) {
    const a = Array.isArray(entry?.animations) ? entry.animations[0] : entry;
    if (a?.duration) tpl.anim[name] = a.duration / 1e6;
  }
  for (const [name, entry] of Object.entries(raw.trans ?? {})) if (entry?.duration) tpl.trans[name] = entry.duration / 1e6;
  for (const [name, entry] of Object.entries(raw.grade ?? {})) if (typeof entry?.value === 'number') tpl.grade[name] = entry.value;
  return tpl;
}

/** Names the renderer does not know still render (as a fade or a dip); these lines say so. */
export function planWarnings(plan) {
  const out = [];
  for (const t of plan.tracks) for (const it of t.items) {
    const trans = typeof it.transition === 'string' ? it.transition : it.transition?.name;
    if (trans && !resolveTransition(trans)) out.push(`Chuyển cảnh chưa có: "${trans}" tại ${it.at}s, dùng tối nhẹ thay thế.`);
    for (const name of [it.in, it.out]) if (name && !resolveTextAnim(name)) out.push(`Animation chưa có: "${name}" tại ${it.at}s, dùng mờ dần thay thế.`);
    if (it.loop && !resolveLoop(it.loop)) out.push(`Animation lặp chưa có: "${it.loop}" tại ${it.at}s, bỏ qua.`);
  }
  return out;
}

/** An order's plan caches in <order>/work/render_cache; any other plan in the system temp folder. */
export function cacheDirFor(planPath) {
  const planDir = path.dirname(path.resolve(planPath));
  const dir = path.basename(planDir) === 'capcut'
    ? path.join(path.dirname(planDir), 'work', 'render_cache')
    : path.join(os.tmpdir(), 'plan-render-cache');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.mts']);
const NO_BROWSER_EXT = new Set(['.mkv', '.avi', '.mts']);
const BROWSER_CODECS = new Set(['h264', 'vp8', 'vp9', 'av1']);
// HDR10 / Dolby Vision (PQ) and iPhone HDR (HLG): shown as they are on an SDR screen they look grey and washed out.
const HDR_TRANSFERS = new Set(['smpte2084', 'arib-std-b67']);

const execText = (bin, args) => new Promise((ok) => {
  execFile(bin, args, { encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 8 << 20 }, (err, out) => ok(err ? '' : out));
});
let zscale;
const hasZscale = () => (zscale ??= execText('ffmpeg', ['-hide_banner', '-filters']).then((out) => / zscale /.test(out)));

const DOWNSCALE = "fps=30,scale='if(gte(ih,iw),min(1080,iw),min(1920,iw))':'if(gte(ih,iw),min(1920,ih),min(1080,ih))':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1";
// Tone-maps to BT.709 after the downscale (4x fewer pixels). The input is named outright so a file tagged only with its transfer still converts.
const toSdr = (transfer) => `,zscale=tin=${transfer}:pin=bt2020:min=bt2020nc:t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,`
  + 'tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p';
const SDR_TAGS = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'];
// The first sound track only: iPhones add a spatial one ffmpeg may not read. A keyframe every second keeps scrubbing smooth.
const ENCODE = ['-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'];

const probed = new Map();
/**
 * ffmpeg arguments for the 1080p 30fps copy a video needs, or null when the page can draw the source itself. Needed over
 * 1080p or 30fps (4x the pixels or twice the frames drawn) and for what a browser cannot show right: HEVC, ProRes, 10-bit, 4:2:2, HDR.
 */
function copyArgs(file) {
  const ext = path.extname(file).toLowerCase();
  if (!VIDEO_EXT.has(ext)) return Promise.resolve(null);
  const st = fs.statSync(file);
  const key = `${path.resolve(file)}|${st.size}|${st.mtimeMs}`;
  if (!probed.has(key)) {
    probed.set(key, (async () => {
      const out = await execText('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,pix_fmt,color_transfer,width,height,avg_frame_rate,r_frame_rate', '-of', 'json', file]);
      const v = out && JSON.parse(out).streams?.[0];
      if (!v?.width) return null; // unreadable: leave the source as it is
      const fps = [v.avg_frame_rate, v.r_frame_rate].map((f) => { const [a, b] = String(f).split('/').map(Number); return b ? a / b : 0; }).find((f) => f > 0) ?? 0;
      const hdr = HDR_TRANSFERS.has(v.color_transfer);
      const needed = hdr || NO_BROWSER_EXT.has(ext) || !BROWSER_CODECS.has(v.codec_name) || /422|444|10|12|16/.test(v.pix_fmt ?? '')
        || Math.max(v.width, v.height) > 1920 || Math.min(v.width, v.height) > 1080 || fps > 31;
      if (!needed) return null;
      const tonemap = hdr && await hasZscale();
      return ['-vf', DOWNSCALE + (tonemap ? toSdr(v.color_transfer) : ''), ...ENCODE, ...(tonemap ? SDR_TAGS : [])];
    })());
  }
  return probed.get(key);
}

/** The copy of a video in cacheDir as { out, src, args }, made or not yet; null when the source needs none. */
async function copyOf(file, cacheDir) {
  const args = await copyArgs(file);
  if (!args) return null;
  const st = fs.statSync(file);
  const key = createHash('sha1').update(`${path.resolve(file)}|${st.size}|${st.mtimeMs}|${args.join(' ')}`).digest('hex').slice(0, 16);
  return { out: path.join(cacheDir, `${key}.mp4`), src: file, args };
}

/**
 * Tracks to draw (audio left out: it is mixed into one file) with each heavy video item pointing at its copy; the
 * plan and the sources stay as they are. `jobs` lists the copies still to make. With onlyCached, items whose copy is
 * missing keep the source. Transparent overlays always do: the copy has no alpha channel.
 */
export async function prepareTracks(plan, planPath, tpl, { onlyCached = false } = {}) {
  const cacheDir = cacheDirFor(planPath);
  const jobs = new Map();
  const processed = async (it) => {
    const copy = it.transparent ? null : await copyOf(it.file, cacheDir);
    if (!copy) return it;
    if (!fs.existsSync(copy.out)) {
      if (onlyCached) return it;
      jobs.set(copy.out, copy);
    }
    return { ...it, file: copy.out };
  };
  const tracks = await Promise.all(plan.tracks
    .filter((t) => t.type !== 'audio')
    .map(async (t) => (t.type === 'video' ? { ...t, items: await Promise.all(t.items.map(processed)) } : t)));
  return { tracks, jobs: [...jobs] };
}

/** The file a browser should play for this one: its preview copy, made now if missing, or the file itself. */
export async function playable(file, cacheDir) {
  const copy = await copyOf(file, cacheDir);
  if (!copy) return file;
  try {
    const st = fs.statSync(copy.out, { throwIfNoEntry: false });
    if (!st) await runJob(copy.out, copy);
    // Marked as in use: copies nobody opened for a week are swept (src/render-queue.js).
    else if (Date.now() - st.mtimeMs > 86_400_000) fs.utimesSync(copy.out, new Date(), new Date());
    return copy.out;
  } catch (err) {
    console.error(err.message);
    return file;
  }
}

const making = new Map(); // out -> promise, so requests for the same copy share one ffmpeg
function runJob(out, job) {
  if (!making.has(out)) making.set(out, makeCopy(out, job).finally(() => making.delete(out)));
  return making.get(out);
}

const makeCopy = (out, { src, args }) => new Promise((ok, fail) => {
  // Named by process: the server and a render may make the same copy at once.
  const part = `${out}.${process.pid}.part.mp4`;
  const p = spawn('ffmpeg', ['-v', 'error', '-y', '-i', src, ...args, part], { windowsHide: true });
  let err = '';
  p.stderr.on('data', (d) => { err += d; });
  p.on('error', fail);
  p.on('close', (code) => {
    if (code !== 0) {
      fs.rmSync(part, { force: true });
      return fail(new Error(`Xử lý ${src} lỗi: ${err.slice(-500)}`));
    }
    // Renamed only when complete, so a killed render never leaves a half file in the cache.
    try {
      fs.renameSync(part, out);
    } catch (e) {
      fs.rmSync(part, { force: true });
      if (!fs.existsSync(out)) return fail(e); // else the other process made it first and it is in use
    }
    ok();
  });
});

/** Three at a time: each ffmpeg is already multi-threaded and the server is shared. */
export async function runJobs(jobs, parallel = 3) {
  const queue = [...jobs];
  await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, async () => {
    while (queue.length) await runJob(...queue.shift());
  }));
}

/** Mixes and masters every sound of the plan into one WAV with the app's Python. Resolves to its report lines. */
export function mixAudio(planPath, wav) {
  const python = path.join(APP, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const fallbackPy = process.platform === 'win32' ? 'python' : 'python3';
  return new Promise((ok, fail) => {
    const p = spawn(fs.existsSync(python) ? python : fallbackPy, [path.join(APP, 'scripts', 'preprocess', 'mix_audio.py'), planPath, wav], {
      env: { ...process.env, PYTHONUTF8: '1' }, windowsHide: true,
    });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', fail);
    p.on('close', (code) => (code === 0 ? ok(out.trim().split(/\r?\n/).filter(Boolean)) : fail(new Error(`Trộn âm thanh lỗi: ${err.slice(-500)}`))));
  });
}

/** Composition props; urlOf turns every file path (videos, images, fonts, audio) into a URL. */
export function buildProps(plan, tracks, tpl, urlOf, audio) {
  return {
    canvas: plan.canvas,
    fps: FPS,
    durationInFrames: Math.round(planDuration(plan) * FPS),
    font: plan.font ? urlOf(plan.font) : undefined,
    grade: plan.grade,
    tpl,
    audio: audio ? urlOf(audio) : null,
    tracks: tracks.map((t) => ({
      ...t,
      items: t.items.map((it) => ({
        ...it,
        file: it.file ? urlOf(it.file) : undefined,
        font: it.font ? urlOf(it.font) : undefined,
        runs: it.runs?.map((r) => ({ ...r, font: r.font ? urlOf(r.font) : undefined })),
      })),
    })),
  };
}

export const MIME = {
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.webm': 'video/webm',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff2': 'font/woff2',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
};
