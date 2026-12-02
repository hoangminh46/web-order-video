// The shared source library: one folder on the server (usually a synced Google Drive folder) that people pick
// footage from instead of downloading and re-uploading it. Same rules as kho_source.py of bltk-video-source:
// paths from the browser are relative to the library, "..", hidden entries and links leading outside are refused,
// and the library is only ever read. The one way out is a Google Drive shortcut placed inside the library,
// which points into the ".shortcut-targets-by-id" folder of the same Drive account.
import fs from 'node:fs';
import path from 'node:path';

export const LIBRARY_MAX_ITEMS = 400;
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac']);
const SHORTCUTS = '.shortcut-targets-by-id';

export class LibraryError extends Error {}

// The resolved library folder, or null when it is not configured or not there.
export function libraryRoot(configured) {
  if (!configured || !path.isAbsolute(configured)) return null;
  try {
    const real = fs.realpathSync(configured);
    return fs.statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

const inside = (child, parent) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

function shortcutArea(root) {
  for (let dir = path.dirname(root); ; dir = path.dirname(dir)) {
    const area = path.join(dir, SHORTCUTS);
    if (fs.existsSync(area)) return area;
    if (path.dirname(dir) === dir) return null;
  }
}

// Whether a real (resolved) path may be read: inside the library, or the target of a Drive shortcut, never via a hidden folder.
function allowed(real, root) {
  let rest;
  if (inside(real, root)) {
    rest = path.relative(root, real);
  } else {
    const area = shortcutArea(root);
    if (!area || !inside(real, area) || real === area) return false;
    rest = path.relative(area, real).split(path.sep).slice(1).join(path.sep);
  }
  return !rest.split(path.sep).some((part) => part.startsWith('.'));
}

const trimRel = (rel) => String(rel ?? '').trim().replace(/^\/+|\/+$/g, '');

export function resolveInLibrary(root, rel) {
  if (!root) throw new LibraryError('Chưa cài kho source.');
  const parts = trimRel(rel) ? trimRel(rel).split('/') : [];
  if (parts.some((part) => part === '' || part === '.' || part === '..' || part.startsWith('.') || /[\\\0]/.test(part))) {
    throw new LibraryError('Đường dẫn trong kho không hợp lệ.');
  }
  let real;
  try {
    real = fs.realpathSync(path.join(root, ...parts));
  } catch {
    throw new LibraryError('Không thấy mục này trong kho.');
  }
  if (!allowed(real, root)) throw new LibraryError('Mục này nằm ngoài kho.');
  return real;
}

const kindOf = (name) => {
  const ext = path.extname(name).toLowerCase();
  return VIDEO_EXT.has(ext) ? 'video' : AUDIO_EXT.has(ext) ? 'audio' : null;
};

// Folders first, then video and audio files; paths handed back follow the names people see, shortcuts included.
export function listLibrary(root, rel = '') {
  const dir = resolveInLibrary(root, rel);
  let entries;
  try {
    if (!fs.statSync(dir).isDirectory()) throw new LibraryError('Mục này không phải thư mục.');
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err instanceof LibraryError) throw err;
    throw new LibraryError('Máy chủ chưa đọc được thư mục này trong kho.');
  }
  const base = trimRel(rel);
  const items = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    try {
      const real = fs.realpathSync(full);
      if (!allowed(real, root)) continue;
      const stat = fs.statSync(real);
      const type = stat.isDirectory() ? 'dir' : stat.isFile() ? kindOf(entry.name) : null;
      if (!type) continue;
      items.push({ name: entry.name.normalize('NFC'), type, size: type === 'dir' ? 0 : stat.size, path: base ? `${base}/${entry.name}` : entry.name });
    } catch {
      continue;
    }
  }
  items.sort((a, b) => (a.type !== 'dir') - (b.type !== 'dir') || a.name.localeCompare(b.name, 'vi'));
  return { dir: base, items: items.slice(0, LIBRARY_MAX_ITEMS), more: items.length > LIBRARY_MAX_ITEMS };
}

// A library file to copy into an order; only videos and audio, never a folder.
export function libraryFile(root, rel) {
  const real = resolveInLibrary(root, rel);
  const stat = fs.statSync(real);
  if (!stat.isFile() || !kindOf(real)) throw new LibraryError('Chỉ lấy được file video hoặc âm thanh từ kho.');
  return { real, name: path.basename(String(rel)).normalize('NFC'), size: stat.size };
}
