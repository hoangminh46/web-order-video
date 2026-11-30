import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { installedDraftFile, stagedDraftFile } from './capcut.js';
import { formatRunnerInput, normalizeRunner, resolveRunnerBin } from './claude.js';
import { getSkill, getSkillDetail, isValidSkillId, slugifySkillId } from './skills.js';

const SCRIPTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const LEARN_SCRIPT = path.join(SCRIPTS_DIR, 'learn-capcut.py');
const DIFF_SCRIPT = path.join(SCRIPTS_DIR, 'diff-capcut.py');
const SHARED_ASSETS = path.resolve(SCRIPTS_DIR, '..', 'assets', 'shared');

export class SkillLearnError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function runPythonJson(script, args, pythonBin = 'python') {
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
    throw new SkillLearnError(500, 'Không đọc được kết quả JSON từ script phân tích CapCut.');
  }
}

export function listCapcutProjects(capcutDraftsDir, pythonBin = 'python') {
  if (!capcutDraftsDir || !fs.existsSync(capcutDraftsDir)) return [];
  return runPythonJson(LEARN_SCRIPT, ['--list', capcutDraftsDir], pythonBin);
}

export function learnSkillFromProject({
  skillsDir,
  pythonBin = 'python',
  projectDir,
  skillId,
  label = '',
  hint = '',
  videoPath = '',
  notes = '',
  fixedRules = '',
}) {
  const resolvedProject = path.resolve(String(projectDir ?? '').trim());
  if (!resolvedProject || !fs.existsSync(resolvedProject) || !fs.statSync(resolvedProject).isDirectory()) {
    throw new SkillLearnError(400, 'Không tìm thấy thư mục project CapCut.');
  }
  const id = slugifySkillId(skillId || label || path.basename(resolvedProject));
  if (!isValidSkillId(id)) {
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
    const result = runPythonJson(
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
    return {
      skill: getSkillDetail(skillsDir, id),
      analysis: result.analysis,
    };
  } catch (err) {
    fs.rmSync(outDir, { recursive: true, force: true });
    throw err;
  }
}

export function learnFromOrderDiff({
  skillsDir,
  orderDir,
  capcutDraftsDir,
  capcutName,
  skillId,
  pythonBin = 'python',
  projectDirOverride = '',
}) {
  const skill = getSkill(skillsDir, skillId);
  if (!skill) throw new SkillLearnError(404, `Không tìm thấy skill "${skillId}".`);
  const baseDraft = stagedDraftFile(path.join(orderDir, 'capcut'));
  if (!fs.existsSync(baseDraft)) {
    throw new SkillLearnError(400, 'Order này chưa có bản draft CapCut gốc để đối chiếu.');
  }
  const editedDraft = projectDirOverride
    ? path.join(path.resolve(projectDirOverride), 'draft_content.json')
    : capcutDraftsDir && capcutName
      ? installedDraftFile(capcutDraftsDir, capcutName)
      : '';
  if (!editedDraft || !fs.existsSync(editedDraft)) {
    throw new SkillLearnError(400, 'Không tìm thấy project CapCut đã sửa để học.');
  }

  const tplArg = fs.existsSync(skill.tplPath) ? ['--merge-tpl', skill.tplPath] : [];
  const diff = runPythonJson(DIFF_SCRIPT, ['--base', baseDraft, '--edited', editedDraft, ...tplArg], pythonBin);

  const lines = [];
  if (diff.durationBeforeS !== diff.durationAfterS) {
    lines.push(`- Thời lượng đổi từ ${diff.durationBeforeS}s thành ${diff.durationAfterS}s.`);
  }
  if (diff.addedFonts?.length) lines.push(`- Font thêm mới: ${diff.addedFonts.join(', ')}.`);
  if (diff.removedFonts?.length) lines.push(`- Font đã bỏ: ${diff.removedFonts.join(', ')}.`);
  if (diff.addedAnimations?.length) lines.push(`- Text animation mới: ${diff.addedAnimations.join(', ')}.`);
  if (diff.addedTransitions?.length) lines.push(`- Transition mới: ${diff.addedTransitions.join(', ')}.`);
  if (diff.hiddenTexts?.length) lines.push(`- Lớp chữ bị ẩn: ${diff.hiddenTexts.slice(0, 5).join(' | ')}.`);
  if (diff.musicVolumeAfter?.length && JSON.stringify(diff.musicVolumeBefore) !== JSON.stringify(diff.musicVolumeAfter)) {
    lines.push(`- Âm lượng nhạc đổi từ ${diff.musicVolumeBefore.join('/')} thành ${diff.musicVolumeAfter.join('/')}.`);
  }

  if (lines.length) {
    fs.mkdirSync(path.dirname(skill.styleMdPath), { recursive: true });
    const stamp = new Date().toISOString().slice(0, 10);
    const block = `\n\n## Cập nhật học từ bản sửa (${stamp}, ${capcutName || 'CapCut'})\n${lines.join('\n')}\n`;
    fs.appendFileSync(skill.styleMdPath, block, 'utf8');
  }

  return {
    diff,
    skill: getSkillDetail(skillsDir, skillId),
  };
}

function buildLearnPrompt(skill, { notes = '', fixedRules = '', videoPath = '' } = {}) {
  const sheetPath = path.join(skill.dir, 'references', 'reference_sheet.jpg');
  const hasSheet = fs.existsSync(sheetPath);
  const tplPath = skill.tplPath.replaceAll('\\', '/');
  const skillDirSlash = skill.dir.replaceAll('\\', '/');
  return `Bạn đang giúp tạo một skill biên tập video hoàn chỉnh trong hệ thống Web Order Video.

Thư mục skill mới: ${skill.dir}
Hãy đọc toàn bộ các dữ liệu đã được trích xuất tự động từ project CapCut mẫu:
- \`${skill.analysisPath}\`: Số liệu đo được từ \`draft_content.json\` (nhịp cắt xuyên compound clip, nhóm style chữ \`textStyleGroups\` đã quy đổi sang \`px\`, font chữ đã copy vào \`assets/fonts/\`, ảnh/logo \`assets/el/\`, nhạc \`assets/music/\`, SFX \`assets/sfx/\`, animations, transitions, grade, beauty, keyframes).
- \`${skill.tplPath}\`: Template CapCut đã trích xuất (\`anim\`, \`trans\`, \`grade\`, \`beauty\`, \`sfx\`).
- \`${skill.styleMdPath}\` và \`${skill.skillMdPath}\`: Bản nháp ban đầu.
${hasSheet ? `- \`${sheetPath}\`: Ảnh contact-sheet của video/project mẫu — HÃY ĐỌC ẢNH NÀY để quan sát trực quan bố cục khung hình, vị trí chủ thể, kích thước & màu sắc chữ.\n` : ''}${videoPath ? `- Video mẫu tham chiếu: \`${videoPath}\`\n` : ''}
Yêu cầu bổ sung từ chủ máy:
- Quy chuẩn cố định (Fixed): ${fixedRules || '(suy luận hợp lý từ phân tích project mẫu)'}
- Ghi chú phong cách (Free): ${notes || '(mô tả linh hoạt theo từng nội dung video)'}

Lưu ý kỹ thuật quan trọng (bắt buộc tuân thủ):
- Skill này chạy theo chế độ \`capcutMode: "plan"\` (dùng \`capcut.mjs build <order>/capcut/plan.json\` + \`render_plan_demo.py\`). Không giả định các script Python riêng như \`build.py\` hay \`planlib.py\` của skill khác.
- Trong \`plan.json\`, luôn khai báo \`"template": "${tplPath}"\` để sử dụng được toàn bộ \`anim\` (\`in\`/\`out\`/\`loop\`), \`transition\`, \`grade\`, \`beauty\` trích từ project mẫu.
- Mọi toạ độ \`x\`, \`y\` và kích thước chữ \`size\` trong \`plan.json\` đều tính bằng **px** trên canvas (tuyệt đối dùng \`sizePx\`, \`xPx\`, \`yPx\` trong \`draft_analysis.json\`, KHÔNG dùng đơn vị gốc của CapCut).
- Font chữ, đồ hoạ, nhạc nền và SFX đã được copy vào \`${skillDirSlash}/assets/fonts/\`, \`assets/el/\`, \`assets/music/\`, \`assets/sfx/\` — hãy ghi rõ tên file và đường dẫn tuyệt đối tương ứng vào \`style.md\` và \`SKILL.md\` để Agent dựng order dùng trực tiếp.
- NGOẠI LỆ: file trùng nội dung với kho dùng chung thì KHÔNG được copy vào skill. Trong \`draft_analysis.json\` chúng có \`copiedPath\` bắt đầu bằng \`shared/\`, trong \`tpl.json\` có \`path\` dạng \`SHARED:...\`; file thật nằm tại \`${SHARED_ASSETS.replaceAll('\\', '/')}/<phần sau shared/ hoặc SHARED:>\` (ví dụ \`shared/sfx/bltk/bonk.mp3\` → \`${SHARED_ASSETS.replaceAll('\\', '/')}/sfx/bltk/bonk.mp3\`). Ghi đúng đường dẫn tuyệt đối này, không ghi \`assets/...\` của skill.

Nhiệm vụ của bạn:
1. Viết lại \`${skill.styleMdPath}\` thật chi tiết, mạch lạc theo cấu trúc:
   - Thông số kỹ thuật đo được từ project mẫu (khung hình, fps, nhịp cắt A-roll/B-roll, grade, beauty, keyframe zoom/chuyển động)
   - Quy chuẩn nhận diện thương hiệu / style (Fixed): font cụ thể trong \`assets/fonts/\`, bảng role chữ (phụ đề / tiêu đề / nhấn mạnh kèm \`sizePx\`, \`xPx\`, \`yPx\`, màu hex, nền \`bg\`, shadow, animation), logo/overlay trong \`assets/el/\`
   - Phần linh hoạt theo từng video (Free)
   - Quy tắc cắt A-roll, chèn B-roll, đặt chữ/phụ đề, transition, SFX và nhạc nền
2. Viết lại \`${skill.skillMdPath}\` rõ ràng, thực tế, không để placeholder mơ hồ, hướng dẫn AI agent từng bước dựng \`capcut/plan.json\` và xuất project CapCut + demo theo đúng style này. Nhớ giữ lại bước kiểm tra \`work/prep_summary.md\` (để bỏ qua bước tách audio/Whisper/quét B-roll khi hệ thống đã tiền xử lý sẵn) và dùng lệnh \`node <capcut.mjs> build\` + \`render_plan_demo.py\` (trong \`prep_summary.md\`).
3. Không sửa \`skill.json\` (chủ máy sẽ kiểm tra và bật trên web) và không xoá \`assets/tpl.json\`, \`assets/fonts/\`, \`assets/el/\`, \`assets/music/\`, \`assets/sfx/\`, hay \`references/draft_analysis.json\`.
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
    const args = buildLearnArgs(runner, config, skill.dir, videoPath);
    const isScript = bin.endsWith('.js');
    const isBatch = !isScript && process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE')));

    const child = spawn(isScript ? process.execPath : bin, isScript ? [bin, ...args] : args, {
      cwd: skill.dir,
      env,
      windowsHide: true,
      ...(isBatch ? { shell: true } : {}),
    });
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
        job.summary = lastText || 'Đã hoàn thiện SKILL.md và references/style.md.';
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
      } else if (runner === 'codex') {
        if (ev.type === 'item.completed' && ev.item?.type === 'agent_message' && ev.item.text) lastText = ev.item.text;
        else if (ev.type === 'turn.failed') lastError = ev.error?.message || '';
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
          if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
          else child.kill('SIGTERM');
        } catch { /* ignore */ }
      }
      activeChildren.clear();
    },
  };
}

function buildLearnArgs(runner, config, skillDir, videoPath) {
  const extraDirs = [skillDir];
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
  if (runner === 'codex') {
    return [
      'exec',
      '--json',
      '--dangerously-bypass-approvals-and-sandbox',
      '--skip-git-repo-check',
      ...(config.codexModel ? ['--model', config.codexModel] : []),
      ...extraDirs.flatMap((d) => ['--add-dir', d]),
      '-',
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
