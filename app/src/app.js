import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { createAuth } from './auth.js';
import { buildStage } from './capcut.js';
import { attachmentKind, ChatError, createChatService } from './chat.js';
import { normalizeRunner, resolveRunnerBin, resolveSkillForOrder, RUNNERS } from './claude.js';
import { openDb } from './db.js';
import { createSkillLearner, learnSkillFromProject, listCapcutProjects, SkillLearnError, styleSamplesDir } from './skill-learner.js';
import {
  adminStylesMap, COMMON_RULES, createSkill, deletedSkills, deleteSkill, getSkillDetail, HEX_COLOR_RE, lastEdit, layoutChoices, LEARN_STYLE,
  loadSkills, readVersion, restoreSkillVersion, saveSkill, seedSkills, skillHistory, STYLE_FIELDS, styleColorsMap, styleHintsMap, syncSkillsToHomes,
} from './skills.js';
import { checkSystem } from './system-check.js';
import { SHARED_ASSETS, createEditor, peaks, planFiles, poster, sha, strip } from './editor.js';
import { createPreview, pageBundle } from './preview.js';
import { defaultSearchRoots, locateFiles, locateFolder } from './folder-locate.js';
import { createMotionQueue } from './motion.js';
import { createRenderQueue, planPathOf } from './render-queue.js';
import { createWorker, orderDir } from './worker.js';
import { LibraryError, libraryFile, libraryRoot, listLibrary } from './library.js';
import { listVersions, restoreVersion, saveVersion, versionFile } from './versions.js';
import { cacheDirFor, playable, readTpl } from '../renderer/plan-props.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(APP_ROOT, 'public');
const TASK_STATUSES = ['todo', 'doing', 'done'];
const PRIORITIES = ['low', 'normal', 'high'];
const LOG_TAIL_BYTES = 64 * 1024;
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v']);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const GLOSSARY_MAX = 2000;

function text(value, field, { required = false, max = 20_000 } = {}) {
  const result = String(value ?? '').trim();
  if (required && !result) throw new HttpError(400, `Thiếu ${field}.`);
  if (result.length > max) throw new HttpError(400, `${field} quá dài.`);
  return result;
}

function oneOf(value, allowed, field) {
  if (!allowed.includes(value)) throw new HttpError(400, `${field} không hợp lệ.`);
  return value;
}

// Keeps only slots the style declares; an empty or bad value falls back to the skill default.
function textColors(value, slots) {
  if (value == null) return '{}';
  if (typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Màu chữ không hợp lệ.');
  const out = {};
  for (const slot of slots) {
    const color = value[slot.key];
    if (color == null || color === '') continue;
    if (!HEX_COLOR_RE.test(color)) throw new HttpError(400, `Mã màu "${slot.label}" không hợp lệ (dạng #RRGGBB).`);
    out[slot.key] = color.toUpperCase();
  }
  return JSON.stringify(out);
}

const COLOR_PRESETS_MAX = 60;

function dueDate(value) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HttpError(400, 'Hạn không hợp lệ.');
  return value;
}

// Either a speaker on camera (A-roll), or cover shots with a recorded voice to carry them (B-roll + voice).
function sourceError(hasA, hasB, hasVoice) {
  if (hasA || (hasB && hasVoice)) return null;
  return hasVoice ? 'Order chỉ có giọng đọc cần thêm B-roll để có hình.' : 'Order cần A-roll, hoặc B-roll kèm file giọng đọc.';
}

function safeFileName(name) {
  const base = path.basename(name.replace(/\\/g, '/')).replace(/[<>:"|?*\x00-\x1f]/g, '_').slice(-120);
  return `${crypto.randomBytes(4).toString('hex')}-${base || 'file'}`;
}

function listFiles(root, dir = root) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(root, full);
    if (!entry.isFile()) return [];
    const stat = fs.statSync(full);
    return [{
      path: path.relative(root, full).split(path.sep).join('/'),
      size: stat.size,
      modified: stat.mtimeMs,
      isVideo: VIDEO_EXT.has(path.extname(entry.name).toLowerCase()),
    }];
  });
}

// Each CLI keeps transcripts in its own user folder; checking locally avoids showing dead resume commands.
function sessionFile(dir, sessionId, runner = 'claude') {
  const resolved = normalizeRunner(runner, 'claude');
  if (resolved === 'gemini') return path.join(os.homedir(), '.gemini', 'antigravity-cli', 'conversations', `${sessionId}.db`);
  return path.join(os.homedir(), '.claude', 'projects', path.resolve(dir).replace(/[^a-zA-Z0-9]/g, '-'), `${sessionId}.jsonl`);
}

function resumeCommand(dir, sessionId, bin, runner = 'claude') {
  const resolved = normalizeRunner(runner, 'claude');
  const args = resolved === 'gemini'
    ? `--conversation ${sessionId}`
    : `--resume ${sessionId}`;
  if (process.platform === 'win32') return `Set-Location -LiteralPath "${dir}"; & "${bin}" ${args}`;
  return `cd "${dir}" && "${bin}" ${args}`;
}

function lastActivity(log) {
  return log.split('\n').map((line) => line.trim()).filter(Boolean).at(-1)?.slice(0, 300) ?? '';
}

function readLogTail(file) {
  if (!fs.existsSync(file)) return '';
  const { size } = fs.statSync(file);
  const length = Math.min(size, LOG_TAIL_BYTES);
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buffer, 0, length, size - length);
  } finally {
    fs.closeSync(fd);
  }
  return buffer.toString('utf8');
}

// storyboard.py names a beat's picture beat_NN.jpg and its alternatives alt_NN_K.jpg.
const storyboardThumb = (dir, beat, alt = 0) => path.join(dir, 'work', 'storyboard',
  alt ? `alt_${String(beat).padStart(2, '0')}_${alt}.jpg` : `beat_${String(beat).padStart(2, '0')}.jpg`);

// Puts each chosen alternative in place of the beat's first shot; the replaced shot becomes that alternative,
// so the swap can be undone. Returns one line per swap for the approval message.
function applySwaps(dir, swaps) {
  const entries = Object.entries(swaps ?? {});
  if (!entries.length) return [];
  const file = path.join(dir, 'work', 'storyboard.json');
  const board = JSON.parse(fs.readFileSync(file, 'utf8'));
  const lines = [];
  for (const [beatKey, altKey] of entries) {
    const beatNo = Number(beatKey);
    const altNo = Number(altKey);
    const beat = board.beats?.[beatNo - 1];
    const alt = beat?.alts?.[altNo - 1];
    if (!Number.isInteger(beatNo) || !Number.isInteger(altNo) || !alt) throw new HttpError(400, 'Cảnh đổi không hợp lệ, hãy tải lại.');
    if (!Array.isArray(beat.shots) || !beat.shots.length) throw new HttpError(400, `Nhịp ${beatNo} dùng hình người nói nên không đổi cảnh được.`);
    [beat.shots[0], beat.alts[altNo - 1]] = [alt, beat.shots[0]];
    const [a, b] = [storyboardThumb(dir, beatNo), storyboardThumb(dir, beatNo, altNo)];
    const tmp = `${a}.swap`;
    if (fs.existsSync(a)) fs.renameSync(a, tmp);
    if (fs.existsSync(b)) fs.renameSync(b, a);
    if (fs.existsSync(tmp)) fs.renameSync(tmp, b);
    lines.push(`- Nhịp ${beatNo}: đổi sang B-roll #${alt.clip} (${alt.s}–${alt.e}s)`);
  }
  fs.writeFileSync(file, JSON.stringify(board, null, 1));
  return lines;
}

// What the agent understood and how storyboard.py judged it; null until the agent has written one.
function readStoryboard(dir) {
  const read = (name) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, 'work', name), 'utf8'));
    } catch {
      return null;
    }
  };
  const board = read('storyboard.json');
  if (!board || !Array.isArray(board.beats)) return null;
  return {
    ...board,
    beats: board.beats.map((beat, i) => ({
      ...beat,
      alts: Array.isArray(beat.alts) ? beat.alts.map((alt, k) => ({ ...alt, thumb: fs.existsSync(storyboardThumb(dir, i + 1, k + 1)) })) : [],
      thumb: fs.existsSync(storyboardThumb(dir, i + 1)),
    })),
    check: read('storyboard_check.json'),
  };
}

function formatTimecode(seconds) {
  const tenths = Math.floor(seconds * 10);
  const minutes = Math.floor(tenths / 600);
  return `${minutes}:${((tenths - minutes * 600) / 10).toFixed(1).padStart(4, '0')}`;
}

function markTime(value, field) {
  const seconds = Number(value);
  if (value === null || value === '' || !Number.isFinite(seconds) || seconds < 0) throw new HttpError(400, `${field} không hợp lệ.`);
  return seconds;
}

/** osascript arguments that ask for a folder or files and print one POSIX path per line; nothing when cancelled. */
export const macPickArgs = (title, files) => [
  'try',
  ...(files
    ? [`set picked to (choose file with prompt "${title}" with multiple selections allowed)`,
      'set out to ""', 'repeat with f in picked', 'set out to out & POSIX path of f & linefeed', 'end repeat', 'return out']
    : [`POSIX path of (choose folder with prompt "${title}")`]),
  'on error number -128',
  'return ""',
  'end try',
].flatMap((line) => ['-e', line]);

/** The chosen folder's path or null; with `files`, the paths of the chosen files. */
function pickNative(title, { files = false } = {}) {
  return new Promise((resolve, reject) => {
    let cmd;
    let args;
    if (process.platform === 'win32') {
      cmd = 'powershell.exe';
      args = [
        '-NoProfile', '-STA', '-Command',
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; '
          + 'Add-Type -AssemblyName System.Windows.Forms; '
          + '$owner = New-Object System.Windows.Forms.Form; '
          + '$owner.TopMost = $true; $owner.StartPosition = "Manual"; $owner.Location = New-Object System.Drawing.Point(-32000,-32000); $owner.ShowInTaskbar = $false; $owner.Show(); '
          + (files
            ? `$dlg = New-Object System.Windows.Forms.OpenFileDialog; $dlg.Multiselect = $true; $dlg.Title = "${title}"; `
            : `$dlg = New-Object System.Windows.Forms.FolderBrowserDialog; $dlg.Description = "${title}"; `)
          + `if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write(${files ? '$dlg.FileNames -join [char]10' : '$dlg.SelectedPath'}) }; `
          + '$owner.Close(); $owner.Dispose()',
      ];
    } else if (process.platform === 'darwin') {
      cmd = 'osascript';
      args = macPickArgs(title, files);
    } else {
      cmd = 'zenity';
      args = ['--file-selection', ...(files ? ['--multiple', '--separator=\n'] : ['--directory']), `--title=${title}`];
    }
    execFile(cmd, args, { timeout: files ? 600_000 : 120_000, windowsHide: true }, (err, stdout) => {
      if (err) {
        // User cancel on zenity returns code 1 with empty stdout.
        if (process.platform !== 'win32' && process.platform !== 'darwin' && err.code === 1 && !String(stdout ?? '').trim()) {
          return resolve(files ? [] : null);
        }
        return reject(new HttpError(500, files ? 'Không mở được hộp thoại chọn file.' : 'Không mở được hộp thoại chọn thư mục trên máy chủ. Hãy dán đường dẫn trực tiếp.'));
      }
      const picked = String(stdout ?? '').trim();
      if (files) return resolve(picked.split(/\r?\n/).filter(Boolean).map((p) => path.resolve(p)));
      resolve(picked ? path.resolve(picked) : null);
    });
  });
}

export function createApp(config) {
  const effectiveConfig = {
    ...config,
    skillsDir: path.resolve(config.skillsDir || path.join(config.dataDir, 'skills')),
    pythonBin: config.pythonBin || (process.platform === 'win32' ? 'python' : 'python3'),
  };
  if (!config.skillsDir) seedSkills(effectiveConfig.skillsDir, { dataDir: config.dataDir });
  const defaultRunner = normalizeRunner(effectiveConfig.runner, 'claude');
  const db = openDb(effectiveConfig.dataDir);
  const auth = createAuth(db, effectiveConfig.password);
  const renders = createRenderQueue(db, effectiveConfig);
  const motions = createMotionQueue(db, effectiveConfig);
  const preview = createPreview();
  const worker = createWorker(db, effectiveConfig, { renders });
  const learner = createSkillLearner(effectiveConfig);
  const chats = createChatService(db, effectiveConfig, {
    ...(effectiveConfig.isCapcutRunning ? { isCapcutRunning: effectiveConfig.isCapcutRunning } : {}),
    ...(effectiveConfig.auditDraft ? { auditDraft: effectiveConfig.auditDraft } : {}),
  });
  const app = express();

  // A tunnel on this machine terminates HTTPS; trusting loopback lets the session cookie be Secure.
  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.set({
      // data: images are the checkbox tick and the select arrow drawn inline in style.css.
      // The preview Player (Remotion) adds a <style> element and unlocks audio with a silent data: clip.
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' data:; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    next();
  });
  app.use(express.static(PUBLIC_DIR));
  // Page scripts built from renderer/web on first request (React, Remotion Player and the editor).
  app.get('/:name.:ext', async (req, res, next) => {
    const { name, ext } = req.params;
    if (!['player', 'editor'].includes(name) || !['js', 'css'].includes(ext)) return next();
    const bundle = await pageBundle(name);
    res.type(ext).set({ 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' });
    // About a third of the size over the wire (the editor script is ~700 KB).
    if (req.acceptsEncodings('gzip')) return res.set('Content-Encoding', 'gzip').send(bundle.gz[ext]);
    res.send(bundle[ext]);
  });

  const api = express.Router();

  // Browsers cannot attach this header cross-site without a preflight this server never approves.
  api.use(express.json({ limit: '1mb' }));
  api.use((req, res, next) => {
    if (req.method !== 'GET' && req.get('x-app-request') !== '1') {
      return res.status(403).json({ error: 'Yêu cầu không hợp lệ.' });
    }
    next();
  });

  const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip);
  const requireAdmin = (req) => {
    if (req.user?.id !== null) throw new HttpError(403, 'Chỉ tài khoản Admin mới đổi được cài đặt này.');
  };
  const getSettingStmt = db.prepare('SELECT value FROM app_settings WHERE key = ?');
  const setSettingStmt = db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const getSetting = (key) => getSettingStmt.get(key)?.value ?? null;
  const setSetting = (key, value) => setSettingStmt.run(key, value);
  const configuredLibrary = () => {
    const saved = getSetting('source_library');
    return saved !== null ? saved : (effectiveConfig.sourceLibrary || '');
  };

  api.post('/login', (req, res) => auth.login(req, res));
  api.get('/me', (req, res) => {
    const user = auth.user(req);
    res.json(user ? { authenticated: true, name: user.name } : { authenticated: false });
  });

  api.use((req, res, next) => {
    req.user = auth.user(req);
    if (!req.user) return res.status(401).json({ error: 'Cần đăng nhập.' });
    next();
  });

  api.post('/logout', (req, res) => auth.logout(req, res));
  api.get('/styles', (req, res) => res.json(adminStylesMap(effectiveConfig.skillsDir)));
  api.get('/style-hints', (req, res) => res.json(styleHintsMap(effectiveConfig.skillsDir)));
  api.get('/style-colors', (req, res) => res.json(styleColorsMap(effectiveConfig.skillsDir)));
  api.get('/preview-font/:name', (req, res) => {
    const name = req.params.name;
    const file = path.join(SHARED_ASSETS, 'fonts', name);
    if (!/^[\w .-]+\.(ttf|otf)$/i.test(name) || !fs.existsSync(file)) throw new HttpError(404, 'Không có font này.');
    res.sendFile(file);
  });
  // Saved colours are shared by every account, like orders.
  api.get('/color-presets', (req, res) => res.json(JSON.parse(getSetting('color_presets') ?? '[]')));
  api.put('/color-presets', (req, res) => {
    const list = req.body?.colors;
    if (!Array.isArray(list) || list.length > COLOR_PRESETS_MAX || !list.every((c) => HEX_COLOR_RE.test(c))) {
      throw new HttpError(400, `Danh sách màu không hợp lệ (tối đa ${COLOR_PRESETS_MAX} mã #RRGGBB).`);
    }
    const colors = [...new Set(list.map((c) => c.toUpperCase()))];
    setSetting('color_presets', JSON.stringify(colors));
    res.json(colors);
  });
  api.get('/runners', (req, res) => res.json({ runners: RUNNERS, default: defaultRunner, capcut: Boolean(effectiveConfig.capcutDrafts) }));
  api.get('/contact', (req, res) => res.json({ zalo: effectiveConfig.zaloUrl ?? null }));

  // App settings (source library folder & admin password, persisted in SQLite and applied immediately).
  api.get('/settings', (req, res) => {
    res.json({
      isAdmin: req.user.id === null,
      local: isLocal(req),
      sourceLibrary: configuredLibrary(),
      sourceLibraryValid: Boolean(libraryRoot(configuredLibrary())),
      usingDefaultPassword: !auth.hasCustomAdminPassword() && effectiveConfig.password === '123456',
    });
  });

  api.patch('/settings/library', (req, res) => {
    requireAdmin(req);
    const raw = text(req.body?.path, 'thư mục kho source', { max: 1000 });
    if (!raw) {
      setSetting('source_library', '');
      return res.json({ sourceLibrary: '', configured: false });
    }
    const resolved = path.resolve(raw);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new HttpError(400, 'Không tìm thấy thư mục này trên máy chủ. Hãy kiểm tra lại đường dẫn.');
    }
    setSetting('source_library', resolved);
    res.json({ sourceLibrary: resolved, configured: Boolean(libraryRoot(resolved)) });
  });

  api.post('/settings/pick-folder', async (req, res) => {
    requireAdmin(req);
    if (!isLocal(req)) {
      throw new HttpError(403, 'Chỉ mở được hộp thoại chọn thư mục khi dùng trực tiếp trên máy chủ. Hãy dán đường dẫn thủ công.');
    }
    const picked = await pickNative('Chon thu muc kho source');
    res.json(picked ? { cancelled: false, path: picked } : { cancelled: true });
  });

  api.post('/settings/password', (req, res) => {
    requireAdmin(req);
    const currentPassword = String(req.body?.currentPassword ?? '');
    const newPassword = String(req.body?.newPassword ?? '');
    if (!auth.verifyAdminPassword(currentPassword)) {
      throw new HttpError(400, 'Mật khẩu hiện tại không đúng.');
    }
    if (newPassword.length < 4 || newPassword.length > 128) {
      throw new HttpError(400, 'Mật khẩu mới cần từ 4 đến 128 ký tự.');
    }
    auth.setAdminPassword(newPassword);
    res.json({ ok: true });
  });

  api.get('/system-check', async (req, res) => res.json(await checkSystem(effectiveConfig)));

  // Skills & CapCut Learning

  // Only the real install's skills go to the AI tools' own folders, never a test's.
  const syncHomes = () => {
    if (effectiveConfig.skillsDir === path.join(APP_ROOT, 'data', 'skills')) syncSkillsToHomes(effectiveConfig.skillsDir);
  };
  syncHomes();

  const skillsDir = effectiveConfig.skillsDir;
  const found = (value) => {
    if (!value) throw new HttpError(404, 'Không tìm thấy skill.');
    return value;
  };
  const skillText = (value) => {
    if (String(value ?? '').length > 100_000) throw new HttpError(400, 'Nội dung skill quá dài.');
    if (!String(value ?? '').trim()) throw new HttpError(400, 'Nội dung skill không được để trống.');
    return String(value);
  };
  const sharedFonts = () => {
    const dir = path.join(APP_ROOT, 'assets', 'shared', 'fonts');
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.(ttf|otf)$/i.test(f)).sort() : [];
  };

  // The style settings of the form, as header values; an empty one goes back to the layout's own default.
  function styleSettings(raw) {
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
      const v = text(value, key, { max: 300 });
      if (key === 'layout') out.layout = oneOf(v, layoutChoices().map((l) => l.id), 'Bố cục');
      else if (!STYLE_FIELDS.includes(key)) throw new HttpError(400, `Không có thông số "${key}".`);
      else if (!v) out[key] = null;
      else if (key === 'max_shot' || key === 'text_anim_dur') {
        const n = Number(v.replace(',', '.'));
        if (!(n >= 0.1 && n <= 60)) throw new HttpError(400, 'Số giây cần từ 0,1 đến 60.');
        out[key] = n;
      } else out[key] = v;
    }
    return out;
  }

  api.get('/skills', (req, res) => {
    res.json({
      skills: loadSkills(skillsDir).map((s) => ({ ...s, edited: lastEdit(skillsDir, s.id) })),
      common: { ...getSkillDetail(skillsDir, COMMON_RULES), edited: lastEdit(skillsDir, COMMON_RULES) },
      deleted: deletedSkills(skillsDir),
      layouts: layoutChoices(),
      fonts: sharedFonts(),
      jobs: learner.jobs(),
      capcutDraftsConfigured: Boolean(effectiveConfig.capcutDrafts),
    });
  });

  // Blank, a copy (from) or an imported file (skillMd).
  api.post('/skills', (req, res) => {
    const body = req.body ?? {};
    const from = text(body.from, 'skill gốc', { max: 64 });
    const imported = body.skillMd !== undefined;
    const skill = found(createSkill(skillsDir, {
      label: text(body.label, 'tên skill', { required: !from && !imported, max: 120 }),
      hint: text(body.hint, 'mô tả', { required: !from && !imported, max: 500 }),
      from,
      skillMd: imported ? skillText(body.skillMd) : '',
    }, req.user.name));
    syncHomes();
    res.status(201).json(skill);
  });

  api.get('/skills/:id', (req, res) => res.json(found(getSkillDetail(skillsDir, req.params.id))));

  api.get('/skills/:id/history', (req, res) => res.json(skillHistory(skillsDir, req.params.id)));

  api.get('/skills/:id/history/:file', (req, res) => {
    res.json({ skillMd: found(readVersion(skillsDir, req.params.id, req.params.file)) });
  });

  api.post('/skills/:id/restore', (req, res) => {
    const skill = found(restoreSkillVersion(skillsDir, req.params.id, String(req.body?.file ?? ''), req.user.name));
    syncHomes();
    res.json(skill);
  });

  api.patch('/skills/:id', (req, res) => {
    const body = req.body ?? {};
    const patch = {};
    if ('enabled' in body) patch.enabled = Boolean(body.enabled);
    if ('adminLabel' in body) patch.adminLabel = text(body.adminLabel, 'tên hiển thị', { required: true, max: 120 });
    if ('hint' in body) patch.hint = text(body.hint, 'mô tả ngắn', { max: 500 });
    if ('allowWebImages' in body) patch.allowWebImages = Boolean(body.allowWebImages);
    if ('promptNote' in body) patch.promptNote = text(body.promptNote, 'ghi chú prompt', { max: 2000 });
    if ('skillMd' in body) patch.skillMd = skillText(body.skillMd);
    if (body.settings) patch.settings = styleSettings(body.settings);
    if (body.colors) {
      if (!Array.isArray(body.colors) || !body.colors.every((c) => /^[a-z0-9_]{1,32}$/.test(c?.key) && HEX_COLOR_RE.test(c.default))) throw new HttpError(400, 'Mã màu không hợp lệ.');
      patch.colors = body.colors.map((c) => ({ key: c.key, default: c.default.toUpperCase(), label: text(c.label, 'tên màu', { max: 80 }) }));
    }
    if (body.rev) patch.rev = String(body.rev);
    const updated = found(saveSkill(skillsDir, req.params.id, patch, req.user.name));
    if (updated.conflict) {
      throw new HttpError(409, `${updated.conflict.by || 'Hệ thống hoặc người khác'} vừa sửa skill này sau khi bạn mở. Hãy chép lại phần bạn đang viết, bấm "Bỏ thay đổi" để tải bản mới rồi sửa tiếp.`);
    }
    syncHomes();
    res.json(updated);
  });

  api.delete('/skills/:id', (req, res) => {
    found(deleteSkill(skillsDir, req.params.id, req.user.name));
    syncHomes();
    res.json({ ok: true });
  });

  api.get('/capcut/projects', (req, res) => {
    res.json({
      draftsDir: effectiveConfig.capcutDrafts ?? null,
      projects: listCapcutProjects(effectiveConfig.capcutDrafts, effectiveConfig.pythonBin),
    });
  });

  const learnUpload = multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => {
        const dir = path.join(effectiveConfig.dataDir, 'skill-samples');
        fs.mkdir(dir, { recursive: true }, (err) => cb(err, dir));
      },
      filename: (req, file, cb) => {
        file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
        cb(null, safeFileName(file.originalname));
      },
    }),
    limits: { fileSize: config.maxUploadBytes, files: 1 },
  });

  api.post('/skills/learn', (req, res, next) => {
    if (req.is('multipart/form-data')) return learnUpload.single('video')(req, res, next);
    next();
  }, (req, res) => {
    const body = req.body ?? {};
    const uploadedPath = req.file?.path || '';
    const cleanupUploaded = () => {
      if (uploadedPath) fs.rmSync(uploadedPath, { force: true });
    };

    try {
      const projectDir = text(body.projectDir, 'thư mục project CapCut', { max: 1000 });
      const skillId = text(body.skillId, 'mã skill', { max: 64 });
      const label = text(body.label, 'tên hiển thị', { max: 120 });
      const hint = text(body.hint, 'mô tả ngắn', { max: 500 });
      const videoPath = uploadedPath || text(body.videoPath, 'video mẫu', { max: 1000 });
      const notes = text(body.notes, 'ghi chú phong cách', { max: 4000 });
      const fixedRules = text(body.fixedRules, 'quy chuẩn cố định', { max: 4000 });
      const mode = oneOf(body.mode ?? 'extract', ['extract', 'ai'], 'Chế độ học');
      const runner = body.runner ? parseRunner(body.runner, defaultRunner) : defaultRunner;

      const { skill, analysis } = learnSkillFromProject({
        skillsDir: effectiveConfig.skillsDir,
        pythonBin: effectiveConfig.pythonBin,
        projectDir,
        skillId,
        label,
        hint,
        videoPath,
        notes,
        fixedRules,
      });

      let job = null;
      if (mode === 'ai') {
        job = learner.startAiRefinement(skill, {
          notes,
          fixedRules,
          videoPath,
          runner,
          onFinish: cleanupUploaded,
        });
      } else {
        cleanupUploaded();
      }
      syncHomes();

      res.status(201).json({ skill, analysis, job });
    } catch (err) {
      cleanupUploaded();
      throw err;
    }
  });

  // Tasks

  const getTask = db.prepare('SELECT * FROM tasks WHERE id = ?');

  api.get('/tasks', (req, res) => {
    res.json(db.prepare(`
      SELECT * FROM tasks
      ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
               due_date IS NULL, due_date, id DESC
    `).all());
  });

  api.post('/tasks', (req, res) => {
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO tasks (title, notes, priority, due_date) VALUES (?, ?, ?, ?)',
    ).run(
      text(req.body?.title, 'tiêu đề', { required: true, max: 300 }),
      text(req.body?.notes, 'ghi chú'),
      oneOf(req.body?.priority ?? 'normal', PRIORITIES, 'Mức ưu tiên'),
      dueDate(req.body?.due_date),
    );
    res.status(201).json(getTask.get(lastInsertRowid));
  });

  api.patch('/tasks/:id', (req, res) => {
    const task = getTask.get(req.params.id);
    if (!task) throw new HttpError(404, 'Không tìm thấy công việc.');
    const body = req.body ?? {};
    db.prepare(`
      UPDATE tasks SET title = ?, notes = ?, status = ?, priority = ?, due_date = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(
      text(body.title ?? task.title, 'tiêu đề', { required: true, max: 300 }),
      text(body.notes ?? task.notes, 'ghi chú'),
      oneOf(body.status ?? task.status, TASK_STATUSES, 'Trạng thái'),
      oneOf(body.priority ?? task.priority, PRIORITIES, 'Mức ưu tiên'),
      dueDate('due_date' in body ? body.due_date : task.due_date),
      task.id,
    );
    res.json(getTask.get(task.id));
  });

  api.delete('/tasks/:id', (req, res) => {
    const { changes } = db.prepare('DELETE FROM tasks WHERE id = ?').run(req.params.id);
    if (!changes) throw new HttpError(404, 'Không tìm thấy công việc.');
    res.json({ ok: true });
  });

  // Orders

  const getOrder = db.prepare('SELECT * FROM orders WHERE id = ?');
  const filesOf = db.prepare('SELECT id, original_name, size, stored_path, roll FROM order_files WHERE order_id = ? ORDER BY id');

  const messagesOf = db.prepare('SELECT id, role, text, created_at FROM order_messages WHERE order_id = ? ORDER BY id');

  const marksOf = db.prepare('SELECT id, path, start_seconds, end_seconds, text FROM order_marks WHERE order_id = ? ORDER BY start_seconds, id');

  const requireOrder = (id) => {
    const order = getOrder.get(id);
    if (!order) throw new HttpError(404, 'Không tìm thấy order.');
    return order;
  };

  const clientRecord = db.prepare('SELECT name, username FROM clients WHERE id = ?');

  const clientName = (clientId) => {
    if (!clientId) return null;
    const client = clientRecord.get(clientId);
    return client ? client.name || client.username : `Client #${clientId}`;
  };

  const parseRunner = (value, fallback) => {
    if (value === undefined || value === null || value === '') return fallback;
    try {
      return normalizeRunner(value, fallback);
    } catch {
      throw new HttpError(400, 'Model AI không hợp lệ.');
    }
  };

  const presentOrder = (order) => ({
    ...order,
    runner: normalizeRunner(order.runner, defaultRunner),
    client_name: clientName(order.client_id),
    denials: JSON.parse(order.denials),
    text_colors: JSON.parse(order.text_colors || '{}'),
    style_learn: order.style_learn ? JSON.parse(order.style_learn) : null,
    files: filesOf.all(order.id).map(({ stored_path, ...file }) => file),
  });

  // The WHERE clause makes each transition safe against a second click or a racing worker.
  const transition = (id, from, to, extra = '', extraValues = []) => {
    const placeholders = from.map(() => '?').join(', ');
    const { changes } = db.prepare(
      `UPDATE orders SET status = ?${extra} WHERE id = ? AND status IN (${placeholders})`,
    ).run(to, ...extraValues, id, ...from);
    if (!changes) throw new HttpError(409, 'Trạng thái order đã thay đổi, hãy tải lại.');
  };

  const runsOf = db.prepare('SELECT id, kind, request, session_id, runner, model, status, tokens, cost_usd, started_at, finished_at FROM order_runs WHERE order_id = ? ORDER BY id DESC');

  api.get('/sessions', (req, res) => {
    const orders = db.prepare(`SELECT * FROM orders WHERE status IN ('queued', 'running') OR started_at IS NOT NULL ORDER BY COALESCE(approved_at, created_at) DESC, id DESC`).all();
    const queue = orders.filter((order) => order.status === 'queued').sort((a, b) => a.approved_at.localeCompare(b.approved_at) || a.id - b.id);
    res.json(orders.map((order) => {
      const dir = orderDir(config, order.id);
      const runner = normalizeRunner(order.runner, defaultRunner);
      const active = ['queued', 'running'].includes(order.status);
      const runs = runsOf.all(order.id);
      const sessionPath = order.session_id ? sessionFile(dir, order.session_id, runner) : null;
      const resumable = Boolean(!active && order.session_id && sessionPath && fs.existsSync(sessionPath));
      return {
        id: order.id,
        title: order.title,
        client_name: clientName(order.client_id),
        style: order.style,
        runner,
        status: order.status,
        progress: order.progress,
        progress_label: order.progress_label,
        capcut_status: order.capcut_status,
        capcut_name: order.capcut_name,
        session_id: order.session_id,
        started_at: order.started_at,
        finished_at: order.finished_at,
        queue_position: order.status === 'queued' ? queue.findIndex((item) => item.id === order.id) + 1 : null,
        activity: order.status === 'running' ? lastActivity(readLogTail(path.join(dir, 'run.log'))) : '',
        runs,
        resume_command: resumable ? resumeCommand(path.resolve(dir), order.session_id, resolveRunnerBin(config, runner), runner) : null,
      };
    }));
  });

  api.get('/orders', (req, res) => {
    res.json(db.prepare('SELECT * FROM orders ORDER BY id DESC').all().map((order) => ({
      ...presentOrder(order),
      demo: listFiles(path.join(orderDir(config, order.id), 'output'))
        .filter((file) => file.isVideo)
        .sort((a, b) => b.modified - a.modified)[0] ?? null,
    })));
  });

  // What an order learns its style from: CapCut projects listed on this machine (none encrypted), or with source 'video'
  // the sample videos uploaded to POST /orders/:id/style-samples after the order is saved.
  const MAX_LEARN_PROJECTS = 10;
  const MAX_STYLE_SAMPLES = 10;
  const styleLearn = (style, learn, current = null) => {
    if (style !== LEARN_STYLE.id) return null;
    if (learn === undefined && current) return current;
    if (learn?.source === 'video') {
      const videos = (current ? JSON.parse(current).videos : null) ?? [];
      return JSON.stringify({ projects: [], videos, save: Boolean(learn.save), label: text(learn.label, 'tên style', { max: 120 }) });
    }
    const picked = [...new Set((Array.isArray(learn?.projects) ? learn.projects : []).map((p) => path.resolve(String(p))))];
    if (!picked.length) throw new HttpError(400, 'Chọn ít nhất một project CapCut mẫu.');
    if (picked.length > MAX_LEARN_PROJECTS) throw new HttpError(400, `Chọn tối đa ${MAX_LEARN_PROJECTS} project CapCut mẫu.`);
    const known = new Map(listCapcutProjects(effectiveConfig.capcutDrafts, effectiveConfig.pythonBin).map((p) => [path.resolve(p.path), p]));
    for (const dir of picked) {
      const project = known.get(dir);
      if (!project) throw new HttpError(400, `Không tìm thấy project CapCut: ${path.basename(dir)}`);
      if (project.encrypted) throw new HttpError(400, `Project "${project.name}" đã bị CapCut mã hoá nên không học được.`);
    }
    return JSON.stringify({ projects: picked, save: Boolean(learn.save), label: text(learn.label, 'tên style', { max: 120 }) });
  };

  api.post('/orders', (req, res) => {
    const allowedStyles = Object.keys(adminStylesMap(effectiveConfig.skillsDir));
    const style = oneOf(req.body?.style ?? 'auto', allowedStyles, 'Style');
    const learn = styleLearn(style, req.body?.learn);
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO orders (title, style, runner, brief, glossary, storyboard_review, capcut_export, motion_graphics, client_id, text_colors, style_learn) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      text(req.body?.title, 'tiêu đề', { required: true, max: 300 }),
      style,
      parseRunner(req.body?.runner, defaultRunner),
      text(req.body?.brief, 'yêu cầu'),
      text(req.body?.glossary, 'glossary', { max: GLOSSARY_MAX }),
      req.body?.storyboard_review ? 1 : 0,
      req.body?.capcut_export ? 1 : 0,
      req.body?.motion_graphics ? 1 : 0,
      req.user.id,
      textColors(req.body?.text_colors, styleColorsMap(effectiveConfig.skillsDir)[style]?.slots ?? []),
      learn,
    );
    fs.mkdirSync(path.join(orderDir(effectiveConfig, lastInsertRowid), 'input'), { recursive: true });
    res.status(201).json(presentOrder(getOrder.get(lastInsertRowid)));
  });

  api.get('/orders/:id', (req, res) => {
    const order = requireOrder(req.params.id);
    const dir = orderDir(config, order.id);
    res.json({
      ...presentOrder(order),
      log: readLogTail(path.join(dir, 'run.log')),
      outputs: listFiles(path.join(dir, 'output')).sort((a, b) => b.modified - a.modified),
      messages: messagesOf.all(order.id),
      marks: marksOf.all(order.id),
      storyboard: readStoryboard(dir),
      versions: listVersions(dir),
      render: renders.status(order.id),
    });
  });

  // Earlier demos, newest first; restoring one puts its demo, CapCut project and plan back in place.
  api.get('/orders/:id/versions/:n/file', (req, res) => {
    const order = requireOrder(req.params.id);
    const full = versionFile(orderDir(config, order.id), Number(req.params.n), req.query.path);
    if (!/^\d+$/.test(req.params.n) || !full || !fs.existsSync(full) || !fs.statSync(full).isFile()) throw new HttpError(404, 'Không tìm thấy file.');
    if (req.query.inline === '1' && VIDEO_EXT.has(path.extname(full).toLowerCase())) return res.sendFile(full, { dotfiles: 'allow' });
    res.download(full, path.basename(full), { dotfiles: 'allow' });
  });

  api.post('/orders/:id/versions/:n/restore', (req, res) => {
    const order = requireOrder(req.params.id);
    if (!['done', 'failed', 'cancelled'].includes(order.status)) throw new HttpError(409, 'Chỉ quay về bản cũ khi order không chạy.');
    const n = Number(req.params.n);
    renders.cancel(order.id);
    if (!/^\d+$/.test(req.params.n) || !restoreVersion(orderDir(config, order.id), n)) throw new HttpError(404, 'Không tìm thấy bản này.');
    db.prepare('UPDATE orders SET restored_from = ? WHERE id = ?').run(n, order.id);
    db.prepare(`INSERT INTO order_messages (order_id, role, text) VALUES (?, 'system', ?)`).run(order.id, `${req.user.name} đã quay về bản ${n}. Video demo và project CapCut giờ là bản đó; bản đang có trước đó vẫn nằm trong danh sách các bản.`);
    worker.refreshCapcut(order.id);
    res.json(presentOrder(getOrder.get(order.id)));
  });

  api.get('/orders/:id/storyboard/:beat', (req, res) => {
    const order = requireOrder(req.params.id);
    const beat = Number(req.params.beat);
    const alt = req.query.alt === undefined ? 0 : Number(req.query.alt);
    const file = storyboardThumb(orderDir(config, order.id), beat, alt);
    if (!Number.isInteger(beat) || beat < 1 || !Number.isInteger(alt) || alt < 0 || !fs.existsSync(file)) throw new HttpError(404, 'Không có ảnh cho nhịp này.');
    res.sendFile(file);
  });

  // Approving builds the edit; anything else is feedback and the agent rewrites the storyboard.
  // Shots the owner swapped by clicking are written into storyboard.json here, so no agent turn is spent on them.
  api.post('/orders/:id/storyboard', (req, res) => {
    const order = requireOrder(req.params.id);
    if (order.status !== 'storyboard') throw new HttpError(409, 'Trạng thái order đã thay đổi, hãy tải lại.');
    const approve = Boolean(req.body?.approve);
    const swapped = applySwaps(orderDir(config, order.id), req.body?.swaps);
    const note = text(req.body?.text, 'góp ý', { required: !approve && !swapped.length });
    const swapNote = swapped.length ? `\nNgười duyệt đã đổi cảnh (đã ghi vào storyboard.json):\n${swapped.join('\n')}` : '';
    const request = approve
      ? `Kịch bản đã được duyệt.${note ? ` Ghi chú thêm: ${note}` : ''}${swapNote}`
      : `${note}${swapNote}`.trim();
    transition(order.id, ['storyboard'], 'queued', ", approved_at = datetime('now'), finished_at = NULL, progress = 0, progress_label = NULL, pending_revision = ?, storyboard_status = ?", [request, approve ? 'approved' : 'waiting']);
    const shown = approve ? `Duyệt kịch bản${note ? `: ${note}` : '.'}` : note;
    db.prepare(`INSERT INTO order_messages (order_id, role, text) VALUES (?, 'user', ?)`).run(order.id, `${shown}${swapNote}`.trim());
    worker.tick();
    res.json(presentOrder(getOrder.get(order.id)));
  });

  api.patch('/orders/:id', (req, res) => {
    const order = requireOrder(req.params.id);
    if (order.status !== 'pending') throw new HttpError(409, 'Chỉ sửa được order đang chờ duyệt.');
    const body = req.body ?? {};
    const allowedStyles = Object.keys(adminStylesMap(effectiveConfig.skillsDir));
    const nextStyle = body.style !== undefined ? oneOf(body.style, allowedStyles, 'Style') : order.style;
    const learn = styleLearn(nextStyle, body.learn, order.style_learn);
    db.prepare('UPDATE orders SET title = ?, style = ?, runner = ?, brief = ?, glossary = ?, storyboard_review = ?, capcut_export = ?, motion_graphics = ?, text_colors = ?, style_learn = ? WHERE id = ?').run(
      text(body.title ?? order.title, 'tiêu đề', { required: true, max: 300 }),
      nextStyle,
      parseRunner(body.runner, normalizeRunner(order.runner, defaultRunner)),
      text(body.brief ?? order.brief, 'yêu cầu'),
      text(body.glossary ?? order.glossary, 'glossary', { max: GLOSSARY_MAX }),
      body.storyboard_review === undefined ? order.storyboard_review : (body.storyboard_review ? 1 : 0),
      body.capcut_export === undefined ? order.capcut_export : (body.capcut_export ? 1 : 0),
      body.motion_graphics === undefined ? order.motion_graphics : (body.motion_graphics ? 1 : 0),
      body.text_colors === undefined && nextStyle === order.style
        ? order.text_colors
        : textColors(body.text_colors, styleColorsMap(effectiveConfig.skillsDir)[nextStyle]?.slots ?? []),
      learn,
      order.id,
    );
    res.json(presentOrder(getOrder.get(order.id)));
  });

  const saveUploads = (req) => {
    const roll = ['b', 'v'].includes(req.query.roll) ? req.query.roll : 'a';
    const insert = db.prepare('INSERT INTO order_files (order_id, original_name, stored_path, size, roll) VALUES (?, ?, ?, ?, ?)');
    for (const file of req.files ?? []) {
      insert.run(req.params.id, file.originalname, file.path, file.size, roll);
    }
  };

  const upload = multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => {
        const dir = path.join(orderDir(config, req.params.id), 'input');
        fs.mkdir(dir, { recursive: true }, (err) => cb(err, dir));
      },
      filename: (req, file, cb) => {
        // Multer hands over UTF-8 file names decoded as latin1.
        file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
        cb(null, safeFileName(file.originalname));
      },
    }),
    limits: { fileSize: config.maxUploadBytes, files: 50 },
  });

  api.post('/orders/:id/files', (req, res, next) => {
    const order = requireOrder(req.params.id);
    if (order.status !== 'pending') throw new HttpError(409, 'Chỉ thêm file khi order đang chờ duyệt.');
    next();
  }, upload.array('files'), (req, res) => {
    saveUploads(req);
    res.status(201).json(presentOrder(getOrder.get(req.params.id)));
  });

  // Footage already on this machine is used where it lies: the order keeps its path, never a copy, and never writes to it.
  const requireLocal = (req) => {
    if (!isLocal(req)) throw new HttpError(403, 'Chỉ dùng thẳng file trên máy khi mở web trên chính máy chạy server.');
  };
  const linkFiles = (orderId, roll, files) => {
    const insert = db.prepare('INSERT INTO order_files (order_id, original_name, stored_path, size, roll) VALUES (?, ?, ?, ?, ?)');
    for (const { name, path: file, size } of files) insert.run(orderId, name, file, size, roll);
  };
  const localFile = (p) => {
    const file = path.resolve(String(p));
    const st = path.isAbsolute(String(p)) ? fs.statSync(file, { throwIfNoEntry: false }) : null;
    if (!st?.isFile()) throw new HttpError(400, `Không tìm thấy file: ${p}`);
    return { name: path.basename(file).normalize('NFC'), path: file, size: st.size };
  };

  api.post('/local-files/pick', async (req, res) => {
    requireLocal(req);
    res.json({ files: (await pickNative('Chon file footage', { files: true })).map(localFile) });
  });

  // Browsers hide the path of a dropped file; find it from its name, size and date, first where footage came from before.
  api.post('/local-files/locate', async (req, res) => {
    requireLocal(req);
    const files = (Array.isArray(req.body?.files) ? req.body.files : []).slice(0, 500)
      .map((f) => ({ name: String(f?.name ?? ''), size: Number(f?.size), mtime: Number(f?.mtime) }));
    const recent = db.prepare('SELECT stored_path FROM order_files ORDER BY id DESC LIMIT 200').all().map((f) => path.dirname(f.stored_path));
    const roots = [...[...new Set(recent)].map((dir) => ({ dir, depth: 1 })), ...defaultSearchRoots()];
    res.json({ paths: await locateFiles(files, roots, config.dataDir) });
  });

  api.post('/orders/:id/links', (req, res) => {
    requireLocal(req);
    const order = requireOrder(req.params.id);
    if (order.status !== 'pending') throw new HttpError(409, 'Chỉ thêm file khi order đang chờ duyệt.');
    const roll = oneOf(req.body?.roll ?? 'a', ['a', 'b', 'v'], 'Loại nguồn');
    const paths = Array.isArray(req.body?.paths) ? req.body.paths : [];
    if (!paths.length || paths.length > 500) throw new HttpError(400, 'Chọn từ 1 đến 500 file.');
    linkFiles(order.id, roll, paths.map(localFile));
    res.status(201).json(presentOrder(getOrder.get(order.id)));
  });

  // Shared source library: browse it, then use the picked files in the order, also where they lie.
  const library = () => libraryRoot(configuredLibrary());

  api.get('/library', (req, res) => {
    const root = library();
    if (!root) return res.json({ configured: false, path: configuredLibrary() });
    res.json({ configured: true, path: configuredLibrary(), ...listLibrary(root, req.query.dir) });
  });

  api.post('/orders/:id/library', (req, res) => {
    const order = requireOrder(req.params.id);
    if (order.status !== 'pending') throw new HttpError(409, 'Chỉ thêm file khi order đang chờ duyệt.');
    const roll = oneOf(req.body?.roll ?? 'a', ['a', 'b', 'v'], 'Loại nguồn');
    const paths = Array.isArray(req.body?.paths) ? req.body.paths.map(String) : [];
    if (!paths.length || paths.length > 50) throw new HttpError(400, 'Chọn từ 1 đến 50 file trong kho.');
    const root = library();
    linkFiles(order.id, roll, paths.map((rel) => libraryFile(root, rel)).map((f) => ({ ...f, path: f.real })));
    res.status(201).json(presentOrder(getOrder.get(order.id)));
  });

  // Sample videos of style "learn": kept beside the order's input, not in it, so they never reach the edit as footage.
  const sampleUpload = multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => {
        const dir = styleSamplesDir(orderDir(config, req.params.id));
        fs.mkdir(dir, { recursive: true }, (err) => cb(err, dir));
      },
      filename: (req, file, cb) => {
        file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
        cb(null, safeFileName(file.originalname));
      },
    }),
    fileFilter: (req, file, cb) => cb(null, VIDEO_EXT.has(path.extname(file.originalname).toLowerCase())),
    limits: { fileSize: config.maxUploadBytes, files: MAX_STYLE_SAMPLES },
  });
  const sampleOrder = (req) => {
    const order = requireOrder(req.params.id);
    if (order.status !== 'pending') throw new HttpError(409, 'Chỉ đổi video mẫu khi order đang chờ duyệt.');
    if (order.style !== LEARN_STYLE.id) throw new HttpError(400, 'Order không dùng style học từ mẫu.');
    return order;
  };
  const saveSamples = (order, videos) => {
    const learn = JSON.parse(order.style_learn || '{}');
    db.prepare('UPDATE orders SET style_learn = ? WHERE id = ?').run(JSON.stringify({ ...learn, projects: [], videos }), order.id);
  };

  api.post('/orders/:id/style-samples', (req, res, next) => {
    sampleOrder(req);
    next();
  }, sampleUpload.array('files'), (req, res) => {
    const order = sampleOrder(req);
    const added = (req.files ?? []).map((file) => path.basename(file.path));
    const videos = [...(JSON.parse(order.style_learn || '{}').videos ?? []), ...added];
    if (!added.length) throw new HttpError(400, 'Chưa có video mẫu nào (nhận .mp4, .mov, .m4v, .webm).');
    if (videos.length > MAX_STYLE_SAMPLES) {
      for (const file of req.files) fs.rmSync(file.path, { force: true });
      throw new HttpError(400, `Tối đa ${MAX_STYLE_SAMPLES} video mẫu.`);
    }
    saveSamples(order, videos);
    res.status(201).json(presentOrder(getOrder.get(order.id)));
  });

  api.delete('/orders/:id/style-samples/:name', (req, res) => {
    const order = sampleOrder(req);
    const videos = JSON.parse(order.style_learn || '{}').videos ?? [];
    if (!videos.includes(req.params.name)) throw new HttpError(404, 'Không tìm thấy video mẫu.');
    fs.rmSync(path.join(styleSamplesDir(orderDir(config, order.id)), req.params.name), { force: true });
    saveSamples(order, videos.filter((name) => name !== req.params.name));
    res.json(presentOrder(getOrder.get(order.id)));
  });

  api.post('/orders/:id/approve', (req, res) => {
    const order = requireOrder(req.params.id);
    const rolls = new Set(filesOf.all(order.id).map((file) => file.roll));
    const problem = sourceError(rolls.has('a'), rolls.has('b'), rolls.has('v'));
    if (problem) throw new HttpError(400, problem);
    const learn = order.style === LEARN_STYLE.id ? JSON.parse(order.style_learn || '{}') : null;
    if (learn && !learn.projects?.length && !learn.videos?.length) throw new HttpError(400, 'Chọn project CapCut hoặc tải lên video mẫu để học style.');
    transition(order.id, ['pending'], 'queued', ", approved_at = datetime('now')");
    worker.tick();
    res.json(presentOrder(getOrder.get(order.id)));
  });

  const cancelOrder = (order) => {
    if (order.status === 'running') {
      worker.cancelRunning(order.id);
    } else {
      transition(order.id, ['pending', 'queued', 'storyboard'], 'cancelled', ", pending_revision = NULL, finished_at = datetime('now')");
    }
  };

  api.post('/orders/:id/cancel', (req, res) => {
    const order = requireOrder(req.params.id);
    cancelOrder(order);
    res.json(presentOrder(getOrder.get(order.id)));
  });

  api.post('/orders/:id/reopen', (req, res) => {
    const order = requireOrder(req.params.id);
    transition(order.id, ['done', 'failed', 'cancelled', 'storyboard'], 'pending', ', session_id = NULL, progress = 0, progress_label = NULL, capcut_seed_hash = NULL, capcut_retried = 0, storyboard_status = NULL, approved_at = NULL, started_at = NULL, finished_at = NULL');
    db.prepare('DELETE FROM order_messages WHERE order_id = ?').run(order.id);
    db.prepare('DELETE FROM order_marks WHERE order_id = ?').run(order.id);
    res.json(presentOrder(getOrder.get(order.id)));
  });

  // Runs the failed run again as it was: a first run starts over, any later run resends its request in the same session.
  api.post('/orders/:id/retry', (req, res) => {
    const order = requireOrder(req.params.id);
    const last = runsOf.get(order.id);
    if (order.status !== 'failed' || !last) throw new HttpError(409, 'Chỉ thử lại được lượt chạy vừa lỗi.');
    transition(order.id, ['failed'], 'queued', ", approved_at = datetime('now'), finished_at = NULL, progress = 0, progress_label = NULL, pending_revision = ?", [last.kind === 'first' ? null : last.request]);
    db.prepare(`INSERT INTO order_messages (order_id, role, text) VALUES (?, 'system', 'Thử lại lượt trước.')`).run(order.id);
    worker.tick();
    res.json(presentOrder(getOrder.get(order.id)));
  });

  // Sending is the owner's go-ahead for this revision, so it queues without a separate approval.
  const sendRevision = (order, message) => {
    if (!order.started_at) throw new HttpError(409, 'Order chưa chạy nên chưa có gì để sửa.');
    transition(order.id, ['done', 'failed', 'cancelled'], 'queued', ", approved_at = datetime('now'), finished_at = NULL, progress = 0, progress_label = NULL, pending_revision = ?", [message]);
    db.prepare(`INSERT INTO order_messages (order_id, role, text) VALUES (?, 'user', ?)`).run(order.id, message);
  };

  api.post('/orders/:id/messages', (req, res) => {
    const order = requireOrder(req.params.id);
    sendRevision(order, text(req.body?.text, 'nội dung', { required: true }));
    worker.tick();
    res.status(201).json(presentOrder(getOrder.get(order.id)));
  });

  const sendMarks = (order, file, note) => {
    const marks = marksOf.all(order.id).filter((mark) => mark.path === file);
    if (!marks.length) throw new HttpError(400, 'Chưa có mark nào để gửi.');
    const lines = marks.map((mark) => {
      const time = mark.end_seconds === null
        ? formatTimecode(mark.start_seconds)
        : `${formatTimecode(mark.start_seconds)} đến ${formatTimecode(mark.end_seconds)}`;
      return `- ${time}: ${mark.text}`;
    });
    const extra = note ? `\n\nGóp ý chung: ${note}` : '';
    sendRevision(order, `Feedback theo mốc thời gian trên file ${file}:\n${lines.join('\n')}${extra}`);
    db.prepare('DELETE FROM order_marks WHERE order_id = ? AND path = ?').run(order.id, file);
    worker.tick();
  };

  const mountMarks = (router, findOrder) => {
  router.post('/orders/:id/marks', (req, res) => {
    const order = findOrder(req);
    const file = String(req.body?.path ?? '');
    if (!listFiles(path.join(orderDir(config, order.id), 'output')).some((output) => output.path === file && output.isVideo)) {
      throw new HttpError(400, 'Không tìm thấy video này.');
    }
    const start = markTime(req.body?.start, 'Điểm đầu');
    const end = req.body?.end === undefined || req.body?.end === null ? null : markTime(req.body.end, 'Điểm cuối');
    if (end !== null && end <= start) throw new HttpError(400, 'Điểm cuối phải sau điểm đầu.');
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO order_marks (order_id, path, start_seconds, end_seconds, text) VALUES (?, ?, ?, ?, ?)',
    ).run(order.id, file, start, end, text(req.body?.text, 'nội dung', { required: true }));
    res.status(201).json({ id: Number(lastInsertRowid) });
  });

  router.patch('/orders/:id/marks/:markId', (req, res) => {
    const order = findOrder(req);
    const mark = marksOf.all(order.id).find((item) => item.id === Number(req.params.markId));
    if (!mark) throw new HttpError(404, 'Không tìm thấy mark.');
    const body = req.body ?? {};
    const start = 'start' in body ? markTime(body.start, 'Điểm đầu') : mark.start_seconds;
    const end = 'end' in body
      ? (body.end === null ? null : markTime(body.end, 'Điểm cuối'))
      : mark.end_seconds;
    if (end !== null && end <= start) throw new HttpError(400, 'Điểm cuối phải sau điểm đầu.');
    db.prepare('UPDATE order_marks SET start_seconds = ?, end_seconds = ?, text = ? WHERE id = ?').run(
      start,
      end,
      text(body.text ?? mark.text, 'nội dung', { required: true }),
      mark.id,
    );
    res.json({ ok: true });
  });

  router.delete('/orders/:id/marks/:markId', (req, res) => {
    const order = findOrder(req);
    const { changes } = db.prepare('DELETE FROM order_marks WHERE id = ? AND order_id = ?').run(req.params.markId, order.id);
    if (!changes) throw new HttpError(404, 'Không tìm thấy mark.');
    res.json({ ok: true });
  });

    // The marks become one feedback message; the timecodes only hold for the file they were made on, so it is named.
    router.post('/orders/:id/marks/send', (req, res) => {
      const order = findOrder(req);
      sendMarks(order, String(req.body?.path ?? ''), text(req.body?.text, 'nội dung'));
      res.status(201).json({ ok: true });
    });
  };

  mountMarks(api, (req) => requireOrder(req.params.id));

  api.post('/orders/:id/capcut/overwrite', (req, res) => {
    const order = requireOrder(req.params.id);
    if (order.capcut_status !== 'conflict') throw new HttpError(409, 'Project CapCut không còn ở trạng thái này, hãy tải lại.');
    worker.overwriteCapcut(order.id);
    res.json(presentOrder(getOrder.get(order.id)));
  });

  // Builds the CapCut project from plan.json on the server (no agent run), then installs it as after any edit.
  const exportCapcut = (order) => {
    const { errors } = buildStage(planPathOf(config, order.id));
    if (!errors.length) worker.refreshCapcut(order.id);
    return errors;
  };

  // Turns the CapCut export on for an order made without it.
  api.post('/orders/:id/capcut/export', (req, res) => {
    const order = requireOrder(req.params.id);
    if (!effectiveConfig.capcutDrafts) throw new HttpError(409, 'Máy chủ chưa cài CapCut.');
    if (['queued', 'running'].includes(order.status)) throw new HttpError(409, 'Agent đang làm order này. Chờ xong rồi xuất.');
    if (!fs.existsSync(planPathOf(config, order.id))) throw new HttpError(409, 'Order chưa có bản dựng để xuất.');
    db.prepare('UPDATE orders SET capcut_export = 1 WHERE id = ?').run(order.id);
    let errors;
    try {
      errors = exportCapcut(getOrder.get(order.id));
    } catch (err) {
      errors = [err.message];
    }
    if (errors.length) db.prepare('UPDATE orders SET capcut_export = ? WHERE id = ?').run(order.capcut_export, order.id);
    if (errors.length) throw new HttpError(400, `Chưa xuất được project CapCut: ${errors.slice(0, 5).join('; ')}`);
    res.json(presentOrder(getOrder.get(order.id)));
  });

  // Removes only the app's own copy under the data folder, never the source paths on the machine.
  api.delete('/orders/:id', (req, res) => {
    const order = requireOrder(req.params.id);
    if (order.status === 'running') throw new HttpError(409, 'Hãy huỷ order trước khi xoá.');
    renders.cancel(order.id);
    db.prepare('DELETE FROM orders WHERE id = ?').run(order.id);
    fs.rmSync(orderDir(config, order.id), { recursive: true, force: true });
    res.json({ ok: true });
  });

  const sendOutput = (order, req, res) => {
    const root = path.resolve(orderDir(config, order.id), 'output');
    const full = path.resolve(root, String(req.query.path ?? ''));
    const isVideo = VIDEO_EXT.has(path.extname(full).toLowerCase());
    if (!full.startsWith(root + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new HttpError(404, 'Không tìm thấy file.');
    }
    // Only videos play inline; everything else downloads so its content never runs on this origin.
    if (req.query.inline === '1' && isVideo) {
      return res.sendFile(full, { dotfiles: 'allow' });
    }
    res.download(full, path.basename(full), { dotfiles: 'allow' });
  };

  api.get('/orders/:id/output', (req, res) => sendOutput(requireOrder(req.params.id), req, res));

  // The finished MP4, rendered from capcut/plan.json on request over output/demo.mp4.
  api.get('/orders/:id/render', (req, res) => res.json(renders.status(requireOrder(req.params.id).id)));
  api.post('/orders/:id/render', (req, res) => {
    const order = requireOrder(req.params.id);
    if (['queued', 'running'].includes(order.status)) throw new HttpError(409, 'Order đang chạy, xuất MP4 sau khi xong.');
    // The folder can only open on the machine running the server, so only for a browser on that same machine.
    if (!renders.enqueue(order.id, { openFolder: isLocal(req) })) throw new HttpError(409, 'Order chưa có plan để xuất MP4.');
    res.json(renders.status(order.id));
  });
  api.get('/orders/:id/preview', async (req, res) => {
    const order = requireOrder(req.params.id);
    const plan = planPathOf(config, order.id);
    if (!fs.existsSync(plan)) throw new HttpError(404, 'Order chưa có plan để xem trước.');
    res.json(await preview.props(order.id, plan));
  });
  api.get('/orders/:id/media/:key', async (req, res) => {
    const file = preview.file(requireOrder(req.params.id).id, req.params.key);
    if (!file || !fs.existsSync(file)) throw new HttpError(404, 'Không tìm thấy file.');
    // Always the preview copy for heavy footage, waiting while it is made: one URL must not switch files between range requests.
    res.sendFile(await playable(file, cacheDirFor(planPathOf(config, req.params.id))), { dotfiles: 'allow' });
  });
  // Timeline pictures for a media file the editor was handed: its waveform and a strip of its frames.
  const mediaCache = path.join(config.dataDir, 'media_cache');
  const mediaOf = (req) => {
    const file = preview.file(requireOrder(req.params.id).id, req.params.key);
    if (!file || !fs.existsSync(file)) throw new HttpError(404, 'Không tìm thấy file.');
    return file;
  };
  api.get('/orders/:id/media/:key/peaks', async (req, res) => {
    const out = await peaks(mediaOf(req), mediaCache);
    if (!out) throw new HttpError(422, 'Không đọc được âm thanh của file.');
    res.set('Cache-Control', 'private, max-age=86400').type('application/octet-stream').sendFile(out, { dotfiles: 'allow' });
  });
  api.get('/orders/:id/media/:key/poster', async (req, res) => {
    const out = await poster(mediaOf(req), mediaCache);
    if (!out) throw new HttpError(422, 'Không đọc được hình của file.');
    res.set('Cache-Control', 'private, max-age=86400').type('image/jpeg').sendFile(out, { dotfiles: 'allow' });
  });
  api.get('/orders/:id/media/:key/strip', async (req, res) => {
    const out = await strip(mediaOf(req), mediaCache);
    if (!out) throw new HttpError(422, 'Không đọc được hình của file.');
    res.set({ 'Cache-Control': 'private, max-age=86400', 'X-Frames': String(out.frames), 'X-Duration': String(out.dur) }).sendFile(out.file, { dotfiles: 'allow' });
  });
  const editorLinksFile = (id) => path.join(orderDir(config, id), 'work', 'editor_links.json');
  const editorLinks = (id) => (fs.existsSync(editorLinksFile(id)) ? JSON.parse(fs.readFileSync(editorLinksFile(id), 'utf8')) : []);
  // Web editor: the plan with URLs for its media, the media library, and saving the plan back.
  const editor = createEditor({
    config: effectiveConfig,
    skillDirOf: (order) => resolveSkillForOrder(order, { skillsDir: effectiveConfig.skillsDir }).skill?.kitDir ?? null,
    libraryRoot: library,
    linked: (order) => ({ order: filesOf.all(order.id).map((f) => f.stored_path), kho: editorLinks(order.id) }),
  });
  const editSessions = new Map(); // order id -> the editor session whose first save already kept a version
  const withUrls = (orderId, items) => items.flatMap((it) => {
    try {
      return [{ ...it, url: preview.urlFor(orderId, it.path) }];
    } catch {
      return [];
    }
  });

  api.get('/orders/:id/editor', async (req, res) => {
    const order = requireOrder(req.params.id);
    const planPath = planPathOf(config, order.id);
    if (!fs.existsSync(planPath)) throw new HttpError(404, 'Order chưa có plan để chỉnh sửa.');
    const raw = fs.readFileSync(planPath);
    const plan = JSON.parse(raw);
    const media = {};
    const missing = [];
    for (const file of new Set(planFiles(plan))) {
      try {
        media[file] = preview.urlFor(order.id, file);
      } catch {
        missing.push(file);
      }
    }
    const timed = Object.keys(media).filter((f) => !/\.(png|jpe?g|webp|ttf|otf)$/i.test(f));
    const info = Object.fromEntries(await editor.probeAll(timed));
    res.json({
      id: order.id,
      title: order.title,
      plan,
      hash: sha(raw),
      media,
      missing,
      info,
      tpl: readTpl(plan),
      fonts: withUrls(order.id, await editor.library(order, 'font')),
      locked: ['queued', 'running'].includes(order.status),
      render: renders.status(order.id),
    });
  });

  api.get('/orders/:id/editor/library', async (req, res) => {
    const order = requireOrder(req.params.id);
    const kind = oneOf(req.query.kind, ['video', 'image', 'sfx', 'music'], 'Loại');
    res.json({ items: withUrls(order.id, await editor.library(order, kind)), kho: Boolean(library()) });
  });

  // A source-library file offered to this order's editor from now on; it stays in the library, only its path is kept.
  api.post('/orders/:id/editor/import', async (req, res) => {
    const order = requireOrder(req.params.id);
    const root = library();
    if (!root) throw new HttpError(400, 'Máy chủ chưa cấu hình kho source.');
    const file = libraryFile(root, String(req.body?.path ?? ''));
    const target = file.real;
    const links = editorLinks(order.id);
    if (!links.includes(target)) {
      fs.mkdirSync(path.dirname(editorLinksFile(order.id)), { recursive: true });
      fs.writeFileSync(editorLinksFile(order.id), JSON.stringify([...links, target]));
    }
    // Heavy footage gets its preview copy now, so it plays as soon as it is on the timeline.
    await playable(target, cacheDirFor(planPathOf(config, order.id)));
    const [item] = withUrls(order.id, [{ group: 'Lấy từ kho', name: file.name, path: target, ...(await editor.probeAll([target])).get(target) }]);
    res.status(201).json(item);
  });

  api.put('/orders/:id/editor', (req, res) => {
    const order = requireOrder(req.params.id);
    if (['queued', 'running'].includes(order.status)) throw new HttpError(409, 'Agent đang làm order này. Chờ xong rồi lưu.');
    const planPath = planPathOf(config, order.id);
    if (!fs.existsSync(planPath)) throw new HttpError(404, 'Order chưa có plan.');
    const raw = fs.readFileSync(planPath);
    if (sha(raw) !== req.body?.base) throw new HttpError(409, 'Plan vừa được thay đổi ở nơi khác (agent sửa hoặc quay về bản cũ). Tải lại trang để xem bản mới.');
    let next;
    try {
      next = editor.validate(order, JSON.parse(raw), req.body?.plan);
    } catch (err) {
      throw new HttpError(400, err.message);
    }
    const dir = orderDir(config, order.id);
    // What the agent last made, so its next revision can be told what people changed by hand.
    const agentCopy = path.join(dir, 'work', 'plan.agent.json');
    if (!fs.existsSync(agentCopy)) {
      fs.mkdirSync(path.dirname(agentCopy), { recursive: true });
      fs.writeFileSync(agentCopy, raw);
    }
    const session = String(req.body?.session ?? '').slice(0, 64);
    if (editSessions.get(order.id) !== session) {
      saveVersion(dir, 'Trước khi sửa trên trình chỉnh sửa');
      editSessions.set(order.id, session);
    }
    const text = JSON.stringify(next, null, 1);
    fs.writeFileSync(`${planPath}.part`, text);
    fs.renameSync(`${planPath}.part`, planPath);
    db.prepare(`UPDATE orders SET plan_edited_at = datetime('now') WHERE id = ?`).run(order.id);
    // The CapCut project follows hand edits too; a plan CapCut cannot take is reported, never blocks the save.
    let capcut = null;
    if (order.capcut_export && effectiveConfig.capcutDrafts) {
      try {
        const errors = exportCapcut(order);
        if (errors.length) capcut = `Đã lưu, nhưng project CapCut chưa cập nhật: ${errors[0]}`;
      } catch (err) {
        capcut = `Đã lưu, nhưng project CapCut chưa cập nhật: ${err.message}`;
      }
    }
    res.json({ hash: sha(fs.readFileSync(planPath)), render: renders.status(order.id), capcut });
  });

  // AI Motion Graphics clips (HyperFrames): generate, revise, cancel and delete per order.
  const presentMotion = async (clip) => {
    const ready = clip.status === 'done' && clip.output_path && fs.existsSync(clip.output_path);
    const meta = ready ? (await editor.probeAll([clip.output_path])).get(clip.output_path) : null;
    const mtime = ready ? Math.round(fs.statSync(clip.output_path).mtimeMs) : null;
    return {
      id: clip.id,
      order_id: clip.order_id,
      title: clip.title,
      prompt: clip.prompt,
      mode: clip.mode,
      duration: clip.duration,
      at: clip.at,
      status: clip.status,
      error: clip.error,
      created_at: clip.created_at,
      finished_at: clip.finished_at,
      name: clip.output_path ? path.basename(clip.output_path) : '',
      path: ready ? clip.output_path : null,
      url: ready ? preview.urlFor(clip.order_id, clip.output_path) : null,
      mtime,
      dur: meta?.dur ?? clip.duration,
      w: meta?.w ?? null,
      h: meta?.h ?? null,
    };
  };

  const requireMotionClip = (orderId, clipId) => {
    const clip = motions.get(Number(clipId));
    if (!clip || clip.order_id !== orderId) throw new HttpError(404, 'Không tìm thấy clip hoạt họa.');
    return clip;
  };

  api.get('/orders/:id/motion', async (req, res) => {
    const order = requireOrder(req.params.id);
    const clips = await Promise.all(motions.list(order.id).map(presentMotion));
    res.json({ clips });
  });

  api.post('/orders/:id/motion', async (req, res) => {
    const order = requireOrder(req.params.id);
    const prompt = text(req.body?.prompt, 'mô tả hoạt họa', { required: true, max: 2000 });
    const mode = req.body?.mode === 'transparent' ? 'transparent' : 'full';
    const rawDur = req.body?.duration === undefined ? 4 : Number(req.body.duration);
    if (!Number.isFinite(rawDur) || rawDur < 1 || rawDur > 30) throw new HttpError(400, 'Thời lượng hoạt họa phải từ 1 đến 30 giây.');
    const at = req.body?.at === undefined || req.body?.at === null ? null : Number(req.body.at);
    const title = text(req.body?.title, 'tên clip', { max: 120 });
    const clip = motions.enqueue(order.id, { prompt, mode, duration: rawDur, at: Number.isFinite(at) ? at : null, title });
    res.status(201).json(await presentMotion(clip));
  });

  api.post('/orders/:id/motion/:clipId/revise', async (req, res) => {
    const order = requireOrder(req.params.id);
    const clip = requireMotionClip(order.id, req.params.clipId);
    const instruction = text(req.body?.prompt, 'yêu cầu sửa', { required: true, max: 2000 });
    const mode = req.body?.mode === 'transparent' || req.body?.mode === 'full' ? req.body.mode : undefined;
    const rawDur = req.body?.duration === undefined ? undefined : Number(req.body.duration);
    if (rawDur !== undefined && (!Number.isFinite(rawDur) || rawDur < 1 || rawDur > 30)) {
      throw new HttpError(400, 'Thời lượng hoạt họa phải từ 1 đến 30 giây.');
    }
    try {
      const updated = motions.revise(clip.id, instruction, { mode, duration: rawDur });
      res.json(await presentMotion(updated));
    } catch (err) {
      throw new HttpError(409, err.message);
    }
  });

  api.post('/orders/:id/motion/:clipId/cancel', async (req, res) => {
    const order = requireOrder(req.params.id);
    const clip = requireMotionClip(order.id, req.params.clipId);
    res.json(await presentMotion(motions.cancel(clip.id)));
  });

  api.delete('/orders/:id/motion/:clipId', (req, res) => {
    const order = requireOrder(req.params.id);
    const clip = requireMotionClip(order.id, req.params.clipId);
    const planPath = planPathOf(config, order.id);
    if (clip.output_path && fs.existsSync(planPath)) {
      const used = new Set(planFiles(JSON.parse(fs.readFileSync(planPath, 'utf8'))));
      if (used.has(path.resolve(clip.output_path))) {
        throw new HttpError(409, 'Clip đang được dùng trên timeline. Hãy gỡ khỏi timeline và lưu trước khi xoá.');
      }
    }
    try {
      motions.remove(clip.id);
    } catch (err) {
      throw new HttpError(409, err.message);
    }
    res.status(204).end();
  });

  api.post('/orders/:id/render/cancel', (req, res) => {
    const order = requireOrder(req.params.id);
    renders.cancel(order.id);
    res.json(renders.status(order.id));
  });

  // Free-form AI Chat & CapCut Project Assistant (every account, like orders)
  api.get('/chats', (req, res) => {
    res.json({
      threads: chats.listThreads(),
      capcutDrafts: Boolean(effectiveConfig.capcutDrafts),
    });
  });

  api.post('/chats', (req, res) => {
    const thread = chats.createThread({
      title: req.body?.title,
      projectPath: req.body?.projectPath ?? null,
      runner: req.body?.runner,
    });
    res.status(201).json(thread);
  });

  api.get('/chats/:id', (req, res) => {
    res.json(chats.getThread(Number(req.params.id)));
  });

  api.patch('/chats/:id', (req, res) => {
    res.json(chats.updateThread(Number(req.params.id), {
      title: req.body?.title,
      projectPath: req.body?.projectPath,
      runner: req.body?.runner,
      pinned: req.body?.pinned,
    }));
  });

  api.delete('/chats/:id', (req, res) => {
    chats.deleteThread(Number(req.params.id));
    res.status(204).end();
  });

  const chatUpload = multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => {
        const dir = chats.uploadsDirFor(req.params.id);
        fs.mkdir(dir, { recursive: true }, (err) => cb(err, dir));
      },
      filename: (req, file, cb) => {
        file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
        cb(null, safeFileName(file.originalname));
      },
    }),
    limits: { files: 10, fileSize: Math.min(effectiveConfig.maxUploadBytes ?? 200 * 1024 * 1024, 500 * 1024 * 1024) },
  });

  const maybeChatUpload = (req, res, next) => {
    if (req.is('multipart/form-data')) return chatUpload.array('files', 10)(req, res, next);
    return next();
  };

  // Native folder dialog on the server's screen: the app runs on the editor's own machine.
  api.post('/chats/pick-folder', async (req, res) => {
    if (!isLocal(req)) throw new HttpError(403, 'Chỉ chọn được thư mục khi mở web trên chính máy chạy server.');
    const picked = await pickNative('Chon thu muc gui cho AI');
    res.json(picked ? { cancelled: false, path: picked } : { cancelled: true });
  });

  // Browsers hide the path of a dropped folder; find it on this machine from its name and a few of its children.
  api.post('/chats/locate-folder', async (req, res) => {
    if (!isLocal(req)) throw new HttpError(403, 'Chỉ tìm được thư mục khi mở web trên chính máy chạy server.');
    const name = String(req.body?.name ?? '').trim();
    if (!name || /[\\/]/.test(name)) throw new HttpError(400, 'Tên thư mục không hợp lệ.');
    const children = (Array.isArray(req.body?.children) ? req.body.children : []).slice(0, 50).map((c) => ({
      name: String(c?.name ?? ''),
      dir: Boolean(c?.dir),
      size: Number.isFinite(c?.size) ? c.size : undefined,
    })).filter((c) => c.name && !/[\\/]/.test(c.name));
    res.json({ matches: await locateFolder({ name, children }) });
  });

  api.post('/chats/:id/messages', (req, res, next) => {
    // Validate thread exists before accepting multipart bytes onto disk.
    chats.assertThread(Number(req.params.id));
    next();
  }, maybeChatUpload, (req, res) => {
    const uploaded = (req.files ?? []).map((f) => ({
      name: f.originalname,
      stored: path.basename(f.path),
      path: f.path,
      size: f.size,
      mime: f.mimetype || '',
      kind: attachmentKind(f.originalname, f.mimetype || ''),
    }));
    const cleanup = () => {
      for (const f of uploaded) fs.rmSync(f.path, { force: true });
    };
    // Folders picked with the native dialog are linked in place, not copied.
    let linked = [];
    try {
      const raw = req.body?.folders ? JSON.parse(req.body.folders) : [];
      linked = (Array.isArray(raw) ? raw : []).map((p) => {
        const dir = path.resolve(String(p));
        if (!path.isAbsolute(String(p)) || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
          throw new HttpError(400, `Không tìm thấy thư mục: ${p}`);
        }
        return { name: path.basename(dir) || dir, path: dir, kind: 'folder', linked: true };
      });
    } catch (err) {
      cleanup();
      throw err instanceof HttpError ? err : new HttpError(400, 'Danh sách thư mục không hợp lệ.');
    }
    try {
      res.status(202).json(chats.sendMessage(Number(req.params.id), req.body?.text, [...uploaded, ...linked]));
    } catch (err) {
      cleanup();
      throw err;
    }
  });

  api.get('/chats/:id/stream', (req, res) => {
    const thread = chats.getThread(Number(req.params.id));
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    const send = (event, payload) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };
    send('state', { status: thread.status, status_label: thread.status_label, live_text: thread.live_text || '', steps: thread.live_steps || [] });
    const unsub = chats.subscribe(thread.id, send);
    const keepalive = setInterval(() => res.write(': ping\n\n'), 15_000);
    keepalive.unref();
    req.on('close', () => {
      clearInterval(keepalive);
      unsub();
    });
  });

  api.get('/chats/:id/attachments/:file', (req, res) => {
    const file = chats.resolveAttachmentFile(Number(req.params.id), req.params.file);
    res.sendFile(file);
  });

  api.get('/chats/:id/work-file', (req, res) => {
    const file = chats.resolveWorkFile(Number(req.params.id), req.query.path);
    res.sendFile(file);
  });

  api.get('/chats/:id/support-log', (req, res) => {
    const { name, zip } = chats.supportZip(Number(req.params.id));
    res.attachment(name).type('application/zip').send(zip);
  });

  api.post('/chats/:id/cancel', (req, res) => {
    chats.cancel(Number(req.params.id));
    res.json(chats.getThread(Number(req.params.id)));
  });

  api.delete('/chats/:id/queue/:msgId', (req, res) => {
    res.json(chats.removeQueued(Number(req.params.id), Number(req.params.msgId)));
  });

  api.post('/chats/:id/retry', (req, res) => {
    res.status(202).json(chats.retryLast(Number(req.params.id), req.body?.text));
  });

  api.post('/chats/:id/messages/:msgId/undo', (req, res) => {
    res.json(chats.undoMessage(Number(req.params.id), Number(req.params.msgId)));
  });

  app.use('/api', api);

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File vượt giới hạn dung lượng.' : err.message });
    }
    if (err instanceof HttpError || err instanceof SkillLearnError || err instanceof ChatError) return res.status(err.status).json({ error: err.message });
    if (err instanceof LibraryError) return res.status(400).json({ error: err.message });
    if (err.status && err.status < 500) return res.status(err.status).json({ error: 'Yêu cầu không hợp lệ.' });
    console.error(err);
    res.status(500).json({ error: 'Lỗi server.' });
  });

  worker.tick();
  renders.tick();
  motions.tick();

  return {
    app,
    close() {
      chats.stop();
      learner.stop();
      worker.stop();
      renders.stop();
      motions.stop();
      db.close();
    },
  };
}
