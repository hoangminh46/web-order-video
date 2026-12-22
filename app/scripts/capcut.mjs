#!/usr/bin/env node
// Run by Claude during an order. Writes only to the order's staging folder; the server installs it into CapCut later.
import fs from 'node:fs';
import path from 'node:path';
import { buildDraft, buildStage, planWarnings, seedPlan, stageDraft, templateCapabilities } from '../src/capcut.js';
import { TEXT_ANIMS, TEXT_LOOPS, TRANSITIONS } from '../renderer/src/registry.ts';

function helpText(tplPath = null) {
  const caps = templateCapabilities(tplPath);
  return `Xuất project CapCut, mỗi element là một lớp riêng.

  node capcut.mjs build <thư mục capcut>/plan.json
      Kiểm tra plan và dựng project trong chính thư mục chứa plan. Sửa plan rồi chạy lại đến khi hết lỗi.

  node capcut.mjs help [đường/dẫn/tpl.json]
      Xem hướng dẫn và danh sách animation/transition khả dụng (gồm cả từ tpl.json của skill nếu truyền vào).

  node capcut.mjs seed <thư mục capcut> <video A-roll> [video tiếp theo...] [--canvas rộngxcao]
      Tạo project chỉ có các clip A-roll nối tiếp nhau, tên "order", cho skill tự ghi project
      (haisanvanlee, dailychitrang, editpovbyntran, editannspa, editgdttnamkhanh, editquahd, edityonomi). Khung hình mặc định theo clip đầu.

plan.json (thời gian tính bằng giây, x y và size tính bằng px trên khung hình, gốc (0,0) ở góc trên-trái):
{
  "canvas": [1080, 1920],
  "template": "(tuỳ chọn) đường dẫn tuyệt đối tới tpl.json (chung: assets/shared/capcut/tpl.json)",
  "grade": "(tuỳ chọn) true hoặc { \"contrast\": 0.12, \"saturation\": 0.04 } (cần template)",
  "font": "đường dẫn .ttf hoặc .otf dùng cho mọi chữ, bắt buộc nếu item chữ không tự có font",
  "tracks": [ ... xếp từ lớp dưới lên lớp trên ... ]
}

Track: { "type": "video|image|text|audio", "name": "Tên hiện trên timeline", "items": [ ... ] }
Các item trong một track không được chồng thời gian; chồng thì tách sang track khác.

video: { "file", "at", "dur", "from": giây trong file nguồn, "speed", "volume", "x", "y", "scale": 1 là phủ kín khung (video ngang cũng vậy; CapCut được tự đổi), "opacity", "keyframes",
         "transition": "Tên transition" hoặc { "name", "dur" }, "grade": true|{...} }
image: { "file": PNG nền trong, "at", "dur", "x", "y", "width": px khi scale 1, "scale", "opacity", "keyframes" }
text:  { "text", "at", "dur", "x", "y", "size": px, "color": "#RRGGBB", "font": đường dẫn .ttf, "align": "left|center|right",
         "tracking", "italic": true (nghiêng 10°), "stroke": { "color", "width" }, "bg": true|{ "color", "alpha", "radius" }, "shadow": false|0.45|{ "alpha", "color" },
         "opacity", "in": tên animation, "out": tên animation, "loop": tên animation, "keyframes",
         "runs": [{ "text", "color", "size", "font" }] để tô màu/đổi font/đổi cỡ từng đoạn, thay cho "text" }
audio: { "file", "at", "dur", "from", "speed", "volume": 1 là 0 dB, "fadeIn", "fadeOut" }; thêm "music": true ở track nhạc nền.

keyframes: { "x": [[giây trong đoạn, giá trị px], ...], "y": [...], "scale": [...], "opacity": [...] } (chữ không có opacity).

Animation có sẵn cho chữ (${caps.animations.length}):
${caps.animations.join(', ')}
${caps.transitions.length ? `\nTransition có sẵn (${caps.transitions.length}):\n${caps.transitions.join(', ')}\n` : ''}${caps.effects.length ? `\nHiệu ứng video CapCut có sẵn (${caps.effects.length}), khai báo ở cấp plan: "effects": [{ "name", "at", "dur" }] (chỉ có trong project CapCut, video xem trên web không có):\n${caps.effects.join(', ')}\n` : ''}
Hiệu ứng riêng của hệ thống (dùng được trong plan; khi xuất CapCut tự đổi sang hiệu ứng CapCut gần nhất):
  in/out: ${Object.keys(TEXT_ANIMS).join(', ')}
  loop: ${Object.keys(TEXT_LOOPS).join(', ')}
  transition: ${Object.keys(TRANSITIONS).join(', ')}
`;
}

const [command, ...args] = process.argv.slice(2);

if (command === 'build') {
  const { errors, plan, draft, dropped } = buildStage(path.resolve(args[0] ?? ''));
  if (errors.length) {
    console.error(`Plan có ${errors.length} lỗi:\n${errors.map((e) => `- ${e}`).join('\n')}`);
    process.exit(1);
  }
  const counts = plan.tracks.map((t) => `${t.name || t.type}: ${t.items.length}`).join(', ');
  console.log(`Đã dựng project: ${(draft.duration / 1e6).toFixed(2)}s, ${plan.tracks.length} track (${counts}).`);
  for (const warning of planWarnings(plan)) console.log(`Cảnh báo: ${warning}`);
  if (dropped.length) console.log(`Cảnh báo: CapCut không có hiệu ứng gần với ${dropped.join(', ')}, project CapCut sẽ không có các hiệu ứng này (video xuất trên web vẫn có).`);
} else if (command === 'seed') {
  const canvasAt = args.indexOf('--canvas');
  const canvas = canvasAt === -1 ? null : args[canvasAt + 1].split('x').map(Number);
  const [dir, ...videos] = canvasAt === -1 ? args : args.toSpliced(canvasAt, 2);
  const plan = seedPlan(videos, canvas);
  const draft = buildDraft(plan);
  stageDraft(path.resolve(dir), draft);
  console.log(`Đã tạo project "order" (${plan.canvas.join('x')}, ${videos.length} clip, ${(draft.duration / 1e6).toFixed(2)}s).`);
} else {
  const tplArg = command === 'help' && args[0] && fs.existsSync(args[0]) ? path.resolve(args[0]) : null;
  console.log(helpText(tplArg));
}
