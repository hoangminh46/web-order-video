import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDb } from '../src/db.js';
import { createRenderQueue } from '../src/render-queue.js';

// Stands in for renderer/render.mjs: reports progress, then writes its output (or hangs when told to).
const FAKE = `
import fs from 'node:fs';
const [plan, out] = process.argv.slice(2);
const mode = JSON.parse(fs.readFileSync(plan, 'utf8')).mode;
console.log('[0.1s] render 50%');
if (mode === 'hang') setInterval(() => {}, 1000);
else if (mode === 'fail') { console.error('Error: Không thấy file: a.mp4'); process.exit(1); }
else fs.writeFileSync(out, 'mp4');
`;

const until = async (fn) => {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const value = fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error('timeout');
};

function setup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-queue-'));
  const script = path.join(dataDir, 'fake-render.mjs');
  fs.writeFileSync(script, FAKE);
  const db = openDb(dataDir);
  const id = Number(db.prepare(`INSERT INTO orders (title) VALUES ('x')`).run().lastInsertRowid);
  const plan = path.join(dataDir, 'orders', String(id), 'capcut', 'plan.json');
  fs.mkdirSync(path.dirname(plan), { recursive: true });
  const setPlan = (mode) => fs.writeFileSync(plan, JSON.stringify({ mode }));
  const queue = createRenderQueue(db, { dataDir }, { script });
  const final = path.join(dataDir, 'orders', String(id), 'output', 'demo.mp4');
  const done = () => { queue.stop(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); };
  return { db, id, queue, setPlan, final, done };
}

test('render queue: overwrites demo.mp4, marks it stale when the plan changes', async () => {
  const { id, queue, setPlan, final, done } = setup();
  try {
    assert.equal(queue.enqueue(id), null, 'no plan yet');
    setPlan('ok');
    queue.enqueue(id);
    const st = await until(() => queue.status(id).job.status === 'done' && queue.status(id));
    assert.equal(st.job.progress, 100);
    assert.equal(fs.readFileSync(final, 'utf8'), 'mp4');
    assert.equal(st.final.stale, false);
    setPlan('changed');
    assert.equal(queue.status(id).final.stale, true);
  } finally {
    done();
  }
});

test('render queue: cancel kills the render and leaves no file; failures keep the reason', async () => {
  const { id, queue, setPlan, final, done } = setup();
  try {
    setPlan('hang');
    queue.enqueue(id);
    await until(() => queue.status(id).job.progress === 50);
    queue.cancel(id);
    await until(() => queue.status(id).job.status === 'cancelled');
    assert.equal(fs.existsSync(final), false);

    setPlan('fail');
    queue.enqueue(id);
    const st = await until(() => queue.status(id).job.status === 'failed' && queue.status(id));
    assert.match(st.job.error, /Không thấy file/);
  } finally {
    done();
  }
});

test('render queue: a render cut off by a restart runs again', () => {
  const { db, id, setPlan, done } = setup();
  try {
    setPlan('ok');
    db.prepare(`INSERT INTO renders (order_id, status) VALUES (?, 'running')`).run(id);
    createRenderQueue(db, { dataDir: 'unused' }, { script: 'unused' });
    assert.equal(db.prepare('SELECT status FROM renders').get().status, 'queued');
  } finally {
    done();
  }
});
