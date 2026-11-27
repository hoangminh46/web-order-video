import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeRunner } from './claude.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function defaultPythonBin() {
  const venvPy = process.platform === 'win32'
    ? path.join(APP_ROOT, '.venv', 'Scripts', 'python.exe')
    : path.join(APP_ROOT, '.venv', 'bin', 'python');
  if (fs.existsSync(venvPy)) return venvPy;
  return process.platform === 'win32' ? 'python' : 'python3';
}

// Bash patterns are broad on purpose: the edit skills run their own Python and Node scripts.
const DEFAULT_ALLOWED_TOOLS = [
  'Read', 'Write', 'Edit', 'Glob', 'Grep', 'Skill', 'TodoWrite',
  'Bash(ffmpeg:*)', 'Bash(ffprobe:*)', 'Bash(python:*)', 'Bash(python3:*)', 'Bash(py:*)',
  'Bash(node:*)', 'Bash(npx:*)', 'Bash(npm:*)', 'Bash(pnpm:*)',
  'Bash(ls:*)', 'Bash(mkdir:*)', 'Bash(cp:*)', 'Bash(mv:*)', 'Bash(cat:*)',
].join(',');

// Accepts a phone number in any common format or a full zalo.me link; anything else leaves the button off.
export function zaloUrl(value) {
  const raw = String(value ?? '').trim();
  if (/^https:\/\/zalo\.me\/[\w/-]+$/.test(raw)) return raw;
  const digits = raw.replace(/[\s.()-]/g, '').replace(/^\+?84/, '0');
  return /^0\d{8,10}$/.test(digits) ? `https://zalo.me/${digits}` : null;
}

// No CapCut on this machine leaves the export off rather than creating its folder.
function capcutDrafts(env) {
  if (env.CAPCUT_PROJECTS_DIR) return env.CAPCUT_PROJECTS_DIR;
  if (process.platform === 'darwin') {
    const macFolder = path.join(os.homedir(), 'Movies', 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft');
    if (fs.existsSync(macFolder)) return macFolder;
    const masFolder = path.join(os.homedir(), 'Library', 'Containers', 'com.lemon.lvoverseas', 'Data', 'Movies', 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft');
    if (fs.existsSync(masFolder)) return masFolder;
    return null;
  }
  if (!env.LOCALAPPDATA) return null;
  const folder = path.join(env.LOCALAPPDATA, 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft');
  return fs.existsSync(folder) ? folder : null;
}

export function loadConfig(env = process.env) {
  if (!env.APP_PASSWORD) throw new Error('APP_PASSWORD is required');
  const runner = normalizeRunner(env.RUNNER, 'claude');
  return {
    host: env.HOST || '127.0.0.1',
    port: Number(env.PORT ?? 3210),
    password: env.APP_PASSWORD,
    dataDir: path.resolve(env.DATA_DIR || path.join(APP_ROOT, 'data')),
    skillsDir: path.resolve(env.SKILLS_DIR || path.join(APP_ROOT, 'skills')),
    pythonBin: env.PYTHON_BIN || defaultPythonBin(),
    preprocess: env.PREPROCESS !== '0',
    whisperModel: env.WHISPER_MODEL || 'large-v3',
    whisperDevice: env.WHISPER_DEVICE || 'auto',
    runner,
    claudeBin: env.CLAUDE_BIN || '',
    agyBin: env.AGY_BIN || '',
    agyModel: env.AGY_MODEL || '',
    codexBin: env.CODEX_BIN || '',
    codexModel: env.CODEX_MODEL || '',
    allowedTools: env.CLAUDE_ALLOWED_TOOLS || DEFAULT_ALLOWED_TOOLS,
    capcutDrafts: capcutDrafts(env),
    orderTimeoutMs: Number(env.ORDER_TIMEOUT_MIN || 240) * 60_000,
    maxUploadBytes: Number(env.MAX_UPLOAD_MB || 20_480) * 1024 * 1024,
    zaloUrl: zaloUrl(env.ZALO_PHONE),
  };
}
