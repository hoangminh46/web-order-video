import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { CAPCUT_TOOL, capcutRunning, freeProjectName, installStage, installedDraftFile, projectName, sha256File, stagedDraftFile } from './capcut.js';
import { buildArgs, buildPrompt, buildRevisionPrompt, buildStoryboardPrompt, formatRunnerInput, learnedStyleOf, normalizeRunner, PROGRESS_MARK, quoteShellArgs, REPORT_SEPARATOR, resolveRunnerBin, resolveSkillForOrder, SKILLKIT_DIR, STYLE_TOOL, styleProfileOf, wantsCapcut } from './claude.js';
import { heavyEnv, lowPriority, watchHeavy } from '../scripts/heavy-queue.mjs';
import { learnStyleForOrder } from './skill-learner.js';
import { applySkill } from './skills.js';
import { editSummary } from './editor.js';
import { formatAuditNote, runPlanAudit, STALE_DEMO_NOTE } from './chat.js';
import { demoIsStale, planHash, planPathOf } from './render-queue.js';
import { outputFingerprint, saveVersion } from './versions.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARED_PREPROCESS = path.join(APP_ROOT, 'scripts', 'preprocess', 'run.py');
const SHARED_ASSETS = path.join(APP_ROOT, 'assets', 'shared');

const DEFAULT_RUN_MS = { first: 30 * 60_000, revision: 15 * 60_000, storyboard: 8 * 60_000, build: 25 * 60_000 };
const MIN_EXPECTED_MS = 60_000;
const PROGRESS_TICK_MS = 5_000;

// Gemini's response joins every message of the run, narration included; only the closing report belongs to the user.
export function geminiReport(response, lastStep) {
  const text = response.replace(PROGRESS_MARK, '').trim();
  const start = Math.max(text.lastIndexOf('**Kết quả:**'), text.lastIndexOf('**Đã sửa:**'));
  if (start >= 0) return text.slice(start);
  const last = lastStep.replace(PROGRESS_MARK, '').trim();
  return last && text.endsWith(last) ? last : text;
}
const CAPCUT_POLL_MS = 30_000;
const CAPCUT_RETRY_REQUEST = 'Lượt vừa rồi chưa xuất project CapCut. Không cần sửa video demo, hãy xuất project CapCut theo đúng quy tắc bên dưới.';
export const UNCHANGED_NOTE = 'Video demo không thay đổi sau lượt sửa này. Nếu bạn cần video khác đi, hãy nói rõ hơn chỗ cần sửa rồi gửi lại.';

const RECHECK_REQUEST = `[Hệ thống kiểm tra] Bạn đã đổi \`capcut/plan.json\` sau lần render demo cuối, nên bản giao chưa được soát trên video. Trước khi kết thúc:
1. Render lại \`output/demo.mp4\` từ plan hiện tại bằng \`render.mjs ... --draft\`, đọc hết \`demo_qa_*.jpg\`, dòng \`Âm thanh:\` và các \`[WARN]\`.
2. Chỉ sửa lỗi thật nhìn thấy; có sửa thì render và đọc lại. Order có project CapCut thì build lại từ plan cuối. Không thêm thay đổi nào sau lần render cuối.
3. Trả lại TOÀN BỘ báo cáo cuối (thay cho báo cáo vừa rồi, giữ đúng mẫu), đã cập nhật theo lần soát này.`;

// Slows down as it nears the cap, so a run that takes longer than usual keeps moving and never claims to be finished.
export function estimateProgress(elapsedMs, expectedMs) {
  return Math.min(95, Math.round(95 * (1 - Math.exp(-1.5 * elapsedMs / expectedMs))));
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

export const orderDir = (config, id) => path.join(config.dataDir, 'orders', String(id));

const VENV_BIN = path.join(APP_ROOT, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin');

function childEnv() {
  // A server started from inside a Claude session must not hand that session's state to the child.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CLAUDE')));
  // Skills call plain `python`/`python3`; putting the venv first makes that the one with the libraries on every OS.
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  if (fs.existsSync(VENV_BIN)) env[pathKey] = [VENV_BIN, env[pathKey]].filter(Boolean).join(path.delimiter);
  env.PYTHONUTF8 = '1';
  return env;
}

function killTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    const res = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    if (res.status !== 0) child.kill();
  } else {
    // Spawned detached on POSIX so -pid signals the whole process group (claude/python/ffmpeg/Chromium).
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

const MEDIA_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.mp3', '.wav', '.aac', '.m4a']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi']);

function hasOutputVideo(dir) {
  if (!fs.existsSync(dir)) return false;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (hasOutputVideo(full)) return true;
      } else if (entry.isFile() && VIDEO_EXT.has(path.extname(entry.name).toLowerCase()) && fs.statSync(full).size > 0) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

// Only a check storyboard.py wrote during this run counts, so a stale or hand-made storyboard never passes.
function storyboardPassed(dir, sinceMs) {
  const file = path.join(dir, 'work', 'storyboard_check.json');
  try {
    return fs.statSync(file).mtimeMs >= sinceMs - 1000 && JSON.parse(fs.readFileSync(file, 'utf8')).ok === true;
  } catch {
    return false;
  }
}

function hasRealMedia(paths) {
  for (const p of paths) {
    try {
      const st = fs.statSync(p);
      if (st.isFile() && st.size >= 1024 && MEDIA_EXT.has(path.extname(p).toLowerCase())) return true;
      if (st.isDirectory()) {
        for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
          if (entry.isFile() && MEDIA_EXT.has(path.extname(entry.name).toLowerCase()) && fs.statSync(path.join(p, entry.name)).size >= 1024) {
            return true;
          }
        }
      }
    } catch {
      continue;
    }
  }
  return false;
}


function describeAgyToolInput(params) {
  return params?.CommandLine ?? params?.Path ?? params?.AbsolutePath ?? params?.TargetFile ?? params?.Query ?? params?.Url ?? '';
}

function describeEvent(event) {
  if (event.type === 'assistant') {
    return (event.message?.content ?? []).map((block) => {
      if (block.type === 'text') return block.text.replace(PROGRESS_MARK, '').trim();
      if (block.type === 'tool_use') {
        const input = block.input?.command ?? block.input?.file_path ?? block.input?.skill ?? '';
        return `[${block.name}] ${String(input).slice(0, 300)}`;
      }
      return null;
    }).filter(Boolean).join('\n');
  }
  if (event.type === 'system' && event.subtype === 'init') return '[Claude đã khởi động]';
  return null;
}

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

// What changed by hand since the agent's last run, for its next revision prompt.
function handEdits(dir) {
  const summary = editSummary(readJson(path.join(dir, 'work', 'plan.agent.json')), readJson(path.join(dir, 'capcut', 'plan.json')));
  return summary || '(không tóm tắt được: tự so `work/plan.agent.json` với `capcut/plan.json`)';
}

// The plan as the agent left it; the editor's saves are compared against this copy.
function keepAgentPlan(dir) {
  const plan = path.join(dir, 'capcut', 'plan.json');
  if (!fs.existsSync(plan)) return;
  try {
    fs.mkdirSync(path.join(dir, 'work'), { recursive: true });
    fs.copyFileSync(plan, path.join(dir, 'work', 'plan.agent.json'));
  } catch (err) {
    console.error(`Không lưu được bản plan của agent (${dir}):`, err);
  }
}

export function createWorker(db, config, { renders } = {}) {
  const running = new Map();
  let stopped = false;

  const nextQueued = db.prepare(`SELECT * FROM orders WHERE status = 'queued' ORDER BY approved_at, id LIMIT 1`);
  const markRunning = db.prepare(`UPDATE orders SET status = 'running', started_at = datetime('now'), error = NULL, result_text = ?, denials = '[]', pending_revision = NULL, restored_from = NULL, progress = 5, progress_label = NULL WHERE id = ? AND status = 'queued'`);
  // The newest step always shows, even when the time-based estimate is already past its percent; the bar never moves back.
  const saveProgress = db.prepare(`UPDATE orders SET progress = MAX(progress, ?), progress_label = COALESCE(?, progress_label) WHERE id = ? AND status = 'running'`);
  const saveStep = db.prepare(`UPDATE orders SET progress_label = ? WHERE id = ? AND status = 'running'`);
  const completeProgress = db.prepare(`UPDATE orders SET progress = 100, progress_label = NULL WHERE id = ?`);
  const raiseProgress = db.prepare('UPDATE orders SET progress = ? WHERE id = ? AND progress < ?');
  const pastRuns = db.prepare(`
    SELECT (julianday(run.finished_at) - julianday(run.started_at)) * 86400000 AS ms, o.style
    FROM order_runs run JOIN orders o ON o.id = run.order_id
    WHERE run.status = 'done' AND run.kind = ? AND run.finished_at IS NOT NULL
    ORDER BY run.id DESC LIMIT 50
  `);

  // Same style first because skills differ a lot in speed; any finished run of this kind beats a fixed guess.
  function expectedRunMs(kind, style) {
    if (config.expectedRunMs) return config.expectedRunMs;
    const runs = pastRuns.all(kind);
    const sameStyle = runs.filter((run) => run.style === style);
    const sample = (sameStyle.length ? sameStyle : runs).slice(0, 10).map((run) => run.ms);
    return sample.length ? Math.max(median(sample), MIN_EXPECTED_MS) : DEFAULT_RUN_MS[kind];
  }
  const finish = db.prepare(`UPDATE orders SET status = ?, result_text = ?, error = ?, denials = ?, finished_at = datetime('now') WHERE id = ?`);
  const filesOf = db.prepare('SELECT * FROM order_files WHERE order_id = ?');
  const saveSession = db.prepare('UPDATE orders SET session_id = ? WHERE id = ?');
  const addRun = db.prepare('INSERT INTO order_runs (order_id, kind, request, session_id, runner) VALUES (?, ?, ?, ?, ?)');
  const describeRun = db.prepare('UPDATE order_runs SET session_id = COALESCE(?, session_id), model = COALESCE(?, model) WHERE id = ?');
  const finishRun = db.prepare(`UPDATE order_runs SET status = ?, tokens = ?, cost_usd = ?, finished_at = datetime('now') WHERE id = ?`);
  const addReply = db.prepare(`INSERT INTO order_messages (order_id, role, text) VALUES (?, 'claude', ?)`);
  const addNote = db.prepare(`INSERT INTO order_messages (order_id, role, text) VALUES (?, 'system', ?)`);
  const setStoryboard = db.prepare('UPDATE orders SET storyboard_status = ? WHERE id = ?');

  const saveCapcut = db.prepare('UPDATE orders SET capcut_status = ?, capcut_name = ?, capcut_stage_hash = ?, capcut_installed_hash = ? WHERE id = ?');
  const saveCapcutSeed = db.prepare('UPDATE orders SET capcut_seed_hash = ? WHERE id = ?');
  const retryForCapcut = db.prepare(`UPDATE orders SET status = 'queued', pending_revision = ?, capcut_retried = 1, approved_at = datetime('now'), finished_at = NULL WHERE id = ?`);
  const waitingCapcut = db.prepare(`SELECT * FROM orders WHERE capcut_status = 'waiting' AND status NOT IN ('queued', 'running')`);
  const getOrder = db.prepare('SELECT * FROM orders WHERE id = ?');
  const saveLearned = db.prepare('UPDATE orders SET style_learn = ?, style = ? WHERE id = ?');

  // The system's own check of a learned style, so the score shown does not rest on the agent's report.
  function noteStyleCheck(order, dir) {
    const profile = styleProfileOf(resolveSkillForOrder(order, { skillsDir: config.skillsDir }).skill);
    const plan = path.join(dir, 'capcut', 'plan.json');
    if (!profile || !fs.existsSync(profile) || !fs.existsSync(plan)) return;
    const out = path.join(dir, 'work', 'style_check.json');
    const res = spawnSync(config.pythonBin || (process.platform === 'win32' ? 'python' : 'python3'),
      [STYLE_TOOL, 'check', '--profile', profile, '--plan', plan, '--work', path.join(dir, 'work'), '--out', out],
      { encoding: 'utf8', windowsHide: true, env: childEnv(), timeout: 60_000 });
    if (res.status !== 0) return;
    try {
      const { score, misses, samples } = JSON.parse(fs.readFileSync(out, 'utf8'));
      const lines = misses.slice(0, 8).map((m) => `- ${m.label}: bản dựng ${m.got}, mẫu ${m.want}`);
      addNote.run(order.id, `Đối chứng style: ${score}/100 so với luật cố định đo từ ${samples} mẫu.${lines.length ? `\nCòn lệch:\n${lines.join('\n')}` : ' Không còn điểm lệch.'}`);
    } catch (err) {
      console.error(`Không đọc được kết quả đối chứng style của order ${order.id}:`, err);
    }
  }
  const stageOf = (id) => path.join(orderDir(config, id), 'capcut');

  // Runs on a timer as well as after each order, because nothing tells the server when CapCut closes.
  function installWaitingCapcut() {
    if (stopped || !config.capcutDrafts) return;
    const waiting = waitingCapcut.all();
    if (!waiting.length || (config.capcutRunning ?? capcutRunning)()) return;
    for (const order of waiting) {
      const name = order.capcut_name ?? freeProjectName(config.capcutDrafts, projectName(order));
      const installed = installedDraftFile(config.capcutDrafts, name);
      // CapCut re-saves on open, so any change here may be the user's own work: never replace it unasked.
      if (fs.existsSync(installed) && sha256File(installed) !== order.capcut_installed_hash) {
        saveCapcut.run('conflict', name, order.capcut_stage_hash, order.capcut_installed_hash, order.id);
        continue;
      }
      try {
        const hash = installStage(stageOf(order.id), config.capcutDrafts, name, path.join(stageOf(order.id), 'backups'));
        saveCapcut.run('installed', name, order.capcut_stage_hash, hash, order.id);
      } catch (err) {
        console.error(`Không cài được project CapCut của order ${order.id}:`, err);
      }
    }
  }

  // Returns true when the order went back in the queue to produce the project it still owes.
  const capcutWanted = (order) => wantsCapcut(order, resolveSkillForOrder(order, { skillsDir: config.skillsDir }).skill);

  function settleCapcut(orderId) {
    if (!config.capcutDrafts) return false;
    const order = getOrder.get(orderId);
    if (!capcutWanted(order)) return false;
    const staged = stagedDraftFile(stageOf(orderId));
    const hash = fs.existsSync(staged) ? sha256File(staged) : null;
    // Preprocess seeds a raw draft before the agent starts; an unchanged hash means the real edit was never built.
    const unbuilt = !hash || (order.capcut_seed_hash && hash === order.capcut_seed_hash);
    if (unbuilt) {
      if (!order.capcut_retried) {
        retryForCapcut.run(CAPCUT_RETRY_REQUEST, orderId);
        return true;
      }
      saveCapcut.run('missing', order.capcut_name, order.capcut_stage_hash, order.capcut_installed_hash, orderId);
      return false;
    }
    if (hash !== order.capcut_stage_hash) saveCapcut.run('waiting', order.capcut_name, hash, order.capcut_installed_hash, orderId);
    installWaitingCapcut();
    return false;
  }

  const capcutTimer = setInterval(installWaitingCapcut, config.capcutPollMs ?? CAPCUT_POLL_MS);
  capcutTimer.unref();

  // Nothing survives a restart, so a row still marked running has lost its process.
  db.prepare(`UPDATE orders SET status = 'failed', error = 'Server khởi động lại khi order đang chạy.', finished_at = datetime('now') WHERE status = 'running'`).run();
  db.prepare(`UPDATE order_runs SET status = 'failed', finished_at = datetime('now') WHERE status = 'running'`).run();

  function run(order) {
    const revision = order.pending_revision;
    const isRevision = revision !== null;
    // The first report stays on the order; replies to revisions live in the chat.
    markRunning.run(isRevision ? order.result_text : null, order.id);
    // A review order stops after the storyboard; the owner's approval queues the build in the same session.
    const kind = !isRevision ? 'first'
      : order.storyboard_status === 'waiting' ? 'storyboard'
        : order.storyboard_status === 'approved' ? 'build' : 'revision';
    const stopsAtStoryboard = Boolean(order.storyboard_review) && (kind === 'first' || kind === 'storyboard');
    if (kind === 'first') setStoryboard.run(order.storyboard_review ? 'waiting' : null, order.id);
    const runner = normalizeRunner(order.runner, config.runner);
    const runnerLabel = runner === 'gemini' ? 'Gemini' : 'Claude';
    const runId = addRun.run(order.id, kind, revision ?? '', order.session_id, runner).lastInsertRowid;
    const startedAt = Date.now();
    const expectedMs = expectedRunMs(kind, order.style);
    const progressTicker = setInterval(() => {
      if (stopped) return;
      const value = estimateProgress(Date.now() - startedAt, expectedMs);
      raiseProgress.run(value, order.id, value);
    }, config.progressTickMs ?? PROGRESS_TICK_MS);
    const dir = orderDir(config, order.id);
    const outputDir = path.join(dir, 'output');
    // Every run that may replace the demo first keeps the current one, so it can be restored from the order page.
    const versionLabel = { first: 'Trước khi làm lại từ đầu', build: 'Trước khi dựng theo kịch bản', revision: `Trước lượt sửa: ${revision}` }[kind];
    let videoBefore = null;
    const planFile = planPathOf(config, order.id);
    const planBefore = planHash(planFile);
    if (versionLabel) {
      // An export of the plan this run is about to change would overwrite the agent's new demo.
      renders?.cancel(order.id);
      try {
        saveVersion(dir, versionLabel);
        videoBefore = outputFingerprint(dir);
      } catch (err) {
        console.error(`Không lưu được bản trước của order ${order.id}:`, err);
      }
    }
    fs.mkdirSync(outputDir, { recursive: true });
    fs.mkdirSync(path.join(dir, 'capcut'), { recursive: true });
    const log = fs.createWriteStream(path.join(dir, 'run.log'), { flags: isRevision ? 'a' : 'w' });
    const files = filesOf.all(order.id);

    const state = { id: order.id, cancelled: false, timedOut: false, sessionId: order.session_id, tokens: null, costUsd: null, resultText: null, resultError: null, denials: [] };
    running.set(order.id, state);

    const heavyOwner = `order-${order.id}-${startedAt}`;
    let waitLabel = null;
    let stepBeforeWait = null;
    const watch = watchHeavy(heavyOwner, {
      onChange: (label) => {
        if (stopped) return;
        const shown = getOrder.get(order.id).progress_label;
        if (label) {
          if (!waitLabel) stepBeforeWait = shown;
          saveStep.run(label, order.id);
        } else if (shown === waitLabel) {
          saveStep.run(stepBeforeWait, order.id); // unless a new step was reported meanwhile
        }
        waitLabel = label;
      },
      timeoutMs: config.orderTimeoutMs,
      onTimeout: () => {
        state.timedOut = true;
        if (state.child) killTree(state.child);
      },
    });

    let finished = false;
    const done = (spawnError, code) => {
      if (finished) return;
      finished = true;
      watch.stop();
      clearInterval(progressTicker);
      // The edit was finished before its re-check: a re-check that fails or runs out of time does not fail the order.
      if (state.first && !state.cancelled && (spawnError || code !== 0 || state.timedOut || state.resultError || !state.resultText)) {
        Object.assign(state, state.first, { timedOut: false, resultError: null });
        spawnError = null;
        code = 0;
      }
      let status = 'done';
      let error = null;
      const missingFirstVideo = (kind === 'build' || (kind === 'first' && !stopsAtStoryboard)) && !hasOutputVideo(outputDir);
      if (state.cancelled) {
        status = 'cancelled';
      } else if (state.timedOut) {
        status = 'failed';
        error = 'Quá thời gian chạy cho phép.';
      } else if (spawnError) {
        status = 'failed';
        error = `Không chạy được ${runnerLabel} (${bin}): ${spawnError.message}`;
      } else if (state.resultError || code !== 0) {
        status = 'failed';
        error = state.resultError || `${runnerLabel} kết thúc với mã lỗi ${code}.`;
      } else if (!state.resultText) {
        status = 'failed';
        error = missingFirstVideo
          ? `${runnerLabel} kết thúc đột ngột mà không tạo video demo và câu trả lời.`
          : `${runnerLabel} kết thúc đột ngột mà không trả về câu trả lời.`;
      } else if (missingFirstVideo && !state.denials.length) {
        status = 'failed';
        error = `${runnerLabel} không tạo video demo trong thư mục sản phẩm.`;
      } else if (stopsAtStoryboard) {
        status = storyboardPassed(dir, startedAt) ? 'storyboard' : 'failed';
        if (status === 'failed') error = `${runnerLabel} chưa tạo được kịch bản dựng đạt kiểm tra (storyboard.py).`;
      }
      // After stop() the database is closed; the next start marks this row as interrupted.
      if (!stopped) {
        if (state.sessionLost) saveSession.run(null, order.id);
        const succeeded = status === 'done' || status === 'storyboard';
        if (succeeded) completeProgress.run(order.id);
        finishRun.run(status === 'storyboard' ? 'done' : status, state.tokens, state.costUsd, runId);
        finish.run(status, isRevision ? order.result_text : state.resultText, error, JSON.stringify(state.denials), order.id);
        if (isRevision && succeeded && state.resultText) addReply.run(order.id, state.resultText);
        // The agent's report says what it meant to do; only the file shows whether the video really changed.
        if (kind === 'revision' && status === 'done' && videoBefore && revision !== CAPCUT_RETRY_REQUEST) {
          try {
            if (outputFingerprint(dir) === videoBefore) addNote.run(order.id, UNCHANGED_NOTE);
          } catch (err) {
            console.error(`Không so được video của order ${order.id}:`, err);
          }
        }
        if (kind === 'build' && status === 'done') setStoryboard.run('built', order.id);
        if (status === 'done') {
          noteStyleCheck(order, dir);
          for (const note of state.notes ?? []) addNote.run(order.id, note);
          settleCapcut(order.id);
          keepAgentPlan(dir);
          db.prepare('UPDATE orders SET plan_edited_at = NULL WHERE id = ?').run(order.id);
        }
      }
      log.end();
      running.delete(order.id);
      tick();
    };

    const updateSession = (sessionId) => {
      if (sessionId && sessionId !== state.sessionId && !stopped) {
        state.sessionId = sessionId;
        saveSession.run(sessionId, order.id);
      }
    };
    const recordProgressMarks = (text) => {
      if (stopped || !text) return;
      for (const [, percent, label] of text.matchAll(PROGRESS_MARK)) {
        // Only a finished run may show complete: keep assistant-reported progress under 100.
        const value = Math.min(Number(percent), 99);
        saveProgress.run(value, label?.trim().slice(0, 60) || null, order.id);
      }
    };

    const bin = resolveRunnerBin(config, runner);
    const MAX_AGY_AUTO_RESUMES = 3;
    let agyResumeCount = 0;

    // The checks the assistant's CapCut turns already get. Advice for the reader, never a reason to fail the order.
    const auditThenDone = (code) => {
      watch.stop();
      saveStep.run('Hệ thống tự soát bản dựng', order.id);
      const stale = demoIsStale(dir, planBefore);
      fs.mkdirSync(path.join(dir, 'work'), { recursive: true });
      const audit = runPlanAudit({ pythonBin: config.pythonBin, planFile, outFile: path.join(dir, 'work', 'audit_after_run.json') });
      state.child = audit.child;
      audit.done.then((issues) => {
        if (!issues && !state.cancelled) log.write('[Hệ thống] Không chạy được bước tự soát bản dựng.\n');
        state.notes = [stale && STALE_DEMO_NOTE, formatAuditNote(issues, 'cảnh báo')].filter(Boolean);
        done(null, code);
      });
    };

    const launchAgent = (autoResumePrompt = null) => {
      if (state.cancelled || state.timedOut || stopped) return done(null, 1);
      if (!autoResumePrompt) {
        saveStep.run(kind === 'revision' ? 'Đọc góp ý và sửa'
          : kind === 'build' ? 'Dựng theo kịch bản đã duyệt'
            : stopsAtStoryboard ? 'Viết kịch bản dựng'
              : 'Đọc yêu cầu và lên kế hoạch', order.id);

        if (!isRevision) {
          const staged = stagedDraftFile(stageOf(order.id));
          const seedHash = fs.existsSync(staged) ? sha256File(staged) : null;
          saveCapcutSeed.run(seedHash && seedHash !== order.capcut_stage_hash ? seedHash : null, order.id);
        }
      }

      const runOrder = autoResumePrompt ? { ...order, session_id: state.sessionId } : order;
      const args = buildArgs(runOrder, files, config, dir, Boolean(autoResumePrompt) || isRevision, runner);
      const isScript = bin.endsWith('.js');
      const isBatch = !isScript && process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
      const child = spawn(isScript ? process.execPath : bin, isScript ? [bin, ...args] : isBatch ? quoteShellArgs(args) : args, {
        cwd: dir,
        env: {
          ...childEnv(),
          ...heavyEnv(heavyOwner),
          CAPCUT_DRAFTS: path.join(dir, 'capcut'),
          ...(fs.existsSync(SHARED_ASSETS) ? { SHARED_ASSETS_DIR: SHARED_ASSETS } : {}),
          SKILLKIT_DIR,
          SKILLS_DIR: config.skillsDir,
          // Read by plancore.order_color() so plan.py uses the colours picked on the order form.
          ORDER_COLORS: order.text_colors || '{}',
          ...(config.pythonBin ? { PYTHON_BIN: config.pythonBin } : {}),
        },
        windowsHide: true,
        detached: process.platform !== 'win32',
        ...(isBatch ? { shell: true } : {}),
      });
      lowPriority(child);
      state.child = child;

      const planEdits = kind === 'revision' && order.plan_edited_at ? handEdits(dir) : null;
      const promptOptions = { skillsDir: config.skillsDir, pythonBin: config.pythonBin, runner, planEdits };
      const promptText = autoResumePrompt || (kind === 'first' ? buildPrompt(order, files, outputDir, promptOptions)
        : kind === 'revision' ? buildRevisionPrompt(order, files, outputDir, revision, promptOptions)
          : buildStoryboardPrompt(order, files, outputDir, revision, promptOptions));
      let agyStoppedOnProgress = false;
      child.on('error', (err) => done(err));
      child.on('close', (code) => {
        if (
          runner === 'gemini' && code === 0 && agyStoppedOnProgress
          && !state.cancelled && !state.timedOut && !stopped && !state.resultError && !state.sessionLost
          && state.sessionId && agyResumeCount < MAX_AGY_AUTO_RESUMES
        ) {
          agyResumeCount += 1;
          log.write(`[Hệ thống] Gemini dừng sớm sau dòng báo tiến độ (lần ${agyResumeCount}/${MAX_AGY_AUTO_RESUMES}), tự động tiếp tục...\n`);
          launchAgent('Bạn vừa chỉ in dòng [TIEN_DO ...] mà chưa gọi tool nên phiên bị dừng giữa chừng. Hãy tiếp tục thực hiện ngay bước tiếp theo bằng tool cho đến khi hoàn tất toàn bộ yêu cầu và trả báo cáo cuối.');
          return;
        }
        const finishedWork = Boolean(state.first) || (code === 0 && !state.resultError && Boolean(state.resultText));
        const checkable = finishedWork && !state.cancelled && !stopped && !stopsAtStoryboard
          && revision !== CAPCUT_RETRY_REQUEST && planHash(planFile) !== planBefore;
        if (checkable && !state.first && !state.timedOut && state.sessionId && demoIsStale(dir, planBefore)) {
          log.write('[Hệ thống] Bản dựng đổi sau lần render cuối, yêu cầu render và soát lại...\n');
          state.first = { resultText: state.resultText, denials: state.denials };
          state.firstTokens = state.tokens ?? 0;
          state.resultText = null;
          saveStep.run('Render lại và soát bản cuối', order.id);
          launchAgent(RECHECK_REQUEST);
          return;
        }
        if (checkable) auditThenDone(code);
        else done(null, code);
      });
      child.stdin.on('error', () => {});
      child.stdin.end(formatRunnerInput(promptText, config, runner));

      let agyStepIndex = null;
      let agyStepText = '';
      let agyLastStep = '';
      let agyLastStepRaw = '';
      let agyStarted = false;
      let stderrText = '';

      readline.createInterface({ input: child.stdout }).on('line', (line) => {
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          log.write(`${line}\n`);
          return;
        }

        if (runner === 'gemini' && event.event) {
          if (event.event === 'init') {
            updateSession(event.conversation_id);
            if (!stopped && (event.conversation_id || event.init?.model)) {
              describeRun.run(event.conversation_id ?? null, event.init?.model ?? null, runId);
            }
            if (!agyStarted) {
              agyStarted = true;
              log.write('[Gemini đã khởi động]\n');
            }
            return;
          }
          if (event.event === 'step_update' && event.step_update) {
            const update = event.step_update;
            updateSession(update.conversation_id);
            if (update.step_type === 'agent_response') {
              if (update.step_index !== agyStepIndex) {
                agyStepIndex = update.step_index;
                agyStepText = '';
              }
              if (update.text_delta) {
                agyStepText += update.text_delta;
                recordProgressMarks(agyStepText);
              }
              if (update.state === 'DONE') {
                agyLastStepRaw = agyStepText;
                const cleaned = agyStepText.replace(PROGRESS_MARK, '').trim();
                if (cleaned) {
                  log.write(`${cleaned}\n`);
                  agyLastStep = cleaned;
                }
              }
            } else if (update.step_type === 'tool' && update.state === 'ACTIVE') {
              const summary = describeAgyToolInput(update.tool_info?.parameters);
              log.write(`[${update.tool_name}] ${String(summary).slice(0, 300)}\n`);
            }
            return;
          }
          if (event.event === 'result' && event.result) {
            const result = event.result;
            updateSession(result.conversation_id);
            const usage = result.usage ?? {};
            state.tokens = (state.firstTokens ?? 0) + (usage.total_tokens ?? (
              (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0)
              + (usage.thinking_tokens ?? 0) + (usage.cache_read_tokens ?? 0)
            ));
            state.costUsd = result.total_cost_usd ?? null;
            if (state.sessionLost) return;
            if (result.status === 'ERROR') {
              state.resultError = result.error || result.response || 'Gemini báo lỗi.';
            } else {
              state.resultText = result.response == null ? null : geminiReport(result.response, agyLastStep);
              const tail = agyLastStepRaw || String(result.response ?? '');
              const progressOnlyTail = Boolean(tail.match(PROGRESS_MARK)) && !tail.replace(PROGRESS_MARK, '').trim();
              const missingVideo = (kind === 'build' || (kind === 'first' && !stopsAtStoryboard)) && !hasOutputVideo(outputDir);
              agyStoppedOnProgress = progressOnlyTail && (!state.resultText || missingVideo);
            }
            return;
          }
          return;
        }

        // Saved as soon as it is known, so a run that is cancelled or crashes can still be continued.
        updateSession(event.session_id);
        if (!stopped && (event.session_id || event.model)) describeRun.run(event.session_id ?? null, event.model ?? null, runId);
        if (event.type === 'assistant' && !stopped) {
          for (const block of event.message?.content ?? []) {
            if (block.type !== 'text') continue;
            recordProgressMarks(block.text);
          }
        }
        if (event.type === 'result') {
          const text = event.result?.replace(PROGRESS_MARK, '').trim() ?? null;
          // A background command that ends late makes Claude answer again; that remark goes above the report, never in its place.
          const reported = state.resultText?.includes(REPORT_SEPARATOR) && !text?.includes(REPORT_SEPARATOR);
          state.resultText = reported ? [text, state.resultText].filter(Boolean).join('\n\n') : text;
          const usage = event.usage ?? {};
          state.tokens = (state.firstTokens ?? 0) + (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0)
            + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
          state.costUsd = event.total_cost_usd ?? null;
          if (event.is_error) state.resultError = event.result || event.errors?.join('\n') || event.subtype || 'Claude báo lỗi.';
          // Claude Code prunes old sessions; without this every later message would fail the same way.
          if (event.errors?.some((message) => message.includes('No conversation found'))) {
            state.sessionLost = true;
            state.resultError = 'Phiên làm việc cũ của Claude không còn. Hãy gửi lại yêu cầu, Claude sẽ làm tiếp từ các bản đã có.';
          }
          state.denials = (event.permission_denials ?? []).map((d) => ({
            tool: d.tool_name,
            input: String(d.tool_input?.command ?? d.tool_input?.file_path ?? '').slice(0, 300),
          }));
          return;
        }
        const text = describeEvent(event);
        if (text) log.write(`${text}\n`);
      });
      child.stderr.on('data', (chunk) => {
        log.write(chunk);
        if (isRevision && !state.sessionLost && runner === 'gemini') {
          stderrText = (stderrText + chunk.toString('utf8')).slice(-2048);
          // If --resume misses, continuing would run without the original order context.
          const lostGemini = runner === 'gemini' && /warning:\s*conversation\s+"[^"]+"\s+not found/i.test(stderrText);
          if (lostGemini) {
            state.sessionLost = true;
            state.resultError = `Phiên làm việc cũ của ${runnerLabel} không còn. Hãy gửi lại yêu cầu, ${runnerLabel} sẽ làm tiếp từ các bản đã có.`;
            killTree(child);
          }
        }
      });
    };

    const prepare = () => {
      let resolvedSkill = null;
      if (!isRevision && config.preprocess !== false) {
        // Null while the agent still has to choose ("auto" with skills on): no template is copied for it then.
        resolvedSkill = resolveSkillForOrder(order, { skillsDir: config.skillsDir }).skill;
      }
      const skillPrep = resolvedSkill ? path.join(resolvedSkill.kitDir, 'scripts', 'preprocess.py') : null;
      const prepScript = !isRevision && config.preprocess !== false
        ? (skillPrep && fs.existsSync(skillPrep) ? skillPrep : (fs.existsSync(SHARED_PREPROCESS) ? SHARED_PREPROCESS : null))
        : null;
      const aRoll = files.filter((f) => f.roll === 'a').map((f) => f.stored_path);
      const bRoll = files.filter((f) => f.roll === 'b').map((f) => f.stored_path);
      const voice = files.filter((f) => f.roll === 'v').map((f) => f.stored_path);

      if (prepScript && hasRealMedia([...aRoll, ...voice])) {
        const workDir = path.join(dir, 'work');
        fs.mkdirSync(workDir, { recursive: true });
        if (resolvedSkill) applySkill(resolvedSkill, workDir);
        fs.writeFileSync(path.join(workDir, 'prep_input.json'), JSON.stringify({
          order_id: order.id,
          order_dir: dir,
          capcut_tool: CAPCUT_TOOL,
          a_roll: aRoll,
          b_roll: bRoll,
          voice,
          skill_id: resolvedSkill?.id || order.style || 'auto',
          skill_dir: resolvedSkill?.kitDir || '',
          shared_assets_dir: fs.existsSync(SHARED_ASSETS) ? SHARED_ASSETS : '',
          glossary: order.glossary || '',
          whisper_model: config.whisperModel || 'large-v3',
          whisper_device: config.whisperDevice || 'auto',
        }, null, 2), 'utf8');

        log.write('[Hệ thống] Đang tiền xử lý media (seed, audio, Whisper, B-roll)...\n');
        saveStep.run('Hệ thống chuẩn bị media', order.id);
        const prepChild = spawn(config.pythonBin || (process.platform === 'win32' ? 'python' : 'python3'), [prepScript], {
          cwd: workDir,
          env: {
            ...childEnv(),
            ...heavyEnv(heavyOwner),
            CAPCUT_DRAFTS: path.join(dir, 'capcut'),
            ...(fs.existsSync(SHARED_ASSETS) ? { SHARED_ASSETS_DIR: SHARED_ASSETS } : {}),
            SKILLKIT_DIR,
            PYTHONUTF8: '1',
          },
          windowsHide: true,
          detached: process.platform !== 'win32',
        });
        lowPriority(prepChild);
        state.child = prepChild;
        readline.createInterface({ input: prepChild.stdout }).on('line', (line) => {
          recordProgressMarks(line);
          const cleaned = line.replace(PROGRESS_MARK, '').trim();
          if (cleaned) log.write(`[prep] ${cleaned}\n`);
        });
        prepChild.stderr.on('data', (chunk) => log.write(chunk));
        prepChild.on('error', (err) => {
          log.write(`[prep] Bỏ qua tiền xử lý (${err.message}), chuyển cho AI tự xử lý.\n`);
          launchAgent();
        });
        prepChild.on('close', (code) => {
          if (code !== 0 && !state.cancelled && !state.timedOut) {
            log.write(`[prep] Tiền xử lý kết thúc với mã ${code}, chuyển cho AI xử lý tiếp.\n`);
          }
          launchAgent();
        });
      } else {
        launchAgent();
      }
    };

    // Footage is used where the editor keeps it, so it can have been moved, or its drive unplugged.
    const gone = files.filter((f) => !fs.existsSync(f.stored_path));
    if (gone.length) {
      state.resultError = `Không thấy ${gone.length} file footage gốc: ${gone.slice(0, 3).map((f) => f.stored_path).join('; ')}${gone.length > 3 ? '…' : ''}. Hãy để file về chỗ cũ (hoặc cắm lại ổ đĩa) rồi chạy lại.`;
      process.nextTick(done, null, 1);
      return;
    }

    // An order on style "learn" first learns its style from the picked CapCut projects or sample videos, once; later runs reuse it.
    const learn = learnedStyleOf(order);
    if (kind === 'first' && learn && !(learn.skillDir && fs.existsSync(learn.skillDir))) {
      const what = learn.projects?.length ? `${learn.projects.length} project CapCut` : `${learn.videos?.length ?? 0} video mẫu`;
      saveStep.run(`Học style từ ${what}`, order.id);
      log.write(`[Hệ thống] Đang học style từ ${what}...\n`);
      learnStyleForOrder({
        skillsDir: config.skillsDir,
        pythonBin: config.pythonBin,
        whisperModel: config.whisperModel || 'large-v3',
        learn,
        orderDir: dir,
        heavyOwner,
        onChild: (child) => { state.child = child; },
        log: (text) => log.write(`[learn] ${text}`),
      }).then((learned) => {
        if (state.cancelled || state.timedOut || stopped) return done(null, 1);
        const next = { ...learn, skillDir: learned.dir };
        order.style_learn = JSON.stringify(next);
        // A saved style becomes the order's style, so the form and later orders show it by name.
        if (learned.saved) order.style = learned.id;
        saveLearned.run(order.style_learn, order.style, order.id);
        log.write(`[Hệ thống] ${learned.reused ? `Dùng lại style đã học "${learned.id}"` : `Đã học xong style${learned.saved ? ` và lưu thành "${learned.id}"` : ''}`}.\n`);
        prepare();
      }, (err) => {
        state.resultError = `Không học được style từ ${what}: ${err.message}`;
        done(null, 1);
      });
    } else {
      prepare();
    }
  }

  function tick() {
    // run() marks the order running synchronously, so nextQueued never returns it twice.
    while (!stopped && running.size < (config.maxConcurrent ?? 1)) {
      const order = nextQueued.get();
      if (!order) return;
      run(order);
    }
  }

  return {
    tick,

    cancelRunning(id) {
      const state = running.get(id);
      if (!state) return false;
      state.cancelled = true;
      killTree(state.child);
      return true;
    },

    // After an earlier version is put back, its CapCut project goes through the same safe install as a new edit.
    refreshCapcut(id) {
      if (!config.capcutDrafts) return;
      const order = getOrder.get(id);
      if (!capcutWanted(order)) return;
      const staged = stagedDraftFile(stageOf(id));
      if (!fs.existsSync(staged)) return;
      const hash = sha256File(staged);
      if (hash !== order.capcut_stage_hash) saveCapcut.run('waiting', order.capcut_name ?? freeProjectName(config.capcutDrafts, projectName(order)), hash, order.capcut_installed_hash, id);
      installWaitingCapcut();
    },

    // The user chose to replace what is in CapCut; the folder is still backed up during the install.
    overwriteCapcut(id) {
      const order = getOrder.get(id);
      const installed = installedDraftFile(config.capcutDrafts, order.capcut_name);
      saveCapcut.run('waiting', order.capcut_name, order.capcut_stage_hash, fs.existsSync(installed) ? sha256File(installed) : null, id);
      installWaitingCapcut();
    },

    stop() {
      stopped = true;
      clearInterval(capcutTimer);
      for (const state of running.values()) {
        state.cancelled = true;
        killTree(state.child);
      }
    },
  };
}
