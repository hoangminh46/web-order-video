import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { createAuth } from './auth.js';
import { normalizeRunner, resolveRunnerBin, RUNNERS } from './claude.js';
import { openDb } from './db.js';
import { createSkillLearner, learnSkillFromProject, listCapcutProjects, SkillLearnError } from './skill-learner.js';
import { adminStylesMap, deleteSkill, getSkillDetail, loadSkills, saveSkill, styleHintsMap, syncSkillsToHomes } from './skills.js';
import { createWorker, orderDir } from './worker.js';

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
  const thumbs = path.join(dir, 'work', 'storyboard');
  return {
    ...board,
    beats: board.beats.map((beat, i) => ({ ...beat, thumb: fs.existsSync(path.join(thumbs, `beat_${String(i + 1).padStart(2, '0')}.jpg`)) })),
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

export function createApp(config) {
  const effectiveConfig = {
    ...config,
    skillsDir: path.resolve(config.skillsDir || path.join(APP_ROOT, 'skills')),
    pythonBin: config.pythonBin || 'python',
  };
  const defaultRunner = normalizeRunner(effectiveConfig.runner, 'claude');
  const db = openDb(effectiveConfig.dataDir);
  const auth = createAuth(db, effectiveConfig.password);
  const worker = createWorker(db, effectiveConfig);
  const learner = createSkillLearner(effectiveConfig);
  const app = express();

  // A tunnel on this machine terminates HTTPS; trusting loopback lets the session cookie be Secure.
  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    next();
  });
  app.use(express.static(PUBLIC_DIR));

  const api = express.Router();

  // Browsers cannot attach this header cross-site without a preflight this server never approves.
  api.use(express.json({ limit: '1mb' }));
  api.use((req, res, next) => {
    if (req.method !== 'GET' && req.get('x-app-request') !== '1') {
      return res.status(403).json({ error: 'Yêu cầu không hợp lệ.' });
    }
    next();
  });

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
  api.get('/runners', (req, res) => res.json({ runners: RUNNERS, default: defaultRunner }));
  api.get('/contact', (req, res) => res.json({ zalo: effectiveConfig.zaloUrl ?? null }));

  // Skills & CapCut Learning

  api.get('/skills', (req, res) => {
    res.json({
      skills: loadSkills(effectiveConfig.skillsDir),
      jobs: learner.jobs(),
      capcutDraftsConfigured: Boolean(effectiveConfig.capcutDrafts),
    });
  });

  api.get('/skills/:id', (req, res) => {
    const skill = getSkillDetail(effectiveConfig.skillsDir, req.params.id);
    if (!skill) throw new HttpError(404, 'Không tìm thấy skill.');
    res.json(skill);
  });

  api.patch('/skills/:id', (req, res) => {
    const body = req.body ?? {};
    const patch = {};
    if ('enabled' in body) patch.enabled = Boolean(body.enabled);
    if ('adminLabel' in body) patch.adminLabel = text(body.adminLabel, 'tên hiển thị', { required: true, max: 120 });
    if ('hint' in body) patch.hint = text(body.hint, 'mô tả ngắn', { max: 500 });
    if ('capcutMode' in body) patch.capcutMode = oneOf(body.capcutMode, ['native', 'plan'], 'Chế độ CapCut');
    if ('allowWebImages' in body) patch.allowWebImages = Boolean(body.allowWebImages);
    if ('promptNote' in body) patch.promptNote = text(body.promptNote, 'ghi chú prompt', { max: 2000 });
    if (typeof body.skillMd === 'string') patch.skillMd = body.skillMd;
    if (typeof body.styleMd === 'string') patch.styleMd = body.styleMd;
    const updated = saveSkill(effectiveConfig.skillsDir, req.params.id, patch);
    if (!updated) throw new HttpError(404, 'Không tìm thấy skill.');
    if (effectiveConfig.skillsDir === path.join(APP_ROOT, 'skills')) syncSkillsToHomes(effectiveConfig.skillsDir);
    res.json(updated);
  });

  api.delete('/skills/:id', (req, res) => {
    if (!deleteSkill(effectiveConfig.skillsDir, req.params.id)) {
      throw new HttpError(404, 'Không tìm thấy skill.');
    }
    if (effectiveConfig.skillsDir === path.join(APP_ROOT, 'skills')) syncSkillsToHomes(effectiveConfig.skillsDir);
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
      const projectDir = text(body.projectDir, 'thư mục project CapCut', { required: true, max: 1000 });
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
      if (effectiveConfig.skillsDir === path.join(APP_ROOT, 'skills')) syncSkillsToHomes(effectiveConfig.skillsDir);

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

  api.post('/orders', (req, res) => {
    const allowedStyles = Object.keys(adminStylesMap(effectiveConfig.skillsDir));
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO orders (title, style, runner, brief, glossary, storyboard_review, client_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(
      text(req.body?.title, 'tiêu đề', { required: true, max: 300 }),
      oneOf(req.body?.style ?? 'auto', allowedStyles, 'Style'),
      parseRunner(req.body?.runner, defaultRunner),
      text(req.body?.brief, 'yêu cầu'),
      text(req.body?.glossary, 'glossary', { max: GLOSSARY_MAX }),
      req.body?.storyboard_review ? 1 : 0,
      req.user.id,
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
    });
  });

  api.get('/orders/:id/storyboard/:beat', (req, res) => {
    const order = requireOrder(req.params.id);
    const beat = Number(req.params.beat);
    const file = path.join(orderDir(config, order.id), 'work', 'storyboard', `beat_${String(beat).padStart(2, '0')}.jpg`);
    if (!Number.isInteger(beat) || beat < 1 || !fs.existsSync(file)) throw new HttpError(404, 'Không có ảnh cho nhịp này.');
    res.sendFile(file);
  });

  // Approving builds the edit; anything else is feedback and the agent rewrites the storyboard.
  api.post('/orders/:id/storyboard', (req, res) => {
    const order = requireOrder(req.params.id);
    const approve = Boolean(req.body?.approve);
    const note = text(req.body?.text, 'góp ý', { required: !approve });
    const request = approve ? `Kịch bản đã được duyệt.${note ? ` Ghi chú thêm: ${note}` : ''}` : note;
    transition(order.id, ['storyboard'], 'queued', ", approved_at = datetime('now'), finished_at = NULL, progress = 0, progress_label = NULL, pending_revision = ?, storyboard_status = ?", [request, approve ? 'approved' : 'waiting']);
    db.prepare(`INSERT INTO order_messages (order_id, role, text) VALUES (?, 'user', ?)`).run(order.id, approve ? `Duyệt kịch bản${note ? `: ${note}` : '.'}` : note);
    worker.tick();
    res.json(presentOrder(getOrder.get(order.id)));
  });

  api.patch('/orders/:id', (req, res) => {
    const order = requireOrder(req.params.id);
    if (order.status !== 'pending') throw new HttpError(409, 'Chỉ sửa được order đang chờ duyệt.');
    const body = req.body ?? {};
    const allowedStyles = Object.keys(adminStylesMap(effectiveConfig.skillsDir));
    const nextStyle = body.style !== undefined ? oneOf(body.style, allowedStyles, 'Style') : order.style;
    db.prepare('UPDATE orders SET title = ?, style = ?, runner = ?, brief = ?, glossary = ?, storyboard_review = ? WHERE id = ?').run(
      text(body.title ?? order.title, 'tiêu đề', { required: true, max: 300 }),
      nextStyle,
      parseRunner(body.runner, normalizeRunner(order.runner, defaultRunner)),
      text(body.brief ?? order.brief, 'yêu cầu'),
      text(body.glossary ?? order.glossary, 'glossary', { max: GLOSSARY_MAX }),
      body.storyboard_review === undefined ? order.storyboard_review : (body.storyboard_review ? 1 : 0),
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

  api.post('/orders/:id/approve', (req, res) => {
    const order = requireOrder(req.params.id);
    const rolls = new Set(filesOf.all(order.id).map((file) => file.roll));
    const problem = sourceError(rolls.has('a'), rolls.has('b'), rolls.has('v'));
    if (problem) throw new HttpError(400, problem);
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

  // Removes only the app's own copy under the data folder, never the source paths on the machine.
  api.delete('/orders/:id', (req, res) => {
    const order = requireOrder(req.params.id);
    if (order.status === 'running') throw new HttpError(409, 'Hãy huỷ order trước khi xoá.');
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

  app.use('/api', api);

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File vượt giới hạn dung lượng.' : err.message });
    }
    if (err instanceof HttpError || err instanceof SkillLearnError) return res.status(err.status).json({ error: err.message });
    if (err.status && err.status < 500) return res.status(err.status).json({ error: 'Yêu cầu không hợp lệ.' });
    console.error(err);
    res.status(500).json({ error: 'Lỗi server.' });
  });

  worker.tick();

  return {
    app,
    close() {
      learner.stop();
      worker.stop();
      db.close();
    },
  };
}
