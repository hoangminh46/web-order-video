// Async queue for HyperFrames AI motion graphics clips (full-screen MP4 or transparent WebM overlays).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatRunnerInput, MOTION_GUIDE, normalizeRunner, resolveRunnerBin, resolveSkillForOrder } from './claude.js';
import { SHARED_ASSETS } from './editor.js';
import { COMMON_RULES, skillFile } from './skills.js';
import { heavyEnv, lowPriority, watchHeavy } from '../scripts/heavy-queue.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HYPERFRAMES_RENDER_SCRIPT = path.join(APP_ROOT, 'scripts', 'hyperframes-render.mjs');
const ACTIVE = ['queued', 'running'];
const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const RENDER_TIMEOUT_MS = 5 * 60_000;

const orderDir = (config, id) => path.join(config.dataDir, 'orders', String(id));
const mediaDirOf = (config, id) => path.join(orderDir(config, id), 'work', 'motion_media');
const projectDirOf = (config, orderId, clipId) => path.join(orderDir(config, orderId), 'work', 'motion', `clip_${clipId}`);

function killTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    const res = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    if (res.status !== 0) child.kill();
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try { child.kill('SIGTERM'); } catch { /* already exited */ }
    }
    const force = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
    }, 3000);
    force.unref();
    child.once('close', () => clearTimeout(force));
  }
}

function childEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CLAUDE')));
}

/** Reads canvas size and nearby text items around `at` from capcut/plan.json so the clip matches the video. */
function planContext(config, orderId, at) {
  const planFile = path.join(orderDir(config, orderId), 'capcut', 'plan.json');
  const fallback = { canvas: [1080, 1920], nearbyText: [] };
  if (!fs.existsSync(planFile)) return fallback;
  try {
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    const canvas = Array.isArray(plan.canvas) && plan.canvas.length === 2 ? plan.canvas : [1080, 1920];
    const nearbyText = [];
    if (Number.isFinite(at)) {
      for (const t of plan.tracks ?? []) {
        if (t.type !== 'text') continue;
        for (const it of t.items ?? []) {
          if (it.at + it.dur >= at - 1.5 && it.at <= at + 6) {
            const txt = it.runs ? it.runs.map((r) => r.text).join('') : (it.text ?? '');
            if (txt.trim()) nearbyText.push(txt.trim());
          }
        }
      }
    }
    return { canvas, nearbyText: [...new Set(nearbyText)].slice(0, 6) };
  } catch {
    return fallback;
  }
}

/** Builds a concise, self-contained prompt instructing the AI runner to author and render one HyperFrames clip. */
export function buildMotionPrompt({
  order,
  clip,
  config,
  canvas = [1080, 1920],
  nearbyText = [],
  revision = null,
  renderScript = HYPERFRAMES_RENDER_SCRIPT,
}) {
  const [w, h] = canvas;
  const transparent = clip.mode === 'transparent';
  const { skill, skillsDir } = resolveSkillForOrder(order, { skillsDir: config.skillsDir });
  const styleHint = skill ? `${skill.id} (${skill.hint || skill.adminLabel})` : (order.style || 'tự do hiện đại');
  const picked = typeof order.text_colors === 'string' ? JSON.parse(order.text_colors || '{}') : (order.text_colors ?? {});
  const colorHints = (skill?.colors ?? []).map((c) => `${c.label}: ${picked[c.key] || c.default}`);
  const contextLine = nearbyText.length ? `\n- Lời thoại / chữ quanh mốc này trong video: "${nearbyText.join(' / ')}"` : '';
  const colorLine = colorHints.length ? `\n- Bảng màu của style: ${colorHints.join(', ')}` : '';
  const fontLine = skill?.previewFont ? `\n- Font tiêu đề của style: \`${skill.previewFont}\`` : '';
  const commonFile = skillFile(skillsDir, COMMON_RULES);
  const commonLine = fs.existsSync(commonFile) ? ` và quy tắc chung \`${commonFile}\`` : '';
  // "auto" leaves no skill on the order: the look already chosen is in the plan.
  const skillLine = skill
    ? `\n- Đọc trước khi thiết kế: skill của khách \`${skill.skillMdPath}\`${commonLine}. Màu, font, viết hoa, kiểu hộp chữ, cách chữ hiện và điều cấm phải theo đó.`
    : `\n- Style để tự động: xem chữ, font, màu đang dùng trong \`${path.join(orderDir(config, order.id), 'capcut', 'plan.json')}\`, chọn skill khớp trong \`${skillsDir}\` (mỗi thư mục có \`SKILL.md\`) rồi theo skill đó${commonLine}. Không khớp skill nào thì theo đúng chữ và màu trong plan.`;
  const fontsDir = path.join(SHARED_ASSETS, 'fonts');

  const modeRules = transparent
    ? '- CHẾ ĐỘ NỀN TRONG SUỐT (overlay đặt đè lên cảnh người nói / cảnh quay thật).'
    : `- CHẾ ĐỘ KÍN MÀN HÌNH (B-roll motion graphics thay thế đoạn thiếu cảnh quay), có nhịp vào/giữ/ra rõ ràng trong ${clip.duration}s.`;

  const taskBlock = revision
    ? `Hãy SỬA clip HyperFrames hiện có tại \`${clip.project_dir}/index.html\` theo yêu cầu mới:
"${revision}"
(Yêu cầu gốc của clip: "${clip.prompt}")`
    : `Hãy TẠO một clip motion graphics bằng HyperFrames tại \`${clip.project_dir}/index.html\` theo yêu cầu:
"${clip.prompt}"`;

  return `${taskBlock}

Thông số bắt buộc:
- Khung hình: ${w}x${h}, 30 fps, thời lượng đúng ${clip.duration} giây.
- Style video đang dựng: ${styleHint}.${colorLine}${fontLine}${skillLine}${contextLine}
- Kho font dùng chung (\`assets/shared/fonts\`): \`${fontsDir}\`.
${modeRules}

Chuẩn thiết kế & kỹ thuật (bắt buộc; chỗ nào khác "Thông số bắt buộc" ở trên thì theo thông số ở trên):
<motion_guide>
${fs.readFileSync(MOTION_GUIDE, 'utf8').trim()}
</motion_guide>

Xuất file:
- Wrapper gốc của clip này: \`<div id="root" data-composition-id="root" data-width="${w}" data-height="${h}" data-fps="30" data-duration="${clip.duration}">...</div>\`
- Sau khi viết xong \`index.html\`, BẮT BUỘC chạy lệnh sau để kiểm tra và xuất file (đã bật \`--workers 1\` tránh nháy sáng):
  \`node "${renderScript}" "${clip.project_dir}" "${clip.output_path}" --mode=${clip.mode} --fps=30\`
- Nếu lệnh báo lỗi, sửa \`index.html\` rồi chạy lại đến khi thành công. Không hỏi thêm người dùng.`;
}

function buildRunnerArgs(runner, config, dirs) {
  const uniqueDirs = [...new Set(dirs.filter((d) => d && fs.existsSync(d)))];
  if (runner === 'gemini') {
    return [
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--dangerously-skip-permissions',
      ...(config.agyModel ? ['--model', config.agyModel] : []),
      ...uniqueDirs.flatMap((dir) => ['--add-dir', dir]),
    ];
  }
  return [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--dangerously-skip-permissions',
    '--disallowedTools', 'WebSearch,WebFetch',
    ...uniqueDirs.flatMap((dir) => ['--add-dir', dir]),
  ];
}

export function createMotionQueue(db, config, { runJob = null, renderScript = HYPERFRAMES_RENDER_SCRIPT } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS motion_clips (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT '',
      prompt TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'full',
      duration REAL NOT NULL DEFAULT 4,
      at REAL,
      status TEXT NOT NULL DEFAULT 'queued',
      project_dir TEXT NOT NULL DEFAULT '',
      output_path TEXT NOT NULL DEFAULT '',
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      started_at TEXT,
      finished_at TEXT
    );
  `);
  if (!db.prepare('PRAGMA table_info(motion_clips)').all().some((c) => c.name === 'revision')) {
    db.exec('ALTER TABLE motion_clips ADD COLUMN revision TEXT');
  }
  // Never auto-spend AI tokens after a crash/restart: interrupted runs become failed so the editor can retry.
  db.exec(`UPDATE motion_clips SET status = 'failed', error = 'Bị gián đoạn khi server khởi động lại.', finished_at = datetime('now') WHERE status = 'running'`);

  const byId = db.prepare('SELECT * FROM motion_clips WHERE id = ?');
  const byOrder = db.prepare('SELECT * FROM motion_clips WHERE order_id = ? ORDER BY id DESC');
  const getOrder = db.prepare('SELECT * FROM orders WHERE id = ?');
  const running = new Map();
  let stopped = false;

  const finish = (id, status, error = null) => db.prepare(
    `UPDATE motion_clips SET status = ?, error = ?, finished_at = datetime('now') WHERE id = ? AND status IN ('queued', 'running')`,
  ).run(status, error, id);

  /** Runs a child as the clip's active process, so cancel and stop reach it, and kills it after `timeoutMs`, time in the queue not counted. */
  function runChild(state, bin, args, { cwd, timeoutMs, input = '' }) {
    const owner = `motion-${Date.now()}`;
    const child = spawn(bin, args, { cwd, env: { ...childEnv(), ...heavyEnv(owner) }, windowsHide: true, detached: process.platform !== 'win32' });
    lowPriority(child);
    state.child = child;
    let log = '';
    let timedOut = false;
    const watch = watchHeavy(owner, {
      timeoutMs,
      onTimeout: () => {
        timedOut = true;
        killTree(child);
      },
    });
    const onData = (chunk) => { log = (log + chunk).slice(-8000); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.stdin.on('error', () => { /* child exited before reading its input; 'close' reports it */ });
    child.stdin.end(input);
    return new Promise((resolve) => {
      child.on('error', (err) => { watch.stop(); resolve({ spawnError: err, log }); });
      child.on('close', (code) => { watch.stop(); resolve({ code, timedOut, log }); });
    });
  }

  async function executeDefault(clip, order, revision) {
    const state = { child: null, cancelled: false };
    running.set(clip.id, state);
    try {
      const runner = normalizeRunner(order.runner, config.runner || 'claude');
      const { canvas, nearbyText } = planContext(config, order.id, clip.at);
      const prompt = buildMotionPrompt({ order, clip, config, canvas, nearbyText, revision, renderScript });
      const startedMs = Date.now();
      fs.mkdirSync(clip.project_dir, { recursive: true });
      fs.mkdirSync(path.dirname(clip.output_path), { recursive: true });
      const hasOutput = () => fs.existsSync(clip.output_path) && fs.statSync(clip.output_path).size > 0;

      const args = buildRunnerArgs(runner, config, [clip.project_dir, path.dirname(clip.output_path), SHARED_ASSETS]);
      const ai = await runChild(state, resolveRunnerBin(config, runner), args, {
        cwd: clip.project_dir, timeoutMs: DEFAULT_TIMEOUT_MS, input: formatRunnerInput(prompt, config, runner),
      });
      if (stopped || state.cancelled) return { cancelled: true };
      if (ai.spawnError) return { ok: false, error: `Không chạy được AI (${ai.spawnError.message}).` };
      if (ai.timedOut) return { ok: false, error: 'Quá thời gian tạo hoạt họa (10 phút).' };
      if (hasOutput() && fs.statSync(clip.output_path).mtimeMs >= startedMs - 1000) return { ok: true };

      // Safety net: if AI wrote index.html cleanly but skipped invoking the render script, render it now.
      if (fs.existsSync(path.join(clip.project_dir, 'index.html'))) {
        const r = await runChild(state, process.execPath, [renderScript, clip.project_dir, clip.output_path, `--mode=${clip.mode}`, '--fps=30'], {
          cwd: clip.project_dir, timeoutMs: RENDER_TIMEOUT_MS,
        });
        if (stopped || state.cancelled) return { cancelled: true };
        if (r.timedOut) return { ok: false, error: 'Quá thời gian render hoạt họa (5 phút).' };
        if (r.code === 0 && hasOutput()) return { ok: true };
        const detail = r.spawnError?.message || r.log.trim().split('\n').slice(-3).join(' ');
        return { ok: false, error: detail || `Render hoạt họa lỗi (mã ${r.code}).` };
      }

      const reason = ai.log.split('\n').filter((l) => /error|lỗi|failed/i.test(l)).pop();
      return { ok: false, error: reason || `AI kết thúc nhưng chưa tạo được clip (mã ${ai.code}).` };
    } finally {
      running.delete(clip.id);
    }
  }

  function start(clip) {
    const order = getOrder.get(clip.order_id);
    if (!order) return finish(clip.id, 'failed', 'Không tìm thấy order.');
    const revision = clip.revision ?? null;
    db.prepare(`UPDATE motion_clips SET status = 'running', revision = NULL, error = NULL, started_at = datetime('now'), finished_at = NULL WHERE id = ?`).run(clip.id);

    const run = runJob
      ? (() => {
          running.set(clip.id, { child: null, cancelled: false });
          return Promise.resolve(runJob(clip, order, revision)).finally(() => running.delete(clip.id));
        })()
      : executeDefault(clip, order, revision);

    run.then((res) => {
      if (stopped) return;
      if (res?.cancelled) finish(clip.id, 'cancelled');
      else if (res?.ok) finish(clip.id, 'done');
      else finish(clip.id, 'failed', String(res?.error || 'Tạo hoạt họa thất bại.').slice(0, 500));
      tick();
    }).catch((err) => {
      if (!stopped) finish(clip.id, 'failed', String(err?.message || err).slice(0, 500));
      tick();
    });
  }

  function tick() {
    if (stopped || running.size >= 1) return;
    const next = db.prepare(`SELECT * FROM motion_clips WHERE status = 'queued' ORDER BY id ASC LIMIT 1`).get();
    if (next) start(next);
  }

  return {
    list(orderId) {
      return byOrder.all(orderId);
    },
    get(clipId) {
      return byId.get(clipId) ?? null;
    },
    enqueue(orderId, { prompt, mode = 'full', duration = 4, at = null, title = '' }) {
      const cleanMode = mode === 'transparent' ? 'transparent' : 'full';
      const cleanDur = Math.max(1, Math.min(30, Number(duration) || 4));
      const cleanTitle = (title || prompt).trim().replace(/\s+/g, ' ').slice(0, 60);
      const { lastInsertRowid } = db.prepare(
        `INSERT INTO motion_clips (order_id, title, prompt, mode, duration, at, status) VALUES (?, ?, ?, ?, ?, ?, 'queued')`,
      ).run(orderId, cleanTitle, prompt.trim(), cleanMode, cleanDur, Number.isFinite(at) ? at : null);
      const id = Number(lastInsertRowid);
      const ext = cleanMode === 'transparent' ? '.webm' : '.mp4';
      const projectDir = projectDirOf(config, orderId, id);
      const outputPath = path.join(mediaDirOf(config, orderId), `motion_${id}${ext}`);
      db.prepare('UPDATE motion_clips SET project_dir = ?, output_path = ? WHERE id = ?').run(projectDir, outputPath, id);
      tick();
      return byId.get(id);
    },
    revise(clipId, instruction, { mode, duration } = {}) {
      const clip = byId.get(clipId);
      if (!clip) return null;
      if (ACTIVE.includes(clip.status)) throw new Error('Clip này đang được tạo, hãy chờ xong hoặc huỷ trước.');
      const nextMode = mode === 'transparent' || mode === 'full' ? mode : clip.mode;
      const nextDur = duration !== undefined ? Math.max(1, Math.min(30, Number(duration) || clip.duration)) : clip.duration;
      const ext = nextMode === 'transparent' ? '.webm' : '.mp4';
      const nextOut = path.join(mediaDirOf(config, clip.order_id), `motion_${clip.id}${ext}`);
      db.prepare(`UPDATE motion_clips SET mode = ?, duration = ?, output_path = ?, revision = ?, status = 'queued', error = NULL, finished_at = NULL WHERE id = ?`)
        .run(nextMode, nextDur, nextOut, instruction.trim(), clip.id);
      tick();
      return byId.get(clip.id);
    },
    cancel(clipId) {
      const clip = byId.get(clipId);
      if (!clip || !ACTIVE.includes(clip.status)) return clip ?? null;
      const active = running.get(clip.id);
      if (active) {
        active.cancelled = true;
        killTree(active.child);
      } else {
        finish(clip.id, 'cancelled');
      }
      return byId.get(clip.id);
    },
    remove(clipId) {
      const clip = byId.get(clipId);
      if (!clip) return false;
      if (ACTIVE.includes(clip.status)) throw new Error('Hãy huỷ clip đang chạy trước khi xoá.');
      db.prepare('DELETE FROM motion_clips WHERE id = ?').run(clipId);
      if (clip.output_path) {
        fs.rmSync(clip.output_path, { force: true });
        if (clip.output_path.endsWith('.webm')) fs.rmSync(clip.output_path.replace(/\.webm$/i, '.mov'), { force: true });
      }
      if (clip.project_dir) fs.rmSync(clip.project_dir, { recursive: true, force: true });
      return true;
    },
    tick,
    stop() {
      stopped = true;
      for (const active of running.values()) killTree(active.child);
      running.clear();
    },
  };
}
