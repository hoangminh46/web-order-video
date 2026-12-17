import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { capcutRunning, sha256File } from './capcut.js';
import { checkDraft, findDraftFile, isEncryptedDraft, syncCopies } from './capcut-draft.js';
import { formatRunnerInput, normalizeRunner, quoteShellArgs, resolveRunnerBin } from './claude.js';
import { getSkill, loadSkills } from './skills.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARED_ASSETS = path.join(APP_ROOT, 'assets', 'shared');
const VENV_BIN = path.join(APP_ROOT, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin');
const SCRIPTS = path.join(APP_ROOT, 'scripts');
const DRAFT_TOOL = path.join(SCRIPTS, 'capcut-draft.mjs');
const BUILD_TOOL = path.join(SCRIPTS, 'capcut.mjs');
const HYPERFRAMES_RENDER = path.join(SCRIPTS, 'hyperframes-render.mjs');
const SKILLKIT_DIR = path.join(SCRIPTS, 'skillkit');
const MOTION_GUIDE = path.join(SKILLKIT_DIR, 'MOTION.md');
const TRANSCRIBE_TOOL = path.join(SCRIPTS, 'preprocess', 'transcribe_media.py');
const CATALOG_TOOL = path.join(SCRIPTS, 'preprocess', 'catalog_media.py');
const NOTES_SEED = path.join(APP_ROOT, 'editor-notes');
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

function childEnv(mediaDirs = []) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE')));
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  if (fs.existsSync(VENV_BIN)) env[pathKey] = [VENV_BIN, env[pathKey]].filter(Boolean).join(path.delimiter);
  env.PYTHONUTF8 = '1';
  // capcut-draft.mjs refuses footage outside the project; uploads and the assistant's renders are allowed too.
  if (mediaDirs.length) env.CAPCUT_DRAFT_MEDIA_DIRS = mediaDirs.join(path.delimiter);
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

// Editor habits per client. The assistant adds to them as it learns, so they live in the data folder; the
// app's own copies only seed files a machine does not have yet (never overwriting what it learned).
export function editorNotesDir(config) {
  const dir = path.join(config.dataDir, 'editor-notes');
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(NOTES_SEED)) fs.cpSync(NOTES_SEED, dir, { recursive: true, force: false, errorOnExist: false });
  return dir;
}

function notesList(dir) {
  return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.md')).sort().map((f) => {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const title = text.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? f;
    const hint = text.match(/^>\s*Nhận diện:\s*(.+)$/m)?.[1]?.trim();
    return `- \`${path.join(dir, f)}\`: ${title}${hint ? ` (nhận diện: ${hint})` : ''}`;
  }).join('\n');
}

// Facts that can change between turns, so they are restated on every turn, resumed or not.
function turnNotes({ capcutOpen, editedByHand, learnFrom, projectPath, notesDir, skill = null }) {
  const notes = [];
  // Repeated every turn so it holds on resumed sessions and after the editor switches skill mid-thread.
  if (skill) notes.push(`Editor đã chọn style \`${skill.id}\` (${skill.adminLabel}) cho cuộc trò chuyện này. Trước khi sửa, đọc \`${skill.skillMdPath}\`${fs.existsSync(skill.styleMdPath) ? ` và \`${skill.styleMdPath}\`` : ''} (cùng tài nguyên trong thư mục \`${skill.dir}\`) rồi áp quy chuẩn của style (font, màu, kiểu chữ và hộp chữ, vị trí, animation, chuyển cảnh, SFX, nhạc, nhịp cắt) bằng các lệnh sửa project. Ở cuộc trò chuyện này style đứng trên ghi chú của khách và \`chung.md\`; lời editor ở lượt này vẫn cao nhất. Script của skill (plan.py, finish(), \`capcut.mjs build\`) chỉ dùng cho order dựng mới: cần dữ liệu tiền xử lý và dựng lại project mới, nên KHÔNG chạy để sửa project này; chỉ đọc chúng để tra thông số. Video/ảnh vẫn chỉ lấy trong project theo quy tắc 1.`);
  if (editedByHand) notes.push('File draft CapCut đã thay đổi từ lượt trước (editor vừa sửa tay trong CapCut). Hãy đọc lại file draft trước khi trả lời hoặc sửa, đừng dựa vào nội dung bạn đã đọc trước đó.');
  if (learnFrom) notes.push(`Editor đã tự sửa project sau lượt trả lời trước của bạn: đây là dịp học thói quen của họ. Trước khi làm yêu cầu dưới đây, xem họ đã đổi gì: \`${NODE} "${DRAFT_TOOL}" diff "${learnFrom}" "${projectPath}"\` (dòng "-" là bản bạn để lại, "+" là bản editor đã sửa; cùng mã đoạn = đoạn bị sửa). Nếu thay đổi cho thấy một thói quen dùng lại được ở video khác (âm lượng, font, cỡ/vị trí chữ, độ phóng, nhịp cắt, SFX, chuyển cảnh, thứ editor ẩn hay bỏ, cảnh họ thay), ghi 1–3 dòng ngắn có ngày (dd.mm.yy) vào file ghi chú của khách đó trong \`${notesDir}\`: chưa có file thì tạo file mới cùng dạng (dòng \`# Tên khách\`, dòng \`> Nhận diện: ...\`); thói quen chung mọi khách thì ghi vào \`chung.md\`. Không ghi việc chỉ đúng cho video này (đổi nội dung chữ, sửa một lỗi riêng), không ghi trùng điều đã có; điều mới trái điều cũ thì sửa điều cũ và ghi ngày. Cuối câu trả lời, thêm 1 dòng "Đã ghi nhớ: ..." nếu bạn đã ghi.`);
  if (capcutOpen) notes.push('CapCut ĐANG MỞ trên máy editor: lượt này KHÔNG được sửa file draft hay file nào trong thư mục project (CapCut sẽ ghi đè và mất hết thay đổi). Chỉ đọc, phân tích và trả lời. Nếu editor yêu cầu sửa, hãy nói rõ bạn sẽ sửa gì và nhắc editor đóng CapCut rồi gửi lại.');
  return notes.length ? `[Ghi chú hệ thống]\n${notes.map((n) => `- ${n}`).join('\n')}\n\n` : '';
}

function buildFirstTurnPrompt({ thread, userMessage, attachments, config, workDir, notes = '', recentHistory = [] }) {
  const skills = loadSkills(config.skillsDir).filter((s) => s.enabled);
  const skillsLine = skills.length
    ? skills.map((s) => `- \`${s.id}\` (${s.adminLabel}): \`${path.join(config.skillsDir, s.id, 'SKILL.md')}\``).join('\n')
    : '(chưa có skill nào đang bật)';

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
- Xem timeline: \`${NODE} "${DRAFT_TOOL}" timeline "${thread.project_path}"\`. LUÔN chạy lệnh này trước khi trả lời về project hay sửa nó: in từng track, từng đoạn kèm mã đoạn, mốc giây, chữ, font, màu, tên file, chuyển cảnh, animation, hiệu ứng. Đừng đọc thẳng file JSON (rất dài, dễ đọc sót).
- Tài nguyên editor có sẵn: \`${NODE} "${DRAFT_TOOL}" assets "${thread.project_path}"\`. LUÔN chạy trước khi thêm chữ, SFX, nhạc, chuyển cảnh, animation, hiệu ứng: liệt kê (1) tài nguyên trong project này, (2) bảng Media gồm cả ảnh, video, âm thanh và các thư mục con trong CapCut (nếu bảng Media lớn, xem chi tiết từng thư mục bằng \`--folder "<tên thư mục>"\`), (3) bộ editor hay dùng thống kê từ các project CapCut khác trên máy, kèm mã đoạn mẫu, (4) preset chữ editor đã lưu.
- Thêm theo đúng kiểu editor: \`clone\` (chép một đoạn mẫu kèm font, màu, animation, hiệu ứng sang mốc mới, đổi chữ được; mẫu ở project khác thì thêm \`--from\`), \`transition\` (gắn chuyển cảnh của đoạn mẫu), \`animation\` (gắn animation của đoạn mẫu), \`preset\` (áp preset chữ editor đã lưu trong CapCut; chữ mới theo preset thì clone một đoạn chữ rồi áp preset).
- Sửa: \`text\` (đổi chữ), \`style\` (font/màu/cỡ, một hay nhiều đoạn hoặc all), \`time\` (dời/cắt), \`delete\` (xoá đoạn: chỉ khi editor yêu cầu xoá rõ ràng, còn lại thì ẩn theo quy tắc 6), \`add\` (thêm track chữ, âm thanh, ảnh, video B-roll từ file mới; chữ/âm thanh chỉ khi không có mẫu nào để clone). Chèn B-roll luôn dùng \`add\`, không tự viết script ghi video vào JSON (dễ sai kích thước clip quay dọc). Cú pháp đầy đủ: \`${NODE} "${DRAFT_TOOL}" help\`; định dạng track cho \`add\`: \`${NODE} "${BUILD_TOOL}" help\`. Mỗi lệnh sửa tự kiểm tra và không lưu nếu làm hỏng project, nên khi lệnh báo lỗi hãy đọc lỗi và đổi cách làm, đừng ép sửa JSON cho bằng được.
- Chỉ khi việc cần làm không lệnh nào làm được (keyframe, mask...) mới sửa thẳng \`${projectSummary.draftFile}\`: giữ nguyên mọi id và tham chiếu, đơn vị thời gian là micro giây; sửa xong chạy \`check\` rồi \`sync\` (đồng bộ các bản sao CapCut giữ).

Quy tắc bắt buộc:
1. Video và ảnh (B-roll, cảnh chèn, ảnh sản phẩm) CHỈ lấy từ project này: clip trên timeline, bảng Media (mục 1–2 của lệnh \`assets\`) và file editor đính kèm trong cuộc trò chuyện. KHÔNG tìm hay dùng video/ảnh ở thư mục khác trên máy, kể cả project CapCut khác, thư mục nguồn hay thư mục ngày phía trên; lệnh sửa sẽ từ chối file ngoài project. Thiếu cảnh phù hợp thì nói rõ và hỏi editor. SFX, nhạc, font, chuyển cảnh, animation, hiệu ứng: dùng đúng tài nguyên editor đã có, theo thứ tự: trong project này → bảng Media → preset chữ và bộ hay dùng ở project khác → kho chung của team. Không tự chọn SFX, nhạc, font, chuyển cảnh, hiệu ứng mới khi editor đã có loại tương tự; nếu phải dùng thứ editor chưa từng dùng, nói rõ trong báo cáo.
2. Không xoá hay ghi đè file video/audio gốc của editor. File tạm chỉ ghi vào thư mục làm việc.
3. Hệ thống đã sao lưu project trước lượt này (editor hoàn tác được 1 click) và tự kiểm tra sau lượt: nếu project bị hỏng, hệ thống tự khôi phục về trước lượt và báo editor.
4. Nếu editor chỉ hỏi/kiểm tra thông tin, chỉ đọc và trả lời, KHÔNG sửa.
5. Sửa xong, chạy lại \`timeline\` để tự kiểm chứng kết quả đúng ý editor trước khi báo cáo.
6. Không xoá thứ editor đã đặt trên timeline (clip ghép, PNG, preset, logo, Adjust, track ẩn, phần mẫu phía sau): muốn bỏ thì ẨN đoạn đó hoặc để âm lượng 0. Video mới dựng vào khoảng trống. Chỉ làm đúng khoảng thời gian và phần editor yêu cầu, không đụng phần khác dù nằm gần đó.
7. Khi sửa thẳng JSON để thêm video: đoạn video mới để HDR thường (\`hdr_settings\` = \`{"mode": 1, "intensity": 1.0, "nits": 1000}\`), không kế thừa HDR của clip mẫu; chép vật liệu video từ clip mẫu thì bỏ \`video_algorithm\` (nội suy khung hình), nếu không mọi clip mới sẽ phát lại file nội suy của clip mẫu.`;
  }

  const notesDir = editorNotesDir(config);
  const historyBlock = formatHistoryBlock(recentHistory);
  // macOS has no bare `python` unless the venv exists, so name the interpreter the server resolved.
  const py = `"${config.pythonBin || 'python'}"`;

  return `Bạn là Trợ lý AI biên tập video & CapCut tích hợp trong Web Order Video, ngồi cạnh hỗ trợ trực tiếp cho editor.

${projectBlock}

Công cụ media (python: ${py}; mọi file tạm ghi vào \`${workDir}\`):
- Nghe lời thoại → chữ có mốc thời gian: \`${py} "${TRANSCRIBE_TOOL}" "<file video/audio>" --out "${path.join(workDir, 'transcript.json')}"\` → danh sách câu \`{s, e, onset_s, onset_e: giây, t: chữ, w: từng từ}\`. Khi cắt giọng/lời thoại, LUÔN bám \`onset_s\` / \`onset_e\` (đã căn theo sóng âm -35 dB kèm đệm đuôi) thay vì \`s\` / \`e\` thô của Whisper (thường lệch hoặc kết thúc sớm hơn âm cuối thật); nếu cắt giữa câu, kiểm tra lại mức dB sóng âm quanh điểm cắt để chắc chắn rơi vào khoảng lặng. Dùng khi editor cần cắt giọng, làm/soát phụ đề, tìm chỗ nói câu nào đó, khớp chữ với lời, tóm tắt nội dung nói. Chạy mất từ vài chục giây đến vài phút, nên chỉ chạy khi thật cần lời thoại, và dùng lại transcript.json đã có thay vì chạy lại.
- Xem nhanh nội dung video: \`cd "${workDir}" && ${py} "${CATALOG_TOOL}" "<file hoặc thư mục video>" && ${py} "${CATALOG_TOOL}" --grids\` → \`grids/clip_NNN.jpg\`, mỗi ảnh 8 khung có ghi số giây. Đọc các ảnh này để biết video có gì; dùng khi editor hỏi về hình ảnh, chọn B-roll, hay gửi video mẫu.
- Thông số file: \`ffprobe\`; cắt/ghép/chuyển định dạng nhanh: \`ffmpeg\`.
- Tạo đoạn motion graphics (HyperFrames): khi editor yêu cầu làm đoạn hoạt họa / đồ hoạ chuyển động (kín màn hình hoặc nền trong suốt), đọc chuẩn thiết kế & kỹ thuật tại \`${MOTION_GUIDE}\`, tạo \`index.html\` trong \`${path.join(workDir, 'motion', '<ten>')}\` dùng GSAP timeline (kể cả Canvas/WebGL nhẹ nếu cần 3D), rồi xuất bằng \`${NODE} "${HYPERFRAMES_RENDER}" "<thu_muc_project>" "<file_xuat>" --mode=full|transparent --fps=30\`. Khi gắn clip nền trong suốt trực tiếp vào CapCut Desktop, đổi \`.webm\` sang ProRes 4444 \`.mov\` theo hướng dẫn trong \`MOTION.md\` và kiểm tra bằng \`ffprobe\` trước khi \`add\`.

Tài nguyên dùng chung của team:
- Kho tài nguyên chung (\`fonts\`, \`sfx\`, \`music\`): \`${SHARED_ASSETS}\`. Khi đang sửa project CapCut có sẵn, chỉ dùng kho này khi lệnh \`assets\` không có thứ cần (hoặc editor yêu cầu); khi chưa gắn project thì chọn từ đây (liệt kê thư mục để xem có gì) thay vì đoán tên file.
- Các style/skill hiện có (đọc SKILL.md khi editor muốn áp style, hoặc hỏi về quy chuẩn của style đó):
${skillsLine}

Ghi chú thói quen của editor theo từng khách (rút từ những lần editor tự sửa lại bản dựng của AI):
${notesList(notesDir)}
Trước khi sửa, dựng hay tư vấn cho một project: luôn đọc \`chung.md\`, rồi nhận ra khách qua tên project, chữ trên timeline, tên file và thư mục nguồn để đọc file ghi chú khớp với khách đó (không khớp file nào thì bỏ qua; khớp nhiều file thì chỉ dùng file khớp đúng loại sản phẩm của video). Điều trong ghi chú là thói quen đã thấy, editor dặn khác ở lượt này thì làm theo lời editor.
Khi các nguồn nói khác nhau, ưu tiên theo thứ tự: lời editor ở lượt này → ghi chú của khách → \`chung.md\` → SKILL.md của style → kho chung. Sửa project có sẵn thì theo ghi chú và tài nguyên trong project, không ép theo SKILL.md; SKILL.md là chuẩn khi editor yêu cầu dựng mới hay áp một style. Ghi chú mới chỉ ghi vào thư mục ghi chú ở trên, không bao giờ sửa file trong thư mục skill.

Kinh nghiệm dựng đúng ý editor (mọi khách):
- Hình phải đúng sản phẩm, model, khổ đang được nói tới; lấy tên đúng từ kịch bản hoặc tên file, không suy từ lời nói. Khi dựng mới (chưa gắn project CapCut), trước khi chọn B-roll hãy quét lại thư mục nguồn (cả thư mục ngày phía trên) xem có clip mới; khi đang sửa project có sẵn thì theo quy tắc 1, không quét thư mục ngoài. Thiếu cảnh đúng thì nói rõ và hỏi, đừng lấp bằng sản phẩm khác.
- Câu nào có người dẫn nói trước camera (có tiếng gốc) thì ưu tiên dùng mặt nói hơn giọng đọc rời + B-roll. Đoạn mặt đang nói giữ liền, không chèn B-roll cắt ngang trừ khi ghi chú của khách cho phép. Giọng đọc rời phủ B-roll thì tránh cảnh cận mặt đang nói (lệch khẩu hình).
- Cắt giọng video quảng cáo: bỏ khoảng lặng dài và hơi thở thừa (thường từ ~0,25–0,35 s trở lên; tránh băm khe ngắn làm cụt nhịp), luôn chừa đệm an toàn ~0,05–0,08 s sau khi sóng âm tắt hẳn để không cắt lẹm âm cuối (câu cuối video chừa ~0,10–0,15 s); bám \`onset_s\`/\`onset_e\` trong \`transcript.json\` thay vì \`s\`/\`e\` của Whisper; hình kết thúc khớp lúc giọng hết. Video kể chuyện, podcast thì giữ nhịp tự nhiên. Mọi đoạn giọng cùng một mức âm lượng.
- Whisper hay nuốt câu đọc lại và bịa chữ lạ ở cuối vùng nói: chép lời TỪNG khúc ngắn (tách theo khoảng lặng) để tìm lần đọc lại, thường giữ lần đọc sau cùng; bỏ cả lặp nghĩa (tên cửa hàng, tên mẫu nói 2 lần). Ghép xong thì chép lời cả bài để soát.
- Một bộ nhiều video: không dùng một clip cho nhiều video (trừ cảnh CTA/outro dùng chung). Nhiều thư mục có file trùng: coi trùng khi cùng tên và cùng dung lượng.
- Chữ và đồ hoạ nằm trong vùng 4:5 giữa khung dọc (y 285–1635 trên 1080x1920) vì nền tảng cắt trên/dưới. Chữ trắng trên nền sáng cần thẻ hoặc nền tối phía sau.
- File tự render (motion graphic, PNG, audio) phải kiểm bằng \`ffprobe\` trước khi gắn vào project, và không giấu lỗi của lệnh render.
- Việc chạy lâu (nhiều video, render): báo tiến độ theo checklist từng bước.

Phong cách trả lời:
- Trả lời ngắn gọn, rõ ràng bằng tiếng Việt, đúng trọng tâm như đồng nghiệp editor.
- Nếu đã sửa project CapCut, tóm tắt rõ các thay đổi cụ thể (số lượng mục đã sửa/thêm/xoá, mốc thời gian nếu có) để editor mở CapCut lên kiểm tra ngay.
${historyBlock}
${notes}Yêu cầu của editor:
${userMessage || '(Xem các file đính kèm bên dưới)'}${formatAttachmentPrompt(attachments, workDir)}`;
}

function buildChatArgs(runner, config, { projectPath, sessionId, workDir, uploadsDir }) {
  const extraDirs = [workDir];
  if (uploadsDir && fs.existsSync(uploadsDir)) extraDirs.push(uploadsDir);
  if (projectPath && fs.existsSync(projectPath)) extraDirs.push(projectPath);
  if (fs.existsSync(SHARED_ASSETS)) extraDirs.push(SHARED_ASSETS);
  if (fs.existsSync(SKILLKIT_DIR)) extraDirs.push(SKILLKIT_DIR);
  if (config.skillsDir && fs.existsSync(config.skillsDir)) extraDirs.push(config.skillsDir);
  if (config.dataDir) extraDirs.push(editorNotesDir(config));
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
  return name ? `Đang dùng ${name}…` : 'AI đang xử lý…';
}

/** The thread's chosen skill, or null when none is set or it was since disabled or removed. */
function chatSkill(config, id) {
  if (!id) return null;
  const skill = getSkill(config.skillsDir, id);
  return skill?.enabled ? skill : null;
}

function normalizeChatSkill(config, id) {
  if (id === null || id === undefined || id === '') return null;
  if (!chatSkill(config, String(id))) throw new ChatError(400, 'Skill không tồn tại hoặc đang tắt.');
  return String(id);
}

export function createChatService(db, config, { isCapcutRunning = capcutRunning } = {}) {
  // Recover threads interrupted by a previous server restart.
  db.prepare("UPDATE chat_threads SET status = 'idle', status_label = NULL WHERE status = 'running'").run();

  const activeRuns = new Map(); // threadId -> { child, cancelled, liveText, statusLabel }
  const subscribers = new Map(); // threadId -> Set<fn(event, payload)>
  let stopped = false;

  const backupsRoot = path.join(config.dataDir, 'chat-backups');
  const workRoot = path.join(config.dataDir, 'chat-work');
  const uploadsRoot = path.join(config.dataDir, 'chat-uploads');

  const uploadsDirFor = (threadId) => path.join(uploadsRoot, `thread-${Number(threadId)}`);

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
      capcut_running: Boolean(thread.project_path && isCapcutRunning()),
    };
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

  function createThread({ title, projectPath, runner, skill } = {}) {
    const resolved = resolveCapcutProject(projectPath);
    const normRunner = normalizeRunner(runner, config.runner || 'claude');
    const finalTitle = String(title ?? '').trim() || (resolved.projectName ? `Sửa ${resolved.projectName}` : 'Cuộc trò chuyện mới');
    const normSkill = normalizeChatSkill(config, skill);
    const info = db.prepare(`
      INSERT INTO chat_threads (title, project_path, project_name, runner, skill)
      VALUES (?, ?, ?, ?, ?)
    `).run(finalTitle, resolved.projectPath, resolved.projectName, normRunner, normSkill);
    return getThread(Number(info.lastInsertRowid));
  }

  function updateThread(id, { title, projectPath, runner, pinned, skill } = {}) {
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
    const nextTitle = title !== undefined && String(title).trim() ? String(title).trim().slice(0, 120) : existing.title;
    const nextPinned = pinned !== undefined ? (pinned ? 1 : 0) : existing.pinned;
    // No session reset: the skill note is sent with every turn, so the switch takes effect on the next one.
    const nextSkill = skill !== undefined ? normalizeChatSkill(config, skill) : existing.skill;
    const touchUpdated = resetSession || nextTitle !== existing.title;
    db.prepare(`
      UPDATE chat_threads
      SET title = ?, project_path = ?, project_name = ?, runner = ?, session_id = ?, pinned = ?, skill = ?,
          updated_at = ${touchUpdated ? "datetime('now')" : 'updated_at'}
      WHERE id = ?
    `).run(nextTitle, nextPath, nextName, nextRunner, resetSession ? null : existing.session_id, nextPinned, nextSkill, existing.id);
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
  }

  function cancel(id) {
    const numId = Number(id);
    const run = activeRuns.get(numId);
    if (!run) return false;
    run.cancelled = true;
    killTree(run.child);
    activeRuns.delete(numId);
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

  function snapshotDraft(threadId, projectPath) {
    const draftFile = findDraftFile(projectPath);
    if (!draftFile) return null;
    const beforeHash = sha256File(draftFile);
    const dir = path.join(backupsRoot, `thread-${threadId}`);
    fs.mkdirSync(dir, { recursive: true });
    const backupFile = path.join(dir, `${Date.now()}-${path.basename(draftFile)}`);
    fs.copyFileSync(draftFile, backupFile);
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
    const queued = takeQueue(threadId);
    if (!thread || !queued.length) return;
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
      SET title = ?, status = 'running', status_label = 'Đang khởi động AI…', error = NULL, updated_at = datetime('now')
      WHERE id = ?
    `).run(nextTitle, thread.id);

    const updatedThread = db.prepare('SELECT * FROM chat_threads WHERE id = ?').get(thread.id);
    spawnTurn(updatedThread, text, cleanAttachments, { allowRetryWithoutSession: Boolean(updatedThread.session_id) });
    return getThread(thread.id);
  }

  function spawnTurn(thread, userMessage, attachments = [], { allowRetryWithoutSession = false, forceFresh = false, reuseSnap = null } = {}) {
    const runner = normalizeRunner(thread.runner, config.runner || 'claude');
    const bin = resolveRunnerBin(config, runner);
    const workDir = path.join(workRoot, `thread-${thread.id}`);
    const uploadsDir = uploadsDirFor(thread.id);
    fs.mkdirSync(workDir, { recursive: true });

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
      learnFrom: handEdited && fs.existsSync(path.join(base, 'draft_content.json')) ? base : null,
      projectPath: thread.project_path,
      notesDir: editorNotesDir(config),
      skill: chatSkill(config, thread.skill),
    });
    const prompt = useSession
      ? `${notes}${userMessage || '(Xem các file đính kèm bên dưới)'}${formatAttachmentPrompt(attachments, workDir)}`
      : buildFirstTurnPrompt({ thread, userMessage, attachments, config, workDir, notes, recentHistory });

    const args = buildChatArgs(runner, config, {
      projectPath: thread.project_path,
      sessionId: useSession,
      workDir,
      uploadsDir,
    });
    const isScript = bin.endsWith('.js');
    const isBatch = !isScript && process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);

    let child;
    try {
      child = spawn(isScript ? process.execPath : bin, isScript ? [bin, ...args] : isBatch ? quoteShellArgs(args) : args, {
        cwd: thread.project_path && fs.existsSync(thread.project_path) ? thread.project_path : workDir,
        env: childEnv([workDir, uploadsDir]),
        windowsHide: true,
        detached: process.platform !== 'win32',
        ...(isBatch ? { shell: true } : {}),
      });
    } catch (err) {
      // Some spawn failures throw instead of emitting 'error'; without this the thread stays "running" forever.
      if (snap && !reuseSnap) fs.rmSync(snap.backupFile, { force: true });
      const msg = `Không khởi động được AI (${err.code || err.message}). Kiểm tra cài đặt ${runner} trên máy chủ.`;
      db.prepare("UPDATE chat_threads SET status = 'error', status_label = NULL, error = ?, updated_at = datetime('now') WHERE id = ?").run(msg, thread.id);
      emit(thread.id, 'done', { status: 'error', error: msg });
      return;
    }

    const runState = { child, cancelled: false, liveText: '', statusLabel: 'Đang khởi động AI…', steps: [] };
    activeRuns.set(thread.id, runState);
    emit(thread.id, 'state', { status: 'running', status_label: runState.statusLabel, live_text: '', steps: [] });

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

    const setStatusLabel = (label) => {
      if (!label || stopped || runState.cancelled || finished || runState.statusLabel === label) return;
      runState.statusLabel = label;
      db.prepare('UPDATE chat_threads SET status_label = ? WHERE id = ?').run(label, thread.id);
      emit(thread.id, 'status', { status_label: label });
    };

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
    const settleDraft = (keepIfValid) => {
      if (!snap) return { backup: null, note: '' };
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

    const finish = (spawnErr, code) => {
      if (finished) return;
      finished = true;
      activeRuns.delete(thread.id);
      if (stopped) return;

      if (runState.cancelled) {
        const { note } = settleDraft(false);
        if (note) db.prepare("INSERT INTO chat_messages (thread_id, role, text) VALUES (?, 'assistant', ?)").run(thread.id, `Đã dừng. ${note}`);
        return;
      }

      // If a resumed session expired, retry once cleanly with recent conversation history.
      // The retry keeps the first snapshot: the failed run may already have touched the draft.
      if (allowRetryWithoutSession && !forceFresh && code !== 0 && /no conversation found/i.test(`${errorText}\n${stderrTail}`)) {
        db.prepare('UPDATE chat_threads SET session_id = NULL, status_label = ? WHERE id = ?').run('Đang nối lại ngữ cảnh…', thread.id);
        spawnTurn({ ...thread, session_id: null }, userMessage, attachments, { allowRetryWithoutSession: false, forceFresh: true, reuseSnap: snap });
        return;
      }

      const failed = Boolean(spawnErr || code !== 0);
      const { backup: backupToKeep, note } = settleDraft(!failed);

      if (failed) {
        const msg = [spawnErr?.message || errorText || stderrTail.trim() || `AI kết thúc với mã lỗi ${code}.`, note].filter(Boolean).join('\n\n');
        db.prepare(`
          UPDATE chat_threads
          SET status = 'error', status_label = NULL, error = ?, session_id = ?, updated_at = datetime('now')
          WHERE id = ?
        `).run(msg, sessionId, thread.id);
        emit(thread.id, 'done', { status: 'error', error: msg });
        return;
      }

      const reply = [(resultText || runState.liveText || lastAssistantText || 'Đã hoàn thành yêu cầu.').trim(), note && `⚠️ ${note}`].filter(Boolean).join('\n\n');
      db.prepare(`
        INSERT INTO chat_messages (thread_id, role, text, backup_path, cost_usd, runner, steps)
        VALUES (?, 'assistant', ?, ?, ?, ?, ?)
      `).run(thread.id, reply, backupToKeep, costUsd, runner, JSON.stringify(runState.steps));
      db.prepare(`
        UPDATE chat_threads
        SET status = 'idle', status_label = NULL, error = NULL, session_id = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(sessionId, thread.id);
      emit(thread.id, 'done', { status: 'idle' });
      runQueue(thread.id);
    };

    child.on('error', (err) => finish(err, null));
    child.on('close', (code) => finish(null, code));
    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1500);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(formatRunnerInput(prompt, config, runner));

    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let ev;
      try { ev = JSON.parse(line); } catch { return; }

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
        else if (ev.result) resultText = ev.result;
      }
    });
  }

  // Regenerate the last answer, re-ask with edited text, or retry after an error. The old answer and its project change go first.
  function retryLast(id, newText) {
    const thread = db.prepare('SELECT * FROM chat_threads WHERE id = ?').get(id);
    if (!thread) throw new ChatError(404, 'Không tìm thấy cuộc trò chuyện.');
    if (thread.status === 'running' || activeRuns.has(thread.id)) throw new ChatError(409, 'AI đang trả lời, vui lòng chờ xong hoặc bấm Dừng.');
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
      const draftFile = findDraftFile(thread.project_path);
      if (!draftFile) throw new ChatError(404, 'Không tìm thấy file draft của project CapCut.');
      fs.copyFileSync(backup, draftFile);
      syncCopies(thread.project_path);
      rememberDraft(thread.id, thread.project_path);
    }
    for (const m of later) if (m.backup_path) fs.rmSync(m.backup_path, { force: true });
    db.prepare('DELETE FROM chat_messages WHERE thread_id = ? AND id > ? AND queued = 0').run(thread.id, lastUser.id);
    db.prepare('UPDATE chat_messages SET text = ? WHERE id = ?').run(text, lastUser.id);
    // A fresh session: the resumed one still remembers the answer being replaced.
    db.prepare(`
      UPDATE chat_threads
      SET session_id = NULL, status = 'running', status_label = 'Đang khởi động AI…', error = NULL, updated_at = datetime('now')
      WHERE id = ?
    `).run(thread.id);
    spawnTurn(db.prepare('SELECT * FROM chat_threads WHERE id = ?').get(thread.id), text, attachments);
    return getThread(thread.id);
  }

  function undoMessage(threadId, messageId) {
    const thread = db.prepare('SELECT * FROM chat_threads WHERE id = ?').get(threadId);
    if (!thread) throw new ChatError(404, 'Không tìm thấy cuộc trò chuyện.');
    if (thread.status === 'running') throw new ChatError(409, 'AI đang chạy, hãy chờ xong trước khi hoàn tác.');
    if (!thread.project_path) throw new ChatError(400, 'Cuộc trò chuyện này chưa gắn project CapCut.');
    if (isCapcutRunning()) {
      throw new ChatError(409, 'CapCut đang mở. Hãy đóng CapCut trước khi hoàn tác để tránh bị ghi đè lại.');
    }

    const msg = db.prepare('SELECT * FROM chat_messages WHERE id = ? AND thread_id = ?').get(messageId, thread.id);
    if (!msg || !msg.backup_path) throw new ChatError(404, 'Tin nhắn này không có bản sao lưu để hoàn tác.');
    if (!fs.existsSync(msg.backup_path)) throw new ChatError(410, 'File sao lưu không còn tồn tại.');

    const draftFile = findDraftFile(thread.project_path);
    if (!draftFile) throw new ChatError(404, 'Không tìm thấy file draft của project CapCut.');

    // Keep a safety copy of current state before restoring.
    const safetyFile = path.join(backupsRoot, `thread-${thread.id}`, `pre-undo-${Date.now()}-${path.basename(draftFile)}`);
    fs.mkdirSync(path.dirname(safetyFile), { recursive: true });
    fs.copyFileSync(draftFile, safetyFile);
    fs.copyFileSync(msg.backup_path, draftFile);
    syncCopies(thread.project_path);
    // An undo is not a hand edit: the next turn must not learn from it.
    rememberDraft(thread.id, thread.project_path);

    db.prepare("UPDATE chat_messages SET restored_at = datetime('now') WHERE id = ?").run(msg.id);
    // Reset session so the next turn re-reads the restored draft cleanly.
    db.prepare("UPDATE chat_threads SET session_id = NULL, updated_at = datetime('now') WHERE id = ?").run(thread.id);
    return getThread(thread.id);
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

  return {
    uploadsDirFor,
    resolveAttachmentFile,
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
    stop,
  };
}
