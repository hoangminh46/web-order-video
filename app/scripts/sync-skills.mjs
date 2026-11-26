import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncSkillsToHomes } from '../src/skills.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS_DIR = path.resolve(process.env.SKILLS_DIR || path.join(APP_ROOT, 'skills'));

for (const { id, dest } of syncSkillsToHomes(SKILLS_DIR)) {
  console.log(`Đã đồng bộ ${id} -> ${dest}`);
}
