// Turns a capcut/plan.json into the props the Remotion composition draws, for the MP4 render (render.mjs)
// and for the web preview (src/app.js). File paths stay paths here; the caller maps them to URLs.
import { spawn } from 'node:child_process';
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

/** tpl.json of the skill: animation and transition lengths in seconds, grade values, beauty sliders. */
export function readTpl(plan) {
  const tpl = { anim: {}, trans: {}, grade: {}, beauty: [] };
  if (!plan.template || !fs.existsSync(plan.template)) return tpl;
  const raw = JSON.parse(fs.readFileSync(plan.template, 'utf8'));
  for (const [name, entry] of Object.entries(raw.anim ?? {})) {
    const a = Array.isArray(entry?.animations) ? entry.animations[0] : entry;
    if (a?.duration) tpl.anim[name] = a.duration / 1e6;
  }
  for (const [name, entry] of Object.entries(raw.trans ?? {})) if (entry?.duration) tpl.trans[name] = entry.duration / 1e6;
  for (const [name, entry] of Object.entries(raw.grade ?? {})) if (typeof entry?.value === 'number') tpl.grade[name] = entry.value;
  tpl.beauty = (raw.beauty ?? []).filter((b) => b?.name && typeof b.value === 'number').map((b) => ({ name: b.name, value: b.value }));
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

// Clear, sharpen and beauty run on the source clips with ffmpeg: done in the page (SVG convolution) they
// made the render 6x slower. Results are cached per source file and filter.
function filtersOf(plan, tpl, it) {
  const spec = 'grade' in it ? it.grade : plan.grade;
  const g = !spec ? {} : spec === true ? tpl.grade : { ...tpl.grade, ...spec };
  const beauty = (name, fallback) => tpl.beauty.find((b) => b.name === name)?.value ?? fallback;
  const vf = [];
  if (it.beauty) {
    // Approximate skin smoothing: an edge-keeping blur mixed over the frame, plus a touch of brightness.
    const smooth = beauty('Smooth', 0.2) + 0.5 * beauty('Clear blemishes', 0.3);
    const mix = Math.min(0.8, 0.25 + smooth).toFixed(2);
    const lift = (beauty('Whitening', 0.1) * 0.25).toFixed(3);
    vf.push(`split[o][b];[b]bilateral=sigmaS=8:sigmaR=0.12[s];[o][s]blend=all_mode=normal:all_opacity=${mix},eq=brightness=${lift}`);
  }
  if ((g.clear ?? 0) > 1e-3) vf.push(`unsharp=13:13:${Math.max(0.05, Math.min(1, g.clear)).toFixed(3)}:13:13:0.0`);
  // Same unsharp as the old demo renderer.
  if ((g.sharpen ?? 0) > 1e-3) vf.push(`unsharp=5:5:${Math.max(0.05, Math.min(1.5, g.sharpen * 3.2)).toFixed(3)}:5:5:0.0`);
  return vf.join(',');
}

/**
 * Tracks to draw (audio left out: it is mixed into one file) with each video item pointing at its processed
 * copy. `jobs` lists the copies still to make. With onlyCached, items whose copy is missing keep the source.
 */
export function prepareTracks(plan, planPath, tpl, { onlyCached = false } = {}) {
  const cacheDir = cacheDirFor(planPath);
  const jobs = new Map();
  const processed = (it) => {
    const vf = filtersOf(plan, tpl, it);
    if (!vf) return it;
    const st = fs.statSync(it.file);
    const key = createHash('sha1').update(`${path.resolve(it.file)}|${st.size}|${st.mtimeMs}|${vf}`).digest('hex').slice(0, 16);
    const out = path.join(cacheDir, `${key}.mp4`);
    if (fs.existsSync(out)) return { ...it, file: out };
    if (onlyCached) return it;
    jobs.set(out, { src: it.file, vf });
    return { ...it, file: out };
  };
  const tracks = plan.tracks
    .filter((t) => t.type !== 'audio')
    .map((t) => (t.type === 'video' ? { ...t, items: t.items.map(processed) } : t));
  return { tracks, jobs: [...jobs] };
}

const runJob = (out, { src, vf }) => new Promise((ok, fail) => {
  const part = `${out}.part.mp4`;
  const p = spawn('ffmpeg', ['-v', 'error', '-y', '-i', src, '-an', '-vf', vf, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-pix_fmt', 'yuv420p', part], { windowsHide: true });
  let err = '';
  p.stderr.on('data', (d) => { err += d; });
  p.on('close', (code) => {
    if (code !== 0) return fail(new Error(`Xử lý ${src} lỗi: ${err.slice(-500)}`));
    // Renamed only when complete, so a killed render never leaves a half file in the cache.
    fs.renameSync(part, out);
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
