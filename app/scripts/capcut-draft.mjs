#!/usr/bin/env node
// Run by the chat assistant to read and edit an existing CapCut project safely. Every edit is checked before it is saved.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { capcutRunning } from '../src/capcut.js';
import { addTracks, applyPreset, assetsText, attachFrom, checkDraft, checkMissingMedia, cloneSegment, DraftError, findDraftFile, footagePaths, footageSegments, foreignFootage, mainTrackWarnings, mediaPanel, moveTrack, readDraft, removeSegment, runBatch, setCanvas, setSpeed, setText, setTime, setTransform, setVisible, setVolume, shiftSegments, sourceProject, splitSegment, styleText, syncCopies, textPresets, timelineDiff, timelineText, writeDraft } from '../src/capcut-draft.js';
import { applySkill, BASIC_STYLE, basicStyle, getSkill } from '../src/skills.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARED_ASSETS = path.join(APP_ROOT, 'assets', 'shared');
const PREVIEW_SCRIPT = path.join(APP_ROOT, 'scripts', 'draft-preview.py');
const AUDIT_SCRIPT = path.join(APP_ROOT, 'scripts', 'draft_audit.py');
const PREP_SCRIPT = path.join(APP_ROOT, 'scripts', 'preprocess', 'run.py');
const FOOTAGE_SCRIPT = path.join(APP_ROOT, 'scripts', 'preprocess', 'footage_scan.py');
const CAPCUT_TOOL = path.join(APP_ROOT, 'scripts', 'capcut.mjs');
const SKILLKIT_DIR = path.join(APP_ROOT, 'scripts', 'skillkit');
const SKILLS_DIR = path.resolve(process.env.SKILLS_DIR || path.join(process.env.DATA_DIR || path.join(APP_ROOT, 'data'), 'skills'));
const SELF = fileURLToPath(import.meta.url);
const KEPT_MEDIA = 'ai_media';
// The tracks apply built, so --replace takes back only those and never the editor's own layers.
const APPLIED_LEDGER = 'apply_tracks.json';

function resolvePython() {
  const venvPy = path.join(APP_ROOT, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python');
  if (fs.existsSync(venvPy)) return venvPy;
  return process.platform === 'win32' ? 'python' : 'python3';
}

const HELP = `Đọc và sửa project CapCut có sẵn. <project> là thư mục project (chứa draft_content.json).
Thời gian tính bằng giây. <mã> là mã đoạn (8 ký tự đầu) lấy từ lệnh timeline.

  timeline <project> [--from s] [--to s]  Xem timeline: track, đoạn, mốc giây, chữ, file, font, màu,
                                          chuyển cảnh, animation, hiệu ứng gắn trên từng đoạn. --from/--to chỉ in
                                          các đoạn chạm khoảng giây đó (kiểm lại đúng chỗ vừa sửa).
  assets <project> [--folder "<tên>"]     Tài nguyên editor có sẵn: (1) trong project, (2) bảng Media (gồm cả ảnh,
                                          video, âm thanh và thư mục con; thêm --folder để xem chi tiết một thư mục),
                                          (3) bộ hay dùng thống kê từ các project CapCut khác, (4) preset chữ đã lưu.
  preview <project> --out <thư mục> [--at s1,s2,...] [--sheet] [--qa] [--no-safe-zone]
                                          Xuất ảnh xem trước khung hình tại các mốc giây (hoặc tự chọn mốc có chữ/cắt)
                                          kèm vạch vùng an toàn 4:5 (cho khung dọc) để soi bố cục chữ và hình.
                                          --qa: mọi nhát cắt và mọi lần chữ xuất hiện trên cả video (qa_sheet_N.jpg),
                                          như bước duyệt demo của order.
  diff <bản trước> <project>              So hai trạng thái của project (thư mục chứa file draft): dòng "-" chỉ có ở
                                          bản trước, "+" chỉ có ở bản hiện tại (đoạn cùng mã = đoạn đó bị sửa).
  check <project>                         Kiểm tra cấu trúc project và cảnh báo file video/âm thanh bị thiếu trên máy.
  canvas <project> <WxH|9:16|16:9|1:1|4:5>
                                          Đổi kích thước/tỉ lệ khung hình (ví dụ 1080x1920 hoặc 9:16).
  text <project> <mã> "<chữ mới>"         Đổi nội dung một đoạn chữ (giữ font/màu/vị trí; phụ đề tự chia lại mốc từng từ).
  style <project> <mã,mã,...|all> [--font file.ttf] [--color #RRGGBB] [--bg-color #RRGGBB] [--bg-alpha 0..1] [--size n]
                                          Đổi font/màu chữ/màu ô nền/độ mờ nền/cỡ chữ (đơn vị CapCut). "all" = mọi đoạn chữ.
  time <project> <mã> [--start s] [--dur s] [--from s]
                                          Dời/cắt đoạn. --from: giây bắt đầu lấy trong file nguồn (video/âm thanh).
  hide <project> <mã,mã,...> [--show]     Ẩn đoạn (không xoá, giữ nguyên trên timeline). Thêm --show để hiện lại.
  volume <project> <mã,mã,...> [--level n | --db n]
                                          Chỉnh âm lượng video/âm thanh (--level 0..10, 1 = mặc định, 0 = tắt tiếng;
                                          hoặc --db -6, +3).
  transform <project> <mã,mã,...> [--x n] [--y n] [--px-x px] [--px-y px] [--scale n] [--rotation deg]
                                          Đổi vị trí, phóng to, xoay (x/y hệ CapCut -1..1 hoặc px-x/px-y từ góc trên-trái).
  speed <project> <mã> <tốc độ> [--keep-dur]
                                          Đổi tốc độ phát video/âm thanh (0.1..100). Mặc định co giãn thời lượng trên
                                          timeline; --keep-dur giữ nguyên độ dài trên timeline.
  split <project> <mã> --at <giây>        Cắt đôi đoạn tại mốc giây trên timeline (giữ nguyên thuộc tính hai nửa).
  shift <project> --after <giây> --by <giây> [--track <số>] [--type <video|audio|text>]
                                          Dời hàng loạt mọi đoạn bắt đầu từ --after trở về sau thêm/bớt --by giây.
  move-track <project> <từ> <đến>         Đổi thứ tự track (track sau nằm trên track trước; ví dụ hạ adjust xuống dưới text).
  delete <project> <mã>                   Xoá một đoạn.
  clone <project> <mã mẫu> --start s [--dur s] [--text "..."] [--from <project mẫu>]
                                          Chép y nguyên một đoạn có sẵn (chữ, SFX/nhạc, sticker, hiệu ứng, B-roll) kèm
                                          font, màu, animation, hiệu ứng của nó, đặt vào mốc mới. --from: lấy mẫu từ
                                          project khác (tên project trong cùng thư mục CapCut, hoặc đường dẫn).
  transition <project> <mã đoạn> <mã mẫu> [--from <project mẫu>]
                                          Gắn chuyển cảnh của đoạn mẫu vào cuối đoạn video (thay chuyển cảnh cũ).
  animation <project> <mã đoạn> <mã mẫu> [--from <project mẫu>]
                                          Gắn bộ animation (vào/ra/lặp) của đoạn mẫu cho đoạn cùng loại (thay cái cũ).
  preset <project> <mã,mã,...|all> "<tên preset>" [--keep-position]
                                          Áp preset chữ của editor (font, màu, cỡ, viền, bóng, căn lề, giãn chữ; cả vị
                                          trí/tỉ lệ nếu preset có lưu, trừ khi --keep-position). Chữ mới theo preset:
                                          clone một đoạn chữ rồi áp preset cho đoạn vừa tạo.
  add <project> <plan.json>               Thêm track mới (text, audio, image, video B-roll) lên trên cùng.
                                          plan.json: { "font": "...ttf", "tracks": [...] } đúng định dạng track của
                                          "node capcut.mjs help" (x, y, size tính bằng px trên khung hình). Hỗ trợ
                                          sẵn map transition (vd light-leak, glare, Chói lòa 2, Blissful Flare) và
                                          animation chữ (vd fade, pop, rise, typewriter, Fade In) từ project/template.
  batch <project> <ops.json>              Chạy hàng loạt thao tác trong 1 lần ghi nguyên tử (lỗi bước nào thì không lưu).
                                          Mảng (hoặc { "ops": [...] }) gồm các object có "op" và các trường:
                                            canvas:     { op, size }
                                            text:       { op, id, text }
                                            style:      { op, id, font?, color?, bgColor?, bgAlpha?, size? }
                                            time:       { op, id, start?, dur?, from? }
                                            hide:       { op, id, show?: true|false }
                                            volume:     { op, id, level? | db? }
                                            transform:  { op, id, x?, y?, pxX?, pxY?, scale?, rotation? }
                                            speed:      { op, id, speed, keepDur? }
                                            split:      { op, id, at, as? }
                                            shift:      { op, after, by, track?, type? }
                                            move-track: { op, from, to }
                                            delete:     { op, id }
                                            clone:      { op, id, start, dur?, text?, from?, as? }
                                            transition/animation: { op, id, sample, from? }
                                            preset:     { op, id, name, keepPosition? }
                                            add:        { op, plan }
                                          clone/split hỗ trợ "as": "tên" và bước sau dùng "$tên" cho id.
  sync <project>                          Chép file draft chính sang các bản sao CapCut giữ (sau khi sửa JSON bằng tay).
  audit <project> [--from s] [--to s] [--since <file draft cũ> | --all] [--no-frames]
                                          Soát bản dựng bằng đúng bộ kiểm tra của order: khung đen, clip chồng, chữ tràn
                                          hay ra ngoài vùng an toàn, chữ quá ngắn/đọc quá nhanh, lớp va nhau, chữ chìm nền,
                                          chữ đè người nói, SFX chồng, khoảng lặng còn sót và nhịp cắt/chữ rơi vào khoảng lặng.
                                          --from/--to: chỉ soát đoạn đó (ví dụ bỏ phần mẫu phía sau).
                                          Trong một lượt chat chỉ in cảnh báo mới so với trước lượt; --all in cả cảnh báo
                                          có sẵn của project (chỉ khi editor nhờ soát cả project).

Dựng mới từ nguồn trong project (quy trình của order):
  footage <project> --work <thư mục> [--folder "<tên>"]
                                          Đọc lướt lời nói trong mọi video/âm thanh của bảng Media, ghi <thư mục>/footage.md
                                          để chọn clip trước khi prep. Mỗi file chỉ đọc một lần, mọi project dùng chung.
  prep <project> --work <thư mục> --roles <roles.json> [--skill <id>] [--glossary "..."] [--fresh]
                                          Tiền xử lý như order: Whisper kèm onset, đánh dấu vấp/lặp take, quét B-roll
                                          (độ nét, rung, ảnh lưới), plan.py mẫu của skill (--skill basic = phong cách cơ bản). roles.json:
                                          { "a": [A-roll], "v": [giọng đọc rời], "b": [B-roll] } ghi tên file hoặc đường dẫn
                                          trong bảng Media; bỏ "b" = mọi video còn lại. --fresh: làm lại khi đổi vai trò clip.
  apply <project> <plan.json> [--replace]
                                          Dựng toàn bộ plan.json (kể cả màu và hiệu ứng) vào project, chép file máy tạo
                                          (giọng đã chuẩn hoá, ảnh bìa...) vào thư mục ${KEPT_MEDIA} của project.
                                          Chỉ dùng khi timeline chưa có cảnh quay/âm thanh; logo, Adjust, chữ editor
                                          đặt sẵn được giữ nguyên. --replace gỡ đúng các track lần apply trước đã dựng.

Mọi lệnh sửa: từ chối khi CapCut đang mở, và không lưu nếu thao tác làm hỏng project.`;

const BOOL_FLAGS = new Set(['--keep-position', '--show', '--keep-dur', '--sheet', '--qa', '--no-safe-zone', '--no-frames', '--all', '--fresh', '--replace']);

function flags(args) {
  const out = {};
  const rest = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (BOOL_FLAGS.has(a)) {
      out[a.slice(2)] = true;
    } else if (a.startsWith('--') && a.includes('=')) {
      const eq = a.indexOf('=');
      out[a.slice(2, eq)] = a.slice(eq + 1);
    } else if (a.startsWith('--')) {
      out[a.slice(2)] = args[(i += 1)];
    } else {
      rest.push(a);
    }
  }
  return { out, rest };
}

// allowSkills: only a whole new edit (apply) may carry a skill's own art, as an order does; spot edits stay off it.
function edit(dir, change, { allowSkills = false } = {}) {
  // CAPCUT_DRAFT_SKIP_RUNNING exists for tests only, where no CapCut is involved.
  if (!process.env.CAPCUT_DRAFT_SKIP_RUNNING && capcutRunning()) throw new DraftError('CapCut đang mở: không sửa, vì CapCut sẽ ghi đè mất thay đổi. Nhờ editor đóng CapCut rồi chạy lại.');
  const { file, data } = readDraft(dir);
  const original = structuredClone(data);
  const before = new Set(checkDraft(data));
  const footage = footagePaths(data);
  const summary = change(data);
  keepDraftMedia(data, dir);
  const extraDirs = [SHARED_ASSETS, ...(allowSkills ? [SKILLS_DIR] : []), ...(process.env.CAPCUT_DRAFT_MEDIA_DIRS ?? '').split(path.delimiter).filter(Boolean)];
  const foreign = foreignFootage(data, footage, dir, extraDirs);
  if (foreign.length) throw new DraftError(`Không lưu: video/ảnh nằm ngoài project, bảng Media và kho dùng chung (app/assets/shared):\n${foreign.map((f) => `- ${f}`).join('\n')}\nChỉ dùng video/ảnh editor đã đưa vào project này hoặc tài nguyên dùng chung trong app/assets/shared; thiếu cảnh thì báo editor.`);
  const broken = checkDraft(data).filter((e) => !before.has(e));
  if (broken.length) throw new DraftError(`Không lưu, thao tác này làm hỏng project:\n${broken.map((e) => `- ${e}`).join('\n')}`);
  const copies = writeDraft(dir, file, data);
  console.log(`Đã lưu. ${summary}${copies.length ? ` Đồng bộ ${copies.length} bản sao.` : ''}`);
  for (const w of mainTrackWarnings(original, data)) console.log(`CẢNH BÁO: ${w} Dùng shift để dời các lớp cùng nhau, hoặc nói rõ với editor.`);
}

// Media a spot edit took from the chat's own folders (work files, editor uploads) goes when the chat is deleted:
// the project keeps a copy, the same way apply does.
function keepDraftMedia(data, dir) {
  const roots = (process.env.CAPCUT_DRAFT_KEEP_DIRS ?? '').split(path.delimiter).filter(Boolean).map((d) => path.resolve(d));
  if (!roots.length) return;
  for (const m of [...(data.materials?.videos ?? []), ...(data.materials?.audios ?? [])]) {
    if (typeof m?.path !== 'string' || !path.isAbsolute(m.path) || !fs.existsSync(m.path)) continue;
    const root = roots.find((r) => {
      const rel = path.relative(r, path.resolve(m.path));
      return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    });
    if (!root) continue;
    const target = path.join(dir, KEPT_MEDIA, path.basename(root), path.relative(root, path.resolve(m.path)));
    if (fs.statSync(target, { throwIfNoEntry: false })?.size !== fs.statSync(m.path).size) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(m.path, target);
    }
    m.path = target.replaceAll('\\', '/');
  }
}

function runPython(pyArgs, options = {}) {
  const res = spawnSync(resolvePython(), pyArgs, { stdio: 'inherit', windowsHide: true, ...options, env: { ...process.env, PYTHONUTF8: '1', ...options.env } });
  if (res.error) throw new DraftError(`Không chạy được Python (${res.error.message}).`);
  if (res.status !== 0) process.exitCode = res.status ?? 1;
  return res.status === 0;
}

const slash = (p) => String(p).replaceAll('\\', '/');

// Sources the editor put in the project: its Media panel, plus footage and sound already on the timeline.
function projectSources(dir, data) {
  const timeline = [...footagePaths(data), ...(data.materials?.audios ?? []).map((m) => m.path).filter(Boolean)]
    .map((p) => ({ file: path.resolve(dir, p.replace(/^##_draftpath_placeholder_[^#]*_##[\\/]?/, '')), type: '' }));
  const seen = new Set();
  return [...mediaPanel(dir, data).filter((m) => m.exists), ...timeline]
    .filter((m) => fs.existsSync(m.file) && !seen.has(slash(m.file).toLowerCase()) && seen.add(slash(m.file).toLowerCase()));
}

function pickSources(sources, names = [], role) {
  return names.map((name) => {
    const want = slash(name).toLowerCase();
    const hits = sources.filter((s) => slash(s.file).toLowerCase() === want || path.basename(slash(s.file)).toLowerCase() === path.basename(want));
    if (hits.length === 1) return hits[0].file;
    throw new DraftError(hits.length
      ? `"${name}" (${role}) khớp ${hits.length} file trong project, ghi đủ đường dẫn: ${hits.map((h) => h.file).join(' | ')}`
      : `Không thấy "${name}" (${role}) trong bảng Media hay timeline của project. Xem lại bằng lệnh assets.`);
  });
}

// A draft of what is said in each source, so prep runs only on the clips the video needs.
function footage(dir, out) {
  if (!out.work) throw new DraftError('footage cần --work <thư mục làm việc>.');
  const data = readDraft(dir).data;
  const plain = (s) => String(s ?? '').normalize('NFC').toLowerCase(); // macOS hands out decomposed accents
  const inFolder = (m) => !out.folder || plain(m.folder).includes(plain(out.folder));
  const panel = mediaPanel(dir, data).filter((m) => m.exists && inFolder(m)).map((m) => m.file);
  // Sound used only on the timeline is music and effects, so just its footage is added to the Media panel.
  const timeline = out.folder ? [] : footagePaths(data).map((p) => path.resolve(dir, p.replace(/^##_draftpath_placeholder_[^#]*_##[\\/]?/, '')));
  const seen = new Map();
  for (const f of [...panel, ...timeline]) {
    if (/\.(mp4|mov|m4v|webm|mkv|avi|mp3|wav|m4a|aac|ogg)$/i.test(f) && fs.existsSync(f) && !seen.has(slash(f).toLowerCase())) seen.set(slash(f).toLowerCase(), f);
  }
  if (!seen.size) throw new DraftError(`Không thấy video hay âm thanh nào${out.folder ? ` trong thư mục "${out.folder}"` : ''} của bảng Media.`);
  const work = path.resolve(out.work);
  fs.mkdirSync(work, { recursive: true });
  const list = path.join(work, 'footage_list.json');
  fs.writeFileSync(list, JSON.stringify([...seen.values()]));
  runPython([FOOTAGE_SCRIPT, list, '--out', path.join(work, 'footage.md')], {
    env: process.env.DATA_DIR ? { FOOTAGE_CACHE_DIR: path.join(path.resolve(process.env.DATA_DIR), 'footage-cache') } : {},
  });
}

// The order's preprocessing, run on the project's own sources into <work>/build, laid out like an order folder.
function prep(dir, out) {
  if (!out.work || !out.roles) throw new DraftError('prep cần --work <thư mục làm việc> và --roles <roles.json>.');
  const roles = JSON.parse(fs.readFileSync(path.resolve(out.roles), 'utf8'));
  const sources = projectSources(dir, readDraft(dir).data);
  const a = pickSources(sources, roles.a, 'A-roll');
  const v = pickSources(sources, roles.v, 'giọng đọc');
  if (!a.length && !v.length) throw new DraftError('roles.json cần ít nhất một A-roll ("a") hoặc một file giọng đọc ("v").');
  const taken = new Set([...a, ...v].map((f) => slash(f).toLowerCase()));
  const VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;
  const b = roles.b ? pickSources(sources, roles.b, 'B-roll')
    : sources.filter((s) => VIDEO.test(s.file) && s.type !== 'photo' && !taken.has(slash(s.file).toLowerCase())).map((s) => s.file);
  const skill = out.skill === BASIC_STYLE ? basicStyle() : getSkill(SKILLS_DIR, out.skill);
  if (out.skill && !skill) throw new DraftError(`Không có skill "${out.skill}" trong ${SKILLS_DIR}.`);
  const skillDir = skill?.kitDir ?? '';
  const build = path.join(path.resolve(out.work), 'build');
  if (out.fresh) fs.rmSync(build, { recursive: true, force: true });
  const workDir = path.join(build, 'work');
  for (const sub of ['work', 'capcut', 'output']) fs.mkdirSync(path.join(build, sub), { recursive: true });
  if (skill) applySkill(skill, workDir);
  const planFile = path.join(build, 'capcut', 'plan.json');
  fs.writeFileSync(path.join(workDir, 'prep_input.json'), JSON.stringify({
    order_dir: build,
    capcut_tool: CAPCUT_TOOL,
    a_roll: a,
    b_roll: b,
    voice: v,
    skill_id: out.skill || 'auto',
    skill_dir: skillDir,
    shared_assets_dir: fs.existsSync(SHARED_ASSETS) ? SHARED_ASSETS : '',
    glossary: out.glossary || '',
    whisper_model: process.env.WHISPER_MODEL || 'large-v3',
    whisper_device: process.env.WHISPER_DEVICE || 'auto',
    apply_cmd: `node "${SELF}" apply "${dir}" "${planFile}"`,
  }, null, 2));
  const skillPrep = skillDir ? path.join(skillDir, 'scripts', 'preprocess.py') : '';
  const ok = runPython([skillPrep && fs.existsSync(skillPrep) ? skillPrep : PREP_SCRIPT], {
    cwd: workDir,
    env: { CAPCUT_DRAFTS: path.join(build, 'capcut'), SKILLKIT_DIR, ...(fs.existsSync(SHARED_ASSETS) ? { SHARED_ASSETS_DIR: SHARED_ASSETS } : {}) },
  });
  if (ok) console.log(`\nĐã tiền xử lý: A-roll ${a.length}, giọng đọc ${v.length}, B-roll ${b.length}.\nĐọc ${path.join(workDir, 'prep_summary.md')} rồi làm trong ${workDir}; plan ghi ra ${planFile}.`);
}

// Files the pipeline made (mastered voice, cover stills) live in the chat's work folder, which
// goes when the chat is deleted: the project keeps its own copy so it never loses media.
function keepMedia(plan, work, dir) {
  const root = path.resolve(work);
  const dest = path.join(dir, KEPT_MEDIA);
  let copied = 0;
  const visit = (node) => {
    if (Array.isArray(node)) return node.map(visit);
    if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, visit(v)]));
    if (typeof node !== 'string' || !path.isAbsolute(node)) return node;
    const rel = path.relative(root, path.resolve(node));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !fs.statSync(node, { throwIfNoEntry: false })?.isFile()) return node;
    const target = path.join(dest, rel);
    if (fs.statSync(target, { throwIfNoEntry: false })?.size !== fs.statSync(node).size) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(node, target);
      copied += 1;
    }
    return target;
  };
  return { plan: visit(plan), copied };
}

function apply(dir, planFile, out) {
  const raw = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  // plan.json sits in <build>/capcut, so the build folder holds every file the pipeline made.
  const { plan, copied } = keepMedia(raw, path.dirname(path.dirname(planFile)), dir);
  const ledger = path.join(dir, KEPT_MEDIA, APPLIED_LEDGER);
  const prior = new Set(out.replace && fs.existsSync(ledger) ? JSON.parse(fs.readFileSync(ledger, 'utf8')).tracks ?? [] : []);
  let added = [];
  edit(dir, (d) => {
    if (out.replace) d.tracks = (d.tracks ?? []).filter((t) => !prior.has(t.id));
    if (footageSegments(d)) {
      throw new DraftError(out.replace
        ? 'Timeline còn cảnh quay/âm thanh không do apply dựng: không dựng đè. Sửa bằng các lệnh sửa lẻ.'
        : 'Timeline đã có cảnh quay hoặc âm thanh: apply chỉ dựng khi chưa có. Dựng lại bản apply trước thì thêm --replace; project có bản ráp thô hay phần mẫu thì làm theo quy trình dựng trong project có sẵn (clone từ phần mẫu).');
    }
    // The editor's set pieces (logo, Adjust, text) stay where they are, above the new edit, but hidden: the editor turns back on what they want.
    const editorTracks = [...(d.tracks ?? [])]; // copy: addTracks mutates d.tracks
    if (Array.isArray(plan.canvas) && !editorTracks.some((t) => t.segments?.length)) setCanvas(d, `${plan.canvas[0]}x${plan.canvas[1]}`);
    const before = new Set(editorTracks.map((t) => t.id));
    const n = addTracks(d, plan, undefined, { withFx: true });
    // New footage and its grade go under the editor's set pieces (a logo or text must not end up behind the A-roll);
    // new text and sound go on top. The first track is CapCut's main track (flag 0), every other video track an overlay.
    const fresh = d.tracks.filter((t) => !before.has(t.id));
    const under = fresh.filter((t) => t.type === 'video' || t.type === 'adjust' || t.type === 'effect');
    const kept = d.tracks.filter((t) => before.has(t.id) && !(t.type === 'video' && !t.segments?.length));
    d.tracks = [...under, ...kept, ...fresh.filter((t) => !under.includes(t))];
    d.tracks.forEach((t, ti) => {
      if (t.type === 'video') t.flag = ti === 0 ? 0 : 2;
      for (const seg of t.segments ?? []) seg.track_render_index = ti;
    });
    added = fresh.map((t) => t.id);
    const hidden = kept.flatMap((t) => t.segments ?? []).filter((s) => s.visible !== false);
    for (const s of hidden) s.visible = false;
    return `Đã dựng ${n} track của plan vào project${hidden.length ? `, ẩn ${hidden.length} đoạn editor đặt sẵn (vẫn trên timeline, bật lại trong CapCut)` : ''}${copied ? `, chép ${copied} file máy tạo vào ${KEPT_MEDIA}` : ''}.`;
  }, { allowSkills: true });
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  fs.writeFileSync(ledger, JSON.stringify({ tracks: added }));
}

const [command, project, ...args] = process.argv.slice(2);
const dir = project ? path.resolve(project) : null;
try {
  const { out, rest } = flags(args);
  if (command === 'timeline') console.log(timelineText(readDraft(dir).data, { from: out.from, to: out.to }));
  else if (command === 'diff') console.log(timelineDiff(readDraft(dir).data, readDraft(path.resolve(rest[0] ?? '')).data));
  else if (command === 'assets') console.log(assetsText(dir, { folder: out.folder }));
  else if (command === 'preview') {
    const draftFile = findDraftFile(dir);
    if (!draftFile) throw new DraftError(`Không thấy file draft trong ${dir}.`);
    const outDir = out.out ? path.resolve(out.out) : process.cwd();
    const pyArgs = [PREVIEW_SCRIPT, dir, '--draft', draftFile, '--out', outDir];
    if (out.at) pyArgs.push('--at', String(out.at));
    if (out.sheet || out.qa) pyArgs.push('--sheet');
    if (out.qa) pyArgs.push('--qa');
    if (out['no-safe-zone']) pyArgs.push('--no-safe-zone');
    const res = spawnSync(resolvePython(), pyArgs, {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1' },
    });
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
    if (res.status !== 0) process.exitCode = res.status ?? 1;
  } else if (command === 'audit') {
    const draftFile = out.draft ? path.resolve(out.draft) : findDraftFile(dir);
    if (!draftFile) throw new DraftError(`Không thấy file draft trong ${dir}.`);
    // Set by the chat for each turn: a small fix must not lead the assistant to "repair" what the editor already had.
    if (!out.all && out.since === undefined && process.env.CAPCUT_DRAFT_BEFORE) {
      out.since = process.env.CAPCUT_DRAFT_BEFORE;
      console.log('Chỉ in cảnh báo mới so với trước lượt này (cảnh báo có sẵn của editor đã được bỏ qua).');
    }
    const pyArgs = [AUDIT_SCRIPT, dir, '--draft', draftFile];
    for (const key of ['from', 'to', 'since', 'json']) if (out[key] !== undefined) pyArgs.push(`--${key}`, String(out[key]));
    if (out['no-frames']) pyArgs.push('--no-frames');
    runPython(pyArgs);
  } else if (command === 'footage') footage(dir, out);
  else if (command === 'prep') prep(dir, out);
  else if (command === 'apply') apply(dir, path.resolve(rest[0] ?? ''), out);
  else if (command === 'canvas') {
    edit(dir, (d) => {
      const r = setCanvas(d, rest[0]);
      return `Đã đổi khung hình sang ${r.width}x${r.height} (${r.ratio}).`;
    });
  } else if (command === 'clone') {
    const src = sourceProject(dir, out.from);
    edit(dir, (d) => {
      const r = cloneSegment(d, src, rest[0], out);
      return [`Đã thêm đoạn ${r.id} ở track ${r.track}.`, ...r.notes].join(' ');
    });
  } else if (command === 'transition' || command === 'animation') {
    const src = sourceProject(dir, out.from);
    edit(dir, (d) => attachFrom(d, src, rest[0], rest[1], command));
  } else if (command === 'preset') {
    const want = rest.slice(1).join(' ').trim().toLowerCase();
    const presets = textPresets(dir);
    const preset = presets.find((p) => p.name.toLowerCase() === want);
    if (!preset) throw new DraftError(`Không có preset "${rest.slice(1).join(' ')}". Có: ${presets.map((p) => `"${p.name}"`).join(', ') || '(chưa có preset nào)'}.`);
    edit(dir, (d) => {
      const r = applyPreset(d, rest[0], preset, { keepPosition: Boolean(out['keep-position']) });
      return [`Đã áp preset "${preset.name}" cho ${r.count} đoạn chữ.`, ...r.notes].join(' ');
    });
  } else if (command === 'check') {
    const data = readDraft(dir).data;
    const errors = checkDraft(data);
    const missing = checkMissingMedia(data, dir);
    console.log(errors.length ? `Có ${errors.length} lỗi:\n${errors.map((e) => `- ${e}`).join('\n')}` : 'Không có lỗi cấu trúc.');
    if (missing.local.length) {
      console.log(`Cảnh báo: thiếu ${missing.local.length} file cục bộ (CapCut sẽ báo Offline / câm tiếng):\n${missing.local.map((m) => `- [${m.kind}] ${m.name}: ${m.path}`).join('\n')}`);
    }
    if (missing.cache.length) {
      console.log(`Lưu ý: ${missing.cache.length} file cache CapCut chưa có sẵn trên máy (CapCut có thể tự tải lại):\n${missing.cache.map((m) => `- [${m.kind}] ${m.name}`).join('\n')}`);
    }
    if (errors.length) process.exitCode = 1;
  } else if (command === 'text') edit(dir, (d) => [`Đã đổi chữ đoạn ${rest[0]}.`, ...setText(d, rest[0], rest.slice(1).join(' '))].join(' '));
  else if (command === 'style') edit(dir, (d) => `Đã đổi kiểu ${styleText(d, rest[0], { font: out.font, color: out.color, size: out.size, bgColor: out['bg-color'], bgAlpha: out['bg-alpha'] })} đoạn chữ.`);
  else if (command === 'move-track') edit(dir, (d) => { const r = moveTrack(d, rest[0], rest[1]); return `Đã dời track ${r.type}${r.name ? ` "${r.name}"` : ''} từ vị trí ${r.from} sang ${r.to}.`; });
  else if (command === 'time') edit(dir, (d) => { setTime(d, rest[0], out); return `Đã đổi thời gian đoạn ${rest[0]}.`; });
  else if (command === 'hide') edit(dir, (d) => `Đã ${out.show ? 'hiện' : 'ẩn'} ${setVisible(d, rest[0], Boolean(out.show))} đoạn.`);
  else if (command === 'volume') edit(dir, (d) => { const r = setVolume(d, rest[0], { level: out.level, db: out.db }); return `Đã đặt âm lượng ${r.count} đoạn thành ${r.gain}.`; });
  else if (command === 'transform') edit(dir, (d) => `Đã đổi vị trí/khung hình ${setTransform(d, rest[0], { x: out.x, y: out.y, scale: out.scale, rotation: out.rotation, pxX: out['px-x'], pxY: out['px-y'] })} đoạn.`);
  else if (command === 'speed') edit(dir, (d) => { const r = setSpeed(d, rest[0], rest[1], { keepDuration: Boolean(out['keep-dur']) }); return `Đã đổi tốc độ đoạn ${r.id} thành ${r.speed}x (thời lượng ${r.durationSec}s).`; });
  else if (command === 'split') edit(dir, (d) => { const r = splitSegment(d, rest[0], out.at); return `Đã cắt đoạn ${r.leftId} thành 2 đoạn: ${r.leftId} (trái) và ${r.rightId} (phải).`; });
  else if (command === 'shift') edit(dir, (d) => `Đã dời ${shiftSegments(d, { after: out.after, by: out.by, track: out.track, type: out.type })} đoạn (${Number(out.by) > 0 ? '+' : ''}${out.by}s).`);
  else if (command === 'delete') edit(dir, (d) => { removeSegment(d, rest[0]); return `Đã xoá đoạn ${rest[0]}.`; });
  else if (command === 'add') {
    const plan = JSON.parse(fs.readFileSync(path.resolve(rest[0] ?? ''), 'utf8'));
    edit(dir, (d) => `Đã thêm ${addTracks(d, plan)} track.`);
  } else if (command === 'batch') {
    const raw = JSON.parse(fs.readFileSync(path.resolve(rest[0] ?? ''), 'utf8'));
    edit(dir, (d) => {
      const r = runBatch(d, raw, { projectDir: dir });
      return `Đã chạy ${r.count} thao tác:\n${r.log.map((l) => `  ${l}`).join('\n')}`;
    });
  } else if (command === 'sync') {
    readDraft(dir);
    const copies = syncCopies(dir);
    console.log(copies.length ? `Đã đồng bộ: ${copies.join(', ')}` : 'Các bản sao đã khớp.');
  } else console.log(HELP);
} catch (err) {
  console.error(err instanceof DraftError || err instanceof SyntaxError ? err.message : err.stack);
  process.exitCode = 1;
}
