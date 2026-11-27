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
const PYTHON_BIN = fs.existsSync(PY_WIN) ? PY_WIN : (fs.existsSync(PY_POSIX) ? PY_POSIX : 'python');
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
