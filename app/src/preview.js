// Web preview of capcut/plan.json: the page bundles (/player.js, /editor.js), the props for one order and
// the media they point at. Only files handed out through urlFor are reachable.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildProps, cacheDirFor, mixAudio, prepareTracks, readTpl } from '../renderer/plan-props.mjs';

const RENDERER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'renderer');

const bundles = new Map();
/** A page script built once per server start from renderer/web/<name>-entry.tsx: { js, css }, and gzipped in `gz`. */
export function pageBundle(name) {
  if (!bundles.has(name)) {
    bundles.set(name, createRequire(path.join(RENDERER, 'package.json'))('esbuild').build({
      entryPoints: [path.join(RENDERER, 'web', `${name}-entry.tsx`)],
      absWorkingDir: RENDERER,
      bundle: true,
      write: false,
      outdir: path.join(RENDERER, 'web', 'dist'),
      format: 'iife',
      minify: true,
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
      logLevel: 'silent',
    }).then((r) => {
      const js = r.outputFiles.find((f) => f.path.endsWith('.js'))?.text ?? '';
      const css = r.outputFiles.find((f) => f.path.endsWith('.css'))?.text ?? '';
      return { js, css, gz: { js: gzipSync(js), css: gzipSync(css) } };
    }).catch((err) => {
      bundles.delete(name);
      throw err;
    }));
  }
  return bundles.get(name);
}

export function createPreview() {
  const media = new Map(); // order id -> Map(key -> absolute path)
  const mixing = new Map(); // wav path -> promise

  /** A URL under the order for one file; only files handed out this way are served. */
  function urlFor(orderId, file) {
    const abs = path.resolve(file);
    if (!fs.existsSync(abs)) throw new Error(`Không thấy file: ${abs}`);
    const key = createHash('sha1').update(abs).digest('hex').slice(0, 20) + path.extname(abs).toLowerCase();
    if (!media.has(orderId)) media.set(orderId, new Map());
    media.get(orderId).set(key, abs);
    return `/api/orders/${orderId}/media/${key}`;
  }

  // One mastered mix per plan content, kept in the order's render cache.
  async function mixFor(planPath) {
    const hash = createHash('sha1').update(fs.readFileSync(planPath)).digest('hex').slice(0, 16);
    const wav = path.join(cacheDirFor(planPath), `mix-${hash}.wav`);
    if (fs.existsSync(wav)) return wav;
    if (!mixing.has(wav)) {
      const part = `${wav}.part.wav`;
      mixing.set(wav, mixAudio(planPath, part).then(() => fs.renameSync(part, wav)).finally(() => mixing.delete(wav)));
    }
    await mixing.get(wav);
    return wav;
  }

  return {
    urlFor,
    /** Props for the Player; clips not yet processed for an export play from the source (no sharpen/beauty). */
    async props(orderId, planPath) {
      const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
      const tpl = readTpl(plan);
      const { tracks } = prepareTracks(plan, planPath, tpl, { onlyCached: true });
      const audio = plan.tracks.some((t) => t.type === 'audio' && t.items.length) ? await mixFor(planPath) : null;
      return buildProps(plan, tracks, tpl, (file) => urlFor(orderId, file), audio);
    },
    /** Absolute path for a media key handed out by urlFor(), or null. */
    file(orderId, key) {
      return media.get(orderId)?.get(key) ?? null;
    },
  };
}
