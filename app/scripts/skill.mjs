// Skill commands for the agent.
//   node skill.mjs use <id>                    in work/: writes style.json and, if missing, the plan.py skeleton of that style
//   node skill.mjs learn <id|chung> "<habit>"  adds a habit the editor approved to the skill, or to the common rules
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addHabits, applySkill, BASIC_STYLE, basicStyle, COMMON_RULES, getSkill } from '../src/skills.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS_DIR = path.resolve(process.env.SKILLS_DIR || path.join(process.env.DATA_DIR || path.join(APP_ROOT, 'data'), 'skills'));

const [command, id, ...lines] = process.argv.slice(2);
const skill = id === BASIC_STYLE ? basicStyle() : getSkill(SKILLS_DIR, id);
if (command === 'use' && skill) {
  applySkill(skill, process.cwd());
  console.log(`Đã ghi style.json${skill.planTemplate ? ' và plan.py' : ''} của "${skill.adminLabel}" vào ${process.cwd()}. Đọc ${skill.skillMdPath}${skill.layoutGuide ? ` và ${skill.layoutGuide}` : ''}.`);
} else if (command === 'learn' && lines.length && id !== BASIC_STYLE && (skill || id === COMMON_RULES)) {
  const today = new Date();
  const stamp = [today.getDate(), today.getMonth() + 1, today.getFullYear() % 100].map((n) => String(n).padStart(2, '0')).join('.');
  addHabits(SKILLS_DIR, id, lines.map((l) => `${stamp}: ${l}`), 'Trợ lý AI (editor đã đồng ý)');
  console.log(`Đã thêm vào mục "Thói quen đã học" của "${skill?.adminLabel ?? 'Quy tắc chung'}".`);
} else {
  console.error(`Dùng: node skill.mjs use <mã skill> | node skill.mjs learn <mã skill|${COMMON_RULES}> "<thói quen>". Không tìm thấy skill "${id ?? ''}" trong ${SKILLS_DIR} hoặc thiếu nội dung.`);
  process.exitCode = 1;
}
