import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { findDraftFile } from './capcut-draft.js';
import { formatRunnerInput, normalizeRunner, resolveRunnerBin, SKILLKIT_DIR } from './claude.js';
import { heavyEnv, lowPriority } from '../scripts/heavy-queue.mjs';
import { foldSkill, freeSkillId, getSkillDetail, isValidSkillId, loadSkills, RESERVED_STYLE_IDS, slugifySkillId } from './skills.js';

const SCRIPTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const LEARN_SCRIPT = path.join(SCRIPTS_DIR, 'learn-capcut.py');
const LEARN_VIDEO_SCRIPT = path.join(SCRIPTS_DIR, 'learn-video.py');
const SHARED_ASSETS = path.resolve(SCRIPTS_DIR, '..', 'assets', 'shared');
const VENV_BIN = path.resolve(SCRIPTS_DIR, '..', '.venv', process.platform === 'win32' ? 'Scripts' : 'bin');
const DEFAULT_PYTHON = process.platform === 'win32' ? 'python' : 'python3';

export class SkillLearnError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function runPythonJson(script, args, pythonBin = DEFAULT_PYTHON) {
  const res = spawnSync(pythonBin, [script, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, PYTHONUTF8: '1' },
  });
  if (res.error) {
    throw new SkillLearnError(500, `Không chạy được Python (${pythonBin}): ${res.error.message}`);
  }
  if (res.status !== 0) {
    const msg = (res.stderr || res.stdout || '').trim() || `Script trả về mã lỗi ${res.status}.`;
    throw new SkillLearnError(res.status === 2 ? 400 : 500, msg);
  }
  try {
    return JSON.parse(res.stdout);
  } catch {
    throw new SkillLearnError(500, 'Không đọc được kết quả JSON từ script phân tích style.');
  }
}

export function listCapcutProjects(capcutDraftsDir, pythonBin = DEFAULT_PYTHON) {
  if (!capcutDraftsDir || !fs.existsSync(capcutDraftsDir)) return [];
  return runPythonJson(LEARN_SCRIPT, ['--list', capcutDraftsDir], pythonBin);
}

// Same projects in the same state give the same hash, so a saved style is reused instead of learned again.
export function draftsHash(projectDirs) {
  const parts = projectDirs.map((dir) => {
    const file = findDraftFile(dir);
    return file ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : dir;
  }).sort();
  return crypto.createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 32);
}

// Same sample videos give the same hash. shortcut: hashes size + first 4 MB, not the whole file; enough to tell exports apart.
export function videosHash(videos) {
  const parts = videos.map((file) => {
    const fd = fs.openSync(file, 'r');
    try {
      const head = Buffer.alloc(4 * 1024 * 1024);
      const n = fs.readSync(fd, head, 0, head.length, 0);
      return `${fs.fstatSync(fd).size}:${crypto.createHash('sha256').update(head.subarray(0, n)).digest('hex')}`;
    } finally {
      fs.closeSync(fd);
    }
  }).sort();
  return crypto.createHash('sha256').update(`video\n${parts.join('\n')}`).digest('hex').slice(0, 32);
}

// The sample videos an order uploaded for style "learn".
export const styleSamplesDir = (orderDir) => path.join(orderDir, 'style_samples');

// Learns the style of an order's CapCut projects (Whisper may run on the samples' voice) or, with no project, of its
// sample videos; in the background. A saved style goes into the skills folder, enabled; an unsaved one lives in the order folder.
export function learnStyleForOrder({ skillsDir, pythonBin = DEFAULT_PYTHON, whisperModel = '', learn, orderDir, heavyOwner = 'learn', onChild, log }) {
  const fromVideo = !learn.projects?.length;
  const videos = fromVideo ? (learn.videos ?? []).map((name) => path.join(styleSamplesDir(orderDir), name)) : [];
  const missing = videos.find((file) => !fs.existsSync(file));
  if (missing) return Promise.reject(new Error(`Không tìm thấy video mẫu ${path.basename(missing)}.`));
  if (fromVideo && !videos.length) return Promise.reject(new Error('Order chưa có project CapCut hay video mẫu nào.'));
  const hash = fromVideo ? videosHash(videos) : draftsHash(learn.projects);
  const reused = loadSkills(skillsDir).find((skill) => readLearnedHash(skill) === hash);
  if (reused) return Promise.resolve({ id: reused.id, dir: reused.dir, saved: true, reused: true });
  const names = (fromVideo ? videos : learn.projects).map((file) => path.parse(file).name);
  const kind = fromVideo ? 'video mẫu' : 'project CapCut';
  const label = String(learn.label || '').trim() || `Style ${fromVideo ? 'video' : 'CapCut'}: ${names.join(', ')}`.slice(0, 120);
  const id = learn.save ? freeSkillId(skillsDir, learn.label || names[0], 'style-capcut') : 'learned-style';
  const outDir = learn.save ? path.join(path.resolve(skillsDir), id) : path.join(orderDir, 'style', id);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const args = [
    fromVideo ? LEARN_VIDEO_SCRIPT : LEARN_SCRIPT, '--learn',
    ...(fromVideo ? videos.flatMap((file) => ['--video', file]) : learn.projects.flatMap((dir) => ['--project-dir', dir])),
    '--out-dir', outDir, '--skill-id', id, '--label', label,
    '--hint', `Học từ ${names.length} ${kind}: ${names.join(', ')}`.slice(0, 500),
    '--learned-hash', hash,
    ...(whisperModel && !fromVideo ? ['--whisper-model', whisperModel] : []),
    ...(learn.save ? ['--enabled'] : []),
  ];
  const env = { ...process.env, ...heavyEnv(heavyOwner), PYTHONUTF8: '1' };
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  if (fs.existsSync(VENV_BIN)) env[pathKey] = [VENV_BIN, env[pathKey]].filter(Boolean).join(path.delimiter);
  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin, args, { env, windowsHide: true, detached: process.platform !== 'win32' });
    lowPriority(child);
    onChild?.(child);
    let stderr = '';
    child.stdout.resume();
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-2000);
      log?.(chunk.toString('utf8'));
    });
    const fail = (message) => {
      fs.rmSync(outDir, { recursive: true, force: true });
      reject(new Error(message));
    };
    child.on('error', (err) => fail(`Không chạy được Python (${pythonBin}): ${err.message}`));
    child.on('close', (code) => {
      if (code === 0) foldSkill(outDir);
      if (code === 0) resolve({ id, dir: outDir, saved: Boolean(learn.save), reused: false });
      else fail(stderr.trim().split('\n').pop() || `Script học style kết thúc với mã ${code}.`);
    });
  });
}

function readLearnedHash(skill) {
  try {
    return JSON.parse(fs.readFileSync(skill.metaPath, 'utf8')).learnedHash ?? null;
  } catch {
    return null;
  }
}

export function learnSkillFromProject({
  skillsDir,
  pythonBin = DEFAULT_PYTHON,
  projectDir,
  skillId,
  label = '',
  hint = '',
  videoPath = '',
  notes = '',
  fixedRules = '',
}) {
  // No CapCut project: learn from the finished video alone (cut rhythm and look measured, the rest read from frames).
  const fromVideo = !String(projectDir ?? '').trim();
  if (fromVideo && !videoPath) {
    throw new SkillLearnError(400, 'Cần thư mục project CapCut hoặc video mẫu (MP4).');
  }
  const resolvedProject = fromVideo ? '' : path.resolve(String(projectDir).trim());
  if (!fromVideo && (!fs.existsSync(resolvedProject) || !fs.statSync(resolvedProject).isDirectory())) {
    throw new SkillLearnError(400, 'Không tìm thấy thư mục project CapCut.');
  }
  const id = slugifySkillId(skillId || label || path.parse(resolvedProject || videoPath).name);
  if (!isValidSkillId(id) || RESERVED_STYLE_IDS.has(id)) {
    throw new SkillLearnError(400, 'Mã skill không hợp lệ (chỉ dùng chữ thường, số, gạch ngang hoặc gạch dưới).');
  }
  const outDir = path.join(path.resolve(skillsDir), id);
  if (fs.existsSync(outDir)) {
    throw new SkillLearnError(409, `Skill "${id}" đã tồn tại. Hãy chọn mã khác hoặc xoá skill cũ trước.`);
  }
  if (videoPath && !fs.existsSync(videoPath)) {
    throw new SkillLearnError(400, `Không tìm thấy video mẫu: ${videoPath}`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  try {
    const result = fromVideo
      ? runPythonJson(LEARN_VIDEO_SCRIPT, ['--learn', '--video', videoPath, '--out-dir', outDir, '--skill-id', id, '--label', label, '--hint', hint], pythonBin)
      : runPythonJson(
      LEARN_SCRIPT,
      [
        '--learn',
        '--project-dir', resolvedProject,
        '--out-dir', outDir,
        '--skill-id', id,
        '--label', label,
        '--hint', hint,
        '--video', videoPath,
        '--notes', notes,
        '--fixed', fixedRules,
      ],
      pythonBin,
    );
    foldSkill(outDir);
    return {
      skill: getSkillDetail(skillsDir, id),
      analysis: result.analysis,
    };
  } catch (err) {
    fs.rmSync(outDir, { recursive: true, force: true });
    throw err;
  }
}

function buildVideoLearnPrompt(skill, { notes = '', fixedRules = '' } = {}) {
  const shared = SHARED_ASSETS.replaceAll('\\', '/');
  const refs = path.join(skill.kitDir, 'references').replaceAll('\\', '/');
  return `Bạn đang giúp tạo một skill biên tập video trong hệ thống Web Order Video, học từ VIDEO ĐÃ XUẤT (không có project CapCut).

Thư mục dữ liệu của skill (mọi đường dẫn tương đối bên dưới tính từ đây): ${skill.kitDir}
Dữ liệu đã trích tự động:
- \`${skill.analysisPath}\`: số đo từ video (điểm cắt \`cuts\`, độ dài shot, màu sáng/tương phản/bão hoà), danh sách font \`sharedFonts\`, SFX \`sharedSfx\`, nhạc \`sharedMusic\` có trong kho dùng chung \`${shared}\`.
- \`${refs}/style_profile.json\`: luật nhịp cắt đo được (dùng để chấm "Đối chứng style"; KHÔNG sửa file này).
- Ảnh trong \`${refs}/\`: \`reference_sheet*.jpg\` (tổng quan), \`frames/v*_hook_0-2s.jpg\` (2 giây đầu), \`frames/v*_end_last3s.jpg\` (đoạn kết), \`frames/v*_cut*.jpg\` (3 frame trước + 3 frame sau mỗi điểm cắt, để thấy chuyển cảnh và chữ xuất hiện). HÃY XEM HẾT CÁC ẢNH NÀY.
- \`${skill.skillMdPath}\`, \`${path.join(skill.kitDir, 'scripts', 'plan_template.py')}\`: bản nháp.

Yêu cầu bổ sung từ người dùng:
- Quy chuẩn cố định (Fixed): ${fixedRules || '(suy luận từ video mẫu)'}
- Ghi chú phong cách (Free): ${notes || '(mô tả linh hoạt theo từng nội dung video)'}

Giới hạn cần nói rõ trong SKILL.md: video không chứa tên font, hiệu ứng hay file âm thanh gốc, nên các mục này là **chọn gần nhất** từ kho dùng chung, không phải bản gốc.

Nhiệm vụ:
1. Xem ảnh, rồi viết lại phần thân \`${skill.skillMdPath}\` (giữ nguyên phần đầu giữa hai dòng \`---\`; đây là file duy nhất editor sẽ đọc và sửa, viết bằng lời thường): giữ nguyên phần "Luật phong cách đo được"; điền bảng vai trò chữ (phụ đề / từ khoá / tiêu đề / thương hiệu) với cỡ chữ \`px\`, vị trí \`y\` \`px\` trên canvas, màu hex, nền, viền, cách hiện ra; font gần nhất trong \`${shared}/fonts/\` (ghi đường dẫn tuyệt đối); kiểu chuyển cảnh gần nhất trong \`${path.resolve(SCRIPTS_DIR, '..', 'renderer', 'src', 'registry.ts').replaceAll('\\', '/')}\`; có/không SFX và nhạc nền, gợi ý file trong kho dùng chung; bố cục khung hình và cách mở/kết video.
2. Sửa \`scripts/plan_template.py\`: đặt \`FONT\` bằng \`find_font([...], ROOTS)\` với font đã chọn, điền \`STYLE\` (preset chữ theo vai trò) và \`SFX\`/\`BGM\` nếu có. Đọc \`${SKILLKIT_DIR.replaceAll('\\', '/')}/plancore.py\` để dùng đúng tham số; không viết lại hạ tầng.
3. Trong \`SKILL.md\` chỉ ghi phần riêng của style này; các bước chung đã có ở \`${SKILLKIT_DIR.replaceAll('\\', '/')}/PIPELINE.md\`. Kết thúc bằng mục \`## Thói quen đã học\` để trống.
4. Không sửa \`skill.json\`, \`references/style_profile.json\`, \`references/draft_analysis.json\`, không xoá ảnh.
5. Trả lời ngắn gọn bằng tiếng Việt về những quy luật chính đã tổng hợp được.`;
}

function buildLearnPrompt(skill, { notes = '', fixedRules = '', videoPath = '' } = {}) {
  // Learned from a video alone: there is no CapCut template, so the prompt asks for reading frames instead.
  if (!fs.existsSync(skill.tplPath)) return buildVideoLearnPrompt(skill, { notes, fixedRules });
  const sheetPath = path.join(skill.kitDir, 'references', 'reference_sheet.jpg');
  const hasSheet = fs.existsSync(sheetPath);
  const tplPath = skill.tplPath.replaceAll('\\', '/');
  const skillDirSlash = skill.kitDir.replaceAll('\\', '/');
  return `Bạn đang giúp tạo một skill biên tập video hoàn chỉnh trong hệ thống Web Order Video.

Thư mục dữ liệu của skill (mọi đường dẫn tương đối bên dưới tính từ đây): ${skill.kitDir}
Hãy đọc toàn bộ các dữ liệu đã được trích xuất tự động từ project CapCut mẫu:
- \`${skill.analysisPath}\`: Số liệu đo được từ \`draft_content.json\` (nhịp cắt xuyên compound clip, nhóm style chữ \`textStyleGroups\` đã quy đổi sang \`px\`, font chữ đã copy vào \`assets/fonts/\`, ảnh/logo \`assets/el/\`, nhạc \`assets/music/\`, SFX \`assets/sfx/\`, animations, transitions, grade, keyframes).
- \`${skill.tplPath}\`: Template CapCut đã trích xuất (\`anim\`, \`trans\`, \`grade\`, \`sfx\`).
- \`${skill.skillMdPath}\`: Bản nháp ban đầu.
${hasSheet ? `- \`${sheetPath}\`: Ảnh contact-sheet của video/project mẫu — HÃY ĐỌC ẢNH NÀY để quan sát trực quan bố cục khung hình, vị trí chủ thể, kích thước & màu sắc chữ.\n` : ''}${videoPath ? `- Video mẫu tham chiếu: \`${videoPath}\`\n` : ''}
Yêu cầu bổ sung từ người dùng:
- Quy chuẩn cố định (Fixed): ${fixedRules || '(suy luận hợp lý từ phân tích project mẫu)'}
- Ghi chú phong cách (Free): ${notes || '(mô tả linh hoạt theo từng nội dung video)'}

Lưu ý kỹ thuật quan trọng (bắt buộc tuân thủ):
- Skill này chạy theo chế độ \`capcutMode: "plan"\` (dùng \`work/plan.py\` trên nền \`plancore.Plan\` → \`capcut/plan.json\` → \`capcut.mjs build\` + \`render.mjs --draft\`). Quy trình chung của mọi skill và công cụ dùng chung đã có ở \`${SKILLKIT_DIR.replaceAll('\\', '/')}/PIPELINE.md\`: đọc file đó, và trong \`SKILL.md\` chỉ trỏ về nó rồi ghi phần riêng của skill này, không chép lại các bước chung. Hệ thống đã tạo sẵn \`scripts/plan_template.py\` dùng \`plancore.Plan\`; bạn có thể tinh chỉnh nó cho khớp style nhưng không viết lại code hạ tầng đã có trong \`plancore.py\`; cần hộp đỏ, viên kính, sticker... thì gọi thư viện bố cục chung trong \`layouts/\` như PIPELINE.md hướng dẫn.
- Trong \`plan.json\`, luôn khai báo \`"template": "${tplPath}"\` để sử dụng được toàn bộ \`anim\` (\`in\`/\`out\`/\`loop\`), \`transition\`, \`grade\` trích từ project mẫu.
- Mọi toạ độ \`x\`, \`y\` và kích thước chữ \`size\` trong \`plan.json\` đều tính bằng **px** trên canvas (tuyệt đối dùng \`sizePx\`, \`xPx\`, \`yPx\` trong \`draft_analysis.json\`, KHÔNG dùng đơn vị gốc của CapCut).
- Font chữ, đồ hoạ, nhạc nền và SFX đã được copy vào \`${skillDirSlash}/assets/fonts/\`, \`assets/el/\`, \`assets/music/\`, \`assets/sfx/\` — hãy ghi rõ tên file và đường dẫn tuyệt đối tương ứng vào \`SKILL.md\` để Agent dựng order dùng trực tiếp.
- NGOẠI LỆ: file trùng nội dung với kho dùng chung thì KHÔNG được copy vào skill. Trong \`draft_analysis.json\` chúng có \`copiedPath\` bắt đầu bằng \`shared/\`, trong \`tpl.json\` có \`path\` dạng \`SHARED:...\`; file thật nằm tại \`${SHARED_ASSETS.replaceAll('\\', '/')}/<phần sau shared/ hoặc SHARED:>\` (ví dụ \`shared/sfx/bonk.mp3\` → \`${SHARED_ASSETS.replaceAll('\\', '/')}/sfx/bonk.mp3\`). Ghi đúng đường dẫn tuyệt đối này, không ghi \`assets/...\` của skill.

Nhiệm vụ của bạn:
1. Viết lại phần thân \`${skill.skillMdPath}\` (giữ nguyên phần đầu giữa hai dòng \`---\`; đây là file duy nhất editor sẽ đọc và sửa) thật chi tiết, mạch lạc theo cấu trúc:
   - Thông số kỹ thuật đo được từ project mẫu (khung hình, fps, nhịp cắt A-roll/B-roll, grade, keyframe zoom/chuyển động)
   - Quy chuẩn nhận diện thương hiệu / style (Fixed): font cụ thể trong \`assets/fonts/\`, bảng role chữ (phụ đề / tiêu đề / nhấn mạnh kèm \`sizePx\`, \`xPx\`, \`yPx\`, màu hex, nền \`bg\`, shadow, animation), logo/overlay trong \`assets/el/\`
   - Phần linh hoạt theo từng video (Free)
   - Quy tắc cắt A-roll, chèn B-roll, đặt chữ/phụ đề, transition, SFX và nhạc nền
2. Trong cùng file đó, rõ ràng, thực tế, không để placeholder mơ hồ, hướng dẫn AI agent từng bước dựng \`capcut/plan.json\` và xuất project CapCut + demo theo đúng style này. Nhớ giữ lại bước kiểm tra \`work/prep_summary.md\` (để bỏ qua bước tách audio/Whisper/quét B-roll khi hệ thống đã tiền xử lý sẵn) và dùng lệnh \`node <capcut.mjs> build\` + \`render.mjs --draft\` (trong \`prep_summary.md\`); các lệnh chung này đã có trong \`PIPELINE.md\` và \`prep_summary.md\`, nên chỉ cần trỏ tới. Kết thúc file bằng mục \`## Thói quen đã học\` để trống.
3. Không sửa \`skill.json\` (người dùng sẽ kiểm tra và bật trên web) và không xoá \`assets/tpl.json\`, \`assets/fonts/\`, \`assets/el/\`, \`assets/music/\`, \`assets/sfx/\`, hay \`references/draft_analysis.json\`.
4. Trả lời ngắn gọn bằng tiếng Việt về những quy luật chính đã tổng hợp được.`;
}

export function createSkillLearner(config) {
  const jobs = new Map();
  let nextJobId = 1;
  let stopped = false;
  const activeChildren = new Set();

  function startAiRefinement(skill, { notes = '', fixedRules = '', videoPath = '', runner: requestedRunner, onFinish } = {}) {
    const runner = normalizeRunner(requestedRunner || config.runner, 'claude');
    const id = nextJobId++;
    const job = {
      id,
      skillId: skill.id,
      runner,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      summary: null,
    };
    jobs.set(id, job);

    const bin = resolveRunnerBin(config, runner);
    const prompt = buildLearnPrompt(skill, { notes, fixedRules, videoPath });
    const args = buildLearnArgs(runner, config, [skill.dir, skill.kitDir], videoPath);
    const isScript = bin.endsWith('.js');
    const isBatch = !isScript && process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE')));
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
    if (fs.existsSync(VENV_BIN)) env[pathKey] = [VENV_BIN, env[pathKey]].filter(Boolean).join(path.delimiter);
    env.PYTHONUTF8 = '1';

    const child = spawn(isScript ? process.execPath : bin, isScript ? [bin, ...args] : args, {
      cwd: skill.kitDir,
      env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      ...(isBatch ? { shell: true } : {}),
    });
    lowPriority(child);
    activeChildren.add(child);

    let lastText = '';
    let lastError = '';
    let stderrTail = '';
    let finished = false;
    const finish = (err, code) => {
      if (finished) return;
      finished = true;
      activeChildren.delete(child);
      try { onFinish?.(); } catch { /* ignore cleanup error */ }
      if (stopped) return;
      job.finishedAt = new Date().toISOString();
      if (err) {
        job.status = 'failed';
        job.error = err.message;
      } else if (code !== 0) {
        job.status = 'failed';
        job.error = lastError || stderrTail.trim() || `AI kết thúc với mã lỗi ${code}.`;
      } else {
        job.status = 'done';
        job.summary = lastText || 'Đã hoàn thiện SKILL.md.';
      }
    };

    child.on('error', (err) => finish(err));
    child.on('close', (code) => finish(null, code));
    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1000);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(formatRunnerInput(prompt, config, runner));

    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let ev;
      try { ev = JSON.parse(line); } catch { return; }
      if (runner === 'gemini' && ev.event === 'result' && ev.result) {
        if (ev.result.status === 'ERROR') lastError = ev.result.error || ev.result.response || '';
        else lastText = ev.result.response || lastText;
      } else if (ev.type === 'result') {
        if (ev.is_error) lastError = ev.result || ev.errors?.join('\n') || '';
        else lastText = ev.result || lastText;
      }
    });

    return job;
  }

  return {
    jobs: () => [...jobs.values()].sort((a, b) => b.id - a.id),
    startAiRefinement,
    stop() {
      stopped = true;
      for (const child of activeChildren) {
        try {
          if (process.platform === 'win32') {
            spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
          } else if (child.pid) {
            try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
          }
        } catch { /* ignore */ }
      }
      activeChildren.clear();
    },
  };
}

function buildLearnArgs(runner, config, skillDirs, videoPath) {
  const extraDirs = [...new Set(skillDirs)];
  if (videoPath && fs.existsSync(videoPath)) extraDirs.push(path.dirname(path.resolve(videoPath)));
  if (runner === 'gemini') {
    return [
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--dangerously-skip-permissions',
      ...(config.agyModel ? ['--model', config.agyModel] : []),
      ...extraDirs.flatMap((d) => ['--add-dir', d]),
    ];
  }
  return [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--dangerously-skip-permissions',
    ...extraDirs.flatMap((d) => ['--add-dir', d]),
  ];
}
