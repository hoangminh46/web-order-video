import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Folders that never hold the editor's work and would only slow the search down.
const SKIP_DIRS = new Set([
  'node_modules', 'AppData', 'Library', 'Applications', 'Windows', 'Program Files', 'Program Files (x86)',
  'ProgramData', 'System Volume Information', 'System', 'private', 'usr', 'bin', 'sbin', 'opt', 'proc', 'dev',
]);
const MAX_DIRS = 40_000;
const MAX_MS = 6_000;

// Where an editor keeps folders: the home folder, other Windows drives, external disks on macOS.
export function defaultSearchRoots() {
  const roots = [{ dir: os.homedir(), depth: 5 }];
  if (process.platform === 'win32') {
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      const drive = `${letter}:\\`;
      if (fs.existsSync(drive)) roots.push({ dir: drive, depth: 4 });
    }
  } else if (process.platform === 'darwin') {
    roots.push({ dir: '/Volumes', depth: 4 });
  } else {
    roots.push({ dir: '/media', depth: 4 }, { dir: '/mnt', depth: 4 });
  }
  return roots;
}

async function matchesFingerprint(dir, children) {
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  const byName = new Map(entries.map((e) => [e.name, e]));
  for (const child of children) {
    const found = byName.get(child.name);
    if (!found || found.isDirectory() !== Boolean(child.dir)) return false;
    if (!child.dir && Number.isFinite(child.size)) {
      const stat = await fs.promises.stat(path.join(dir, child.name)).catch(() => null);
      if (stat?.size !== child.size) return false;
    }
  }
  return true;
}

/**
 * Finds the real path of a folder the browser only described by name and a few of its children
 * (browsers never reveal the path of a dropped folder). Breadth-first, so shallow folders are found first.
 * Returns up to 2 matches: more than one means the editor has to pick.
 */
export async function locateFolder({ name, children = [] }, roots = defaultSearchRoots()) {
  const started = Date.now();
  const seen = new Set();
  const matches = [];
  let visited = 0;
  let queue = roots.map((r) => ({ dir: path.resolve(r.dir), left: r.depth }));
  while (queue.length && matches.length < 2) {
    const next = [];
    for (const { dir, left } of queue) {
      if (seen.has(dir) || visited >= MAX_DIRS || Date.now() - started > MAX_MS) continue;
      seen.add(dir);
      visited += 1;
      let entries;
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        // isDirectory() is false for symlinks and junctions, which keeps the walk out of loops.
        if (!e.isDirectory() || e.name.startsWith('.') || e.name.startsWith('$') || SKIP_DIRS.has(e.name)) continue;
        const full = path.join(dir, e.name);
        if (e.name === name && !matches.includes(full) && await matchesFingerprint(full, children)) matches.push(full);
        if (left > 1) next.push({ dir: full, left: left - 1 });
      }
    }
    queue = next;
  }
  return matches;
}
