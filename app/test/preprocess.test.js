import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PY_WIN = path.join(APP_ROOT, '.venv', 'Scripts', 'python.exe');
const PY_POSIX = path.join(APP_ROOT, '.venv', 'bin', 'python');
const PYTHON_BIN = fs.existsSync(PY_WIN) ? PY_WIN : (fs.existsSync(PY_POSIX) ? PY_POSIX : (process.platform === 'win32' ? 'python' : 'python3'));
const PREPROCESS = path.join(APP_ROOT, 'scripts', 'preprocess');

function runPy(code) {
  const res = spawnSync(PYTHON_BIN, ['-c', `import sys\nsys.path.insert(0, ${JSON.stringify(PREPROCESS)})\n${code}`],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  return res.stdout;
}

test('speech_slips flags retakes, invented text, cut-off takes, fillers and stutters', () => {
  runPy(`
import speech_slips as ss

def seg(s, text, dur=0.3, zero_from=None):
    ws = []
    for k, w in enumerate(text.split()):
        d = 0.0 if zero_from is not None and k >= zero_from else dur
        ws.append({"w": w, "s": s, "e": s + d}); s += d
    return {"s": ws[0]["s"], "e": ws[-1]["e"], "t": text, "w": ws}

t = [
    seg(0, "Và tất nhiên rồi Nam Khánh cũng đã chuẩn bị quà"),      # 0: take later said again
    seg(5, "Hãy subscribe cho kênh La La School"),                  # 1: Whisper's classic invented line
    seg(8, "Cảm ơn các bạn đã theo dõi và hẹn gặp lại", dur=0.05),  # 2: 10 words in 0.5 s
    seg(10, "Và tháng 12 là mùa Noel", zero_from=3),                # 3: speaker stopped after "Và tháng 12"
    seg(12, "Và tất nhiên rồi Nam Khánh cũng đã chuẩn bị những món quà"),
    seg(20, "ừm thì cái cái máy này máy này xinh xinh lắm"),
    seg(30, "à em chào cả nhà"),
    seg(40, "anh à em đây"),
]
n = ss.annotate(t)
assert "TAKE LẶP" in n[0][0] and "12.00s" in n[0][0], n.get(0)
assert "BỊA LỜI" in n[1][0] and "BỊA LỜI" in n[2][0], (n.get(1), n.get(2))
assert "TAKE DỞ" in n[3][0] and "10.90s" in n[3][0] and '"Và tháng 12"' in n[3][0], n.get(3)
assert 4 not in n, n.get(4)
five = " | ".join(n[5])
assert 'TỪ ĐỆM "ừm"' in five and 'LẶP TỪ "cái"' in five and 'LẶP TỪ "máy này"' in five and "xinh" not in five, five
assert 'TỪ ĐỆM "à"' in n[6][0], n.get(6)
assert 7 not in n, n.get(7)  # "à" in the middle is a particle, not a filler
`);
});

test('remap_sources swaps stabilized files in, listing a folder file by file only when it holds one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-remap-'));
  try {
    for (const d of ['a', 'b']) fs.mkdirSync(path.join(dir, d));
    for (const f of ['a/1.mp4', 'a/2.mp4', 'b/3.mp4', '4.mov']) fs.writeFileSync(path.join(dir, f), '');
    runPy(`
import os, run
d = ${JSON.stringify(dir)}
m = {run._key(os.path.join(d, "a", "2.mp4")): "S2", run._key(os.path.join(d, "4.mov")): "S4"}
out = run.remap_sources([os.path.join(d, "a"), os.path.join(d, "b"), os.path.join(d, "4.mov")], m)
assert out == [os.path.join(d, "a", "1.mp4"), "S2", os.path.join(d, "b"), "S4"], out
`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stabilize_shaky stabilizes a shaky clip and points quality.json at the copy', { timeout: 120000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-stab-'));
  try {
    const src = path.join(dir, 'shaky.mp4');
    // A test pattern with a crop window that jumps around every frame: hand-held shake.
    const gen = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=480x320:r=30:d=2',
      '-vf', "crop=400:260:40+30*sin(n*1.7):30+25*cos(n*2.3)", '-pix_fmt', 'yuv420p', src], { encoding: 'utf8' });
    assert.equal(gen.status, 0, gen.stderr);
    fs.writeFileSync(path.join(dir, 'quality.json'), JSON.stringify([
      { f: src.replaceAll('\\', '/'), shake: 6.1, jitter: 3.2 }, { f: 'pan.mp4', shake: 6.0, jitter: 0.1 },
    ]));
    runPy(`
import json, os, run
d = ${JSON.stringify(dir)}
run.stabilize_shaky(os.path.join(d, "quality.json"), os.path.join(d, "stable"))
rows = json.load(open(os.path.join(d, "quality.json"), encoding="utf-8"))
assert rows[0]["stabilized"] and rows[0]["orig"].endswith("shaky.mp4") and "/stable/" in rows[0]["f"], rows[0]
assert run.probe_valid_media(rows[0]["f"]), rows[0]
assert "orig" not in rows[1], rows[1]
`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('preprocess spots an HDR (HLG) clip and tone-maps it to 8-bit BT.709', { timeout: 120000 }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-hdr-'));
  try {
    const src = path.join(dir, 'hlg.mp4');
    const gen = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=30:d=0.5', '-c:v', 'libx265', '-pix_fmt', 'yuv420p10le',
      '-x265-params', 'log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc', src], { encoding: 'utf8' });
    if (gen.status !== 0) return t.skip('ffmpeg has no libx265 to make an HDR sample');
    runPy(`
import os, subprocess, run
d = ${JSON.stringify(dir)}
src = os.path.join(d, "hlg.mp4")
spec = run.probe_video_spec(src)
assert spec["hdr"] and spec["transfer"] == "arib-std-b67", spec
assert run.needs_edit_proxy(spec, full=False)  # converted even with the edit proxy off
out = run.transcode_to_edit_mp4(src, os.path.join(d, "out.mp4"), [], spec["transfer"])
tags = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=pix_fmt,color_transfer",
                       "-of", "csv=p=0", out], capture_output=True, text=True).stdout.strip()
assert tags == ("yuv420p,bt709" if run.has_zscale() else "yuv420p,arib-std-b67"), tags
sdr = dict(spec, hdr=False, transfer="bt709", pix_fmt="yuv420p", codec="h264")
assert not run.needs_edit_proxy(sdr, full=False)
`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
