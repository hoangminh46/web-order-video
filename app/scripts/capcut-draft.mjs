#!/usr/bin/env node
// Run by the chat assistant to read and edit an existing CapCut project safely. Every edit is checked before it is saved.
import fs from 'node:fs';
import path from 'node:path';
import { capcutRunning } from '../src/capcut.js';
import { addTracks, checkDraft, DraftError, readDraft, removeSegment, setText, setTime, styleText, syncCopies, timelineText, writeDraft } from '../src/capcut-draft.js';

const HELP = `Đọc và sửa project CapCut có sẵn. <project> là thư mục project (chứa draft_content.json).
Thời gian tính bằng giây. <mã> là mã đoạn (8 ký tự đầu) lấy từ lệnh timeline.

  timeline <project>                      Xem toàn bộ timeline: track, đoạn, mốc giây, chữ, file, font, màu.
  check <project>                         Kiểm tra file project có lỗi không.
  text <project> <mã> "<chữ mới>"         Đổi nội dung một đoạn chữ (giữ font/màu/vị trí; phụ đề tự chia lại mốc từng từ).
  style <project> <mã,mã,...|all> [--font file.ttf] [--color #RRGGBB] [--size n]
                                          Đổi font/màu/cỡ chữ (cỡ theo đơn vị CapCut hiển thị). "all" = mọi đoạn chữ.
  time <project> <mã> [--start s] [--dur s] [--from s]
                                          Dời/cắt đoạn. --from: giây bắt đầu lấy trong file nguồn (video/âm thanh).
  delete <project> <mã>                   Xoá một đoạn.
  add <project> <plan.json>               Thêm track mới (text, audio, image) lên trên cùng.
                                          plan.json: { "font": "...ttf", "tracks": [...] } đúng định dạng track của
                                          "node capcut.mjs help" (x, y, size tính bằng px trên khung hình).
  sync <project>                          Chép file draft chính sang các bản sao CapCut giữ (sau khi sửa JSON bằng tay).

Mọi lệnh sửa: từ chối khi CapCut đang mở, và không lưu nếu thao tác làm hỏng project.`;

function flags(args) {
  const out = {};
  const rest = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i].startsWith('--')) out[args[i].slice(2)] = args[(i += 1)];
    else rest.push(args[i]);
  }
  return { out, rest };
}

function edit(dir, change) {
  // CAPCUT_DRAFT_SKIP_RUNNING exists for tests only, where no CapCut is involved.
  if (!process.env.CAPCUT_DRAFT_SKIP_RUNNING && capcutRunning()) throw new DraftError('CapCut đang mở: không sửa, vì CapCut sẽ ghi đè mất thay đổi. Nhờ editor đóng CapCut rồi chạy lại.');
  const { file, data } = readDraft(dir);
  const before = new Set(checkDraft(data));
  const summary = change(data);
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
  else if (command === 'check') {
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
