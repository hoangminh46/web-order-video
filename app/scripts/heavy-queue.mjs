// One line for the work that can freeze a machine: Whisper and video renders, whoever starts them (chats, orders, exports).
// The tools queue themselves, because the assistant launches them directly. preprocess/heavy_queue.py is the same queue in Python.
//
// Each job holds a ticket file <ms>-<pid>-<kind>-<owner>, touches it while alive and adds <ticket>.run once it starts.
// Next in line: renders before transcriptions (a project that renders is nearly done), then the project that started
// first. A job already running is never interrupted.
// A killed job stops touching its ticket, so it can never block the others for long.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BEAT_MS = 5_000;
const POLL_MS = 1_000;
// Long enough that a machine busy swapping does not look dead.
const STALE_MS = 60_000;
// Lets a ticket stamped a moment earlier by another process appear before anyone starts.
const SETTLE_MS = 300;
const LABELS = { transcribe: 'chép lời', render: 'render' };

const queueDir = () => process.env.HEAVY_QUEUE_DIR || path.join(APP_ROOT, 'data', 'heavy-queue');
// Up to 16 GB (and Macs share it with the GPU) there is room for one heavy job; above that, one of each kind.
const oneAtATime = () => (process.env.HEAVY_SHARED ? process.env.HEAVY_SHARED === '1' : os.totalmem() <= 20 * 1024 ** 3);
const sleep = (ms) => new Promise((ok) => { setTimeout(ok, ms); });

// Windows refuses to delete a file something is looking at; a ticket left behind goes stale by itself.
function dropTicket(name) {
  for (const end of ['', '.run']) try { fs.rmSync(path.join(queueDir(), name + end), { force: true }); } catch { /* see above */ }
}

function parseTicket(name) {
  const m = /^(\d+)-\d+-([a-z]+)-(.*)(?<!\.run)$/.exec(name);
  // Owners end in the time their project's run started; others count from when they queued.
  return m && { name, kind: m[2], owner: m[3], since: Number(/-(\d{13})$/.exec(m[3])?.[1] ?? m[1]) };
}

function liveTickets() {
  let names = [];
  try { names = fs.readdirSync(queueDir()).sort(); } catch { return []; }
  return names.flatMap((name) => {
    const ticket = parseTicket(name);
    try {
      const fresh = Date.now() - fs.statSync(path.join(queueDir(), name)).mtimeMs < STALE_MS;
      return ticket && fresh ? [{ ...ticket, running: names.includes(`${name}.run`) }] : [];
    } catch {
      return []; // finished just now
    }
  });
}

const before = (a, b) => {
  if (a.kind !== b.kind) return a.kind === 'render';
  return a.since !== b.since ? a.since < b.since : a.name < b.name;
};
const aheadOf = (ticket, all) => (ticket.running ? 0
  : all.filter((t) => t.name !== ticket.name && (oneAtATime() || t.kind === ticket.kind) && (t.running || before(t, ticket))).length);
const waitText = (kind, ahead) => `Đang chờ tới lượt ${LABELS[kind] ?? kind}, còn ${ahead} việc nặng phía trước`;

/** Runs `job` when its turn comes. A queue that cannot be written never stops the work. */
export async function withHeavySlot(kind, job) {
  const name = `${Date.now()}-${process.pid}-${kind}-${process.env.HEAVY_OWNER || 'khac'}`;
  const file = path.join(queueDir(), name);
  const beat = () => { try { fs.writeFileSync(file, ''); } catch { /* next beat */ } };
  try {
    fs.mkdirSync(queueDir(), { recursive: true });
    fs.writeFileSync(file, '');
  } catch (err) {
    console.error(`Không dùng được hàng chờ việc nặng (${err.message}), chạy luôn.`);
    return job();
  }
  const timer = setInterval(beat, BEAT_MS);
  const leave = () => dropTicket(name);
  process.once('exit', leave);
  try {
    await sleep(SETTLE_MS);
    const own = parseTicket(name);
    for (let last = 0, ahead; (ahead = aheadOf(own, liveTickets())) > 0; await sleep(POLL_MS)) {
      if (ahead !== last) console.error(`[Hàng chờ] ${waitText(kind, ahead)}. Không phải bị treo: cứ chờ, đừng chạy thêm bản khác.`);
      last = ahead;
    }
    try { fs.writeFileSync(`${file}.run`, ''); } catch { /* others may start alongside; better than not running */ }
    return await job();
  } finally {
    clearInterval(timer);
    process.off('exit', leave);
    leave();
  }
}

/** What a run started by the server hands its children, so their tickets carry its name. */
export const heavyEnv = (owner) => ({
  HEAVY_OWNER: owner,
  HEAVY_SHARED: oneAtATime() ? '1' : '0',
  // Claude's own limit is 10 minutes a command, less than a queue can take; the model asks for the longer one (HEAVY_RULE).
  BASH_MAX_TIMEOUT_MS: '7200000',
});

/** The waiting line to show for an owner, or null when it has a job running or nothing queued. */
export function heavyWait(owner) {
  const all = liveTickets();
  const own = all.filter((t) => t.owner === owner).map((t) => ({ kind: t.kind, ahead: aheadOf(t, all) }));
  if (!own.length || own.some((t) => t.ahead === 0)) return null;
  return waitText(own[0].kind, own[0].ahead);
}

/**
 * Follows an owner's place in the queue until stop(). onChange gets the waiting line, then null when its turn comes;
 * onTimeout fires after timeoutMs of its own time, waiting not counted.
 */
export function watchHeavy(owner, { onChange, timeoutMs, onTimeout } = {}) {
  let line = null;
  let waited = 0;
  let credited = 0;
  let seen = Date.now();
  const poll = setInterval(() => {
    const now = Date.now();
    const next = heavyWait(owner);
    if (next) waited += now - seen;
    seen = now;
    if (next !== line) {
      line = next;
      onChange?.(line);
    }
  }, POLL_MS);
  poll.unref();
  let timer = null;
  const expire = () => {
    const extra = waited - credited;
    credited = waited;
    if (extra > 0) timer = setTimeout(expire, extra);
    else onTimeout();
  };
  if (onTimeout) timer = setTimeout(expire, timeoutMs);
  return {
    stop() {
      clearInterval(poll);
      clearTimeout(timer);
      // Its processes are gone, perhaps killed before they could leave the queue.
      for (const t of liveTickets()) if (t.owner === owner) dropTicket(t.name);
    },
  };
}

/** The editor's own apps come first. Processes started by the child inherit this. */
export function lowPriority(child) {
  try {
    if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch { /* already exited */ }
}
