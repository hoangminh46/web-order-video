// Finished-MP4 renders, one row per request in `renders`, run by renderer/render.mjs in a child process.
// The result replaces output/demo.mp4, so the order always has one video: the newest one.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { heavyEnv, heavyWait, lowPriority } from '../scripts/heavy-queue.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RENDER_SCRIPT = path.join(APP_ROOT, 'renderer', 'render.mjs');
export const FINAL_NAME = 'demo.mp4';
const LEGACY_FINAL = 'final.mp4';
const ACTIVE = ['queued', 'running'];

const heavyOwner = (jobId) => `export-${jobId}`;
const orderDir = (config, id) => path.join(config.dataDir, 'orders', String(id));
export const planPathOf = (config, id) => path.join(orderDir(config, id), 'capcut', 'plan.json');
export const planHash = (file) => (fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null);

/** True when a run changed the plan (from `hashBefore`) after its last demo render, so nobody checked that edit on video. */
export function demoIsStale(dir, hashBefore) {
  const plan = path.join(dir, 'capcut', 'plan.json');
  const demo = path.join(dir, 'output', FINAL_NAME);
  const hash = planHash(plan);
  if (!hash || hash === hashBefore || !fs.existsSync(demo)) return false;
  const rendered = path.join(dir, 'work', 'demo_plan.sha256'); // written by render.mjs --draft
  if (fs.existsSync(rendered)) return fs.readFileSync(rendered, 'utf8').trim() !== hash;
  return fs.statSync(plan).mtimeMs > fs.statSync(demo).mtimeMs;
}

/** Opens the folder holding `file` in Explorer / Finder (file selected where supported). Never throws. */
export function revealFile(file) {
  if (process.env.NODE_TEST_CONTEXT) return; // never pop windows during `node --test`
  try {
    const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [`/select,${file}`]]
      : process.platform === 'darwin' ? ['open', ['-R', file]]
        : ['xdg-open', [path.dirname(file)]];
    const p = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false });
    p.on('error', () => {});
    p.unref();
  } catch { /* the render itself succeeded; opening the folder is a convenience */ }
}

function killTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    const res = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    if (res.status !== 0) child.kill();
  } else {
    // Spawned detached on POSIX so -pid kills Remotion's Chromium and ffmpeg children too.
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

const DAY = 86_400_000;
const PREVIEW_DAYS = 7;
/** Deletes an order's preview copies and mixes not touched for `age` ms; the web makes them again when they are needed. */
export function clearPreviews(dir, age = 0) {
  const cache = path.join(dir, 'work', 'render_cache');
  if (!fs.existsSync(cache)) return;
  for (const name of fs.readdirSync(cache)) {
    if (!age && name.includes('.part.')) continue; // being written right now
    const file = path.join(cache, name);
    try {
      if (!age || Date.now() - fs.statSync(file).mtimeMs > age) fs.rmSync(file, { force: true });
    } catch { /* still playing in a browser (Windows locks it): the sweep takes it later */ }
  }
}

export function createRenderQueue(db, config, { script = RENDER_SCRIPT } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS renders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'queued',
      progress INTEGER NOT NULL DEFAULT 0,
      plan_hash TEXT,
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      started_at TEXT,
      finished_at TEXT
    );
  `);
  // A render cut off by a restart simply runs again.
  db.exec(`UPDATE renders SET status = 'queued', progress = 0, started_at = NULL WHERE status = 'running'`);

  const latest = db.prepare('SELECT * FROM renders WHERE order_id = ? ORDER BY id DESC LIMIT 1');
  const running = new Map();
  const openAfter = new Set(); // job ids whose folder opens when done (requests from the server machine itself)
  let stopped = false;
  const sweep = () => {
    const orders = path.join(config.dataDir, 'orders');
    if (fs.existsSync(orders)) for (const id of fs.readdirSync(orders)) clearPreviews(path.join(orders, id), PREVIEW_DAYS * DAY);
  };
  sweep();
  const sweeper = setInterval(sweep, DAY);
  sweeper.unref();
  const limit = () => Math.max(1, Number(config.maxConcurrentRenders) || 1);

  const finish = (id, status, error = null) => db.prepare(
    `UPDATE renders SET status = ?, error = ?, finished_at = datetime('now') WHERE id = ? AND status IN ('queued', 'running')`,
  ).run(status, error, id);

  function start(job) {
    const dir = orderDir(config, job.order_id);
    const plan = planPathOf(config, job.order_id);
    const output = path.join(dir, 'output');
    fs.mkdirSync(output, { recursive: true });
    const target = path.join(output, FINAL_NAME);
    const tmp = path.join(dir, 'work', `final-${job.id}.mp4`);
    const startedAt = new Date();
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    db.prepare(`UPDATE renders SET status = 'running', started_at = datetime('now'), progress = 0 WHERE id = ?`).run(job.id);

    // RENDER_CONCURRENCY in the environment reaches render.mjs as is.
    const child = spawn(process.execPath, [script, plan, tmp], {
      cwd: path.dirname(script), env: { ...process.env, ...heavyEnv(heavyOwner(job.id)) }, windowsHide: true, detached: process.platform !== 'win32',
    });
    lowPriority(child);
    const state = { child, cancelled: false, log: '' };
    running.set(job.id, state);
    const onData = (chunk) => {
      state.log = (state.log + chunk).slice(-4000);
      const pct = [...String(chunk).matchAll(/render (\d+)%/g)].pop();
      if (pct) db.prepare('UPDATE renders SET progress = ? WHERE id = ?').run(Math.min(99, Number(pct[1])), job.id);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    // render.mjs writes <out>.part.mp4 and renames it when complete.
    const cleanup = () => { fs.rmSync(tmp, { force: true }); fs.rmSync(`${tmp}.part.mp4`, { force: true }); };
    child.on('close', (code) => {
      running.delete(job.id);
      if (stopped) return cleanup();
      if (state.cancelled) {
        cleanup();
        finish(job.id, 'cancelled');
      } else if (code === 0 && fs.existsSync(tmp)) {
        fs.renameSync(tmp, target);
        // Dated to the render's start, so a plan saved while it ran still counts as newer (stale).
        fs.utimesSync(target, startedAt, startedAt);
        fs.rmSync(path.join(output, LEGACY_FINAL), { force: true });
        db.prepare(`UPDATE renders SET progress = 100 WHERE id = ?`).run(job.id);
        finish(job.id, 'done');
        // Not while an agent works on the order: its own demo render may be reading the copies.
        if (!ACTIVE.includes(db.prepare('SELECT status FROM orders WHERE id = ?').get(job.order_id)?.status)) clearPreviews(dir);
        if (openAfter.delete(job.id)) revealFile(target);
      } else {
        cleanup();
        const reason = state.log.split('\n').filter((l) => /lỗi|error|Không thấy/i.test(l)).pop() || state.log.trim().split('\n').pop() || `mã thoát ${code}`;
        finish(job.id, 'failed', reason.slice(0, 500));
      }
      tick();
    });
  }

  function tick() {
    while (!stopped && running.size < limit()) {
      const next = db.prepare(`SELECT * FROM renders WHERE status = 'queued' ORDER BY id LIMIT 1`).get();
      if (!next) return;
      if (!fs.existsSync(planPathOf(config, next.order_id))) {
        finish(next.id, 'failed', 'Order chưa có plan.json.');
        continue;
      }
      start(next);
    }
  }

  return {
    tick,
    /** Queues a render of the order's current plan; an earlier one still waiting or running is replaced. */
    enqueue(orderId, { openFolder = false } = {}) {
      const plan = planPathOf(config, orderId);
      if (!fs.existsSync(plan)) return null;
      this.cancel(orderId);
      const { lastInsertRowid } = db.prepare('INSERT INTO renders (order_id, plan_hash) VALUES (?, ?)').run(orderId, planHash(plan));
      if (openFolder) openAfter.add(Number(lastInsertRowid));
      tick();
      return db.prepare('SELECT * FROM renders WHERE id = ?').get(lastInsertRowid);
    },
    cancel(orderId) {
      for (const job of db.prepare(`SELECT * FROM renders WHERE order_id = ? AND status IN ('queued', 'running')`).all(orderId)) {
        openAfter.delete(job.id);
        const state = running.get(job.id);
        if (state) {
          state.cancelled = true;
          killTree(state.child);
        } else {
          finish(job.id, 'cancelled');
        }
      }
    },
    /** What the order page shows: the newest render and whether output/demo.mp4 is older than the plan. */
    status(orderId) {
      const plan = planPathOf(config, orderId);
      const job = latest.get(orderId) ?? null;
      const final = path.join(orderDir(config, orderId), 'output', FINAL_NAME);
      const hasFinal = fs.existsSync(final);
      return {
        available: fs.existsSync(plan),
        job: job && { id: job.id, status: job.status, progress: job.progress, error: job.error, active: ACTIVE.includes(job.status), waiting: job.status === 'running' ? heavyWait(heavyOwner(job.id)) : null },
        // By date, since the agent also writes demo.mp4 after its plan; plan_hash stays in the table for history only.
        final: hasFinal ? { path: FINAL_NAME, size: fs.statSync(final).size, stale: fs.existsSync(plan) && fs.statSync(plan).mtimeMs > fs.statSync(final).mtimeMs } : null,
      };
    },
    stop() {
      stopped = true;
      clearInterval(sweeper);
      for (const state of running.values()) killTree(state.child);
    },
  };
}
