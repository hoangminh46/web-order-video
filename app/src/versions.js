// Earlier results of an order, kept so a revision that goes wrong can be undone.
// Each version is a copy of output/, the CapCut stage (without its backups) and the edit plan, under versions/<n>/.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi']);
const WORK_FILES = ['plan.py', 'storyboard.json'];
// shortcut: oldest versions beyond this are dropped to bound disk use (~15 MB each); raise it if people need more history.
export const MAX_VERSIONS = 10;

const versionsRoot = (dir) => path.join(dir, 'versions');

function videosIn(root, dir = root) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return videosIn(root, full);
    if (!entry.isFile() || !VIDEO_EXT.has(path.extname(entry.name).toLowerCase())) return [];
    return [path.relative(root, full).split(path.sep).join('/')];
  }).sort();
}

// One hash over every output video, so "did the video change" is a string comparison; null when there is no video.
export function outputFingerprint(dir) {
  const output = path.join(dir, 'output');
  const videos = videosIn(output);
  if (!videos.length) return null;
  const hash = createHash('sha256');
  for (const rel of videos) {
    hash.update(`${rel}\0`);
    hash.update(fs.readFileSync(path.join(output, rel)));
  }
  return hash.digest('hex');
}

function readMeta(dir, n) {
  try {
    return JSON.parse(fs.readFileSync(path.join(versionsRoot(dir), String(n), 'meta.json'), 'utf8'));
  } catch {
    return null;
  }
}

export function listVersions(dir) {
  const root = versionsRoot(dir);
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root)
    .filter((name) => /^\d+$/.test(name))
    .map((name) => readMeta(dir, Number(name)))
    .filter(Boolean)
    .sort((a, b) => b.n - a.n)
    .map(({ fingerprint, ...meta }) => ({ ...meta, videos: videosIn(path.join(root, String(meta.n), 'output')) }));
}

const copyIfExists = (from, to, options = {}) => {
  // Timestamps kept: the export button compares the plan's date with demo.mp4's.
  if (fs.existsSync(from)) fs.cpSync(from, to, { recursive: true, preserveTimestamps: true, ...options });
};

// Copies the current result aside. Skipped when there is no video yet or it is the same as the newest version.
// A version differs from the newest when its videos or its plan (hand edits on the web) differ.
function versionFingerprint(dir) {
  const videos = outputFingerprint(dir);
  if (!videos) return null;
  const plan = path.join(dir, 'capcut', 'plan.json');
  if (!fs.existsSync(plan)) return videos;
  return createHash('sha256').update(videos).update(fs.readFileSync(plan)).digest('hex');
}

export function saveVersion(dir, label, keep = null) {
  const fingerprint = versionFingerprint(dir);
  if (!fingerprint) return null;
  const existing = listVersions(dir);
  const newest = existing[0] && readMeta(dir, existing[0].n);
  if (newest?.fingerprint === fingerprint) return newest;

  const n = (existing[0]?.n ?? 0) + 1;
  const target = path.join(versionsRoot(dir), String(n));
  const capcut = path.join(dir, 'capcut');
  copyIfExists(path.join(dir, 'output'), path.join(target, 'output'));
  copyIfExists(capcut, path.join(target, 'capcut'), { filter: (src) => src !== path.join(capcut, 'backups') });
  for (const name of WORK_FILES) copyIfExists(path.join(dir, 'work', name), path.join(target, 'work', name));
  const meta = { n, label: String(label ?? '').slice(0, 200), created_at: new Date().toISOString(), fingerprint };
  fs.writeFileSync(path.join(target, 'meta.json'), JSON.stringify(meta, null, 1));

  // The new version plus the newest others up to the limit, counting the one being restored among them.
  const room = MAX_VERSIONS - 1 - (existing.some((v) => v.n === keep) ? 1 : 0);
  for (const old of existing.filter((v) => v.n !== keep).slice(room)) {
    fs.rmSync(path.join(versionsRoot(dir), String(old.n)), { recursive: true, force: true });
  }
  return meta;
}

// Puts version n back in place. The current result is saved first, so going back can itself be undone.
export function restoreVersion(dir, n) {
  const source = path.join(versionsRoot(dir), String(n));
  if (!readMeta(dir, n)) return false;
  saveVersion(dir, `Trước khi quay về bản ${n}`, n);

  fs.rmSync(path.join(dir, 'output'), { recursive: true, force: true });
  copyIfExists(path.join(source, 'output'), path.join(dir, 'output'));
  fs.mkdirSync(path.join(dir, 'output'), { recursive: true });

  // The CapCut backups are not part of a version and must survive the swap.
  const capcut = path.join(dir, 'capcut');
  if (fs.existsSync(capcut)) {
    for (const entry of fs.readdirSync(capcut)) {
      if (entry !== 'backups') fs.rmSync(path.join(capcut, entry), { recursive: true, force: true });
    }
  }
  copyIfExists(path.join(source, 'capcut'), capcut);
  for (const name of WORK_FILES) copyIfExists(path.join(source, 'work', name), path.join(dir, 'work', name));
  return true;
}

export const versionFile = (dir, n, rel) => {
  const root = path.resolve(versionsRoot(dir), String(n), 'output');
  const full = path.resolve(root, String(rel ?? ''));
  return full.startsWith(root + path.sep) ? full : null;
};
