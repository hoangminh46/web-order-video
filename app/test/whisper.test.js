import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveAcceleratorTarget } from '../scripts/setup-python.mjs';
import { loadConfig } from '../src/config.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PY_WIN = path.join(APP_ROOT, '.venv', 'Scripts', 'python.exe');
const PY_POSIX = path.join(APP_ROOT, '.venv', 'bin', 'python');
const PYTHON_BIN = fs.existsSync(PY_WIN) ? PY_WIN : (fs.existsSync(PY_POSIX) ? PY_POSIX : (process.platform === 'win32' ? 'python' : 'python3'));
const TRANSCRIBE_MEDIA = path.join(APP_ROOT, 'scripts', 'preprocess', 'transcribe_media.py');

test('setup-python chooses platform-appropriate GPU backend', () => {
  assert.equal(resolveAcceleratorTarget({ platform: 'darwin', arch: 'arm64', nvidia: false }).backend, 'mlx');
  assert.deepEqual(resolveAcceleratorTarget({ platform: 'darwin', arch: 'arm64', nvidia: false }).packages, ['mlx-whisper']);
  assert.equal(resolveAcceleratorTarget({ platform: 'darwin', arch: 'x64', nvidia: false }).backend, 'cpu');
  assert.equal(resolveAcceleratorTarget({ platform: 'win32', arch: 'x64', nvidia: true }).backend, 'cuda');
  assert.deepEqual(resolveAcceleratorTarget({ platform: 'win32', arch: 'x64', nvidia: true }).packages, ['nvidia-cublas-cu12']);
  assert.equal(resolveAcceleratorTarget({ platform: 'win32', arch: 'x64', nvidia: false }).backend, 'cpu');
  assert.equal(resolveAcceleratorTarget({ platform: 'linux', arch: 'x64', nvidia: true }).backend, 'cuda');
  assert.equal(resolveAcceleratorTarget({ platform: 'linux', arch: 'x64', nvidia: false }).backend, 'cpu');
});

test('loadConfig reads WHISPER_DEVICE with auto default', () => {
  assert.equal(loadConfig({ APP_PASSWORD: 'secret' }).whisperDevice, 'auto');
  assert.equal(loadConfig({ APP_PASSWORD: 'secret', WHISPER_DEVICE: 'cpu' }).whisperDevice, 'cpu');
  assert.equal(loadConfig({ APP_PASSWORD: 'secret', WHISPER_DEVICE: 'cuda' }).whisperDevice, 'cuda');
});

test('transcribe_media plans backends with CPU fallback and detects local hardware', () => {
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.dirname(TRANSCRIBE_MEDIA))})
import transcribe_media as tm

hw = tm.detect_hardware()
assert isinstance(hw["cpu_threads"], int) and hw["cpu_threads"] >= 2

# Auto plans MLX on Apple Silicon, CUDA on Win/Linux with CUDA, and always appends CPU fallback.
assert tm.plan_backends("auto", {"has_mlx": True, "has_cuda": False, "cuda_compute_type": None}) == [("mlx", "metal"), ("cpu", "int8")]
assert tm.plan_backends("auto", {"has_mlx": False, "has_cuda": True, "cuda_compute_type": "int8_float16"}) == [("cuda", "int8_float16"), ("cpu", "int8")]
assert tm.plan_backends("auto", {"has_mlx": False, "has_cuda": False, "cuda_compute_type": None}) == [("cpu", "int8")]
assert tm.plan_backends("cpu", {"has_mlx": True, "has_cuda": True, "cuda_compute_type": "float16"}) == [("cpu", "int8")]
assert tm.plan_backends("cuda", {"has_mlx": False, "has_cuda": False, "cuda_compute_type": None}) == [("cuda", "int8_float16"), ("cpu", "int8")]
print(json.dumps(hw))
`;
  const res = spawnSync(PYTHON_BIN, ['-c', code], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test('compute_aligned_segments splits Whisper segments across internal silence gaps to isolate stumbles', () => {
  const code = `
import json, sys, numpy as np
sys.path.insert(0, ${JSON.stringify(path.dirname(TRANSCRIBE_MEDIA))})
import transcribe_media as tm

sr = 16000
audio = np.zeros(int(6.0 * sr), dtype=np.float32)
# Active speech at 0.50-1.60s (stumble) and 2.50-4.80s (clean take), silent 0.90s gap in between.
t1 = np.arange(int(1.10 * sr)) / sr
t2 = np.arange(int(2.30 * sr)) / sr
audio[int(0.50 * sr):int(1.60 * sr)] = 0.2 * np.sin(2 * np.pi * 220 * t1)
audio[int(2.50 * sr):int(4.80 * sr)] = 0.2 * np.sin(2 * np.pi * 220 * t2)

segs = [{
    "s": 0.45,
    "e": 4.80,
    "t": "Khi làm thì mình nên chọn gạch trước",
    "w": [
        {"w": "Khi", "s": 0.50, "e": 0.70},
        {"w": "làm", "s": 0.70, "e": 0.95},
        {"w": "thì", "s": 0.95, "e": 1.20},
        {"w": "mình", "s": 1.20, "e": 1.45},
        {"w": "nên", "s": 1.45, "e": 1.60},
        {"w": "chọn", "s": 1.60, "e": 2.85},
        {"w": "gạch", "s": 2.85, "e": 3.50},
        {"w": "trước", "s": 3.50, "e": 4.75},
    ],
}]
out = tm.compute_aligned_segments(segs, audio, sr)
assert len(out) == 2, f"Expected 2 split islands, got {len(out)}: {out}"
assert out[0]["suspect_retake"] is True
assert out[1]["suspect_retake"] is True
assert out[0]["onset_e"] < 1.80
assert out[1]["onset_s"] >= 2.40
assert "chọn" in out[1]["t"]

# Verify retranscribe_fn populates accurate clean-take text when provided.
calls = []
def fake_retranscribe(a, b):
    calls.append((a, b))
    if a < 1.0:
        return {"s": a, "e": b, "t": "Khi làm thì mình nên là...", "w": []}
    return {"s": a, "e": b, "t": "Khi làm thì mình nên chọn gạch trước", "w": []}

out2 = tm.compute_aligned_segments(segs, audio, sr, retranscribe_fn=fake_retranscribe)
assert len(calls) == 2
assert out2[0]["t"] == "Khi làm thì mình nên là..."
assert out2[1]["t"] == "Khi làm thì mình nên chọn gạch trước"

# A count ("2, 1, quay") at the start of the clean take's island has no words: the cut must start at the first word.
def counted(a, b):
    if a < 1.0:
        return None
    return {"s": 3.30, "e": 4.75, "t": "chọn gạch trước", "w": [{"w": "chọn", "s": 3.30, "e": 3.80}, {"w": "gạch", "s": 3.80, "e": 4.20}, {"w": "trước", "s": 4.20, "e": 4.75}]}
out3 = tm.compute_aligned_segments(segs, audio, sr, retranscribe_fn=counted)
assert out3[1]["onset_s"] == 3.05, out3[1]
assert out3[1]["noise"][0][1] == 3.05 and out3[1]["noise"][0][0] < 2.6, out3[1]
print(json.dumps(out, ensure_ascii=False))
`;
  const res = spawnSync(PYTHON_BIN, ['-c', code], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test('speech_gaps finds pauses inside kept A-roll but keeps short breaths and soft initials', () => {
  const script = path.join(APP_ROOT, 'scripts', 'preprocess', 'speech_gaps.py');
  const res = spawnSync(PYTHON_BIN, [script], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /self-check ok/);
});

test('compute_aligned_segments skips pre-speech room noise and breaths while preserving soft initial consonants', () => {
  const code = `
import sys, numpy as np
sys.path.insert(0, ${JSON.stringify(path.dirname(TRANSCRIBE_MEDIA))})
import transcribe_media as tm

sr = 16000
audio = np.zeros(int(4.0 * sr), dtype=np.float32)
t = np.arange(len(audio)) / sr
# Elevated room noise/breath (-26 dB) before real speech, plus a brief click (-18 dB) at 0.55s.
audio[int(0.55 * sr):int(0.60 * sr)] = 0.18 * np.sin(2 * np.pi * 1000 * t[int(0.55 * sr):int(0.60 * sr)])
audio[int(0.70 * sr):int(1.20 * sr)] = 0.07 * np.sin(2 * np.pi * 600 * t[int(0.70 * sr):int(1.20 * sr)])
# Soft consonant "Kh-" (-24 dB) at 1.20-1.25s, then loud speech (-11 dB) from 1.25-3.00s.
audio[int(1.20 * sr):int(1.25 * sr)] = 0.09 * np.sin(2 * np.pi * 2000 * t[int(1.20 * sr):int(1.25 * sr)])
audio[int(1.25 * sr):int(3.00 * sr)] = 0.40 * np.sin(2 * np.pi * 200 * t[int(1.25 * sr):int(3.00 * sr)])

segs = [{
    "s": 0.93,
    "e": 3.00,
    "t": "Khi mà có gạch rồi",
    "w": [
        {"w": "Khi", "s": 0.93, "e": 1.37},
        {"w": "mà", "s": 1.37, "e": 1.55},
        {"w": "có", "s": 1.55, "e": 1.90},
        {"w": "gạch", "s": 1.90, "e": 2.40},
        {"w": "rồi", "s": 2.40, "e": 3.00},
    ],
}]
out = tm.compute_aligned_segments(segs, audio, sr)
assert len(out) == 1
assert 1.10 <= out[0]["onset_s"] <= 1.25, f"Expected onset_s right before real speech (~1.15-1.20s), got {out[0]['onset_s']}"
print("OK", out[0]["onset_s"], out[0]["onset_e"])
`;
  const res = spawnSync(PYTHON_BIN, ['-c', code], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.match(res.stdout, /^OK /);
});

test('compute_aligned_segments moves onset past another voice at the line edge (camera operator "quay")', () => {
  const code = `
import sys, numpy as np
sys.path.insert(0, ${JSON.stringify(path.dirname(TRANSCRIBE_MEDIA))})
sys.path.insert(0, ${JSON.stringify(path.join(path.dirname(TRANSCRIBE_MEDIA), '..', 'skillkit'))})
import transcribe_media as tm, voice_edge
voice_edge._self_check()

sr = 16000
def tone(hz, a, b, audio, amp=0.3):
    t = np.arange(int(a * sr), int(b * sr)) / sr
    audio[int(a * sr):int(b * sr)] = amp * (np.sin(2 * np.pi * hz * t) + 0.5 * np.sin(4 * np.pi * hz * t) + 0.3 * np.sin(6 * np.pi * hz * t))

def run(cue_hz):
    audio = np.zeros(int(7.0 * sr), dtype=np.float32)
    tone(260, 1.0, 3.0, audio)      # an earlier line by the speaker
    tone(cue_hz, 4.0, 4.3, audio)   # "quay" from behind the camera
    tone(260, 4.45, 6.5, audio)     # the line
    segs = [
        {"s": 1.0, "e": 3.0, "t": "câu trước", "w": [{"w": "câu", "s": 1.0, "e": 2.0}, {"w": "trước", "s": 2.0, "e": 3.0}]},
        # Whisper lays the first word on the cue, as it did on the INAX take.
        {"s": 4.05, "e": 6.5, "t": "Vừa sạch vừa tiện", "w": [{"w": "Vừa", "s": 4.05, "e": 4.6}, {"w": "sạch", "s": 4.6, "e": 5.5}, {"w": "vừa tiện", "s": 5.5, "e": 6.5}]},
    ]
    return tm.compute_aligned_segments(segs, audio, sr)

out = run(150)
line = out[-1]
assert 4.35 <= line["onset_s"] <= 4.45, line
assert line.get("foreign_voice") and line["foreign_voice"][0][1] == line["onset_s"], line
assert any(a <= 4.1 and b >= 4.3 for a, b in line["noise"]), line
assert out[0].get("foreign_voice") is None, out[0]
# Same take where the short sound is the speaker's own voice: the cut stays before it.
same = run(250)[-1]
assert same["onset_s"] <= 4.05 and not same.get("foreign_voice"), same
print("OK", line["onset_s"], same["onset_s"])
`;
  const res = spawnSync(PYTHON_BIN, ['-c', code], { encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.match(res.stdout, /OK /);
});
