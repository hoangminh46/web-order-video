import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPrompt } from '../src/claude.js';
import { addHabits, applySkill, BUNDLED_SKILLS, createSkill, deletedSkills, deleteSkill, foldSkill, getSkill, loadSkills, restoreSkillVersion, saveSkill, saveSkillMd, seedSkills, skillFile } from '../src/skills.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENV = path.join(APP_ROOT, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const PYTHON_BIN = fs.existsSync(VENV) ? VENV : process.platform === 'win32' ? 'python' : 'python3';
const read = (file) => fs.readFileSync(file, 'utf8');
function withTmp(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-store-'));
  try {
    return fn(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('every bundled skill is one md with a readable header', () => {
  assert.deepEqual(loadSkills(BUNDLED_SKILLS).map((s) => s.id), ['bltk-01', 'bltk-inax', 'ke-chuyen', 'melia', 'namkhanh-01']);
  for (const s of loadSkills(BUNDLED_SKILLS)) {
    assert.deepEqual(fs.readdirSync(s.dir), ['SKILL.md'], 'a skill is one md file');
    assert.ok(s.enabled && s.hint && s.adminLabel !== s.id && s.colors.length && s.colors.every((c) => c.label), s.id);
    assert.equal(s.capcutMode, 'plan');
    assert.ok(fs.existsSync(s.planTemplate), s.id);
    assert.match(read(s.skillMdPath), /\n## Thói quen đã học\n$/, s.id);
  }
});

test('seeding fills the skills folder once and brings over what this machine had of its own', () => withTmp((tmp) => {
  const bundled = path.join(tmp, 'app-skills');
  const dataDir = path.join(tmp, 'data');
  const skillsDir = path.join(dataDir, 'skills');
  fs.cpSync(BUNDLED_SKILLS, bundled, { recursive: true });
  // A style learned before skills became one md.
  const learned = path.join(bundled, 'mau-cu');
  fs.mkdirSync(path.join(learned, 'references'), { recursive: true });
  fs.writeFileSync(path.join(learned, 'skill.json'), JSON.stringify({ id: 'mau-cu', enabled: false, adminLabel: 'Mẫu cũ', hint: 'Học từ X: "Y"', capcutMode: 'plan', learnedHash: 'abc' }));
  fs.writeFileSync(path.join(learned, 'SKILL.md'), `# mau-cu\nXem ${learned}\n`);
  fs.writeFileSync(path.join(learned, 'references', 'style.md'), '# Luật đo được\n');
  // Notes: one shipped line, one of this machine's own, and a client only this machine has.
  const notes = path.join(dataDir, 'editor-notes');
  fs.mkdirSync(notes, { recursive: true });
  const shipped = '- Chữ to xếp dọc kiểu "CHỌN / MẪU / KHÓA / CỬA" (sc≈2.0) có thể dùng giữa hook.';
  fs.writeFileSync(path.join(notes, 'melia.md'), `# Melia\n\n${shipped}\n- Dòng editor tự thêm\n`);
  fs.writeFileSync(path.join(notes, 'shop-abc.md'), '# Shop ABC\n> Nhận diện: giày: ABC\n\n- Cắt nhanh\n');

  seedSkills(skillsDir, { dataDir, bundled });
  const old = getSkill(skillsDir, 'mau-cu');
  assert.deepEqual([old.enabled, old.adminLabel, old.hint], [false, 'Mẫu cũ', "Học từ X: 'Y'"]);
  assert.ok(read(old.skillMdPath).includes('# Luật đo được') && read(old.skillMdPath).includes(old.kitDir));
  assert.deepEqual(fs.readdirSync(old.dir), ['SKILL.md']);
  assert.ok(!fs.existsSync(path.join(old.kitDir, 'references', 'style.md')));
  assert.equal(JSON.parse(read(old.metaPath)).learnedHash, 'abc');
  assert.ok(read(skillFile(skillsDir, 'melia')).endsWith('## Thói quen đã học\n- Dòng editor tự thêm\n'), 'only the line that never shipped');
  assert.deepEqual([getSkill(skillsDir, 'shop-abc').adminLabel, getSkill(skillsDir, 'shop-abc').hint], ['Shop ABC', 'giày: ABC']);
  assert.ok(fs.existsSync(path.join(notes, 'melia.md')), 'the old notes stay');

  // The next start changes nothing: an edited skill stays edited, a deleted one stays deleted.
  saveSkillMd(skillsDir, 'bltk-01', '# của editor');
  deleteSkill(skillsDir, 'ke-chuyen');
  seedSkills(skillsDir, { dataDir, bundled });
  assert.ok(read(skillFile(skillsDir, 'bltk-01')).includes('# của editor'));
  assert.equal(getSkill(skillsDir, 'bltk-01').adminLabel, 'BLTK – Gạch', 'a text saved without a header keeps the old one');
  assert.equal(getSkill(skillsDir, 'ke-chuyen'), null);
  assert.deepEqual(deletedSkills(skillsDir).map((s) => s.id), ['ke-chuyen'], 'and can be put back');
  assert.ok(!loadSkills(skillsDir).some((s) => s.id.startsWith('.')));
}));

test('a copy of a learned skill has its own data, and a deleted one comes back with its own', () => withTmp((dir) => {
  const learned = path.join(dir, 'mau');
  fs.mkdirSync(path.join(learned, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(learned, 'SKILL.md'), `# Mẫu\nFont: ${learned.replaceAll('\\', '/')}/assets/a.ttf\n`);
  fs.writeFileSync(path.join(learned, 'skill.json'), JSON.stringify({ id: 'mau', adminLabel: 'Mẫu', capcutMode: 'plan', learnedHash: 'abc' }));
  fs.writeFileSync(path.join(learned, 'scripts', 'plan_template.py'), `D = ${JSON.stringify(learned)}\n`);
  foldSkill(learned);
  const kit = path.join(dir, '.kits', 'mau');
  assert.deepEqual(fs.readdirSync(learned), ['SKILL.md']);
  assert.ok(read(path.join(learned, 'SKILL.md')).includes(`Font: ${kit.replaceAll('\\', '/')}/assets/a.ttf`));
  assert.equal(read(path.join(kit, 'scripts', 'plan_template.py')), `D = ${JSON.stringify(kit)}\n`);

  const copy = createSkill(dir, { from: 'mau' });
  assert.equal(copy.id, 'mau-ban-sao');
  assert.ok(copy.learnedLayout && copy.skillMd.includes('.kits/mau-ban-sao/assets/a.ttf'));
  assert.equal(read(copy.planTemplate), `D = ${JSON.stringify(copy.kitDir)}\n`);
  assert.equal(JSON.parse(read(copy.metaPath)).learnedHash, undefined);

  deleteSkill(dir, 'mau');
  assert.equal(createSkill(dir, { label: 'Mau', hint: 'x' }).id, 'mau-2', 'a new skill does not take over the data of a deleted one');
  assert.ok(restoreSkillVersion(dir, 'mau', deletedSkills(dir)[0].file).learnedLayout);
}));

test('habits go to the last section once, and header edits leave the text alone', () => withTmp((dir) => {
  saveSkillMd(dir, 'shop', '# Shop\n\n- a');
  addHabits(dir, 'shop', ['22.12.26: nhạc nhỏ', '- 22.12.26: nhạc nhỏ']);
  addHabits(dir, 'shop', ['22.12.26: nhạc nhỏ', '23.12.26: không logo']);
  const md = read(skillFile(dir, 'shop'));
  assert.ok(md.endsWith('- a\n\n## Thói quen đã học\n- 22.12.26: nhạc nhỏ\n- 23.12.26: không logo\n'), md);
  saveSkill(dir, 'shop', { enabled: false, adminLabel: 'Shop: mới' });
  assert.deepEqual([getSkill(dir, 'shop').enabled, getSkill(dir, 'shop').adminLabel], [false, 'Shop: mới']);
  assert.ok(read(skillFile(dir, 'shop')).endsWith(md.slice(md.indexOf('# Shop'))));
  assert.throws(() => addHabits(dir, 'khong-co', ['x']), /Không có skill/);
}));

test('the order prompt names the one md, the common rules and the layout guide', () => {
  const prompt = buildPrompt({ id: 1, title: 'T', style: 'bltk-01', brief: '' }, [], path.join(os.tmpdir(), 'no-order', 'output'), { skillsDir: BUNDLED_SKILLS });
  for (const piece of [path.join('bltk-01', 'SKILL.md'), path.join(BUNDLED_SKILLS, 'chung.md'), 'editorial.md', 'skill.mjs']) assert.ok(prompt.includes(piece), piece);
  assert.ok(!prompt.includes('style.md'));
});

test('the header drives the layout library, and the order\'s own colour wins', () => withTmp((tmp) => {
  applySkill(getSkill(BUNDLED_SKILLS, 'bltk-01'), tmp);
  assert.ok(!read(path.join(tmp, 'plan.py')).includes('__SCRIPTS__'));
  fs.writeFileSync(path.join(tmp, 'plan.py'), 'mine');
  applySkill(getSkill(BUNDLED_SKILLS, 'bltk-inax'), tmp);
  assert.equal(read(path.join(tmp, 'plan.py')), 'mine', 'a plan already there is kept');
  const probe = (id, env = {}) => {
    applySkill(getSkill(BUNDLED_SKILLS, id), tmp);
    const code = `import sys, json
sys.path.insert(0, ${JSON.stringify(path.join(APP_ROOT, 'scripts', 'skillkit'))})
from layouts import editorial as e
t = e.bar("GIÁ", 1, 4)
print(json.dumps([e.RED, t["in"], t.get("inDur"), e.TRANSITION_SFX["light-leak"][0], e.MAX_SHOT, "BOXING_BELL" in e.S]))`;
    const res = spawnSync(PYTHON_BIN, ['-c', code], { cwd: tmp, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', ...env } });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };
  assert.deepEqual(probe('bltk-01'), ['#FF3000', 'Mini Zoom', 1.2, 'KASHA', 2.6, false]);
  assert.deepEqual(probe('bltk-inax', { ORDER_COLORS: '{"accent":"#112233"}' }), ['#112233', 'Mini Zoom', 1.2, 'KASHA', 3.5, true]);
}));
