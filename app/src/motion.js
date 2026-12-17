// Async queue for HyperFrames AI motion graphics clips (full-screen MP4 or transparent WebM overlays).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatRunnerInput, normalizeRunner, resolveRunnerBin, resolveSkillForOrder } from './claude.js';
import { SHARED_ASSETS } from './editor.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HYPERFRAMES_RENDER_SCRIPT = path.join(APP_ROOT, 'scripts', 'hyperframes-render.mjs');
export const MOTION_GUIDE = path.join(APP_ROOT, 'scripts', 'skillkit', 'MOTION.md');
const ACTIVE = ['queued', 'running'];
const DEFAULT_TIMEOUT_MS = 10 * 60_000;

export const MOTION_CRAFT_RULES = `Chuẩn thẩm mỹ & chuyển động (bắt buộc để clip sắc nét, có chiều sâu):
- Thẩm mỹ & vật liệu: không làm đồ hoạ phẳng kiểu slide/icon bẹt. Dùng thẻ kính mờ (glassmorphism) có viền sáng mảnh, rim light cạnh trên, bóng đổ tiếp xúc dưới chân và ánh sáng nội nhẹ; giữ bảng màu trung tính, chỉ dùng 1 màu nhấn của style để làm sáng từ khóa/số liệu chính.
- Bố cục tối giản: 1 tiêu điểm chính ở trung tâm + 1 dòng tiêu đề ngắn phía trên (display sans đậm, có thể dùng gradient bạc/trắng + màu nhấn cho từ khóa) + tối đa 2 chip/nhãn phụ. Không viết đoạn văn dài.
- Quy tắc chuyển động: chỉ dùng eased/spring curves (\`power3.out\`, \`expo.out\`, \`back.out(1.3)\`), CẤM \`ease: "none"\` cho chuyển động vào/ra. Chữ trượt nhẹ lên từ trạng thái mờ (\`blur(8px) → 0\`, stagger từng chữ cái cho tiêu đề lớn / từng từ cho dòng ngắn); thẻ nảy vào overshoot nhẹ rồi trôi nổi chậm (ambient float) suốt đoạn giữ; số liệu luôn chạy tăng dần (count-up); biểu đồ/đường viền tự vẽ vào; có thể thêm con trỏ đi đường cong mềm kèm hover glow/ripple khi minh họa tương tác; thêm 1 chi tiết đắt giá (vệt sáng quét qua kính, gợn sóng lan tỏa, vòng xoay nhẹ...). Không dùng CSS \`filter: brightness(...)\` khi chuyển cảnh.
- Nếu cần vật thể 3D / hạt / ánh sáng trên Canvas 2D hoặc WebGL: giữ nhẹ ở đúng kích thước canvas, điều khiển thời gian tất định theo GSAP (\`const state = { t: 0 }; renderScene(0); tl.to(state, { t: dur, duration: dur, ease: 'none', onUpdate: () => renderScene(state.t) }, 0);\`), và chạy bloom/blur trên canvas thu nhỏ.`;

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
  const { skill } = resolveSkillForOrder(order, { skillsDir: config.skillsDir });
  const styleHint = skill ? `${skill.id} (${skill.hint || skill.adminLabel})` : (order.style || 'tự do hiện đại');
  const picked = typeof order.text_colors === 'string' ? JSON.parse(order.text_colors || '{}') : (order.text_colors ?? {});
  const colorHints = (skill?.colors ?? []).map((c) => `${c.label}: ${picked[c.key] || c.default}`);
  const contextLine = nearbyText.length ? `\n- Lời thoại / chữ quanh mốc này trong video: "${nearbyText.join(' / ')}"` : '';
  const colorLine = colorHints.length ? `\n- Bảng màu của style: ${colorHints.join(', ')}` : '';
  const fontsDir = path.join(SHARED_ASSETS, 'fonts');

  const modeRules = transparent
    ? `- CHẾ ĐỘ NỀN TRONG SUỐT (overlay đặt đè lên cảnh người nói / cảnh quay thật):
  • \`html, body\` và phần tử root BẮT BUỘC \`background: transparent !important;\` — TUYỆT ĐỐI KHÔNG vẽ nền đặc, vignette hay ánh sáng tràn che kín khung hình.
  • Chỉ vẽ phần tử đồ hoạ nổi (thẻ kính thông số, biểu đồ gọn, nhãn, mũi tên, vật thể, callout...) có viền sáng + bóng đổ rõ để nổi bật trên cả nền sáng lẫn tối.
  • Giữ vùng safe-zone cho video dọc (tránh mép trên 14%, mép dưới 18% có phụ đề và cạnh phải 12% có nút TikTok/Reels).`
    : `- CHẾ ĐỘ KÍN MÀN HÌNH (B-roll motion graphics thay thế đoạn thiếu cảnh quay):
  • Thiết kế nền có chiều sâu (luồng sáng dịu từ trên, vài hạt bụi/bokeh trôi chậm, lưới chấm hoặc đường sóng nền cực mảnh, vignette nhẹ), giữ mặt nền sạch để chủ thể nổi bật, có nhịp vào/giữ/ra rõ ràng trong ${clip.duration}s.
  • Giữ chữ và chi tiết quan trọng trong vùng safe-zone (cách mép trên 14%, mép dưới 18%, cạnh phải 12%, cạnh trái 8%).`;

  const taskBlock = revision
    ? `Hãy SỬA clip HyperFrames hiện có tại \`${clip.project_dir}/index.html\` theo yêu cầu mới:
"${revision}"
(Yêu cầu gốc của clip: "${clip.prompt}")`
    : `Hãy TẠO một clip motion graphics bằng HyperFrames tại \`${clip.project_dir}/index.html\` theo yêu cầu:
"${clip.prompt}"`;

  return `${taskBlock}

Thông số bắt buộc:
- Khung hình: ${w}x${h}, 30 fps, thời lượng đúng ${clip.duration} giây.
- Style video đang dựng: ${styleHint}.${colorLine}${contextLine}
- Tiếng Việt phải chuẩn dấu (dùng font hỗ trợ tiếng Việt tốt như Be Vietnam Pro / Inter / Montserrat qua Google Fonts hoặc chép file .ttf/.otf từ \`${fontsDir}\` vào thư mục project rồi khai báo \`@font-face\`).
${modeRules}

${MOTION_CRAFT_RULES}

Quy chuẩn HyperFrames (v0.10):
- Tạo file \`${clip.project_dir}/index.html\` với wrapper gốc:
  \`<div id="root" data-composition-id="root" data-width="${w}" data-height="${h}" data-fps="30" data-duration="${clip.duration}">...</div>\`
- Dùng GSAP (\`https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js\`) với \`const tl = gsap.timeline({ paused: true });\` và đăng ký \`window.__timelines = window.__timelines || {}; window.__timelines["root"] = tl;\`. Không dùng CSS animation/requestAnimationFrame tự chạy độc lập vì render khung hình cần seek theo timeline GSAP.
- Không thêm âm thanh (clip sẽ ghép vào timeline đã có giọng đọc và nhạc nền).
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
  // Never auto-spend AI tokens after a crash/restart: interrupted runs become failed so the editor can retry.
  db.exec(`UPDATE motion_clips SET status = 'failed', error = 'Bị gián đoạn khi server khởi động lại.', finished_at = datetime('now') WHERE status = 'running'`);

  const byId = db.prepare('SELECT * FROM motion_clips WHERE id = ?');
  const byOrder = db.prepare('SELECT * FROM motion_clips WHERE order_id = ? ORDER BY id DESC');
  const getOrder = db.prepare('SELECT * FROM orders WHERE id = ?');
  const running = new Map();
  const pendingRevisions = new Map();
  let stopped = false;

  const finish = (id, status, error = null) => db.prepare(
    `UPDATE motion_clips SET status = ?, error = ?, finished_at = datetime('now') WHERE id = ? AND status IN ('queued', 'running')`,
  ).run(status, error, id);

  function executeDefault(clip, order, revision) {
    const runner = normalizeRunner(order.runner, config.runner || 'claude');
    const bin = resolveRunnerBin(config, runner);
    const { canvas, nearbyText } = planContext(config, order.id, clip.at);
    const prompt = buildMotionPrompt({ order, clip, config, canvas, nearbyText, revision, renderScript });
    const startedMs = Date.now();
    fs.mkdirSync(clip.project_dir, { recursive: true });
    fs.mkdirSync(path.dirname(clip.output_path), { recursive: true });

    const args = buildRunnerArgs(runner, config, [clip.project_dir, path.dirname(clip.output_path), SHARED_ASSETS]);
    const child = spawn(bin, args, {
      cwd: clip.project_dir,
      env: childEnv(),
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    const state = { child, cancelled: false, log: '' };
    running.set(clip.id, state);
    const timeout = setTimeout(() => {
      state.timedOut = true;
      killTree(child);
    }, DEFAULT_TIMEOUT_MS);
    timeout.unref();

    const onData = (chunk) => { state.log = (state.log + chunk).slice(-8000); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.stdin.end(formatRunnerInput(prompt, config, runner));

    return new Promise((resolve) => {
      child.on('error', (err) => {
        clearTimeout(timeout);
        running.delete(clip.id);
        resolve({ ok: false, error: `Không chạy được AI (${err.message}).` });
      });
      child.on('close', (code) => {
        clearTimeout(timeout);
        running.delete(clip.id);
        if (stopped || state.cancelled) return resolve({ cancelled: true });
        if (state.timedOut) return resolve({ ok: false, error: 'Quá thời gian tạo hoạt họa (10 phút).' });

        const freshOutput = fs.existsSync(clip.output_path) && fs.statSync(clip.output_path).size > 0 && fs.statSync(clip.output_path).mtimeMs >= startedMs - 1000;
        if (freshOutput) return resolve({ ok: true });

        // Safety net: if AI wrote index.html cleanly but skipped invoking the render script, render it now.
        if (fs.existsSync(path.join(clip.project_dir, 'index.html'))) {
          const r = spawnSync(process.execPath, [renderScript, clip.project_dir, clip.output_path, `--mode=${clip.mode}`, '--fps=30'], {
            cwd: clip.project_dir,
            env: childEnv(),
            encoding: 'utf8',
            windowsHide: true,
            timeout: 300_000,
          });
          if (r.status === 0 && fs.existsSync(clip.output_path) && fs.statSync(clip.output_path).size > 0) {
            return resolve({ ok: true });
          }
          const detail = (r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' ');
          return resolve({ ok: false, error: (detail || `Render hoạt họa lỗi (mã ${r.status}).`).slice(0, 500) });
        }

        const reason = state.log.split('\n').filter((l) => /error|lỗi|failed/i.test(l)).pop() || `AI kết thúc nhưng chưa tạo được clip (mã ${code}).`;
        resolve({ ok: false, error: reason.slice(0, 500) });
      });
    });
  }

  function start(clip) {
    const order = getOrder.get(clip.order_id);
    if (!order) return finish(clip.id, 'failed', 'Không tìm thấy order.');
    const revision = pendingRevisions.get(clip.id) ?? null;
    pendingRevisions.delete(clip.id);
    db.prepare(`UPDATE motion_clips SET status = 'running', error = NULL, started_at = datetime('now'), finished_at = NULL WHERE id = ?`).run(clip.id);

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
      pendingRevisions.set(clip.id, instruction.trim());
      db.prepare(`UPDATE motion_clips SET mode = ?, duration = ?, output_path = ?, status = 'queued', error = NULL, finished_at = NULL WHERE id = ?`)
        .run(nextMode, nextDur, nextOut, clip.id);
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
