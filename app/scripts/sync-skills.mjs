import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSkills } from '../src/skills.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS_DIR = path.resolve(process.env.SKILLS_DIR || path.join(APP_ROOT, 'skills'));

const TARGET_ROOTS = [
  path.join(os.homedir(), '.gemini', 'config', 'skills'),
  path.join(os.homedir(), '.claude', 'skills'),
  path.join(os.homedir(), '.codex', 'skills'),
];

const skills = loadSkills(SKILLS_DIR).filter((s) => s.enabled);

for (const root of TARGET_ROOTS) {
  try {
    fs.mkdirSync(root, { recursive: true });
  } catch (err) {
    console.warn(`Bỏ qua ${root}: ${err.message}`);
    continue;
  }
  for (const skill of skills) {
    const dest = path.join(root, skill.id);
    try {
      if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(skill.dir, dest, { recursive: true });
      console.log(`Đã đồng bộ ${skill.id} -> ${dest}`);
    } catch (err) {
      console.warn(`Không thể đồng bộ ${skill.id} tới ${dest}: ${err.message}`);
    }
  }
}
