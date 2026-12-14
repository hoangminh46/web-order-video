// "Kiểm tra hệ thống" on the settings page: what this machine is missing to run orders, and how to fix it.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRunnerBin } from './claude.js';
import { SHARED_ASSETS } from './editor.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TRANSCRIBE_DIR = path.join(APP_ROOT, 'scripts', 'preprocess');
const IS_MAC = process.platform === 'darwin';
const REINSTALL = `Nhấp đúp ${IS_MAC ? 'Cai-dat.command' : 'Cai-dat.bat'} để cài lại (phần đã có sẽ được bỏ qua), rồi bật lại server.`;
const GB = 1024 ** 3;
// The font folders plancore.find_font searches after the assets' own fonts/ folders.
const SYSTEM_FONT_DIRS = [
  path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Windows', 'Fonts'), 'C:\\Windows\\Fonts',
  path.join(os.homedir(), 'Library', 'Fonts'), '/Library/Fonts', '/System/Library/Fonts/Supplemental', '/System/Library/Fonts',
  '/usr/share/fonts',
];

const exec = (bin, args, timeout = 20_000) => new Promise((ok) => {
  execFile(bin, args, { windowsHide: true, timeout, encoding: 'utf8', maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
    ok({ ok: !err, out: `${stdout ?? ''}${stderr ?? ''}`.trim(), err });
  });
});

const row = (label, status, detail, fix = '') => ({ label, status, detail, fix });

async function ffmpegRows() {
  const [ffmpeg, ffprobe, filters] = await Promise.all([
    exec('ffmpeg', ['-hide_banner', '-version']),
    exec('ffprobe', ['-hide_banner', '-version']),
    exec('ffmpeg', ['-hide_banner', '-filters']),
  ]);
  if (!ffmpeg.ok || !ffprobe.ok) {
    return [row('ffmpeg / ffprobe', 'error', 'Không chạy được ffmpeg hoặc ffprobe: không tách được audio, không xuất được video.', REINSTALL)];
  }
  const version = ffmpeg.out.split('\n')[0].replace(/^ffmpeg version\s+/, '').split(' ')[0];
  const missing = [
    !/\bzscale\b/.test(filters.out) && 'zscale (chuyển video HDR iPhone về màu thường: thiếu thì video HDR bị bệt màu)',
    !/\bvidstabtransform\b/.test(filters.out) && 'vidstab (chống rung: thiếu thì dùng bộ lọc dự phòng, kém hơn)',
  ].filter(Boolean);
  return [
    row('ffmpeg / ffprobe', 'ok', `Phiên bản ${version}`),
    missing.length
      ? row('Bộ lọc ffmpeg', 'warn', `Thiếu: ${missing.join('; ')}.`,
        IS_MAC ? 'Cài bản ffmpeg đầy đủ: mở Terminal chạy `brew install ffmpeg-full`.' : 'Cài bản ffmpeg đầy đủ: mở PowerShell chạy `winget install Gyan.FFmpeg`.')
      : row('Bộ lọc ffmpeg', 'ok', 'Có đủ bộ lọc chuyển màu HDR và chống rung.'),
  ];
}

async function pythonRows(pythonBin) {
  const code = [
    'import sys, json',
    `sys.path.insert(0, ${JSON.stringify(TRANSCRIBE_DIR)})`,
    'import faster_whisper, PIL, cv2, numpy, soundfile',
    'import transcribe_media as tm',
    'print(json.dumps({"py": sys.version.split()[0], "hw": tm.detect_hardware()}))',
  ].join('\n');
  const res = await exec(pythonBin, ['-c', code], 90_000);
  const info = (() => {
    try {
      return JSON.parse(res.out.split('\n').filter((l) => l.startsWith('{')).pop());
    } catch {
      return null;
    }
  })();
  if (!res.ok || !info) {
    const lib = /No module named '([^']+)'/.exec(res.out)?.[1];
    return [row('Python + Whisper', 'error',
      lib ? `Thiếu thư viện Python "${lib}": không chạy được tiền xử lý (nhận giọng nói, quét B-roll).`
        : 'Không chạy được Python của hệ thống: không chạy được tiền xử lý (nhận giọng nói, quét B-roll).',
      REINSTALL)];
  }
  const { hw } = info;
  const speed = hw.has_cuda ? row('Tăng tốc Whisper', 'ok', 'Chạy trên card đồ hoạ NVIDIA (nhanh).')
    : hw.has_mlx ? row('Tăng tốc Whisper', 'ok', 'Chạy trên chip Apple (nhanh).')
      : hw.cuda_reason ? row('Tăng tốc Whisper', 'warn', `Có card NVIDIA nhưng chưa dùng được (${hw.cuda_reason}), đang chạy bằng CPU nên nhận giọng nói chậm.`, REINSTALL)
        : row('Tăng tốc Whisper', 'ok', `Chạy bằng CPU (${hw.cpu_threads} luồng): máy không có card đồ hoạ hỗ trợ, nhận giọng nói chậm hơn.`);
  return [row('Python + Whisper', 'ok', `Python ${info.py}, đủ thư viện.`), speed];
}

function rendererRows() {
  const renderer = path.join(APP_ROOT, 'renderer', 'node_modules', '@remotion', 'renderer');
  if (!fs.existsSync(renderer)) {
    return [row('Bộ xuất video (Remotion)', 'error', 'Chưa cài bộ xuất video: không xem trước và không xuất được MP4.', REINSTALL)];
  }
  const chrome = path.join(APP_ROOT, 'renderer', 'node_modules', '.remotion', 'chrome-headless-shell');
  const hasChrome = fs.existsSync(chrome) && fs.readdirSync(chrome).length > 0;
  return [
    row('Bộ xuất video (Remotion)', 'ok', 'Đã cài.'),
    hasChrome ? row('Chromium cho xuất video', 'ok', 'Đã tải.')
      : row('Chromium cho xuất video', 'warn', 'Chưa tải. Lần xuất MP4 đầu tiên sẽ tự tải (khoảng 100 MB, cần mạng).', REINSTALL),
  ];
}

async function runnerRow(config) {
  const bin = resolveRunnerBin(config);
  const name = config.runner === 'gemini' ? 'Gemini (agy)' : 'Claude Code';
  const res = await exec(bin, ['--version']);
  return res.ok
    ? row(`AI chạy order: ${name}`, 'ok', res.out.split('\n')[0] || 'Đã cài.')
    : row(`AI chạy order: ${name}`, 'error', `Không chạy được ${name}: order không xử lý được.`,
      config.runner === 'gemini' ? 'Cài lại Gemini (agy) hoặc đặt AGY_BIN trong app/.env.' : `${REINSTALL} Lần đầu cần đăng nhập Claude một lần.`);
}

/** {skill id: first-choice fonts} read from its scripts' find_font([...]) calls and skill.json previewFont. */
export function skillFonts(skillsDir) {
  const out = {};
  for (const id of fs.existsSync(skillsDir) ? fs.readdirSync(skillsDir) : []) {
    const dir = path.join(skillsDir, id);
    let meta;
    try {
      meta = JSON.parse(fs.readFileSync(path.join(dir, 'skill.json'), 'utf8'));
    } catch {
      continue;
    }
    if (meta.enabled === false) continue;
    const fonts = new Set(meta.previewFont ? [meta.previewFont] : []);
    const scripts = path.join(dir, 'scripts');
    for (const f of fs.existsSync(scripts) ? fs.readdirSync(scripts).filter((n) => n.endsWith('.py')) : []) {
      // shortcut: reads the first name of each find_font([...]) literal; a font chosen another way is not checked.
      for (const m of fs.readFileSync(path.join(scripts, f), 'utf8').matchAll(/find_font\(\s*\[\s*["']([^"']+)["']/g)) fonts.add(m[1]);
    }
    out[id] = [...fonts];
  }
  return out;
}

export function missingFonts(skillsDir, sharedFonts = path.join(SHARED_ASSETS, 'fonts')) {
  const listing = new Map();
  const names = (d) => {
    if (!listing.has(d)) listing.set(d, new Set(fs.existsSync(d) ? fs.readdirSync(d).map((n) => n.toLowerCase()) : []));
    return listing.get(d);
  };
  const missing = [];
  for (const [id, fonts] of Object.entries(skillFonts(skillsDir))) {
    const dirs = [path.join(skillsDir, id, 'assets', 'fonts'), sharedFonts, ...SYSTEM_FONT_DIRS];
    for (const font of fonts) if (!dirs.some((d) => names(d).has(font.toLowerCase()))) missing.push(`${id}: ${font}`);
  }
  return missing;
}

function fontRow(skillsDir) {
  const missing = missingFonts(skillsDir);
  return missing.length
    ? row('Font chữ của các style', 'warn', `Thiếu ${missing.length} font, video sẽ dùng font thay thế: ${missing.join(', ')}.`,
      `Chép file font vào thư mục ${path.join(SHARED_ASSETS, 'fonts')}.`)
    : row('Font chữ của các style', 'ok', 'Đủ font cho mọi style đang bật.');
}

function diskRow(dataDir) {
  let free;
  try {
    const s = fs.statfsSync(dataDir);
    free = s.bavail * s.bsize;
  } catch {
    return row('Dung lượng ổ đĩa', 'warn', 'Không đọc được dung lượng trống.');
  }
  const detail = `Còn trống ${(free / GB).toFixed(1)} GB ở ổ chứa dữ liệu (${dataDir}).`;
  const fix = 'Xoá bớt order cũ không cần nữa, hoặc dọn ổ đĩa. Mỗi order có thể chiếm vài GB.';
  if (free < 5 * GB) return row('Dung lượng ổ đĩa', 'error', `${detail} Quá ít: order có thể lỗi giữa chừng.`, fix);
  if (free < 20 * GB) return row('Dung lượng ổ đĩa', 'warn', `${detail} Sắp đầy.`, fix);
  return row('Dung lượng ổ đĩa', 'ok', detail);
}

function hyperframesRow() {
  const bin = path.join(APP_ROOT, 'node_modules', 'hyperframes', 'bin', 'hyperframes.mjs');
  return fs.existsSync(bin)
    ? row('Hoạt họa AI (HyperFrames)', 'ok', 'Đã cài, tạo được clip motion graphics (kín màn hình & nền trong suốt).')
    : row('Hoạt họa AI (HyperFrames)', 'warn', 'Chưa cài HyperFrames: không tạo được clip motion graphics AI.', REINSTALL);
}

export async function checkSystem(config) {
  const [ff, py, runner] = await Promise.all([ffmpegRows(), pythonRows(config.pythonBin), runnerRow(config)]);
  return [
    ...ff,
    ...py,
    ...rendererRows(),
    hyperframesRow(),
    runner,
    fontRow(config.skillsDir),
    diskRow(config.dataDir),
    config.capcutDrafts
      ? row('CapCut (tuỳ chọn)', 'ok', 'Đã có CapCut, xuất được project CapCut.')
      : row('CapCut (tuỳ chọn)', 'info', 'Chưa thấy CapCut. Vẫn sửa và xuất MP4 trên web bình thường; muốn xuất project CapCut thì cài và mở CapCut một lần rồi bật lại server.'),
  ];
}
