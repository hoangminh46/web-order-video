import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { capcutRunning, sha256File } from './capcut.js';
import { changeList, checkDraft, findDraftFile, footageSegments, isEncryptedDraft, mainTrackWarnings, syncCopies } from './capcut-draft.js';
import { buildSupportZip, createChatLog, isPartial, systemInfo } from './chat-log.js';
import { formatRunnerInput, HEAVY_RULE, MOTION_GUIDE, normalizeRunner, quoteShellArgs, resolveRunnerBin, SKILLKIT_DIR, webMediaRule } from './claude.js';
import { demoIsStale, planHash } from './render-queue.js';
import { heavyEnv, lowPriority, watchHeavy } from '../scripts/heavy-queue.mjs';
import { BASIC_STYLE, basicStyle, COMMON_RULES, loadSkills, skillFile } from './skills.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARED_ASSETS = path.join(APP_ROOT, 'assets', 'shared');
const VENV_BIN = path.join(APP_ROOT, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin');
const SCRIPTS = path.join(APP_ROOT, 'scripts');
const DRAFT_TOOL = path.join(SCRIPTS, 'capcut-draft.mjs');
const BUILD_TOOL = path.join(SCRIPTS, 'capcut.mjs');
const HYPERFRAMES_RENDER = path.join(SCRIPTS, 'hyperframes-render.mjs');
const PIPELINE_GUIDE = path.join(SKILLKIT_DIR, 'PIPELINE.md');
const STORYBOARD_TOOL = path.join(SCRIPTS, 'storyboard.py');
const STYLE_TOOL = path.join(SCRIPTS, 'style_profile.py');
const RENDER_TOOL = path.join(APP_ROOT, 'renderer', 'render.mjs');
// Same cap as an order's self-audit rounds: more rarely helps and costs the editor's wait.
const MAX_FIX_ROUNDS = 2;
const AUDIT_TIMEOUT_MS = 180_000;
const AUDIT_NOTE_MAX = 12;
const PLAN_AUDIT_TOOL = path.join(SKILLKIT_DIR, 'audit.py');
export const STALE_DEMO_NOTE = '⚠️ Bản dựng còn thay đổi sau lần render kiểm tra cuối, nên phần sửa sau cùng chưa được soát trên video. Hãy xem kỹ một lượt trước khi giao.';
const TRANSCRIBE_TOOL = path.join(SCRIPTS, 'preprocess', 'transcribe_media.py');
const CATALOG_TOOL = path.join(SCRIPTS, 'preprocess', 'catalog_media.py');
const SKILL_TOOL = path.join(SCRIPTS, 'skill.mjs');
const NODE = `"${process.execPath}"`;
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg']);

export class ChatError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function attachmentKind(filename, mime = '') {
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (IMAGE_EXT.has(ext) || mime.startsWith('image/')) return 'image';
  if (VIDEO_EXT.has(ext) || mime.startsWith('video/')) return 'video';
  if (AUDIO_EXT.has(ext) || mime.startsWith('audio/')) return 'audio';
  return 'file';
}

function parseJsonArray(raw) {
  try {
    const list = JSON.parse(raw || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

const parseAttachments = parseJsonArray;

function stepTitleFromLabel(label) {
  let s = String(label ?? '').trim().replace(/[.…]+$/, '').trim();
  if (!s) return '';
  if (/^Đang\s+/i.test(s)) {
    s = s.replace(/^Đang\s+/i, '');
    s = s.charAt(0).toUpperCase() + s.slice(1);
  }
  return s;
}

const HISTORY_LIMIT = 20;
const HISTORY_MSG_MAX_CHARS = 3000;
const HISTORY_TOTAL_MAX_CHARS = 24_000;

function formatHistoryBlock(recentHistory) {
  if (!recentHistory.length) return '';
  const entries = [];
  for (const m of recentHistory) {
    const speaker = m.role === 'user' ? 'Editor' : (m.runner === 'gemini' ? 'AI (Gemini)' : m.runner === 'claude' ? 'AI (Claude)' : 'AI');
    const rawText = String(m.text ?? '').trim();
    const text = rawText.length > HISTORY_MSG_MAX_CHARS
      ? `${rawText.slice(0, HISTORY_MSG_MAX_CHARS)}… [đã rút gọn]`
      : rawText;
    const atts = parseAttachments(m.attachments).filter((a) => a?.path && fs.existsSync(a.path));
    const attLine = atts.length
      ? `\n[File đính kèm ở lượt này: ${atts.map((a) => `${a.name} (${a.kind}): \`${a.path}\``).join('; ')}]`
      : '';
    if (!text && !attLine) continue;
    entries.push(`${speaker}: ${text}${attLine}`);
  }
  if (!entries.length) return '';
  // Keep the most recent turns within the total character budget.
  const kept = [];
  let total = 0;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (kept.length > 0 && total + entry.length + 2 > HISTORY_TOTAL_MAX_CHARS) break;
    kept.unshift(entry);
    total += entry.length + 2;
  }
  return `\nLịch sử trao đổi trước đó trong cuộc trò chuyện này (phiên mới được mở do đổi model AI hoặc phiên cũ đã hết hạn — hãy tiếp tục đúng mạch này; các file đính kèm cũ vẫn sẵn sàng tại đường dẫn nêu kèm):\n${kept.join('\n\n')}\n`;
}

// Fast metadata summary so the AI immediately knows the CapCut project shape without reading the entire JSON first.
export function summarizeCapcutDraft(projectDir) {
  const draftFile = findDraftFile(projectDir);
  if (!draftFile) return null;
  if (isEncryptedDraft(draftFile)) return { draftFile, encrypted: true };
  try {
    const data = JSON.parse(fs.readFileSync(draftFile, 'utf8'));
    const width = data.canvas_config?.width ?? 0;
    const height = data.canvas_config?.height ?? 0;
    const durationSec = Math.round(((data.duration ?? 0) / 1_000_000) * 10) / 10;
    const tracks = Array.isArray(data.tracks) ? data.tracks : [];
    const byType = {};
    for (const t of tracks) {
      const type = t?.type || 'other';
      const count = Array.isArray(t?.segments) ? t.segments.length : 0;
      byType[type] = (byType[type] ?? 0) + count;
    }
    const texts = (data.materials?.texts ?? [])
      .map((t) => {
        try {
          const parsed = JSON.parse(t.content || '{}');
          return String(parsed.text ?? '').replace(/\s+/g, ' ').trim();
        } catch {
          return String(t.content ?? '').replace(/\s+/g, ' ').trim();
        }
      })
      .filter(Boolean);
    return {
      draftFile,
      width,
      height,
      durationSec,
      trackCount: tracks.length,
      footageCount: footageSegments(data),
      segmentCounts: byType,
      textCount: texts.length,
      sampleTexts: texts.slice(0, 6).map((s) => s.slice(0, 60)),
    };
  } catch {
    return { draftFile, error: true };
  }
}

function draftErrors(file) {
  try {
    if (isEncryptedDraft(file)) return ['file bị mã hoá'];
    return checkDraft(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (err) {
    return [`không đọc được JSON (${err.message})`];
  }
}

function childEnv(mediaDirs = [], keepDirs = [], skillsDir = '', beforeFile = '') {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE')));
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  if (fs.existsSync(VENV_BIN)) env[pathKey] = [VENV_BIN, env[pathKey]].filter(Boolean).join(path.delimiter);
  env.PYTHONUTF8 = '1';
  if (skillsDir) env.SKILLS_DIR = skillsDir;
  // The draft as it was before this turn: audit reports only what the turn added.
  if (beforeFile) env.CAPCUT_DRAFT_BEFORE = beforeFile;
  // capcut-draft.mjs refuses footage outside the project; uploads and the assistant's renders are allowed too.
  if (mediaDirs.length) env.CAPCUT_DRAFT_MEDIA_DIRS = mediaDirs.join(path.delimiter);
  // Folders deleted with the chat: whatever an edit takes from them is copied into the project.
  if (keepDirs.length) env.CAPCUT_DRAFT_KEEP_DIRS = keepDirs.join(path.delimiter);
  return env;
}

function killTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    const res = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    if (res.status !== 0) try { child.kill(); } catch { /* exited */ }
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try { child.kill('SIGTERM'); } catch { /* exited */ }
    }
  }
}

function makeTitleFromMessage(text, attachments = []) {
  const cleaned = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (cleaned) return cleaned.length > 52 ? `${cleaned.slice(0, 49)}…` : cleaned;
  if (attachments.length) return `Đính kèm: ${attachments[0].name}`.slice(0, 52);
  return 'Cuộc trò chuyện mới';
}

function formatAttachmentPrompt(attachments, workDir) {
  if (!attachments?.length) return '';
  const lines = attachments.map((a) => (a.kind === 'folder'
    ? `- ${a.name} (thư mục): \`${a.path}\``
    : `- ${a.name} (${a.kind}): \`${a.path}\``)).join('\n');
  const folderNote = attachments.some((a) => a.kind === 'folder')
    ? '\nVới thư mục: liệt kê đệ quy toàn bộ file và thư mục con trước (tên, dung lượng), rồi mở đọc những file liên quan đến yêu cầu. Không sửa, xoá hay ghi file vào thư mục editor đính kèm.'
    : '';
  // The model reads images but cannot watch video or hear audio, so it has to sample them first.
  const media = attachments.some((a) => a.kind === 'video' || a.kind === 'audio' || a.kind === 'folder')
    ? `\nBạn không xem được video/nghe được audio trực tiếp. Với file video/audio:
- Xem thông số trước: \`ffprobe -v error -show_entries format=duration:stream=codec_type,width,height,r_frame_rate:stream_side_data=rotation:stream_tags=rotate -of json "<file>"\` (có rotation ±90 thì kích thước hiển thị là width/height đổi chỗ: máy ảnh quay dọc hay lưu ngang kèm nhãn xoay).
- Video: xem tổng thể bằng ảnh lưới (mục "Công cụ media" ở trên). Cần soi kỹ một đoạn (nhịp cắt nhanh, chữ nhỏ) thì trích dày quanh đoạn đó: \`ffmpeg -v error -ss <giây> -t <giây> -i "<file>" -vf "fps=6,scale=540:-1" "${path.join(workDir, 'frames', '%03d.jpg')}"\`.
- Lời thoại/audio: dùng công cụ chuyển giọng nói thành chữ (mục "Công cụ media").
- Chỉ ghi file tạm vào \`${workDir}\`, không ghi vào thư mục project CapCut.
- Khi mô tả lại, nói rõ mốc thời gian (giây) của từng điều bạn thấy để editor đối chiếu.`
    : '';
  return `\nFile editor đính kèm ở lượt này (hãy đọc/xem trực tiếp các file này để hiểu yêu cầu):\n${lines}${folderNote}${media}`;
}

// The same skills an order uses: one md per client or kind of video, written by the editors.
function skillsList(config) {
  const skills = config.skillsDir ? loadSkills(config.skillsDir).filter((s) => s.enabled) : [];
  return [...skills, basicStyle()].map((s) => `- \`${s.id}\`: ${s.adminLabel}. ${s.hint} (đọc \`${s.skillMdPath}\`)`).join('\n');
}

const RECHECK_REQUEST = `[Hệ thống kiểm tra, không phải lời editor] Bạn đã đổi \`plan.json\` của bản dựng sau lần render demo cuối, nên bản giao chưa được soát trên video. Trước khi kết thúc:
1. Render lại demo từ plan hiện tại bằng \`render.mjs ... --draft\` (bước 6 trong QUY_TRINH_DUNG.md), đọc hết \`demo_qa_*.jpg\`, dòng \`Âm thanh:\` và các \`[WARN]\`.
2. Chỉ sửa lỗi thật nhìn thấy; có sửa thì cập nhật project (\`apply --replace\` nếu editor chưa tự chỉnh) rồi render và đọc lại. Không thêm thay đổi nào sau lần render cuối.
3. Trả lại TOÀN BỘ báo cáo cuối cho editor (thay cho báo cáo vừa rồi), đã cập nhật theo lần soát này.`;

// Facts that can change between turns, so they are restated on every turn, resumed or not.
function turnNotes({ capcutOpen, editedByHand, restored = false, unchanged = false, learnFrom, projectPath, resumed = false, built = false }) {
  const notes = [];
  // The full rules go out with the first turn only; a long resumed session needs the quality bar restated.
  if (resumed && projectPath) {
    const rebuild = built ? 'bản này dựng theo QUY TRÌNH DỰNG MỚI (QUY_TRINH_DUNG.md trong thư mục làm việc), nên sửa bằng plan.py (bước 4–6) rồi apply --replace nếu editor chưa tự chỉnh trong CapCut; ' : '';
    notes.push(`Giữ chuẩn chất lượng như order: ${rebuild}sửa xong luôn chạy \`${NODE} "${DRAFT_TOOL}" audit "${projectPath}"\` và xử lý cảnh báo mới do lượt này gây ra (tối đa ${MAX_FIX_ROUNDS} vòng) trước khi báo cáo; không sửa cảnh báo có sẵn hay phần editor không nhờ.`);
  }
  if (restored) notes.push('Editor vừa bấm Hoàn tác: project đã quay về trước một lượt sửa của bạn. Chạy lại `timeline` trước khi trả lời hoặc sửa, đừng dựa vào nội dung bạn đã đọc trước đó.');
  else if (unchanged) notes.push('Project không đổi từ cuối lượt trước của bạn: dùng lại timeline bạn đã đọc (cộng các sửa của chính bạn), không chạy lại `timeline` toàn bộ trước khi trả lời.');
  if (editedByHand) notes.push('File draft CapCut đã thay đổi từ lượt trước (editor vừa sửa tay trong CapCut). Hãy đọc lại file draft trước khi trả lời hoặc sửa, đừng dựa vào nội dung bạn đã đọc trước đó.');
  if (learnFrom) notes.push(`Editor đã tự sửa project sau lượt trả lời trước của bạn: đây là dịp học thói quen của họ. Trước khi làm yêu cầu dưới đây, xem họ đã đổi gì: \`${NODE} "${DRAFT_TOOL}" diff "${learnFrom}" "${projectPath}"\` (dòng "-" là bản bạn để lại, "+" là bản editor đã sửa; cùng mã đoạn = đoạn bị sửa). Nếu thay đổi cho thấy một thói quen dùng lại được ở video khác (âm lượng, font, cỡ/vị trí chữ, độ phóng, nhịp cắt, SFX, chuyển cảnh, thứ editor ẩn hay bỏ, cảnh họ thay) mà skill của khách và quy tắc chung chưa có, KHÔNG tự ghi vào skill: cuối câu trả lời thêm mục "Đề xuất ghi vào skill <tên skill>" (thói quen chung mọi khách thì "Quy tắc chung") gồm 1–3 dòng ngắn, và hỏi editor có đồng ý không. Trái điều skill đang ghi thì nói rõ điều cũ. Không đề xuất việc chỉ đúng cho video này (đổi nội dung chữ, sửa một lỗi riêng).`);
  if (capcutOpen) notes.push('CapCut ĐANG MỞ trên máy editor: lượt này KHÔNG được sửa file draft hay file nào trong thư mục project (CapCut sẽ ghi đè và mất hết thay đổi). Chỉ đọc, phân tích và trả lời. Nếu editor yêu cầu sửa, hãy nói rõ bạn sẽ sửa gì và nhắc editor đóng CapCut rồi gửi lại.');
  return notes.length ? `[Ghi chú hệ thống]\n${notes.map((n) => `- ${n}`).join('\n')}\n\n` : '';
}

// Reading every clip in full is what made builds slow on big shoots: find the clips first, then read only those closely.
const footageStep = (thread, workDir) => `Chọn clip trước, đừng đưa cả buổi quay vào \`prep\`: chạy \`${NODE} "${DRAFT_TOOL}" footage "${thread.project_path}" --work "${workDir}"\` (editor chỉ rõ thư mục thì thêm \`--folder "<tên>"\`; bỏ qua bước này khi editor đã chỉ rõ từng clip) rồi đọc hết \`${path.join(workDir, 'footage.md')}\`: bản nháp lời nói của từng clip. Có kịch bản thì so TỪNG câu với bản nháp, lấy mọi clip có câu đó, cộng clip quay liền trước và liền sau nhóm đó vì bản nháp có thể nghe sót; không có kịch bản thì chọn theo yêu cầu của editor. Clip không có lời, hoặc chỉ vài chữ lạc đề (tiếng nói lọt vào lúc quay cảnh), thì xem ảnh (Công cụ media) rồi mới nhận là B-roll. Trong roles.json luôn ghi rõ \`"b"\` (chỉ B-roll hợp bài), vì bỏ trống thì mọi video còn lại đều bị quét. Sau \`prep\`, đối chiếu lại từng câu kịch bản với \`prep_summary.md\`: câu nào chưa có bản nói trọn thì tìm thêm trong \`footage.md\`, thêm clip vào roles.json và chạy lại \`prep\` với \`--fresh\`; vẫn không có thì báo editor câu bị thiếu, không tự bịa.`;

// An empty timeline with sources in the Media panel is a new edit: it goes through the order's pipeline so the
// result is checked the same way (understanding, storyboard check, plan audit, style check, demo QA).
// A timeline without footage or sound is a new edit built from a skill, as an order is; the editor's set pieces
// there (logo, Adjust, text) stay. One that already holds the editor's work (rough cut, sample of the series) is
// built from that sample instead; the skill only fills in what the sample does not show.
function buildPipelineBlock({ thread, projectSummary, config, workDir }) {
  if (projectSummary.footageCount > 0) return inProjectBlock({ thread, config, workDir });
  const empty = !projectSummary.trackCount || !Object.values(projectSummary.segmentCounts ?? {}).some((n) => n > 0);
  const py = `"${config.pythonBin || 'python'}"`;
  const build = path.join(workDir, 'build');
  const work = path.join(build, 'work');
  const plan = path.join(build, 'capcut', 'plan.json');
  return `
QUY TRÌNH DỰNG MỚI TỪ NGUỒN TRONG PROJECT (giống hệt order video) — TIMELINE CHƯA CÓ CẢNH QUAY/ÂM THANH${empty ? '' : ' (chỉ có lớp editor đặt sẵn như logo, Adjust, chữ: apply tự ẩn các lớp đó, không xoá, bản dựng đặt bên dưới)'} nên yêu cầu dựng/edit video của editor là việc này:
Không tự ghép timeline bằng clone/add/split hay tự viết script ghép: làm đúng các bước sau, vì mỗi bước có code kiểm tra như order.
1. Chọn vai trò clip: \`assets\` liệt kê bảng Media. ${footageStep(thread, workDir)} Ghi \`${path.join(workDir, 'roles.json')}\`: \`{"a": [clip người nói trước camera], "v": [file giọng đọc rời], "b": [B-roll]}\` (tên file như trong \`assets\`). Chọn skill theo khách (tên project, nội dung) trong danh sách:
${skillsList(config)}
Không skill nào đúng khách hoặc đúng ngành thì dùng \`${BASIC_STYLE}\`, đừng ép vào skill không hợp. Editor đã đưa skill riêng vào cuộc trò chuyện và bảo làm theo thì cũng dùng \`--skill ${BASIC_STYLE}\` ở bước 2 (lệnh chỉ nhận mã skill có sẵn), rồi viết \`style.json\` và \`plan.py\` theo skill đó.
2. Tiền xử lý như order (Whisper kèm onset, dò vấp/lặp take, quét độ nét/rung B-roll, ảnh lưới, plan.py mẫu của skill): \`${NODE} "${DRAFT_TOOL}" prep "${thread.project_path}" --work "${workDir}" --roles "${path.join(workDir, 'roles.json')}" --skill <id>\` (thêm \`--glossary "tên, mã, giá đúng"\` nếu biết). Chạy vài phút, lâu hơn khi phải xếp hàng: đặt \`timeout\` 7200000; nếu bị ngắt thì chạy lại cùng lệnh, các bước đã xong được giữ. Đổi vai trò clip thì thêm \`--fresh\`.
3. Từ đây làm trong \`${work}\` y như order: đọc \`prep_summary.md\`, \`${PIPELINE_GUIDE}\`, \`SKILL.md\` của skill, \`chung.md\` và file hướng dẫn thư viện bố cục mà \`plan.py\` import (\`${path.join(SKILLKIT_DIR, 'layouts')}\`, file \`.md\` cùng tên). \`style.json\` giữ màu và thông số ở phần đầu của skill. Trước khi viết plan.py BẮT BUỘC: xem LẦN LƯỢT từng ảnh \`broll/grids/clip_NNN.jpg\` và ghi \`broll_index.json\` (mỗi clip: summary + các đoạn \`{s, e, desc, ok}\`, \`ok: false\` cho đoạn rung, mờ, bẩn/xước, lộ thứ không nên lên hình); viết \`storyboard.json\` (message, audience, các nhịp hook → … → cta với \`line\` đúng transcript, \`intent\`, \`on_screen\`, \`shots\` lấy từ đoạn \`ok\`); chạy \`${py} "${STORYBOARD_TOOL}"\` trong \`${work}\` tới khi in \`STORYBOARD OK\`. Khi dựng bám đúng storyboard.
4. Viết/sửa \`plan.py\` và chạy tới khi hết \`[WARN]\` (PAUSE, OFF-BEAT, PICTURE GAP, SAFE_ZONE, COLLISION, LOW_CONTRAST, PERSON_OVERLAP, FOREIGN VOICE, …) trừ cảnh báo mà skill hoặc hướng dẫn bố cục cho bỏ qua. Cắt giọng theo \`onset_s\`/\`onset_e\` và \`onset.py\`, không tính tay.
5. Đối chứng style (nếu có): skill có \`references/style_profile.json\` thì dùng nó; nếu editor có project mẫu cùng series (project khác, hoặc phần mẫu phía sau timeline) thì đo mẫu: \`${py} "${STYLE_TOOL}" learn --project "<thư mục project mẫu>[@giây_đầu-giây_cuối]" --out "${path.join(work, 'mau_profile.json')}"\`. Chấm: \`${py} "${STYLE_TOOL}" check --profile <profile> --plan "${plan}" --work "${work}"\`, sửa các \`[LỆCH]\` hợp lý (tối đa ${MAX_FIX_ROUNDS} vòng), ghi \`Đối chứng style: NN/100\` vào báo cáo.
6. Tự duyệt như order: trong \`${work}\` chạy \`${py} "${path.join(SKILLKIT_DIR, 'preview.py')}" ../capcut/plan.json\` rồi đọc \`preview_*.jpg\`; render demo \`${NODE} "${RENDER_TOOL}" "${plan}" "${path.join(build, 'output', 'demo.mp4')}" --draft\`, đọc hết \`demo_qa_*.jpg\`, dòng \`Âm thanh:\` và \`[WARN]\`; có lỗi thì sửa plan.py rồi làm lại bước 4–6 (tối đa ${MAX_FIX_ROUNDS} vòng). Đổi bất cứ gì trong plan sau lần render cuối, kể cả sau bước 7, thì phải render và đọc lại.
7. Dựng vào project của editor (1 lần sau khi QA đạt; KHÔNG dùng \`capcut.mjs build\`): \`${NODE} "${DRAFT_TOOL}" apply "${thread.project_path}" "${plan}"\`. Lệnh tự đổi khung theo plan, giữ màu/hiệu ứng của skill và chép file máy tạo vào project. Lượt sau editor xin sửa mà chưa tự chỉnh project trong CapCut (hệ thống không báo "đã thay đổi từ lượt trước") thì sửa plan.py rồi \`apply ... --replace\`; editor đã tự chỉnh thì KHÔNG replace mà sửa bằng các lệnh sửa lẻ để giữ phần editor đã chỉnh.
8. Chạy \`audit\` (quy tắc 8) rồi báo cáo: độ dài, mạch nhịp, các chữ/giá/tên phải đoán, điểm đối chứng style, cảnh báo còn lại.`;
}

// The editor already laid out part of the edit: same understanding and checks as an order, but the look comes
// from their sample (cloned), not a skill, and nothing of theirs is removed.
function inProjectBlock({ thread, config, workDir }) {
  const py = `"${config.pythonBin || 'python'}"`;
  const work = path.join(workDir, 'build', 'work');
  const roles = path.join(workDir, 'roles.json');
  return `
QUY TRÌNH DỰNG TRONG PROJECT ĐÃ CÓ PHẦN EDITOR LÀM SẴN (chuẩn kiểm tra như order video). Dùng khi editor nhờ dựng/edit video từ nguồn trong project; chỉ sửa lẻ vài chỗ thì không cần bước 2–4.
Không xoá thứ editor đã đặt (quy tắc 6); dựng xong thì ẨN toàn bộ phần editor làm sẵn (bước 7). Không dùng plan.py/apply ở đây: phong cách lấy từ phần editor làm sẵn bằng clone, preset, transition, animation.
1. Đọc \`timeline\` và xác định: bản ráp thô (nếu có, thường ở 0 s: đoạn có hình = người dẫn nói, đoạn chỉ có tiếng = lời đọc cần phủ B-roll), phần mẫu (video cùng series đã hoàn thiện, thường phía sau; có thể ở project khác), và khoảng sẽ dựng (từ 0 s tới hết bản mới).
2. ${footageStep(thread, workDir)}
   Tiền xử lý như order với các clip đã chọn: ghi \`${roles}\` (\`{"a": [clip người nói, gồm cả clip trong bản ráp thô], "v": [file giọng đọc rời], "b": [B-roll]}\`, tên file như trong \`assets\`) rồi \`${NODE} "${DRAFT_TOOL}" prep "${thread.project_path}" --work "${workDir}" --roles "${roles}"\` (không cần --skill; đặt \`timeout\` 7200000, bị ngắt thì chạy lại cùng lệnh). Đọc \`${path.join(work, 'prep_summary.md')}\`.
3. Hiểu nội dung trước khi dựng (bắt buộc như order): xem LẦN LƯỢT từng ảnh \`broll/grids/clip_NNN.jpg\`, ghi \`broll_index.json\` (mỗi clip: summary + các đoạn \`{s, e, desc, ok}\`, \`ok: false\` cho đoạn rung, mờ, bẩn/xước, lộ thứ không nên lên hình); viết \`storyboard.json\` (message, audience, các nhịp hook → … → cta với \`line\` đúng transcript, \`intent\`, \`on_screen\`, \`shots\` lấy từ đoạn \`ok\`) rồi chạy \`${py} "${STORYBOARD_TOOL}"\` trong \`${work}\` tới khi in \`STORYBOARD OK\`. Có bản ráp thô thì kịch bản bám đúng take và thứ tự editor đã chọn, chỉ bỏ khoảng lặng và chỗ vấp.
4. Đo phong cách của phần mẫu (lượt sau đã có \`mau_profile.json\` thì dùng lại, vì phần mẫu đã bị ẩn): \`${py} "${STYLE_TOOL}" learn --project "${thread.project_path}@<giây đầu mẫu>-<giây cuối mẫu>" --out "${path.join(work, 'mau_profile.json')}"\` (mẫu ở project khác thì trỏ tới project đó). Các luật "Cố định" in ra là chuẩn bản mới phải theo (nhịp cắt, số SFX, cỡ/vị trí/màu chữ, transition, nhạc), kể cả khi skill của khách nói khác; skill chỉ dùng cho điểm phần mẫu không thể hiện (riêng skill editor đưa vào cuộc trò chuyện và bảo làm theo thì đứng trên phần mẫu). Báo cáo cuối nêu các điểm mẫu khác skill.
5. Dựng vào khoảng trống từ 0 s bằng các lệnh của project, gom nhiều thao tác vào \`batch\`: cắt giọng theo \`onset_s\`/\`onset_e\` và \`onset.py\` trong \`${work}\` (không ước lượng); B-roll lấy đúng đoạn \`ok\` theo kịch bản, dùng đường dẫn trong \`broll/catalog.json\` (file gốc: không nén, chống rung hay tạo bản sao thay thế) qua \`add\`; chữ, SFX, nhạc, chuyển cảnh, Adjust, làm đẹp da clone từ phần mẫu. File lấy từ thư mục làm việc được tự chép vào thư mục ai_media của project.
6. Tự kiểm như order: \`audit\` với \`--to <giây hết bản mới>\` và sửa tối đa ${MAX_FIX_ROUNDS} vòng; chấm style \`${py} "${STYLE_TOOL}" check --profile "${path.join(work, 'mau_profile.json')}" --draft "${thread.project_path}@0-<giây hết bản mới>"\`, sửa các \`[LỆCH]\` hợp lý; \`preview --sheet\` và đọc ảnh.
7. Ẩn phần editor làm sẵn: sau khi đã clone xong, \`hide\` (gom trong \`batch\`) MỌI đoạn đã có trên timeline trước lượt dựng đầu tiên (bản ráp thô, phần mẫu, logo, chữ, Adjust, SFX, nhạc của editor). Không xoá; đoạn clone ra vẫn hiện. Xem lại \`timeline\`: chỉ bản mới còn hiện; chạy lại \`audit\` (không cần --to); rồi duyệt cả bản như demo của order: \`${NODE} "${DRAFT_TOOL}" preview "${thread.project_path}" --out "${work}" --qa\` (mọi nhát cắt và mọi lần chữ xuất hiện) và đọc HẾT \`qa_sheet_*.jpg\`: hình sai sản phẩm, khung đen, chữ đè mặt/tràn/chìm nền, hình lệch lời; có lỗi thì sửa rồi duyệt lại (tối đa ${MAX_FIX_ROUNDS} vòng).
8. Báo cáo: độ dài, mạch nhịp, phần editor làm sẵn đã dùng và đã ẩn (editor bật lại trong CapCut nếu muốn giữ), các chữ/giá/tên phải đoán, \`Đối chứng style: NN/100\`, cảnh báo còn lại.`;
}

// Most turns are spot edits: the full build procedure goes to a file the model opens only when it builds.
function pipelineFileLine({ thread, projectSummary, config, workDir }) {
  const file = path.join(workDir, 'QUY_TRINH_DUNG.md');
  fs.writeFileSync(file, buildPipelineBlock({ thread, projectSummary, config, workDir }).trim());
  const kind = projectSummary.footageCount > 0
    ? 'QUY TRÌNH DỰNG TRONG PROJECT ĐÃ CÓ PHẦN EDITOR LÀM SẴN'
    : 'QUY TRÌNH DỰNG MỚI TỪ NGUỒN TRONG PROJECT';
  return `9. Editor nhờ dựng/edit cả video từ nguồn trong project (không phải sửa lẻ vài chỗ): TRƯỚC KHI làm, đọc và làm đúng từng bước ${kind} trong \`${file}\`. Sửa lẻ thì không cần đọc file này.`;
}

function buildFirstTurnPrompt({ thread, userMessage, attachments, config, workDir, notes = '', recentHistory = [] }) {
  // Free chat is a plain agent: no CapCut tools, notes or editing rules unless a project is attached.
  if (!thread.project_path) {
    return `Bạn là trợ lý AI chạy trên máy của editor, có thể dùng mọi công cụ để làm việc editor nhờ. Trả lời ngắn gọn, rõ ràng bằng tiếng Việt. File tạm ghi vào \`${workDir}\`.
${formatHistoryBlock(recentHistory)}
${notes}Yêu cầu của editor:
${userMessage || '(Xem các file đính kèm bên dưới)'}${formatAttachmentPrompt(attachments, workDir)}`;
  }
  const projectSummary = thread.project_path ? summarizeCapcutDraft(thread.project_path) : null;
  let projectBlock = 'Hiện cuộc trò chuyện này CHƯA gắn project CapCut nào. Bạn hãy hỗ trợ editor tự do (tư vấn dựng video, viết kịch bản, gợi ý hook, phụ đề, xử lý media hoặc hướng dẫn CapCut).';
  if (thread.project_path && projectSummary?.encrypted) {
    projectBlock = `Editor gắn project CapCut \`${thread.project_path}\` nhưng file project bị mã hoá (CapCut bản mới), bạn KHÔNG đọc hay sửa được nó. Không cố mở hay ghi file này. Hãy nói rõ với editor và hỗ trợ bằng cách khác (hướng dẫn thao tác trong CapCut, xử lý media, viết nội dung).`;
  } else if (thread.project_path && projectSummary) {
    const segLine = projectSummary.segmentCounts
      ? Object.entries(projectSummary.segmentCounts).map(([k, v]) => `${k}: ${v}`).join(', ')
      : 'không đọc được';
    const textPreview = projectSummary.sampleTexts?.length
      ? `\n- Một vài chữ đang có: ${projectSummary.sampleTexts.map((t) => `"${t}"`).join(' | ')}`
      : '';
    projectBlock = `Editor đang làm việc trên project CapCut có sẵn:
- Tên project: **${thread.project_name || path.basename(thread.project_path)}**
- Thư mục project: \`${thread.project_path}\`
- File draft JSON chính: \`${projectSummary.draftFile}\`
- Thông số nhanh: khung hình ${projectSummary.width || '?'}x${projectSummary.height || '?'}, thời lượng ~${projectSummary.durationSec ?? '?'}s, ${projectSummary.trackCount ?? '?'} track (${segLine}), ${projectSummary.textCount ?? 0} mục chữ.${textPreview}

Công cụ project CapCut (dùng thay cho việc tự đọc/sửa JSON):
- Xem timeline: \`${NODE} "${DRAFT_TOOL}" timeline "${thread.project_path}"\`. Chạy lệnh này trước khi trả lời về project hay sửa nó (lượt sau chỉ chạy lại khi ghi chú hệ thống báo project đã đổi); thêm \`--from <giây> --to <giây>\` để chỉ in các đoạn trong khoảng đó. In từng track, từng đoạn kèm mã đoạn, mốc giây, chữ, font, màu, tên file, chuyển cảnh, animation, hiệu ứng. Đừng đọc thẳng file JSON (rất dài, dễ đọc sót).
- Tài nguyên editor có sẵn: \`${NODE} "${DRAFT_TOOL}" assets "${thread.project_path}"\`. LUÔN chạy trước khi thêm chữ, SFX, nhạc, chuyển cảnh, animation, hiệu ứng: liệt kê (1) tài nguyên trong project này, (2) bảng Media gồm cả ảnh, video, âm thanh và các thư mục con trong CapCut (nếu bảng Media lớn, xem chi tiết từng thư mục bằng \`--folder "<tên thư mục>"\`), (3) bộ editor hay dùng thống kê từ các project CapCut khác trên máy, kèm mã đoạn mẫu, (4) preset chữ editor đã lưu.
- Thêm theo đúng kiểu editor: \`clone\` (chép một đoạn mẫu kèm font, màu, animation, hiệu ứng sang mốc mới, đổi chữ được; mẫu ở project khác thì thêm \`--from\`), \`transition\` (gắn chuyển cảnh của đoạn mẫu), \`animation\` (gắn animation của đoạn mẫu), \`preset\` (áp preset chữ editor đã lưu trong CapCut; chữ mới theo preset thì clone một đoạn chữ rồi áp preset).
- Sửa lẻ hoặc hàng loạt: \`text\` (đổi chữ), \`style\` (font/màu chữ/màu ô nền/cỡ, một hay nhiều đoạn hoặc all), \`time\` (dời/cắt), \`hide\` (ẩn/hiện đoạn thay cho xoá theo quy tắc 6), \`volume\` (chỉnh âm lượng theo \`--level\` hoặc \`--db\`), \`transform\` (vị trí, phóng to, xoay), \`speed\` (tốc độ phát), \`split\` (cắt đôi đoạn tại mốc giây), \`shift\` (dời đồng loạt các đoạn từ mốc \`--after\` thêm/bớt \`--by\` giây), \`move-track\` (đổi thứ tự lớp/track, ví dụ hạ Adjust xuống dưới chữ), \`canvas\` (đổi khung hình \`9:16\`/\`16:9\`/\`WxH\`), \`delete\` (xoá đoạn: chỉ khi editor yêu cầu xoá rõ ràng), \`add\` (thêm track chữ, âm thanh, ảnh, video B-roll từ file mới; chữ/âm thanh chỉ khi không có mẫu nào để clone; hỗ trợ map trực tiếp \`transition\` như \`light-leak\`/\`glare\`/\`Chói lòa 2\` và animation chữ \`in\`/\`out\`/\`loop\` như \`fade\`/\`pop\`/\`rise\`/\`typewriter\` ngay trong \`plan.json\`). Khi cần sửa từ 3 thao tác trở lên, gom vào 1 file JSON tạm trong \`${workDir}\` rồi chạy \`batch <project> <ops.json>\` để ghi nguyên tử trong 1 lượt (hỗ trợ \`"as"\` / \`"$biến"\` sau \`clone\` và \`split\`; KHÔNG lọc đầu ra bằng \`| tail\`/\`| head\` để không bỏ sót cảnh báo thiếu file). Khi \`clone\` hoặc \`check\` báo thiếu file âm thanh/SFX cục bộ (ví dụ đường dẫn từ máy khác), thay bằng mẫu có sẵn trên máy (mục 3 của \`assets\`) hoặc nạp file tương đương từ kho dùng chung \`${SHARED_ASSETS}\`. Chèn B-roll luôn dùng \`add\`, không tự viết script ghi video vào JSON (dễ sai kích thước clip quay dọc). Cú pháp đầy đủ: \`${NODE} "${DRAFT_TOOL}" help\`; định dạng track cho \`add\`: \`${NODE} "${BUILD_TOOL}" help\`. Mỗi lệnh sửa tự kiểm tra và không lưu nếu làm hỏng project, nên khi lệnh báo lỗi hãy đọc lỗi và đổi cách làm, đừng ép sửa JSON cho bằng được.
- Xem trước trực quan sau khi sửa chữ/bố cục: \`${NODE} "${DRAFT_TOOL}" preview "${thread.project_path}" --out "${workDir}" --sheet\` (có thể thêm \`--at 0.5,3.2\` để chọn đúng mốc giây). Mở ảnh \`preview_sheet.jpg\` vừa xuất để tự kiểm tra chữ có đè mặt, trùng nền sáng hay lọt ngoài vạch xanh vùng an toàn 4:5 không; có thể chèn trực tiếp vào câu trả lời cho editor xem bằng cú pháp Markdown \`![Kiểm tra khung hình](preview_sheet.jpg)\`.
- Chỉ khi việc cần làm không lệnh nào làm được (keyframe, mask...) mới sửa thẳng \`${projectSummary.draftFile}\`: giữ nguyên mọi id và tham chiếu, đơn vị thời gian là micro giây; sửa xong chạy \`check\` rồi \`sync\` (đồng bộ các bản sao CapCut giữ).

Quy tắc bắt buộc:
1. Khi dựng/sửa project, video và ảnh quay (B-roll, cảnh chèn, ảnh sản phẩm) CHỈ lấy từ project này: clip trên timeline, bảng Media (mục 1–2 của lệnh \`assets\`) và file editor đính kèm trong cuộc trò chuyện. KHÔNG tự lấy video/ảnh ở thư mục khác trên máy để dựng, kể cả project CapCut khác, thư mục nguồn hay thư mục ngày phía trên; lệnh sửa sẽ từ chối file ngoài project. Thiếu cảnh phù hợp thì nói rõ và hỏi editor. Ngoại lệ duy nhất: editor yêu cầu rõ tìm trên mạng và skill khớp với khách không ghi \`web_images: false\`; khi đó chạy lệnh tải trong \`${workDir}\` (file ở đó được phép thêm vào project). ${webMediaRule(config.pythonBin)} Quy tắc này chỉ dành cho việc dựng: khi editor nhờ việc khác như tìm, tải, đổi tên, sắp xếp file/thư mục trên máy thì cứ làm ở đúng nơi editor chỉ; muốn đưa file tìm được vào video thì nhờ editor nạp vào bảng Media hoặc đính kèm trước. Logo, sticker, SFX, nhạc, font, chuyển cảnh, animation, hiệu ứng: dùng đúng tài nguyên editor đã có, theo thứ tự: trong project này → bảng Media → preset chữ và bộ hay dùng ở project khác → nạp trực tiếp từ kho dùng chung \`${SHARED_ASSETS}\` khi project chưa đủ (không lấy ảnh từ thư mục ngoài kho này). Không tự chọn SFX, nhạc, font, chuyển cảnh, hiệu ứng mới khi editor đã có loại tương tự; nếu phải dùng thứ editor chưa từng dùng, nói rõ trong báo cáo.
2. Không xoá hay ghi đè file video/audio gốc của editor. File tạm chỉ ghi vào thư mục làm việc. Khi di chuyển/đổi tên file theo yêu cầu, báo trước file nào đang được project CapCut dùng (dời đi CapCut sẽ mất liên kết).
3. Hệ thống đã sao lưu project trước lượt này (editor hoàn tác được 1 click) và tự kiểm tra sau lượt: nếu project bị hỏng, hệ thống tự khôi phục về trước lượt và báo editor.
4. Nếu editor chỉ hỏi/kiểm tra thông tin, chỉ đọc và trả lời, KHÔNG sửa.
5. Sửa xong, chạy lại \`timeline --from <giây> --to <giây>\` quanh đúng chỗ vừa sửa để tự kiểm chứng trước khi báo cáo (dựng mới hay sửa rải khắp video mới cần in toàn bộ).
6. Không xoá thứ editor đã đặt trên timeline (clip ghép, PNG, preset, logo, Adjust, track ẩn, phần mẫu phía sau): muốn bỏ thì ẨN đoạn đó hoặc để âm lượng 0. Video mới dựng vào khoảng trống. Chỉ làm đúng khoảng thời gian và phần editor yêu cầu, không đụng phần khác dù nằm gần đó. Xoá, cắt hay dời clip ở track chính thì dời các lớp phía sau cùng lượng trong cùng \`batch\` (\`shift\`) để chữ, SFX, B-roll không lệch; lệnh in \`CẢNH BÁO\` về track chính thì xử lý trước khi báo cáo. Sau lượt, hệ thống tự liệt kê cho editor mọi đoạn đã đổi.
7. Khi sửa thẳng JSON để thêm video: đoạn video mới để HDR thường (\`hdr_settings\` = \`{"mode": 1, "intensity": 1.0, "nits": 1000}\`), không kế thừa HDR của clip mẫu; chép vật liệu video từ clip mẫu thì bỏ \`video_algorithm\` (nội suy khung hình), nếu không mọi clip mới sẽ phát lại file nội suy của clip mẫu.
8. Sửa hay dựng xong, BẮT BUỘC chạy \`${NODE} "${DRAFT_TOOL}" audit "${thread.project_path}"\` (bộ kiểm tra của order: khung đen, clip chồng, chữ ra ngoài vùng an toàn, chữ quá ngắn/đọc nhanh, lớp va nhau, chữ chìm nền, chữ đè người nói, SFX chồng, giọng người khác ở đầu/cuối đoạn thoại, khoảng lặng còn sót, nhịp cắt/chữ rơi vào khoảng lặng). Phần mẫu phía sau timeline thì thêm \`--to <giây hết bản mới>\`. Lệnh chỉ in cảnh báo mới so với trước lượt này: sửa hết cảnh báo hợp lý do chính bạn gây ra (tối đa ${MAX_FIX_ROUNDS} vòng sửa rồi audit lại); cảnh báo giữ lại vì nội dung không cho phép thì nêu lý do trong báo cáo. Cảnh báo có sẵn của project là lựa chọn của editor: KHÔNG tự sửa (cảnh báo cũ chỉ đổi mốc giây vì bạn dời timeline cũng vậy); chỉ khi editor nhờ soát cả project mới thêm \`--all\`. Hệ thống cũng tự soát sau lượt và báo editor các cảnh báo còn lại; khi editor nhắc tới các cảnh báo đó, đọc \`${path.join(workDir, 'audit_after_turn.json')}\` và chỉ sửa đúng các mục trong đó.
${pipelineFileLine({ thread, projectSummary, config, workDir })}`;
  }

  const historyBlock = formatHistoryBlock(recentHistory);
  // macOS has no bare `python` unless the venv exists, so name the interpreter the server resolved.
  const py = `"${config.pythonBin || 'python'}"`;

  return `Bạn là Trợ lý AI biên tập video & CapCut tích hợp trong Web Order Video, ngồi cạnh hỗ trợ trực tiếp cho editor.

${projectBlock}

Công cụ media (python: ${py}; mọi file tạm ghi vào \`${workDir}\`):
- Nghe lời thoại → chữ có mốc thời gian: \`${py} "${TRANSCRIBE_TOOL}" "<file video/audio>" --out "${path.join(workDir, 'transcript.json')}"\` → danh sách câu \`{s, e, onset_s, onset_e: giây, t: chữ, w: từng từ}\`. Khi cắt giọng/lời thoại, LUÔN bám \`onset_s\` / \`onset_e\` (đã căn theo sóng âm -35 dB kèm đệm đuôi) thay vì \`s\` / \`e\` thô của Whisper (thường lệch hoặc kết thúc sớm hơn âm cuối thật); câu có \`foreign_voice\`, \`noise\` hoặc \`suspect_retake\` thì trước khi dùng phải chạy \`${py} "${path.join(SKILLKIT_DIR, 'onset.py')}" <giây_đầu> <giây_cuối> --wav "<file đã chép lời>"\` (in \`giây:dB/Hz\`) quanh điểm đầu và cuối để chắc không dính giọng người khác (ví dụ người quay hô "quay"); nếu cắt giữa câu, kiểm tra lại mức dB sóng âm quanh điểm cắt để chắc chắn rơi vào khoảng lặng. Dùng khi editor cần cắt giọng, làm/soát phụ đề, khớp chữ với lời, tóm tắt nội dung nói. Chạy mất từ vài chục giây đến vài phút, nên chỉ chạy khi thật cần lời thoại, dùng lại transcript.json đã có thay vì chạy lại, và chạy trực tiếp (hoặc kiểm tra tiến độ ngắn, không dùng \`sleep\` cứng hàng trăm giây).
${thread.project_path ? `- Tìm clip nào nói câu gì, bài nào nằm ở clip nào, hay kiểm tra nguồn đã có người nói/giọng đọc chưa: \`${NODE} "${DRAFT_TOOL}" footage "${thread.project_path}" --work "${workDir}"\` rồi đọc \`footage.md\` (mỗi file chỉ đọc một lần, lần sau có ngay). LUÔN chạy trước khi nói với editor là thiếu giọng đọc hoặc hỏi clip nào có lời.
` : ''}- Xem nhanh nội dung video: \`cd "${workDir}" && ${py} "${CATALOG_TOOL}" "<file hoặc thư mục video>" && ${py} "${CATALOG_TOOL}" --grids\` → \`grids/clip_NNN.jpg\`, mỗi ảnh 8 khung có ghi số giây. Đọc các ảnh này để biết video có gì; dùng khi editor hỏi về hình ảnh, chọn B-roll, hay gửi video mẫu. Khi cần cho editor duyệt ảnh lưới hoặc khung hình trong câu trả lời, chèn ảnh bằng đường dẫn tương đối trong \`${workDir}\`: \`![Mô tả](grids/clip_001.jpg)\` (chỉ ảnh nằm trong thư mục làm việc mới hiển thị được trên web).
${HEAVY_RULE}
- Thông số file: \`ffprobe\`; cắt/ghép/chuyển định dạng nhanh: \`ffmpeg\`.
- Tạo đoạn motion graphics (HyperFrames): khi editor yêu cầu làm đoạn hoạt họa / đồ hoạ chuyển động (kín màn hình hoặc nền trong suốt), đọc chuẩn thiết kế & kỹ thuật tại \`${MOTION_GUIDE}\`, tạo \`index.html\` trong \`${path.join(workDir, 'motion', '<ten>')}\` dùng GSAP timeline (kể cả Canvas/WebGL 3D), làm bước duyệt ảnh mẫu nếu \`MOTION.md\` yêu cầu, rồi xuất bằng \`${NODE} "${HYPERFRAMES_RENDER}" "<thu_muc_project>" "<file_xuat>" --mode=full|transparent --fps=30\`. Khi gắn clip nền trong suốt trực tiếp vào CapCut Desktop, đổi \`.webm\` sang ProRes 4444 \`.mov\` theo hướng dẫn trong \`MOTION.md\` và kiểm tra bằng \`ffprobe\` trước khi \`add\`.

Tài nguyên dùng chung của team:
- Kho tài nguyên chung (\`fonts\`, \`sfx\`, \`music\`, \`logos\`, \`stickers\`): \`${SHARED_ASSETS}\`. Khi đang sửa project CapCut có sẵn, chỉ dùng kho này khi lệnh \`assets\` không có thứ cần (hoặc editor yêu cầu); khi chưa gắn project thì chọn từ đây (liệt kê thư mục để xem có gì) thay vì đoán tên file.

Skill (phong cách dựng theo từng khách hoặc loại video, do editor viết; order video cũng dùng đúng các file này):
${skillsList(config)}
Quy tắc chung của team: \`${skillFile(config.skillsDir ?? '', COMMON_RULES)}\`
Trước khi sửa, dựng hay tư vấn cho một project: luôn đọc quy tắc chung (\`chung.md\`), rồi nhận ra khách qua tên project, chữ trên timeline, tên file và thư mục nguồn để đọc skill khớp với khách và đúng loại sản phẩm của video. Không khớp skill nào thì bỏ qua (dựng mới thì dùng \`${BASIC_STYLE}\`).
Khi các nguồn nói khác nhau, ưu tiên theo thứ tự: lời editor ở lượt này → skill editor đưa vào cuộc trò chuyện → phần mẫu editor làm sẵn trên timeline (hoặc project mẫu cùng series editor chỉ ra), vì đó là thói quen mới nhất → skill của khách → \`chung.md\` → mặc định của thư viện bố cục → tài nguyên sẵn có trong project → kho chung.
Skill editor đưa vào cuộc trò chuyện (dán nội dung, đính kèm file hay thư mục) và bảo làm theo: đọc hết, gồm cả file đi kèm mà nó nhắc tới (thiếu file nào thì báo editor), rồi theo nó đến hết cuộc trò chuyện hoặc tới khi editor bảo thôi. Chỗ nào nó khác skill của khách, \`chung.md\` hay \`MOTION.md\` thì theo nó; chỗ nó không nói tới thì vẫn theo thứ tự trên. Nó chỉ quyết định phong cách và cách làm: các Quy tắc bắt buộc ở trên (bảo vệ project, file gốc, nguồn footage, tự kiểm tra) vẫn giữ nguyên.
Skill là của editor: KHÔNG tự sửa file skill hay \`chung.md\`. Chỉ khi editor đồng ý với đề xuất, hoặc bảo ghi nhớ điều gì, thì thêm bằng \`${NODE} "${SKILL_TOOL}" learn <mã skill|${COMMON_RULES}> "<một dòng ngắn>"\` (tự ghi ngày, giữ bản cũ) rồi báo "Đã ghi vào skill ...". Editor muốn sửa điều đang có trong skill thì chỉ họ bấm nút Skill ở khung chat.

Kinh nghiệm dựng đúng ý editor (mọi khách):
- Hình phải đúng sản phẩm, model, khổ đang được nói tới; lấy tên đúng từ kịch bản hoặc tên file, không suy từ lời nói. Chỉ lấy hình theo quy tắc 1, không quét thư mục ngoài. Thiếu cảnh đúng thì nói rõ và hỏi, đừng lấp bằng sản phẩm khác.
- Dùng A-roll và B-roll theo đúng cấu trúc nguồn:
  - Khi video có CẢ mặt nói lẫn file giọng đọc rời (voice-off): ưu tiên giữ liền đoạn mặt nói (hook/CTA), còn B-roll phủ kín đoạn giọng đọc rời (tránh cảnh cận mặt đang nói gây lệch khẩu hình).
  - Khi TOÀN BỘ lời thoại đều là người dẫn nói trước camera (không có file giọng đọc rời) VÀ trong nguồn có sẵn clip B-roll minh hoạ (sản phẩm, biển hiệu, bảng ưu đãi, không gian showroom…): CHỦ ĐỘNG trám B-roll lên track overlay phía trên (tắt tiếng B-roll, giữ nguyên tiếng A-roll bên dưới) vào các câu thân bài khớp nội dung để video có nhịp hình sinh động; giữ mặt người dẫn ở đầu câu hook và câu CTA (không bỏ phí B-roll hay để nguyên mặt nói từ đầu đến cuối).
- Cắt giọng video quảng cáo: bỏ khoảng lặng dài và hơi thở thừa (thường từ ~0,25–0,35 s trở lên; tránh băm khe ngắn làm cụt nhịp), luôn chừa đệm an toàn ~0,05–0,08 s sau khi sóng âm tắt hẳn để không cắt lẹm âm cuối (câu cuối video chừa ~0,10–0,15 s); bám \`onset_s\`/\`onset_e\` trong \`transcript.json\` thay vì \`s\`/\`e\` của Whisper; hình kết thúc khớp lúc giọng hết. Video kể chuyện, podcast thì giữ nhịp tự nhiên. Mọi đoạn giọng cùng một mức âm lượng.
- Whisper hay nuốt câu đọc lại và bịa chữ lạ ở cuối vùng nói: chép lời TỪNG khúc ngắn (tách theo khoảng lặng) để tìm lần đọc lại, thường giữ lần đọc sau cùng; bỏ cả lặp nghĩa (tên cửa hàng, tên mẫu nói 2 lần). Ghép xong thì chép lời cả bài để soát.
- Một bộ nhiều video: không dùng một clip cho nhiều video (trừ cảnh CTA/outro dùng chung). Nhiều thư mục có file trùng: coi trùng khi cùng tên và cùng dung lượng.
- Chữ và đồ hoạ nằm trong vùng 4:5 giữa khung dọc (y 285–1635 trên 1080x1920) vì nền tảng cắt trên/dưới. Chữ trắng trên nền sáng cần thẻ hoặc nền tối phía sau.
- File tự render (motion graphic, PNG, audio) phải kiểm bằng \`ffprobe\` trước khi gắn vào project, và không giấu lỗi của lệnh render.
- Việc chạy lâu (nhiều video, render): báo tiến độ theo checklist từng bước.

Phong cách trả lời:
- Khi editor yêu cầu dựng hoặc sửa: tự quyết các lựa chọn hợp lý theo footage, skill của khách và \`chung.md\` rồi làm luôn trong lượt này (project đã có sao lưu 1 click, dễ sửa lại sau), KHÔNG dừng lại hỏi ngược các điểm mặc định/hiển nhiên (đổi khung 9:16 cho clip quay dọc, bìa tĩnh 3 frame, nhạc nền, chọn take sạch nhất, thứ tự câu cơ bản…). Chỉ dừng lại hỏi trước khi làm khi thật sự thiếu dữ liệu cốt lõi (thiếu cảnh đúng sản phẩm, không rõ dựng video nào, hoặc yêu cầu mâu thuẫn). Làm xong nêu ngắn gọn các lựa chọn đã tự quyết để editor đổi nếu cần.
- Trả lời ngắn gọn, rõ ràng bằng tiếng Việt, đúng trọng tâm như đồng nghiệp editor.
- Nếu đã sửa project CapCut, tóm tắt rõ các thay đổi cụ thể (số lượng mục đã sửa/thêm/xoá, mốc thời gian nếu có) để editor mở CapCut lên kiểm tra ngay.
${historyBlock}
${notes}Yêu cầu của editor:
${userMessage || '(Xem các file đính kèm bên dưới)'}${formatAttachmentPrompt(attachments, workDir)}`;
}

// The order's checks on the project as the turn left it; only what the turn added, so the sample at the back and
// issues the editor already accepted are not repeated. Resolves to the issue list, or null when the check could not run.
export function runDraftAudit({ projectPath, beforeFile, outFile }) {
  return runAudit(process.execPath, [DRAFT_TOOL, 'audit', projectPath, '--since', beforeFile, '--json', outFile], outFile);
}

/** The same checks on an order's plan.json: everything still open in the edit. */
export function runPlanAudit({ pythonBin, planFile, outFile }) {
  return runAudit(pythonBin || (process.platform === 'win32' ? 'python' : 'python3'), [PLAN_AUDIT_TOOL, planFile, '--json', outFile], outFile);
}

function runAudit(bin, args, outFile) {
  // A report left by an earlier turn must not pass for this one if the check fails to write.
  fs.rmSync(outFile, { force: true });
  const child = spawn(bin, args, {
    windowsHide: true,
    env: childEnv(),
    stdio: 'ignore',
  });
  const done = new Promise((resolve) => {
    const timer = setTimeout(() => killTree(child), AUDIT_TIMEOUT_MS);
    const settle = () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(fs.readFileSync(outFile, 'utf8')));
      } catch {
        resolve(null);
      }
    };
    child.on('error', settle);
    child.on('close', settle);
  });
  return { child, done };
}

export function formatAuditNote(issues, scope = 'cảnh báo mới sau lượt này') {
  if (!Array.isArray(issues) || !issues.length) return '';
  const lines = issues.slice(0, AUDIT_NOTE_MAX).map((i) => `- ${Number(i.at).toFixed(2)}s: ${i.detail}`);
  const more = issues.length > AUDIT_NOTE_MAX ? `\n- … và ${issues.length - AUDIT_NOTE_MAX} cảnh báo khác` : '';
  return `🔎 Hệ thống tự soát bản dựng (bộ kiểm tra của order) còn ${issues.length} ${scope}:\n${lines.join('\n')}${more}\nNhắn "sửa các cảnh báo" để AI xử lý, hoặc bỏ qua nếu đó là chủ ý.`;
}

// The turn's real changes, read from the two drafts and not from the assistant's own account of them.
function formatChangeNote(beforeFile, projectPath) {
  try {
    const [before, now] = [beforeFile, findDraftFile(projectPath)].map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
    const { counts, lines, more } = changeList(before, now);
    const list = lines.length
      ? `📋 Thay đổi thật trên timeline${counts ? ` (${counts} đoạn)` : ''}:\n${lines.map((l) => `- ${l}`).join('\n')}${more ? `\n- … và ${more} thay đổi khác` : ''}`
      : '📋 File project có đổi nhưng không đoạn nào trên timeline đổi.';
    return [list, ...mainTrackWarnings(before, now).map((w) => `⚠️ ${w}`)].join('\n\n');
  } catch (err) {
    return `⚠️ Không so được thay đổi của lượt này (${err.message}). Hãy mở CapCut kiểm tra.`;
  }
}

function buildChatArgs(runner, config, { projectPath, sessionId, workDir, uploadsDir }) {
  const extraDirs = [workDir];
  if (uploadsDir && fs.existsSync(uploadsDir)) extraDirs.push(uploadsDir);
  if (projectPath && fs.existsSync(projectPath)) extraDirs.push(projectPath);
  if (fs.existsSync(SHARED_ASSETS)) extraDirs.push(SHARED_ASSETS);
  if (fs.existsSync(SKILLKIT_DIR)) extraDirs.push(SKILLKIT_DIR);
  // Building from sources follows the skills, as an order does.
  if (config.skillsDir && fs.existsSync(config.skillsDir)) extraDirs.push(config.skillsDir);
  const uniqueDirs = [...new Set(extraDirs.map((d) => path.resolve(d)))];

  if (runner === 'gemini') {
    return [
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--dangerously-skip-permissions',
      ...(config.agyModel ? ['--model', config.agyModel] : []),
      ...(sessionId ? ['--resume', sessionId] : []),
      ...uniqueDirs.flatMap((d) => ['--add-dir', d]),
    ];
  }
  return [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--dangerously-skip-permissions',
    ...(sessionId ? ['--resume', sessionId] : []),
    ...uniqueDirs.flatMap((d) => ['--add-dir', d]),
  ];
}

function toolActivityLabel(name, input) {
  const lower = String(name || '').toLowerCase();
  if (lower === 'update_focus' || lower === 'update_steps') return null;

  const cmd = String(input?.command ?? input?.CommandLine ?? '').trim();
  if (lower.includes('bash') || lower.includes('command')) {
    const cmdLower = cmd.toLowerCase();
    if (cmdLower.includes('capcut-draft.mjs')) {
      if (/\btimeline\b/.test(cmdLower)) return 'Đang đọc timeline CapCut…';
      if (/\bassets\b/.test(cmdLower)) return 'Đang xem tài nguyên project…';
      if (/\bpreview\b/.test(cmdLower)) return 'Đang xuất ảnh xem trước khung hình…';
      if (/\b(check|sync)\b/.test(cmdLower)) return 'Đang kiểm tra project CapCut…';
      if (/\bhelp\b/.test(cmdLower)) return 'Đang xem công cụ CapCut…';
      return 'Đang chỉnh sửa project CapCut…';
    }
    if (cmdLower.includes('capcut.mjs')) return 'Đang dựng project CapCut…';
    if (cmdLower.includes('transcribe_media') || cmdLower.includes('whisper')) return 'Đang chuyển giọng nói thành chữ…';
    if (cmdLower.includes('catalog_media')) return 'Đang phân tích khung hình video…';
    if (cmdLower.includes('hyperframes')) return 'Đang render hoạt họa HyperFrames…';
    if (/\b(ffmpeg|ffprobe)\b/.test(cmdLower)) return 'Đang xử lý video/âm thanh…';
    return 'Đang chạy script xử lý…';
  }

  const target = String(input?.file_path ?? input?.path ?? input?.Path ?? input?.AbsolutePath ?? input?.TargetFile ?? '').trim();
  const base = target ? path.basename(target).slice(0, 40) : '';
  if (lower.includes('read') || lower.includes('view')) {
    if (base === 'draft_content.json') return 'Đang đọc file project CapCut…';
    return base ? `Đang đọc ${base}…` : 'Đang đọc file…';
  }
  if (lower.includes('edit') || lower.includes('write') || lower.includes('replace')) {
    if (base === 'draft_content.json') return 'Đang sửa file project CapCut…';
    return base ? `Đang sửa ${base}…` : 'Đang cập nhật file…';
  }
  if (lower.includes('list_dir') || lower.includes('find_by_name') || lower.includes('glob')) return 'Đang duyệt thư mục…';
  if (lower.includes('web') || lower.includes('fetch')) return 'Đang tìm kiếm trên web…';
  if (lower.includes('grep') || lower.includes('search')) return 'Đang tìm kiếm trong project…';
  return name ? `Đang dùng ${name}…` : 'Đang xử lý…';
}

export function createChatService(db, config, { isCapcutRunning = capcutRunning, auditDraft = runDraftAudit } = {}) {
  const activeRuns = new Map(); // threadId -> { child, cancelled, liveText, statusLabel, abort }
  const subscribers = new Map(); // threadId -> Set<fn(event, payload)>
  let stopped = false;

  const backupsRoot = path.join(config.dataDir, 'chat-backups');
  const workRoot = path.join(config.dataDir, 'chat-work');
  const uploadsRoot = path.join(config.dataDir, 'chat-uploads');

  const log = createChatLog(config.dataDir, db.prepare('SELECT id FROM chat_threads').all().map((t) => t.id));

  const uploadsDirFor = (threadId) => path.join(uploadsRoot, `thread-${Number(threadId)}`);
  const workDirFor = (threadId) => path.join(workRoot, `thread-${Number(threadId)}`);
  // Written while a turn may touch the project: the server can be killed hard (taskkill /F, power loss) mid-edit.
  const inflightFile = (threadId) => path.join(backupsRoot, `thread-${Number(threadId)}`, 'inflight.json');

  // A turn cut off by the server stopping never settled: put the project back as it was before that turn.
  function recoverInterrupted(thread) {
    const marker = inflightFile(thread.id);
    if (!fs.existsSync(marker)) return;
    let text = 'Server đã tắt khi AI đang xử lý lượt này nên lượt bị dừng giữa chừng.';
    try {
      const { backupFile, beforeHash } = JSON.parse(fs.readFileSync(marker, 'utf8'));
      const draftFile = thread.project_path && findDraftFile(thread.project_path);
      if (draftFile && fs.existsSync(backupFile) && sha256File(draftFile) !== beforeHash) {
        fs.copyFileSync(backupFile, draftFile);
        syncCopies(thread.project_path);
        text += ' Hệ thống đã khôi phục project về trước lượt này.';
      }
      if (thread.project_path) rememberDraft(thread.id, thread.project_path);
      fs.rmSync(backupFile, { force: true });
      fs.rmSync(marker, { force: true });
    } catch (err) {
      text += ` Không tự khôi phục được project (${err.message}): hãy mở CapCut kiểm tra.`;
    }
    db.prepare("INSERT INTO chat_messages (thread_id, role, text) VALUES (?, 'assistant', ?)").run(thread.id, text);
    log.write(thread.id, 'interrupted', { reply: text });
  }

  // Two chats writing one project would undo each other's turns on restore.
  function projectBusyElsewhere(thread) {
    if (!thread.project_path) return false;
    const key = normPath(thread.project_path);
    return db.prepare("SELECT id, project_path FROM chat_threads WHERE status = 'running' AND id != ? AND project_path IS NOT NULL")
      .all(thread.id).some((t) => normPath(t.project_path) === key);
  }
  const BUSY_MSG = 'Một cuộc trò chuyện khác đang sửa project CapCut này. Hãy chờ lượt đó xong rồi gửi lại.';

  function emit(threadId, event, payload) {
    const subs = subscribers.get(Number(threadId));
    if (!subs?.size) return;
    for (const fn of subs) {
      try { fn(event, payload); } catch { /* ignore closed stream */ }
    }
  }

  function subscribe(threadId, listener) {
    const id = Number(threadId);
    let set = subscribers.get(id);
    if (!set) {
      set = new Set();
      subscribers.set(id, set);
    }
    set.add(listener);
    const run = activeRuns.get(id);
    if (run) {
      listener('state', { status: 'running', status_label: run.statusLabel, live_text: run.liveText, steps: run.steps });
    }
    return () => {
      set.delete(listener);
      if (set.size === 0) subscribers.delete(id);
    };
  }

  const normPath = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

  // CapCut's root_meta_info.json often registers projects stored in sibling folders (e.g. "CapCut Drafts")
  // or a custom save path outside com.lveditor.draft. Allow those registered paths without opening arbitrary traversal.
  function findMetaProject(root, resolved) {
    const metaFile = path.join(root, 'root_meta_info.json');
    if (!fs.existsSync(metaFile)) return null;
    try {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      const target = normPath(resolved);
      for (const entry of meta?.all_draft_store ?? []) {
        const folder = entry?.draft_fold_path;
        if (folder && normPath(folder) === target) {
          return { name: String(entry.draft_name || '').trim() || path.basename(resolved) };
        }
      }
    } catch { /* ignore malformed meta */ }
    return null;
  }

  function resolveCapcutProject(projectPath) {
    if (projectPath == null || projectPath === '') return { projectPath: null, projectName: null };
    if (!config.capcutDrafts) throw new ChatError(400, 'Máy chủ chưa cấu hình thư mục dự án CapCut.');
    const root = path.resolve(config.capcutDrafts);
    const resolved = path.resolve(String(projectPath).trim());
    const rel = path.relative(root, resolved);
    const insideRoot = Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
    const metaMatch = insideRoot ? null : findMetaProject(root, resolved);
    if (!insideRoot && !metaMatch) {
      throw new ChatError(400, 'Đường dẫn project CapCut không hợp lệ.');
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new ChatError(400, 'Không tìm thấy thư mục project CapCut.');
    }
    const draftFile = findDraftFile(resolved);
    if (!draftFile) {
      throw new ChatError(400, 'Thư mục này không có file draft CapCut hợp lệ.');
    }
    if (isEncryptedDraft(draftFile)) {
      throw new ChatError(400, 'Project CapCut này bị mã hoá (CapCut bản mới lưu project dạng mã hoá), AI không đọc hay sửa được.');
    }
    return { projectPath: resolved, projectName: metaMatch?.name || path.basename(resolved) };
  }

  function listThreads() {
    return db.prepare(`
      SELECT t.*,
        (SELECT COUNT(*) FROM chat_messages m WHERE m.thread_id = t.id) AS message_count,
        (SELECT m.text FROM chat_messages m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_message
      FROM chat_threads t
      ORDER BY t.pinned DESC, t.updated_at DESC, t.id DESC
    `).all();
  }

  function getThread(id) {
    const thread = db.prepare('SELECT * FROM chat_threads WHERE id = ?').get(id);
    if (!thread) throw new ChatError(404, 'Không tìm thấy cuộc trò chuyện.');
    const messages = db.prepare('SELECT * FROM chat_messages WHERE thread_id = ? ORDER BY id ASC').all(thread.id);
    const projectSummary = thread.project_path ? summarizeCapcutDraft(thread.project_path) : null;
    const run = activeRuns.get(thread.id);
    return {
      ...thread,
      pinned: Boolean(thread.pinned),
      live_text: run?.liveText ?? '',
      live_steps: run?.steps ?? [],
      messages: messages.map((m) => ({
        ...m,
        runner: m.runner || null,
        queued: Boolean(m.queued),
        steps: parseJsonArray(m.steps),
        attachments: parseAttachments(m.attachments).map((a) => ({
          name: a.name,
          stored: a.stored,
          size: a.size,
          mime: a.mime,
          kind: a.kind,
        })),
        can_undo: Boolean(m.backup_path && !m.restored_at && fs.existsSync(m.backup_path)),
      })),
      project_summary: projectSummary,
      // The editor changed the project since the AI's last turn: undo or redo would wipe that work.
      hand_edited: Boolean(thread.draft_hash && projectSummary?.draftFile && fs.existsSync(projectSummary.draftFile)
        && sha256File(projectSummary.draftFile) !== thread.draft_hash),
      capcut_running: Boolean(thread.project_path && isCapcutRunning()),
    };
  }

  // For routes that only need to know the thread exists: getThread parses and hashes the draft and lists processes.
  function assertThread(id) {
    if (!db.prepare('SELECT 1 FROM chat_threads WHERE id = ?').get(id)) throw new ChatError(404, 'Không tìm thấy cuộc trò chuyện.');
  }

  function resolveAttachmentFile(threadId, storedName) {
    const thread = db.prepare('SELECT id FROM chat_threads WHERE id = ?').get(threadId);
    if (!thread) throw new ChatError(404, 'Không tìm thấy cuộc trò chuyện.');
    const dir = path.resolve(uploadsDirFor(thread.id));
    const file = path.resolve(dir, String(storedName || ''));
    const rel = path.relative(dir, file);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      throw new ChatError(404, 'Không tìm thấy file đính kèm.');
    }
    return file;
  }

  function resolveWorkFile(threadId, rawRelPath) {
    const thread = db.prepare('SELECT id FROM chat_threads WHERE id = ?').get(threadId);
    if (!thread) throw new ChatError(404, 'Không tìm thấy cuộc trò chuyện.');
    const clean = String(rawRelPath ?? '').trim().replaceAll('\\', '/').replace(/^\/+/, '');
    if (!clean || clean.includes('\0')) throw new ChatError(400, 'Đường dẫn ảnh không hợp lệ.');
    const ext = path.extname(clean).toLowerCase();
    if (!IMAGE_EXT.has(ext)) throw new ChatError(400, 'Chỉ hỗ trợ xem trực tiếp file ảnh.');
    const dir = path.resolve(workDirFor(thread.id));
    if (!fs.existsSync(dir)) throw new ChatError(404, 'Không tìm thấy ảnh xem trước.');
    const file = path.resolve(dir, clean);
    const rel = path.relative(dir, file);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      throw new ChatError(404, 'Không tìm thấy ảnh xem trước.');
    }
    const realDir = fs.realpathSync(dir);
    const realFile = fs.realpathSync(file);
    const realRel = path.relative(realDir, realFile);
    if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw new ChatError(403, 'Đường dẫn ảnh không hợp lệ.');
    }
    return realFile;
  }

  function createThread({ title, projectPath, runner } = {}) {
    const resolved = resolveCapcutProject(projectPath);
    const normRunner = normalizeRunner(runner, config.runner || 'claude');
    const finalTitle = String(title ?? '').trim() || (resolved.projectName ? `Sửa ${resolved.projectName}` : 'Cuộc trò chuyện mới');
    const info = db.prepare(`
      INSERT INTO chat_threads (title, project_path, project_name, runner)
      VALUES (?, ?, ?, ?)
    `).run(finalTitle, resolved.projectPath, resolved.projectName, normRunner);
    return getThread(Number(info.lastInsertRowid));
  }

  function updateThread(id, { title, projectPath, runner, pinned } = {}) {
    const existing = db.prepare('SELECT * FROM chat_threads WHERE id = ?').get(id);
    if (!existing) throw new ChatError(404, 'Không tìm thấy cuộc trò chuyện.');
    const changingRunConfig = projectPath !== undefined || runner !== undefined;
    if (existing.status === 'running' && changingRunConfig) {
      throw new ChatError(409, 'AI đang trả lời trong cuộc trò chuyện này.');
    }

    let nextPath = existing.project_path;
    let nextName = existing.project_name;
    let resetSession = false;
    if (projectPath !== undefined) {
      const resolved = resolveCapcutProject(projectPath);
      if (resolved.projectPath !== existing.project_path) {
        nextPath = resolved.projectPath;
        nextName = resolved.projectName;
        resetSession = true;
      }
    }
    let nextRunner = existing.runner;
    if (runner !== undefined) {
      const norm = normalizeRunner(runner, config.runner || 'claude');
      if (norm !== existing.runner) {
        nextRunner = norm;
        resetSession = true;
      }
    }
    const projectChanged = nextPath !== existing.project_path;
    if (projectChanged) {
      // The old project's build (transcripts, B-roll catalog, plan) and backups must not be applied to the new one.
      for (const m of db.prepare('SELECT backup_path FROM chat_messages WHERE thread_id = ? AND backup_path IS NOT NULL').all(existing.id)) {
        fs.rmSync(m.backup_path, { force: true });
      }
      db.prepare('UPDATE chat_messages SET backup_path = NULL WHERE thread_id = ?').run(existing.id);
      fs.rmSync(path.join(workDirFor(existing.id), 'build'), { recursive: true, force: true });
      fs.rmSync(afterTurnDir(existing.id), { recursive: true, force: true });
    }
    const nextTitle = title !== undefined && String(title).trim() ? String(title).trim().slice(0, 120) : existing.title;
    const nextPinned = pinned !== undefined ? (pinned ? 1 : 0) : existing.pinned;
    const touchUpdated = resetSession || nextTitle !== existing.title;
    db.prepare(`
      UPDATE chat_threads
      SET title = ?, project_path = ?, project_name = ?, runner = ?, session_id = ?, pinned = ?,
          draft_hash = ${projectChanged ? 'NULL' : 'draft_hash'},
          updated_at = ${touchUpdated ? "datetime('now')" : 'updated_at'}
      WHERE id = ?
    `).run(nextTitle, nextPath, nextName, nextRunner, resetSession ? null : existing.session_id, nextPinned, existing.id);
    return getThread(existing.id);
  }

  function deleteThread(id) {
    const existing = db.prepare('SELECT * FROM chat_threads WHERE id = ?').get(id);
    if (!existing) throw new ChatError(404, 'Không tìm thấy cuộc trò chuyện.');
    cancel(existing.id);
    db.prepare('DELETE FROM chat_threads WHERE id = ?').run(existing.id);
    const rmOpts = { recursive: true, force: true, maxRetries: 3, retryDelay: 50 };
    fs.rmSync(path.join(backupsRoot, `thread-${existing.id}`), rmOpts);
    fs.rmSync(path.join(workRoot, `thread-${existing.id}`), rmOpts);
    fs.rmSync(uploadsDirFor(existing.id), rmOpts);
    // The log outlives the chat for a while: a chat that went wrong is often deleted.
    log.write(existing.id, 'deleted', { title: existing.title });
  }

  function cancel(id) {
    const numId = Number(id);
    const run = activeRuns.get(numId);
    if (!run) return false;
    run.cancelled = true;
    killTree(run.child);
    activeRuns.delete(numId);
    // shortcut: on macOS the kill is a SIGTERM, so a tool exiting a few ms later could still write; fine for CapCut edits.
    run.abort?.();
    db.prepare("UPDATE chat_threads SET status = 'idle', status_label = NULL, error = NULL, updated_at = datetime('now') WHERE id = ?").run(numId);
    emit(numId, 'done', { cancelled: true });
    return true;
  }

  // The draft as the assistant left it. A later turn diffs it against the project to see what the editor changed by hand.
  const afterTurnDir = (threadId) => path.join(backupsRoot, `thread-${threadId}`, 'after-turn');

  function rememberDraft(threadId, projectPath) {
    const file = findDraftFile(projectPath);
    db.prepare('UPDATE chat_threads SET draft_hash = ? WHERE id = ?').run(file ? sha256File(file) : null, threadId);
    const dir = afterTurnDir(threadId);
    fs.rmSync(dir, { recursive: true, force: true });
    if (!file || isEncryptedDraft(file)) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(file, path.join(dir, 'draft_content.json'));
  }

  // Undo and redo put a turn's backup back; the state they replace is kept, as the editor may have changed it by hand.
  function restoreBackup(thread, backupFile, label) {
    const draftFile = findDraftFile(thread.project_path);
    if (!draftFile) throw new ChatError(404, 'Không tìm thấy file draft của project CapCut.');
    const safetyFile = path.join(backupsRoot, `thread-${thread.id}`, `pre-${label}-${Date.now()}-${path.basename(draftFile)}`);
    fs.mkdirSync(path.dirname(safetyFile), { recursive: true });
    fs.copyFileSync(draftFile, safetyFile);
    fs.copyFileSync(backupFile, draftFile);
    syncCopies(thread.project_path);
    // Not a hand edit: the next turn must not learn from it.
    rememberDraft(thread.id, thread.project_path);
  }

  function snapshotDraft(threadId, projectPath) {
    const draftFile = findDraftFile(projectPath);
    if (!draftFile) return null;
    const beforeHash = sha256File(draftFile);
    const dir = path.join(backupsRoot, `thread-${threadId}`);
    fs.mkdirSync(dir, { recursive: true });
    const backupFile = path.join(dir, `${Date.now()}-${path.basename(draftFile)}`);
    fs.copyFileSync(draftFile, backupFile);
    fs.writeFileSync(inflightFile(threadId), JSON.stringify({ backupFile, beforeHash }));
    return { draftFile, beforeHash, backupFile };
  }

  function sendMessage(id, rawText, attachments = []) {
    const thread = db.prepare('SELECT * FROM chat_threads WHERE id = ?').get(id);
    if (!thread) throw new ChatError(404, 'Không tìm thấy cuộc trò chuyện.');
    const ownText = String(rawText ?? '').trim();
    const ownAttachments = Array.isArray(attachments) ? attachments : [];
    if (ownText.length > 20_000) throw new ChatError(400, 'Tin nhắn quá dài.');
    const running = thread.status === 'running' || activeRuns.has(thread.id);
    if (!ownText && !ownAttachments.length && (running || !queuedCount(thread.id))) {
      throw new ChatError(400, 'Hãy nhập nội dung tin nhắn hoặc đính kèm file.');
    }
    if (running) {
      // Picked up automatically once the current turn finishes well.
      db.prepare('INSERT INTO chat_messages (thread_id, role, text, attachments, queued) VALUES (?, ?, ?, ?, 1)').run(
        thread.id, 'user', ownText, JSON.stringify(ownAttachments));
      return getThread(thread.id);
    }
    if (projectBusyElsewhere(thread)) throw new ChatError(409, BUSY_MSG);
    // Messages left waiting after an error or Stop go out together with this one; empty text just sends them.
    const queued = takeQueue(thread.id);
    const text = [...queued.map((m) => m.text), ownText].filter(Boolean).join('\n\n');
    const cleanAttachments = [...queued.flatMap((m) => parseAttachments(m.attachments)), ...ownAttachments];
    startTurn(thread, text, cleanAttachments);
    return getThread(thread.id);
  }

  const queuedCount = (threadId) => db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE thread_id = ? AND queued = 1').get(threadId).n;

  function takeQueue(threadId) {
    const rows = db.prepare('SELECT * FROM chat_messages WHERE thread_id = ? AND queued = 1 ORDER BY id').all(threadId);
    if (rows.length) db.prepare('DELETE FROM chat_messages WHERE thread_id = ? AND queued = 1').run(threadId);
    return rows;
  }

  function removeQueued(threadId, messageId) {
    const info = db.prepare('DELETE FROM chat_messages WHERE id = ? AND thread_id = ? AND queued = 1').run(messageId, threadId);
    if (!info.changes) throw new ChatError(404, 'Tin nhắn này không còn trong hàng chờ.');
    return getThread(threadId);
  }

  function runQueue(threadId) {
    const thread = db.prepare('SELECT * FROM chat_threads WHERE id = ?').get(threadId);
    // Busy: the queue stays and is shown, the editor sends it later.
    if (!thread || projectBusyElsewhere(thread)) return;
    const queued = takeQueue(threadId);
    if (!queued.length) return;
    startTurn(thread, queued.map((m) => m.text).filter(Boolean).join('\n\n'), queued.flatMap((m) => parseAttachments(m.attachments)));
  }

  function startTurn(thread, text, cleanAttachments) {
    const msgCount = db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE thread_id = ?').get(thread.id).n;
    const isDefaultTitle = thread.title === 'Cuộc trò chuyện mới' || (thread.project_name && thread.title === `Sửa ${thread.project_name}`);
    const nextTitle = msgCount === 0 && isDefaultTitle ? makeTitleFromMessage(text, cleanAttachments) : thread.title;

    db.prepare('INSERT INTO chat_messages (thread_id, role, text, attachments) VALUES (?, ?, ?, ?)').run(
      thread.id,
      'user',
      text,
      JSON.stringify(cleanAttachments),
    );
    db.prepare(`
      UPDATE chat_threads
      SET title = ?, status = 'running', status_label = 'Đang chuẩn bị…', error = NULL, updated_at = datetime('now')
      WHERE id = ?
    `).run(nextTitle, thread.id);

    const updatedThread = db.prepare('SELECT * FROM chat_threads WHERE id = ?').get(thread.id);
    spawnTurn(updatedThread, text, cleanAttachments, { allowRetryWithoutSession: Boolean(updatedThread.session_id) });
  }

  function spawnTurn(thread, userMessage, attachments = [], { allowRetryWithoutSession = false, forceFresh = false, reuseSnap = null, recheck = null, startedAt = Date.now() } = {}) {
    const runner = normalizeRunner(thread.runner, config.runner || 'claude');
    const bin = resolveRunnerBin(config, runner);
    const workDir = path.join(workRoot, `thread-${thread.id}`);
    const uploadsDir = uploadsDirFor(thread.id);
    fs.mkdirSync(workDir, { recursive: true });

    // Laid out like an order folder; a turn that edits its plan must end on a render of that plan.
    const buildDir = path.join(workDir, 'build');
    const buildPlan = path.join(buildDir, 'capcut', 'plan.json');
    const planBefore = recheck ? recheck.planBefore : planHash(buildPlan);

    const useSession = !forceFresh && thread.session_id ? thread.session_id : null;
    const recentHistory = !useSession
      ? db.prepare(`SELECT role, text, attachments, runner FROM chat_messages WHERE thread_id = ? AND queued = 0 ORDER BY id DESC LIMIT ${HISTORY_LIMIT + 1}`).all(thread.id).slice(1).reverse()
      : [];
    const snap = reuseSnap ?? (thread.project_path ? snapshotDraft(thread.id, thread.project_path) : null);
    // Only a resumed session can hold a stale read of the draft; a fresh prompt carries the current summary.
    const handEdited = Boolean(snap && thread.draft_hash && snap.beforeHash !== thread.draft_hash);
    const base = afterTurnDir(thread.id);
    const notes = turnNotes({
      capcutOpen: Boolean(thread.project_path && isCapcutRunning()),
      editedByHand: Boolean(useSession && handEdited),
      restored: Boolean(useSession && thread.draft_restored),
      unchanged: Boolean(useSession && snap && thread.draft_hash && !handEdited),
      learnFrom: handEdited && fs.existsSync(path.join(base, 'draft_content.json')) ? base : null,
      projectPath: thread.project_path,
      resumed: Boolean(useSession),
      built: fs.existsSync(buildPlan),
    });
    if (thread.draft_restored) db.prepare('UPDATE chat_threads SET draft_restored = 0 WHERE id = ?').run(thread.id);
    const prompt = useSession
      ? `${notes}${userMessage || '(Xem các file đính kèm bên dưới)'}${formatAttachmentPrompt(attachments, workDir)}`
      : buildFirstTurnPrompt({ thread, userMessage, attachments, config, workDir, notes, recentHistory });

    const args = buildChatArgs(runner, config, {
      projectPath: thread.project_path,
      sessionId: useSession,
      workDir,
      uploadsDir,
    });
    log.write(thread.id, 'turn_start', {
      message: userMessage,
      attachments,
      runner,
      bin,
      args,
      project_path: thread.project_path,
      session_id: useSession,
      recheck: Boolean(recheck),
      hand_edited: handEdited,
      draft_backup: snap ? path.basename(snap.backupFile) : null,
      prompt,
    });
    const isScript = bin.endsWith('.js');
    const isBatch = !isScript && process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);

    // One name per turn: a stopped turn closing late must not take the next turn's place in the queue.
    // The start time in it ranks the turn there, so a re-check keeps the turn's place.
    const heavyOwner = `chat-${thread.id}-${startedAt}`;
    let child;
    try {
      child = spawn(isScript ? process.execPath : bin, isScript ? [bin, ...args] : isBatch ? quoteShellArgs(args) : args, {
        cwd: thread.project_path && fs.existsSync(thread.project_path) ? thread.project_path : workDir,
        env: { ...childEnv([workDir, uploadsDir, SHARED_ASSETS], [workDir, uploadsDir], config.skillsDir, snap?.backupFile), ...heavyEnv(heavyOwner) },
        windowsHide: true,
        detached: process.platform !== 'win32',
        ...(isBatch ? { shell: true } : {}),
      });
    } catch (err) {
      // Some spawn failures throw instead of emitting 'error'; without this the thread stays "running" forever.
      log.write(thread.id, 'exit', { error: err.message });
      if (recheck) {
        recheck.conclude(STALE_DEMO_NOTE);
        return;
      }
      if (snap && !reuseSnap) {
        fs.rmSync(snap.backupFile, { force: true });
        fs.rmSync(inflightFile(thread.id), { force: true });
      }
      const msg = `Không khởi động được AI (${err.code || err.message}). Kiểm tra cài đặt ${runner} trên máy chủ.`;
      db.prepare("UPDATE chat_threads SET status = 'error', status_label = NULL, error = ?, updated_at = datetime('now') WHERE id = ?").run(msg, thread.id);
      emit(thread.id, 'done', { status: 'error', error: msg });
      return;
    }

    lowPriority(child);

    const runState = { child, cancelled: false, liveText: '', statusLabel: recheck ? 'Đang render lại và soát bản cuối…' : 'Đang khởi động AI…', steps: recheck?.steps ?? [] };
    activeRuns.set(thread.id, runState);
    emit(thread.id, 'state', { status: 'running', status_label: runState.statusLabel, live_text: '', steps: [...runState.steps] });

    let sessionId = thread.session_id;
    let resultText = '';
    let lastAssistantText = '';
    let sawPartialDelta = false;
    let agyStepIndex = null;
    let agyStepText = '';
    let errorText = '';
    let stderrTail = '';
    let costUsd = null;
    let finished = false;
    const stepKeyToIndex = new Map();

    const recordStep = (toolKey, label) => {
      const title = stepTitleFromLabel(label);
      if (!title || stopped || runState.cancelled || finished) return;
      if (toolKey != null && stepKeyToIndex.has(toolKey)) {
        const idx = stepKeyToIndex.get(toolKey);
        if (runState.steps[idx] === title) return;
        runState.steps[idx] = title;
      } else {
        if (runState.steps.length >= 50) return;
        if (toolKey == null && runState.steps.at(-1) === title) return;
        if (toolKey != null) stepKeyToIndex.set(toolKey, runState.steps.length);
        runState.steps.push(title);
      }
      emit(thread.id, 'steps', { steps: [...runState.steps] });
    };

    const showStatus = (label) => {
      if (!label || stopped || runState.cancelled || finished || runState.statusLabel === label) return;
      runState.statusLabel = label;
      db.prepare('UPDATE chat_threads SET status_label = ? WHERE id = ?').run(label, thread.id);
      emit(thread.id, 'status', { status_label: label });
    };
    // While its heavy work waits in line, that is what the editor needs to see, whatever else the AI does.
    let waitLabel = null;
    let ownLabel = runState.statusLabel;
    const setStatusLabel = (label) => {
      ownLabel = label || ownLabel;
      showStatus(waitLabel ?? label);
    };
    const queueWatch = watchHeavy(heavyOwner, {
      onChange: (label) => {
        waitLabel = label && `${label}…`;
        log.write(thread.id, 'queue', { waiting: label });
        showStatus(waitLabel ?? ownLabel);
      },
    });

    const appendDelta = (chunk) => {
      if (!chunk || stopped || runState.cancelled || finished) return;
      runState.liveText += chunk;
      emit(thread.id, 'delta', { delta: chunk });
    };

    const setLiveText = (fullText) => {
      if (stopped || runState.cancelled || finished) return;
      runState.liveText = fullText;
      emit(thread.id, 'replace', { live_text: fullText });
    };

    // Safety net that does not rely on the model: a broken edit, or one left half-done by an error or Stop, never stays in the project.
    let settled = false;
    const settleDraft = (keepIfValid) => {
      if (!snap || settled) return { backup: null, note: '' };
      settled = true;
      fs.rmSync(inflightFile(thread.id), { force: true });
      let backup = null;
      let note = '';
      try {
        // Whichever copy the turn wrote is now the newest one, and may not be the copy snapshotted before it.
        const draftFile = findDraftFile(thread.project_path) ?? snap.draftFile;
        const changed = fs.existsSync(draftFile) && sha256File(draftFile) !== snap.beforeHash;
        if (changed) {
          const before = new Set(draftErrors(snap.backupFile));
          const broken = draftErrors(draftFile).filter((e) => !before.has(e));
          if (keepIfValid && !broken.length) {
            backup = snap.backupFile;
          } else {
            fs.copyFileSync(snap.backupFile, draftFile);
            note = broken.length
              ? `Hệ thống đã tự khôi phục project về trước lượt này vì thay đổi làm hỏng file CapCut:\n${broken.slice(0, 5).map((e) => `- ${e}`).join('\n')}`
              : 'Lượt xử lý không hoàn tất nên hệ thống đã khôi phục project về trước lượt này.';
          }
          syncCopies(thread.project_path);
        }
        rememberDraft(thread.id, thread.project_path);
      } catch (err) {
        // Keep the backup so the editor can still undo by hand.
        return { backup: snap.backupFile, note: `Không tự kiểm tra được project sau lượt này (${err.message}). Hãy mở CapCut kiểm tra; có thể bấm Hoàn tác.` };
      }
      if (!backup) fs.rmSync(snap.backupFile, { force: true });
      return { backup, note };
    };

    // Stop: settled right away by cancel(), not when the killed process closes, which may be after a new turn began.
    runState.abort = () => {
      // The edit itself was already finished: stopping its re-check keeps it.
      if (recheck) {
        recheck.conclude(STALE_DEMO_NOTE, { editorStopped: true });
        return;
      }
      const { note } = settleDraft(false);
      log.write(thread.id, 'turn_end', { status: 'stopped', note });
      if (note) db.prepare("INSERT INTO chat_messages (thread_id, role, text) VALUES (?, 'assistant', ?)").run(thread.id, `Đã dừng. ${note}`);
    };

    const finish = (spawnErr, code) => {
      if (finished) return;
      finished = true;
      queueWatch.stop();
      log.write(thread.id, 'exit', {
        code,
        error: spawnErr?.message || errorText || null,
        stopped_by: stopped ? 'server' : runState.cancelled ? 'editor' : null,
        live_text: runState.liveText,
        steps: runState.steps,
      });
      // A turn started after Stop owns the slot now.
      if (activeRuns.get(thread.id) === runState) activeRuns.delete(thread.id);
      // Server stopping: the marker stays and the next start restores the project.
      if (stopped || runState.cancelled) return;

      // If a resumed session expired, retry once cleanly with recent conversation history.
      // The retry keeps the first snapshot: the failed run may already have touched the draft.
      if (allowRetryWithoutSession && !forceFresh && code !== 0 && /no conversation found/i.test(`${errorText}\n${stderrTail}`)) {
        db.prepare('UPDATE chat_threads SET session_id = NULL, status_label = ? WHERE id = ?').run('Đang nối lại ngữ cảnh…', thread.id);
        spawnTurn({ ...thread, session_id: null }, userMessage, attachments, { allowRetryWithoutSession: false, forceFresh: true, reuseSnap: snap, startedAt });
        return;
      }

      const failed = Boolean(spawnErr || code !== 0);
      if (recheck && (failed || errorText || !resultText)) {
        recheck.conclude(STALE_DEMO_NOTE);
        return;
      }
      if (failed) {
        const { note } = settleDraft(false);
        const msg = [spawnErr?.message || errorText || stderrTail.trim() || `AI kết thúc với mã lỗi ${code}.`, note].filter(Boolean).join('\n\n');
        db.prepare(`
          UPDATE chat_threads
          SET status = 'error', status_label = NULL, error = ?, session_id = ?, updated_at = datetime('now')
          WHERE id = ?
        `).run(msg, sessionId, thread.id);
        log.write(thread.id, 'turn_end', { status: 'error', error: msg });
        emit(thread.id, 'done', { status: 'error', error: msg });
        return;
      }

      const stale = Boolean(snap) && demoIsStale(buildDir, planBefore);
      if (stale && !recheck && sessionId) {
        const label = 'Đang render lại và soát bản cuối…';
        db.prepare('UPDATE chat_threads SET status_label = ? WHERE id = ?').run(label, thread.id);
        // draft_hash is dropped so the assistant's own edits are not taken for the editor's.
        spawnTurn({ ...thread, session_id: sessionId, draft_hash: null, draft_restored: 0 }, RECHECK_REQUEST, [], {
          reuseSnap: snap,
          startedAt,
          recheck: { planBefore, conclude, steps: runState.steps },
        });
        return;
      }
      conclude(stale ? STALE_DEMO_NOTE : '');
    };

    // Hands a finished turn back. A re-check that fails or is stopped calls the first turn's, so its work and report are kept.
    const conclude = (staleNote, { editorStopped = false } = {}) => {
      const { backup: backupToKeep, note } = settleDraft(true);
      // Read now: the editor may open CapCut and change the project while the audit runs.
      const changeNote = backupToKeep && !note && thread.project_path ? formatChangeNote(backupToKeep, thread.project_path) : '';
      const complete = (auditNote = '') => {
        if (stopped) return;
        const reply = [(resultText || runState.liveText || lastAssistantText || 'Đã hoàn thành yêu cầu.').trim(), note && `⚠️ ${note}`, staleNote, changeNote, auditNote]
          .filter(Boolean).join('\n\n');
        db.prepare(`
          INSERT INTO chat_messages (thread_id, role, text, backup_path, cost_usd, runner, steps)
          VALUES (?, 'assistant', ?, ?, ?, ?, ?)
        `).run(thread.id, reply, backupToKeep, costUsd, runner, JSON.stringify(runState.steps));
        db.prepare(`
          UPDATE chat_threads
          SET status = 'idle', status_label = NULL, error = NULL, session_id = ?, updated_at = datetime('now')
          WHERE id = ?
        `).run(sessionId, thread.id);
        log.write(thread.id, 'turn_end', { status: 'done', reply, cost_usd: costUsd, draft_changed: Boolean(backupToKeep) });
        emit(thread.id, 'done', { status: 'idle' });
        if (!editorStopped) runQueue(thread.id);
      };

      // A kept backup means the turn changed the project: check it like an order before handing it back.
      if (editorStopped || !backupToKeep || !thread.project_path) {
        complete();
        return;
      }
      const label = 'Hệ thống đang tự soát bản dựng…';
      db.prepare('UPDATE chat_threads SET status_label = ? WHERE id = ?').run(label, thread.id);
      emit(thread.id, 'status', { status_label: label });
      let audit;
      try {
        audit = auditDraft({ projectPath: thread.project_path, beforeFile: backupToKeep, outFile: path.join(workDir, 'audit_after_turn.json') });
      } catch {
        complete();
        return;
      }
      // Stop during the check cancels only the check: the turn's work is already settled and is kept.
      const auditRun = { child: audit.child, cancelled: false, liveText: runState.liveText, statusLabel: label, steps: runState.steps };
      activeRuns.set(thread.id, auditRun);
      audit.done.then((issues) => issues, () => null).then((issues) => {
        if (activeRuns.get(thread.id) === auditRun) activeRuns.delete(thread.id);
        complete(auditRun.cancelled ? '' : formatAuditNote(issues));
      });
    };

    child.on('error', (err) => finish(err, null));
    child.on('close', (code) => finish(null, code));
    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1500);
      log.write(thread.id, 'stderr', { text: chunk.toString('utf8') });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(formatRunnerInput(prompt, config, runner));

    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let ev;
      try { ev = JSON.parse(line); } catch {
        if (line.trim()) log.write(thread.id, 'stdout', { text: line });
        return;
      }
      if (!isPartial(ev)) log.write(thread.id, 'ai', { event: ev });

      if (runner === 'gemini') {
        if (ev.conversation_id) sessionId = ev.conversation_id;
        else if (ev.session_id) sessionId = ev.session_id;

        if (ev.event === 'init') {
          setStatusLabel('AI đang phân tích…');
        } else if (ev.event === 'step_update' && ev.step_update) {
          const update = ev.step_update;
          if (update.conversation_id) sessionId = update.conversation_id;
          if (update.step_type === 'tool') {
            if (update.state === 'DONE') {
              setStatusLabel('AI đang tổng hợp kết quả…');
            } else {
              const label = toolActivityLabel(update.tool_name || update.tool_info?.name, update.tool_info?.parameters);
              if (label) {
                setStatusLabel(label);
                recordStep(update.step_index != null ? `agy:${update.step_index}` : null, label);
              }
            }
          } else if (update.step_type === 'thinking' || update.step_type === 'thought' || update.thought_delta) {
            setStatusLabel('AI đang suy nghĩ…');
          } else if (update.step_type === 'agent_response') {
            if (update.step_index !== agyStepIndex) {
              if (agyStepIndex !== null && runState.liveText && !runState.liveText.endsWith('\n')) appendDelta('\n\n');
              agyStepIndex = update.step_index;
              agyStepText = '';
            }
            if (typeof update.text_delta === 'string' && update.text_delta) {
              agyStepText += update.text_delta;
              setStatusLabel('AI đang trả lời…');
              appendDelta(update.text_delta);
            }
            if (update.state === 'DONE' && agyStepText.trim()) {
              lastAssistantText = agyStepText.trim();
            }
          }
        } else if (ev.event === 'tool_use' || ev.type === 'tool_use') {
          const label = toolActivityLabel(ev.name || ev.tool_name, ev.input || ev.params);
          if (label) {
            setStatusLabel(label);
            recordStep(ev.id ? `tool:${ev.id}` : null, label);
          }
        } else if (ev.event === 'delta' && typeof ev.text === 'string') {
          setStatusLabel('AI đang trả lời…');
          appendDelta(ev.text);
        } else if (ev.event === 'result' && ev.result) {
          if (ev.result.conversation_id) sessionId = ev.result.conversation_id;
          if (typeof ev.result.total_cost_usd === 'number') costUsd = ev.result.total_cost_usd;
          if (ev.result.status === 'ERROR') errorText = ev.result.error || ev.result.response || '';
          else resultText = ev.result.response || resultText;
        }
        return;
      }

      if (ev.type === 'system' && ev.subtype === 'init') {
        if (ev.session_id) sessionId = ev.session_id;
        setStatusLabel('AI đang phân tích…');
      } else if (ev.type === 'stream_event' && ev.event) {
        const inner = ev.event;
        if (inner.type === 'content_block_start' && inner.content_block?.type === 'thinking') {
          setStatusLabel('AI đang suy nghĩ…');
        } else if (inner.type === 'content_block_start' && inner.content_block?.type === 'tool_use') {
          // Separate prose before a tool call from prose after it.
          if (runState.liveText && !runState.liveText.endsWith('\n')) appendDelta('\n\n');
          const label = toolActivityLabel(inner.content_block.name, inner.content_block.input);
          if (label) {
            setStatusLabel(label);
            recordStep(inner.content_block.id ? `claude:${inner.content_block.id}` : null, label);
          }
        } else if (inner.type === 'content_block_delta' && inner.delta?.type === 'text_delta' && inner.delta.text) {
          sawPartialDelta = true;
          setStatusLabel('AI đang trả lời…');
          appendDelta(inner.delta.text);
        }
      } else if (ev.type === 'user') {
        setStatusLabel('AI đang tổng hợp kết quả…');
      } else if (ev.type === 'assistant') {
        for (const block of ev.message?.content ?? []) {
          if (block.type === 'tool_use') {
            const label = toolActivityLabel(block.name, block.input);
            if (label) {
              setStatusLabel(label);
              recordStep(block.id ? `claude:${block.id}` : null, label);
            }
          } else if (block.type === 'text' && block.text?.trim()) {
            lastAssistantText = block.text.trim();
            setStatusLabel('AI đang trả lời…');
            if (!sawPartialDelta) setLiveText(lastAssistantText);
          }
        }
      } else if (ev.type === 'result') {
        if (ev.session_id) sessionId = ev.session_id;
        if (typeof ev.total_cost_usd === 'number') costUsd = ev.total_cost_usd;
        if (ev.is_error) errorText = ev.result || ev.errors?.join('\n') || 'AI gặp lỗi khi xử lý.';
        // A background command that ends late makes Claude answer again; that remark must not replace the report.
        else if (ev.result && !resultText.includes(ev.result)) resultText = [resultText, ev.result].filter(Boolean).join('\n\n');
      }
    });
  }

  // Regenerate the last answer, re-ask with edited text, or retry after an error. The old answer and its project change go first.
  function retryLast(id, newText) {
    const thread = db.prepare('SELECT * FROM chat_threads WHERE id = ?').get(id);
    if (!thread) throw new ChatError(404, 'Không tìm thấy cuộc trò chuyện.');
    if (thread.status === 'running' || activeRuns.has(thread.id)) throw new ChatError(409, 'AI đang trả lời, vui lòng chờ xong hoặc bấm Dừng.');
    if (projectBusyElsewhere(thread)) throw new ChatError(409, BUSY_MSG);
    const lastUser = db.prepare("SELECT * FROM chat_messages WHERE thread_id = ? AND role = 'user' AND queued = 0 ORDER BY id DESC LIMIT 1").get(thread.id);
    if (!lastUser) throw new ChatError(400, 'Chưa có tin nhắn nào để làm lại.');
    const attachments = parseAttachments(lastUser.attachments);
    const text = newText === undefined || newText === null ? lastUser.text : String(newText).trim();
    if (!text && !attachments.length) throw new ChatError(400, 'Hãy nhập nội dung tin nhắn.');
    if (text.length > 20_000) throw new ChatError(400, 'Tin nhắn quá dài.');

    const later = db.prepare('SELECT * FROM chat_messages WHERE thread_id = ? AND id > ? AND queued = 0 ORDER BY id ASC').all(thread.id, lastUser.id);
    const backup = later.find((m) => m.backup_path && !m.restored_at && fs.existsSync(m.backup_path))?.backup_path;
    if (backup) {
      if (isCapcutRunning()) throw new ChatError(409, 'CapCut đang mở. Câu trả lời trước đã sửa project, hãy đóng CapCut để hệ thống hoàn tác trước khi làm lại.');
      restoreBackup(thread, backup, 'redo');
    }
    log.write(thread.id, 'redo', { draft_restored: Boolean(backup), message_edited: text !== lastUser.text });
    for (const m of later) if (m.backup_path) fs.rmSync(m.backup_path, { force: true });
    db.prepare('DELETE FROM chat_messages WHERE thread_id = ? AND id > ? AND queued = 0').run(thread.id, lastUser.id);
    db.prepare('UPDATE chat_messages SET text = ? WHERE id = ?').run(text, lastUser.id);
    // A fresh session: the resumed one still remembers the answer being replaced.
    db.prepare(`
      UPDATE chat_threads
      SET session_id = NULL, status = 'running', status_label = 'Đang chuẩn bị…', error = NULL, updated_at = datetime('now')
      WHERE id = ?
    `).run(thread.id);
    spawnTurn(db.prepare('SELECT * FROM chat_threads WHERE id = ?').get(thread.id), text, attachments);
    return getThread(thread.id);
  }

  function undoMessage(threadId, messageId) {
    const thread = db.prepare('SELECT * FROM chat_threads WHERE id = ?').get(threadId);
    if (!thread) throw new ChatError(404, 'Không tìm thấy cuộc trò chuyện.');
    if (thread.status === 'running') throw new ChatError(409, 'AI đang chạy, hãy chờ xong trước khi hoàn tác.');
    if (projectBusyElsewhere(thread)) throw new ChatError(409, BUSY_MSG);
    if (!thread.project_path) throw new ChatError(400, 'Cuộc trò chuyện này chưa gắn project CapCut.');
    if (isCapcutRunning()) {
      throw new ChatError(409, 'CapCut đang mở. Hãy đóng CapCut trước khi hoàn tác để tránh bị ghi đè lại.');
    }

    const msg = db.prepare('SELECT * FROM chat_messages WHERE id = ? AND thread_id = ?').get(messageId, thread.id);
    if (!msg || !msg.backup_path) throw new ChatError(404, 'Tin nhắn này không có bản sao lưu để hoàn tác.');
    if (!fs.existsSync(msg.backup_path)) throw new ChatError(410, 'File sao lưu không còn tồn tại.');

    restoreBackup(thread, msg.backup_path, 'undo');

    db.prepare("UPDATE chat_messages SET restored_at = datetime('now') WHERE id = ?").run(msg.id);
    log.write(thread.id, 'undo', { message_id: msg.id, reply: msg.text });
    // The session is kept (no full prompt and history resent); the next turn is told to re-read the draft.
    db.prepare("UPDATE chat_threads SET draft_restored = 1, updated_at = datetime('now') WHERE id = ?").run(thread.id);
    return getThread(thread.id);
  }

  // Everything needed to look into a chat on another machine, without the footage.
  function supportZip(id) {
    const thread = db.prepare('SELECT * FROM chat_threads WHERE id = ?').get(id);
    if (!thread) throw new ChatError(404, 'Không tìm thấy cuộc trò chuyện.');
    const messages = db.prepare('SELECT * FROM chat_messages WHERE thread_id = ? ORDER BY id').all(thread.id)
      .map((m) => ({ ...m, steps: parseJsonArray(m.steps), attachments: parseAttachments(m.attachments) }));
    const draftFile = thread.project_path && fs.existsSync(thread.project_path) ? findDraftFile(thread.project_path) : null;
    const zip = buildSupportZip({
      info: { exported_at: new Date().toISOString(), system: systemInfo(), capcut_running: isCapcutRunning(), thread, messages },
      logFile: log.fileFor(thread.id),
      roots: {
        'chat-work': workDirFor(thread.id),
        'chat-backups': path.join(backupsRoot, `thread-${thread.id}`),
        ...(config.skillsDir ? { skills: config.skillsDir } : {}),
      },
      extraFiles: draftFile && !isEncryptedDraft(draftFile) ? { 'project/draft_content.json': draftFile } : {},
    });
    return { name: `log-chat-${thread.id}-${new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')}.zip`, zip };
  }

  function stop() {
    stopped = true;
    for (const run of activeRuns.values()) {
      run.cancelled = true;
      killTree(run.child);
    }
    activeRuns.clear();
    subscribers.clear();
  }

  // Recover threads interrupted by a previous server stop (after every helper above is defined).
  for (const t of db.prepare("SELECT * FROM chat_threads WHERE status = 'running'").all()) recoverInterrupted(t);
  db.prepare("UPDATE chat_threads SET status = 'idle', status_label = NULL WHERE status = 'running'").run();

  return {
    uploadsDirFor,
    workDirFor,
    assertThread,
    resolveAttachmentFile,
    resolveWorkFile,
    subscribe,
    listThreads,
    getThread,
    createThread,
    updateThread,
    deleteThread,
    sendMessage,
    removeQueued,
    retryLast,
    cancel,
    undoMessage,
    supportZip,
    stop,
  };
}
