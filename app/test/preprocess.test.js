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

test('preprocess leaves uploads alone: 4K footage is catalogued from the source and nothing is written beside it', { timeout: 120000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-prep-'));
  try {
    const input = path.join(dir, 'input');
    const work = path.join(dir, 'work');
    for (const d of [input, work, path.join(dir, 'capcut')]) fs.mkdirSync(d);
    const src = path.join(input, 'uhd.mp4');
    const gen = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=2160x3840:r=30:d=2', '-pix_fmt', 'yuv420p', src], { encoding: 'utf8' });
    assert.equal(gen.status, 0, gen.stderr);
    const before = fs.readFileSync(src);
    // No sound: Whisper is not needed.
    fs.writeFileSync(path.join(work, 'prep_input.json'), JSON.stringify({ order_dir: dir, capcut_tool: path.join(APP_ROOT, 'scripts', 'capcut.mjs'), a_roll: [src], b_roll: [src], voice: [] }));
    const res = spawnSync(PYTHON_BIN, [path.join(PREPROCESS, 'run.py')], { cwd: work, encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.match(res.stdout, /PREPROCESS_DONE/);
    assert.deepEqual(fs.readdirSync(input), ['uhd.mp4']);
    assert.deepEqual(fs.readFileSync(src), before);
    const norm = (f) => path.resolve(f).toLowerCase();
    assert.equal(norm(JSON.parse(fs.readFileSync(path.join(work, 'clips.json'), 'utf8'))[0].path), norm(src));
    assert.equal(norm(JSON.parse(fs.readFileSync(path.join(work, 'broll', 'catalog.json'), 'utf8'))[0].path), norm(src));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A-roll clips in different formats keep their exact place on the raw clock', { timeout: 120000 }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-mixed-'));
  try {
    const work = path.join(dir, 'work');
    for (const d of [work, path.join(dir, 'capcut')]) fs.mkdirSync(d);
    const [a, b] = [path.join(dir, 'a.mp4'), path.join(dir, 'b.mov')];
    const make = (args) => spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', ...args], { encoding: 'utf8', windowsHide: true });
    assert.equal(make(['-i', 'color=red:s=360x640:r=30:d=5', '-f', 'lavfi', '-i', 'sine=d=5:r=48000', '-pix_fmt', 'yuv420p', a]).status, 0);
    if (make(['-i', 'color=blue:s=640x360:r=30:d=5', '-f', 'lavfi', '-i', 'sine=d=5:r=44100', '-c:v', 'libx265', '-x265-params', 'log-level=error', '-pix_fmt', 'yuv420p10le', b]).status !== 0) return t.skip('ffmpeg has no libx265');
    fs.writeFileSync(path.join(work, 'transcript.json'), '[]'); // Whisper is not what is tested
    fs.writeFileSync(path.join(work, 'prep_input.json'), JSON.stringify({ order_dir: dir, capcut_tool: path.join(APP_ROOT, 'scripts', 'capcut.mjs'), a_roll: [a, b] }));
    const res = spawnSync(PYTHON_BIN, [path.join(PREPROCESS, 'run.py')], { cwd: work, encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.match(res.stdout, /PREPROCESS_DONE/);
    runPy(`
import json, os, wave
from PIL import Image
w = ${JSON.stringify(work)}
clips = json.load(open(os.path.join(w, "clips.json"), encoding="utf-8"))
a = wave.open(os.path.join(w, "audio.wav"))
assert abs(a.getnframes() / a.getframerate() - sum(c["dur"] for c in clips)) < 0.05, (a.getnframes() / a.getframerate(), clips)
names = sorted(os.listdir(os.path.join(w, "frames")))
assert len(names) in (5, 6), names
reds = [(lambda p: p[0] > p[2])(Image.open(os.path.join(w, "frames", n)).convert("RGB").getpixel((50, 50))) for n in names[:5]]
assert reds == [True, True, True, False, False], reds  # 0s 2s 4s | 6s 8s
`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('quality_media suggests sharp spans, reports hard cuts and action, and pairs clips of the same scene', { timeout: 120000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-quality-'));
  try {
    const make = (name, graph) => {
      const res = spawnSync('ffmpeg', ['-v', 'error', '-y', '-filter_complex', graph, '-map', '[v]', '-pix_fmt', 'yuv420p', path.join(dir, name)], { encoding: 'utf8', windowsHide: true });
      assert.equal(res.status, 0, res.stderr);
    };
    const still = (d, src = 'testsrc') => `${src}=s=360x640:r=30:d=${d},select='eq(n,0)',loop=-1:1,trim=duration=${d},setpts=N/30/TB`;
    make('a_blur.mp4', `${still(8)},gblur=sigma=12:enable='lt(t,4)'[v]`); // out of focus until 4 s
    make('b_cut.mp4', `${still(3)}[x];${still(3, 'rgbtestsrc')}[y];[x][y]concat=n=2[v]`); // edited footage: a cut at 3 s
    make('c_hand.mp4', `${still(8)}[bg];color=black:s=150x560:r=30:d=8[h];[bg][h]overlay=x='if(between(t,4,6),(t-4)*300-150,-200)':y=40[v]`);
    make('d_short.mp4', `${still(1, 'smptebars')}[v]`);
    fs.writeFileSync(path.join(dir, 'e_bad.mp4'), 'not a video');
    runPy(`
import os
os.chdir(${JSON.stringify(dir)})
import quality_media as q
r = {os.path.basename(x["f"])[0]: x for x in q.analyze_quality(["."])}
assert sorted(r) == ["a", "b", "c", "d"], sorted(r)
assert r["a"]["best"] and all(s >= 3.9 for s, _ in r["a"]["best"]) and not r["a"]["cuts"], r["a"]
assert len(r["b"]["cuts"]) == 1 and abs(r["b"]["cuts"][0] - 3) < 0.1, r["b"]
assert r["b"]["best"] and all(b <= 3.05 or a >= 2.95 for a, b in r["b"]["best"]), r["b"]
assert len(r["c"]["action"]) == 1 and 3.4 <= r["c"]["action"][0][0] <= 4.6 and 5 <= r["c"]["action"][0][1] <= 6.6, r["c"]
assert not r["c"]["cuts"] and not r["a"]["action"], (r["c"], r["a"])
assert r["d"]["best"] == [] and "same" not in r["d"], r["d"]
assert sum("same" in r[k] for k in "abc") == 2, r  # three takes of one picture: two point at the sharpest

# Long footage is read in pieces and still gives spans that stay inside one piece.
q.FULL_READ, q.PIECES, q.PIECE = 5, 2, 3.0
dur, s, _ = q.read_samples("c_hand.mp4")
assert abs(dur - 8) < 0.1 and s[0]["t"] < 0.1 and s[-1]["t"] > 6 and not [x for x in s if 3.1 < x["t"] < 4.3], [x["t"] for x in s]
assert all(b - a <= 2.6 for a, b in q.best_spans(s, dur))
`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('footage_scan reads each clip once, skips silence, keeps clip time and survives an unreadable clip', { timeout: 120000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-scan-'));
  try {
    runPy(`
import os, shutil
base = ${JSON.stringify(dir)}
os.environ["FOOTAGE_CACHE_DIR"] = os.path.join(base, "cache")
os.environ["HEAVY_QUEUE_DIR"] = os.path.join(base, "queue")
import numpy as np, soundfile as sf
import footage_scan as f

# Speech at 2-3 s and 5-6 s: 0.5 s into the joined speech is 2.5 s in the clip, 1.5 s is 5.5 s.
chunks = [(2 * f.SR, 3 * f.SR), (5 * f.SR, 6 * f.SR)]
assert [f.original_time(t, chunks) for t in (0.5, 1.5, 9)] == [2.5, 5.5, 6.0]

talk, quiet, bad = (os.path.join(base, n) for n in ("talk.wav", "quiet.wav", "bad.mov"))
sf.write(talk, np.random.default_rng(1).normal(0, 0.1, 7 * f.SR).astype("float32"), f.SR)
sf.write(quiet, np.zeros(f.SR, "float32"), f.SR)
open(bad, "w").write("not a video")
real = f.speech_chunks
f.speech_chunks = lambda audio: chunks if len(audio) == 7 * f.SR else real(audio)
calls = []
def read(audio):
    calls.append(len(audio))
    return [(0.0, 0.5, " câu một "), (1.2, 2.0, "câu hai")]

first = f.scan([talk, quiet, bad], read)
assert calls == [2 * f.SR], calls
assert first[talk]["lines"] == [[2.0, 2.5, "câu một"], [5.2, 6.0, "câu hai"]], first[talk]
assert first[quiet]["lines"] == [] and "error" in first[bad]
text = f.report(first)
assert "[2.0-2.5] câu một" in text and "Không nghe thấy lời (1 clip" in text and "Không đọc được (1 clip)" in text, text
noise = f.report({"a.mov": {"dur": 3, "speech": 1, "lines": [[0, 1, "Cảm ơn các bạn đã theo dõi"]]}})
assert "Có lời (0 clip)" in noise and "có thể máy bịa: Cảm ơn" in noise, noise
assert f.scan([talk, quiet], read)[talk] == first[talk] and len(calls) == 1, "the second read comes from the cache"

# A copy under another folder is the same clip; a changed file is not.
copy = os.path.join(base, "other", "talk.wav")
os.makedirs(os.path.dirname(copy))
shutil.copy2(talk, copy)
f.scan([copy], read)
assert len(calls) == 1
os.utime(copy, (1, 1))
f.scan([copy], read)
assert len(calls) == 2
`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('footage_scan falls back when the light model cannot run', () => {
  runPy(`
import footage_scan as f
f.QUICK, f.MAIN = "light", "main"
def fake(backend, compute, model, threads):
    if model == "light":
        raise RuntimeError("no download")
    return lambda audio: [(0, 1, model)]
f.make_engine = fake
assert f.Reader()([0])[0][2] == "main"
`);
});
