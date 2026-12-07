import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENV_DIR = path.join(APP_ROOT, '.venv');
const REQ_FILE = path.join(APP_ROOT, 'requirements.txt');

export function venvPythonPath(appRoot = APP_ROOT, platform = process.platform) {
  return platform === 'win32'
    ? path.join(appRoot, '.venv', 'Scripts', 'python.exe')
    : path.join(appRoot, '.venv', 'bin', 'python');
}

export function hasNvidiaGpu(venvPy = null) {
  const smi = spawnSync('nvidia-smi', ['-L'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  if (smi.status === 0 && /GPU \d+/i.test(smi.stdout || '')) return true;
  if (venvPy && fs.existsSync(venvPy)) {
    const probe = spawnSync(venvPy, ['-c', 'import ctranslate2; raise SystemExit(0 if ctranslate2.get_cuda_device_count() > 0 else 1)'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    if (probe.status === 0) return true;
  }
  return false;
}

export function resolveAcceleratorTarget({ platform = process.platform, arch = process.arch, nvidia = false } = {}) {
  if (platform === 'darwin' && arch === 'arm64') {
    return {
      backend: 'mlx',
      label: 'macOS Apple Silicon (Metal GPU)',
      packages: ['mlx-whisper'],
      checkImports: ['mlx_whisper'],
    };
  }
  if ((platform === 'win32' || platform === 'linux') && nvidia) {
    return {
      backend: 'cuda',
      label: `${platform === 'win32' ? 'Windows' : 'Linux'} NVIDIA CUDA`,
      packages: ['nvidia-cublas-cu12'],
      checkImports: ['nvidia.cublas'],
    };
  }
  return {
    backend: 'cpu',
    label: `${platform} (${arch}) CPU`,
    packages: [],
    checkImports: [],
  };
}

function probePythonVersion(cmd, prefix) {
  const res = spawnSync(cmd, [...prefix, '-c', 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });
  if (res.status !== 0) return null;
  const m = (res.stdout || '').trim().match(/^(\d+)\.(\d+)$/);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

function findSystemPython() {
  // Check PATH python first (honors setup-python / active env), then explicit 3.12/3.11/3.13 before `py -3`
  // because Windows `py -3` picks the newest installed Python (e.g. 3.15) where onnxruntime has no wheels yet.
  const candidates = process.platform === 'win32'
    ? [['python', []], ['py', ['-3.12']], ['py', ['-3.11']], ['py', ['-3.13']], ['py', ['-3.10']], ['py', ['-3']], ['python3', []]]
    : [['python3', []], ['python3.12', []], ['python3.11', []], ['python3.13', []], ['python', []]];
  let fallback = null;
  for (const [cmd, prefix] of candidates) {
    const ver = probePythonVersion(cmd, prefix);
    if (!ver) continue;
    const [major, minor] = ver;
    if (major === 3 && minor >= 10 && minor <= 13) return [cmd, prefix];
    if (!fallback && (major > 3 || (major === 3 && minor >= 10))) fallback = [cmd, prefix];
  }
  return fallback;
}

function runPy(pyCmd, pyArgs, args, { inherit = true } = {}) {
  return spawnSync(pyCmd, [...pyArgs, ...args], {
    cwd: APP_ROOT,
    stdio: inherit ? 'inherit' : 'pipe',
    encoding: 'utf8',
    windowsHide: true,
  });
}

function hasAllImports(venvPy, modules) {
  if (!modules.length) return true;
  const code = `import importlib; [importlib.import_module(m) for m in ${JSON.stringify(modules)}]`;
  const res = runPy(venvPy, [], ['-c', code], { inherit: false });
  return res.status === 0;
}

export function setupPython({ soft = false } = {}) {
  if (process.env.SKIP_PYTHON_SETUP === '1') {
    console.log('[setup-python] Bỏ qua do SKIP_PYTHON_SETUP=1.');
    return { ok: true, skipped: true };
  }

  const venvPy = venvPythonPath();
  if (!fs.existsSync(venvPy)) {
    const sysPy = findSystemPython();
    if (!sysPy) {
      const msg = '[setup-python] Chưa tìm thấy Python 3 trên máy. Hãy cài Python 3.10+ rồi chạy: pnpm run setup:python';
      if (soft) {
        console.warn(msg);
        return { ok: false, skipped: true };
      }
      throw new Error(msg);
    }
    console.log('[setup-python] Tạo môi trường ảo Python tại app/.venv ...');
    const created = runPy(sysPy[0], sysPy[1], ['-m', 'venv', VENV_DIR]);
    if (created.status !== 0) {
      if (soft) return { ok: false };
      throw new Error('Không tạo được app/.venv');
    }
  }

  const baseModules = ['faster_whisper', 'numpy', 'soundfile', 'PIL', 'cv2'];
  if (!hasAllImports(venvPy, baseModules)) {
    console.log('[setup-python] Cài đặt các gói Python cơ bản từ requirements.txt ...');
    const inst = runPy(venvPy, [], ['-m', 'pip', 'install', '-r', REQ_FILE]);
    if (inst.status !== 0) {
      const msg = '[setup-python] Cài đặt requirements.txt thất bại (kiểm tra mạng hoặc chạy lại pnpm run setup:python).';
      if (soft) {
        console.warn(msg);
        return { ok: false };
      }
      throw new Error(msg);
    }
  }

  const target = resolveAcceleratorTarget({
    platform: process.platform,
    arch: process.arch,
    nvidia: hasNvidiaGpu(venvPy),
  });
  console.log(`[setup-python] Phát hiện phần cứng: ${target.label}`);

  if (target.packages.length > 0 && !hasAllImports(venvPy, target.checkImports)) {
    console.log(`[setup-python] Cài đặt tăng tốc GPU (${target.packages.join(', ')}) ...`);
    const gpuInst = runPy(venvPy, [], ['-m', 'pip', 'install', ...target.packages]);
    if (gpuInst.status !== 0) {
      const msg = `[setup-python] Không cài được ${target.packages.join(', ')}; hệ thống sẽ tự fallback về CPU khi chạy.`;
      console.warn(msg);
      return { ok: true, target, gpuFallback: true };
    }
  }

  console.log('[setup-python] Môi trường Python đã sẵn sàng.');
  return { ok: true, target };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const soft = process.argv.includes('--soft');
  try {
    const res = setupPython({ soft });
    if (!res.ok && !soft) process.exit(1);
  } catch (err) {
    console.error(err.message);
    if (!soft) process.exit(1);
  }
}
