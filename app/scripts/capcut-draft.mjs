#!/usr/bin/env node
// Run by the chat assistant to read and edit an existing CapCut project safely. Every edit is checked before it is saved.
import fs from 'node:fs';
import path from 'node:path';
import { capcutRunning } from '../src/capcut.js';
import { addTracks, applyPreset, assetsText, attachFrom, checkDraft, cloneSegment, DraftError, footagePaths, foreignFootage, readDraft, removeSegment, setText, setTime, styleText, sourceProject, syncCopies, textPresets, timelineDiff, timelineText, writeDraft } from '../src/capcut-draft.js';

const HELP = `Đọc và sửa project CapCut có sẵn. <project> là thư mục project (chứa draft_content.json).
Thời gian tính bằng giây. <mã> là mã đoạn (8 ký tự đầu) lấy từ lệnh timeline.

  timeline <project>                      Xem toàn bộ timeline: track, đoạn, mốc giây, chữ, file, font, màu,
                                          chuyển cảnh, animation, hiệu ứng gắn trên từng đoạn.
  assets <project> [--folder "<tên>"]     Tài nguyên editor có sẵn: (1) trong project, (2) bảng Media (gồm cả ảnh,
                                          video, âm thanh và thư mục con; thêm --folder để xem chi tiết một thư mục),
                                          (3) bộ hay dùng thống kê từ các project CapCut khác, (4) preset chữ đã lưu.
  diff <bản trước> <project>              So hai trạng thái của project (thư mục chứa file draft): dòng "-" chỉ có ở
                                          bản trước, "+" chỉ có ở bản hiện tại (đoạn cùng mã = đoạn đó bị sửa).
  check <project>                         Kiểm tra file project có lỗi không.
  text <project> <mã> "<chữ mới>"         Đổi nội dung một đoạn chữ (giữ font/màu/vị trí; phụ đề tự chia lại mốc từng từ).
  style <project> <mã,mã,...|all> [--font file.ttf] [--color #RRGGBB] [--size n]
                                          Đổi font/màu/cỡ chữ (cỡ theo đơn vị CapCut hiển thị). "all" = mọi đoạn chữ.
  time <project> <mã> [--start s] [--dur s] [--from s]
                                          Dời/cắt đoạn. --from: giây bắt đầu lấy trong file nguồn (video/âm thanh).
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
                                          "node capcut.mjs help" (x, y, size tính bằng px trên khung hình).
  sync <project>                          Chép file draft chính sang các bản sao CapCut giữ (sau khi sửa JSON bằng tay).

Mọi lệnh sửa: từ chối khi CapCut đang mở, và không lưu nếu thao tác làm hỏng project.`;

const BOOL_FLAGS = new Set(['--keep-position']);

function flags(args) {
  const out = {};
  const rest = [];
  for (let i = 0; i < args.length; i += 1) {
    if (BOOL_FLAGS.has(args[i])) out[args[i].slice(2)] = true;
    else if (args[i].startsWith('--')) out[args[i].slice(2)] = args[(i += 1)];
    else rest.push(args[i]);
  }
  return { out, rest };
}

function edit(dir, change) {
  // CAPCUT_DRAFT_SKIP_RUNNING exists for tests only, where no CapCut is involved.
  if (!process.env.CAPCUT_DRAFT_SKIP_RUNNING && capcutRunning()) throw new DraftError('CapCut đang mở: không sửa, vì CapCut sẽ ghi đè mất thay đổi. Nhờ editor đóng CapCut rồi chạy lại.');
  const { file, data } = readDraft(dir);
  const before = new Set(checkDraft(data));
  const footage = footagePaths(data);
  const summary = change(data);
  const extraDirs = (process.env.CAPCUT_DRAFT_MEDIA_DIRS ?? '').split(path.delimiter).filter(Boolean);
  const foreign = foreignFootage(data, footage, dir, extraDirs);
  if (foreign.length) throw new DraftError(`Không lưu: video/ảnh nằm ngoài project và bảng Media của project:\n${foreign.map((f) => `- ${f}`).join('\n')}\nChỉ dùng video/ảnh editor đã đưa vào project này; thiếu cảnh thì báo editor.`);
  const broken = checkDraft(data).filter((e) => !before.has(e));
  if (broken.length) throw new DraftError(`Không lưu, thao tác này làm hỏng project:\n${broken.map((e) => `- ${e}`).join('\n')}`);
  const copies = writeDraft(dir, file, data);
  console.log(`Đã lưu. ${summary}${copies.length ? ` Đồng bộ ${copies.length} bản sao.` : ''}`);
}

const [command, project, ...args] = process.argv.slice(2);
const dir = project ? path.resolve(project) : null;
try {
  const { out, rest } = flags(args);
  if (command === 'timeline') console.log(timelineText(readDraft(dir).data));
  else if (command === 'diff') console.log(timelineDiff(readDraft(dir).data, readDraft(path.resolve(rest[0] ?? '')).data));
  else if (command === 'assets') console.log(assetsText(dir, { folder: out.folder }));
  else if (command === 'clone') {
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
    const errors = checkDraft(readDraft(dir).data);
    console.log(errors.length ? `Có ${errors.length} lỗi:\n${errors.map((e) => `- ${e}`).join('\n')}` : 'Không có lỗi.');
    if (errors.length) process.exitCode = 1;
  } else if (command === 'text') edit(dir, (d) => [`Đã đổi chữ đoạn ${rest[0]}.`, ...setText(d, rest[0], rest.slice(1).join(' '))].join(' '));
  else if (command === 'style') edit(dir, (d) => `Đã đổi kiểu ${styleText(d, rest[0], out)} đoạn chữ.`);
  else if (command === 'time') edit(dir, (d) => { setTime(d, rest[0], out); return `Đã đổi thời gian đoạn ${rest[0]}.`; });
  else if (command === 'delete') edit(dir, (d) => { removeSegment(d, rest[0]); return `Đã xoá đoạn ${rest[0]}.`; });
  else if (command === 'add') {
    const plan = JSON.parse(fs.readFileSync(path.resolve(rest[0] ?? ''), 'utf8'));
    edit(dir, (d) => `Đã thêm ${addTracks(d, plan)} track.`);
  } else if (command === 'sync') {
    readDraft(dir);
    const copies = syncCopies(dir);
    console.log(copies.length ? `Đã đồng bộ: ${copies.join(', ')}` : 'Các bản sao đã khớp.');
  } else console.log(HELP);
} catch (err) {
  console.error(err instanceof DraftError || err instanceof SyntaxError ? err.message : err.stack);
  process.exitCode = 1;
}
