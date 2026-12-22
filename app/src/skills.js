import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const AUTO_STYLE = {
  adminLabel: 'Để AI tự chọn',
  hint: 'AI xem nội dung clip rồi tự chọn style phù hợp nhất; không style nào hợp thì dùng phong cách cơ bản.',
};

// Not a skill: the order learns its style from CapCut projects picked on the form.
export const LEARN_STYLE = {
  id: 'learn',
  adminLabel: 'Học từ mẫu (project CapCut hoặc video)',
  hint: 'Chọn một hoặc vài project CapCut trên máy, hoặc tải lên một hoặc vài video MP4, cùng một style. Project CapCut cho luật đầy đủ (nhịp cắt, chữ, SFX, nhạc). Video chỉ đo được nhịp cắt và màu; font, chữ, hiệu ứng do AI nhìn ảnh rồi chọn gần nhất. Hệ thống rút ra luật chung rồi dựng video theo luật ấy và tự đối chứng.',
};

// A skill is one file the editor owns, <skillsDir>/<id>/SKILL.md: a header the system reads (label, colours, layout...) and
// the style in plain words. What the system measured and copied for a style learned from samples is in <skillsDir>/.kits/<id>.
// What the app ships in app/skills only seeds a machine once; after that the copy in the data folder is the editor's.
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BUNDLED_SKILLS = path.join(APP_ROOT, 'skills');
export const COMMON_RULES = 'chung';

// The system's own style, for orders without a skill. Laid out like a skill so it goes through the same pipeline, but it
// is part of the core: not listed, edited or switched off with the skills.
export const BASIC_STYLE = 'basic';
const SKILLKIT_DIR = path.join(APP_ROOT, 'scripts', 'skillkit');
export const basicStyle = () => getSkill(SKILLKIT_DIR, BASIC_STYLE);

// Style keys the system uses itself, so a skill folder must not take them.
export const RESERVED_STYLE_IDS = new Set(['auto', BASIC_STYLE, LEARN_STYLE.id, COMMON_RULES]);

// Header "layout": the plan.py skeleton a skill starts from and the guide to that layout library.
const TEXT_COLOR = { key: 'text', label: 'Màu chữ', default: '#FFFFFF' };
const SUB_COLOR = { key: 'sub_bg', label: 'Màu nền phụ đề', default: '#000000' };
const LAYOUTS = {
  basic: { label: 'Cơ bản: phụ đề và tiêu đề gọn', colors: [TEXT_COLOR, SUB_COLOR], template: path.join(SKILLKIT_DIR, 'basic', 'scripts', 'plan_template.py'), guide: null },
  editorial: {
    label: 'Khối chữ lớn, hộp màu (kiểu BLTK)',
    colors: [{ key: 'accent', label: 'Màu hộp nhấn', default: '#FF3000' }, { key: 'text', label: 'Màu chữ (nền tối)', default: '#FFFFFF' }, { key: 'dark', label: 'Màu chữ nền sáng / viền', default: '#000000' }],
    template: path.join(SKILLKIT_DIR, 'layouts', 'editorial_plan.py'), guide: path.join(SKILLKIT_DIR, 'layouts', 'editorial.md'),
  },
  glass: { label: 'Viên kính, từ khoá kèm sticker (kiểu Nam Khánh)', colors: [TEXT_COLOR, SUB_COLOR], template: path.join(SKILLKIT_DIR, 'layouts', 'glass_plan.py'), guide: path.join(SKILLKIT_DIR, 'layouts', 'glass.md') },
};
// Header fields the layout libraries read (work/style.json, plancore.SKILL_STYLE).
export const layoutChoices = () => Object.entries(LAYOUTS).map(([id, { label, colors }]) => ({ id, label, colors }));
export const STYLE_FIELDS = ['font', 'max_shot', 'text_anim', 'text_anim_dur', 'transition_sfx', 'cover', 'banned_sfx'];

const SKILL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const HEX_COLOR_RE = /^#[0-9A-F]{6}$/i;

// The text colours an order may override, each { key, label, default }: header lines "color_<key>: #RRGGBB label",
// or skill.json "colors" in a skill made before the header.
function normalizeColors(fm, list) {
  const own = Object.entries(fm).filter(([k]) => k.startsWith('color_')).map(([k, v]) => {
    const [, hex, label] = v.match(/^(#[0-9a-f]{6})\b\s*(.*)$/i) ?? [];
    return { key: k.slice(6), label, default: hex };
  });
  if (own.length) list = own;
  if (!Array.isArray(list)) return [];
  return list
    .filter((c) => c && /^[a-z0-9_]{1,32}$/.test(c.key) && HEX_COLOR_RE.test(c.default))
    .map((c) => ({ key: c.key, label: String(c.label || c.key), default: c.default.toUpperCase() }));
}

export function isValidSkillId(id) {
  return SKILL_ID_RE.test(String(id ?? ''));
}

export function slugifySkillId(input) {
  const base = String(input ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return isValidSkillId(base) ? base : '';
}

const HEADER_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function parseFrontmatter(markdown) {
  const match = String(markdown ?? '').match(HEADER_RE);
  if (!match) return {};
  const result = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    result[kv[1]] = value;
  }
  return result;
}

// Sets header fields (null removes one) and leaves every other line, and the body, as the editor wrote them.
function withHeader(markdown, fields) {
  const match = markdown.match(HEADER_RE);
  const lines = match ? match[1].split(/\r?\n/) : [];
  for (const [key, raw] of Object.entries(fields)) {
    const i = lines.findIndex((l) => l.startsWith(`${key}:`));
    if (raw === null) {
      if (i >= 0) lines.splice(i, 1);
      continue;
    }
    const value = String(raw).replace(/\s*[\r\n]+\s*/g, ' ').trim();
    // Quoted when free text: Claude reads the same header as YAML, where ": " inside a value is an error.
    const line = `${key}: ${/[:"'#]|^[-?*&!|>%@`[{]/.test(value) && !HEX_COLOR_RE.test(value.slice(0, 7)) ? `"${value.replace(/"/g, "'")}"` : value}`;
    if (i >= 0) lines[i] = line;
    else lines.push(line);
  }
  return `---\n${lines.join('\n')}\n---\n${match ? markdown.slice(match[0].length) : `\n${markdown}`}`;
}

function readJsonSafe(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readTextSafe(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function resolveSkillDir(skillsDir, id) {
  if (!skillsDir || !isValidSkillId(id)) return null;
  const root = path.resolve(skillsDir);
  const dir = path.resolve(root, id);
  if (dir !== root && !dir.startsWith(root + path.sep)) return null;
  return dir;
}

function normalizeSkill(id, dir) {
  // A skill with its data still beside the md (an order's own learned style, one not folded yet) is its own kit.
  const kit = path.join(path.dirname(dir), '.kits', id);
  const kitDir = fs.existsSync(kit) ? kit : dir;
  const metaPath = path.join(kitDir, 'skill.json');
  const skillMdPath = path.join(dir, 'SKILL.md');
  const analysisPath = path.join(kitDir, 'references', 'draft_analysis.json');
  const tplPath = path.join(kitDir, 'assets', 'tpl.json');
  const ownTemplate = path.join(kitDir, 'scripts', 'plan_template.py');

  // skill.json: what the system noted when it learned the style; an older skill also kept its header fields there.
  const meta = readJsonSafe(metaPath);
  const hasSkillMd = fs.existsSync(skillMdPath);
  if (!meta && !hasSkillMd) return null;
  const fm = parseFrontmatter(readTextSafe(skillMdPath));

  const capcutMode = meta && meta.capcutMode !== 'plan' ? 'native' : 'plan';
  const layout = Object.hasOwn(LAYOUTS, fm.layout ?? '') ? fm.layout : 'basic';
  const planTemplate = fs.existsSync(ownTemplate) ? ownTemplate : capcutMode === 'plan' ? LAYOUTS[layout].template : null;
  const font = fm.font ?? meta?.previewFont ?? '';

  return {
    id,
    enabled: fm.enabled !== undefined ? fm.enabled !== 'false' : meta?.enabled !== false,
    adminLabel: String(fm.label || meta?.adminLabel || fm.name || id).trim(),
    hint: String(meta?.hint ?? fm.description ?? '').trim(),
    capcutMode,
    // On unless the editor switched it off.
    allowWebImages: fm.web_images !== undefined ? fm.web_images !== 'false' : meta?.allowWebImages !== false,
    promptNote: String(fm.note ?? meta?.promptNote ?? '').trim(),
    learnedFrom: meta?.learnedFrom ? String(meta.learnedFrom) : null,
    colors: normalizeColors(fm, meta?.colors),
    // A font file in assets/shared/fonts, used for the colour preview on the order form.
    previewFont: /^[\w .-]+\.(ttf|otf)$/i.test(font) ? font : null,
    settings: Object.fromEntries(STYLE_FIELDS.filter((k) => fm[k]).map((k) => [k, fm[k]])),
    layout,
    planTemplate,
    layoutGuide: planTemplate === ownTemplate ? null : LAYOUTS[layout].guide,
    learnedLayout: planTemplate === ownTemplate,
    dir,
    kitDir,
    metaPath,
    skillMdPath,
    analysisPath,
    tplPath,
    hasSkillMd,
    hasTpl: fs.existsSync(tplPath),
    hasAnalysis: fs.existsSync(analysisPath),
  };
}

/** Gives a work folder what plan.py needs of a skill: the header settings (style.json) and, the first time, the plan.py skeleton. */
export function applySkill(skill, workDir) {
  fs.mkdirSync(workDir, { recursive: true });
  const colors = Object.fromEntries(skill.colors.map((c) => [c.key, c.default]));
  fs.writeFileSync(path.join(workDir, 'style.json'), `${JSON.stringify({ skill: skill.id, colors, ...skill.settings }, null, 2)}\n`);
  const plan = path.join(workDir, 'plan.py');
  if (!skill.planTemplate || fs.existsSync(plan)) return;
  const here = path.dirname(skill.planTemplate).replaceAll('\\', '/');
  fs.writeFileSync(plan, fs.readFileSync(skill.planTemplate, 'utf8').replaceAll('__SCRIPTS__', here));
}

export function loadSkills(skillsDir) {
  if (!skillsDir || !fs.existsSync(skillsDir)) return [];
  const entries = fs.readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isValidSkillId(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  const skills = [];
  for (const entry of entries) {
    const skill = normalizeSkill(entry.name, path.join(path.resolve(skillsDir), entry.name));
    if (skill) skills.push(skill);
  }
  return skills;
}

export function getSkill(skillsDir, id) {
  const dir = resolveSkillDir(skillsDir, id);
  if (!dir || !fs.existsSync(dir)) return null;
  return normalizeSkill(id, dir);
}

const revOf = (md) => crypto.createHash('sha256').update(md).digest('hex').slice(0, 16);

export function getSkillDetail(skillsDir, id) {
  if (id === COMMON_RULES) {
    const skillMd = readTextSafe(skillFile(skillsDir, id));
    return { id, common: true, adminLabel: 'Quy tắc chung', skillMd, body: skillMd, rev: revOf(skillMd) };
  }
  const skill = getSkill(skillsDir, id);
  if (!skill) return null;
  const assetsDir = path.join(skill.kitDir, 'assets');
  const assetFiles = [];
  if (fs.existsSync(assetsDir)) {
    const walk = (cur) => {
      for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
        const full = path.join(cur, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) assetFiles.push(path.relative(assetsDir, full).split(path.sep).join('/'));
      }
    };
    walk(assetsDir);
  }
  const skillMd = readTextSafe(skill.skillMdPath);
  return {
    ...skill,
    skillMd,
    body: skillMd.replace(HEADER_RE, '').trimStart(),
    // Sent back with an edit, so a save never lands on a version its editor has not seen.
    rev: revOf(skillMd),
    analysis: readJsonSafe(skill.analysisPath),
    assetFiles,
  };
}

// Texts that name a skill's old folder follow its files to the new one. SKILL.md itself does not move with them.
function rebase(text, from, to) {
  let out = text;
  for (const form of [(p) => p, (p) => p.replaceAll('\\', '/'), (p) => p.replaceAll('\\', '\\\\')]) {
    const old = form(from).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`${old}(?![\\w-]|[\\\\/]+SKILL\\.md)`, 'g'), () => form(to));
  }
  return out;
}

function rebaseKit(kit, from) {
  for (const entry of fs.readdirSync(kit, { recursive: true })) {
    const file = path.join(kit, entry);
    if (/\.(md|py|json)$/i.test(entry) && fs.statSync(file).isFile()) fs.writeFileSync(file, rebase(fs.readFileSync(file, 'utf8'), from, kit));
  }
}

const strayFiles = (dir) => fs.readdirSync(dir).filter((name) => name !== 'SKILL.md');

// One md per skill: the style text and header fields an older or freshly learned skill keeps in other files move into it,
// and the rest (measured data, media, plan template) moves to its kit.
export function foldSkill(dir) {
  const mdPath = path.join(dir, 'SKILL.md');
  const metaPath = path.join(dir, 'skill.json');
  const stylePath = path.join(dir, 'references', 'style.md');
  const skill = normalizeSkill(path.basename(dir), dir);
  if (!skill) return;
  const meta = readJsonSafe(metaPath);
  let md = readTextSafe(mdPath);
  if (meta) {
    md = withHeader(md, {
      name: skill.id,
      label: skill.adminLabel,
      description: skill.hint,
      enabled: skill.enabled,
      web_images: skill.allowWebImages,
      ...(skill.promptNote ? { note: skill.promptNote } : {}),
      ...(skill.previewFont ? { font: skill.previewFont } : {}),
      ...Object.fromEntries(skill.colors.map((c) => [`color_${c.key}`, `${c.default} ${c.label}`])),
    });
  }
  if (fs.existsSync(stylePath)) md = `${md.trimEnd()}\n\n${readTextSafe(stylePath).trim()}\n`;
  writeFileAtomic(mdPath, md);
  fs.rmSync(stylePath, { force: true });
  if (meta) {
    for (const key of ['enabled', 'adminLabel', 'clientLabel', 'hint', 'allowWebImages', 'promptNote', 'colors', 'previewFont']) delete meta[key];
    writeFileAtomic(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  }
  const stray = strayFiles(dir);
  if (!stray.length) return;
  const kit = path.join(path.dirname(dir), '.kits', skill.id);
  fs.rmSync(kit, { recursive: true, force: true });
  fs.mkdirSync(kit, { recursive: true });
  for (const name of stray) fs.renameSync(path.join(dir, name), path.join(kit, name));
  rebaseKit(kit, dir);
  writeFileAtomic(mdPath, rebase(readTextSafe(mdPath), dir, kit));
}

function writeFileAtomic(file, content) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

export const skillFile = (skillsDir, id) => (id === COMMON_RULES
  ? path.join(skillsDir, `${COMMON_RULES}.md`)
  : path.join(skillsDir, id, 'SKILL.md'));

// Every version is kept with who saved it, outside the skill folder so a deleted skill keeps its history:
// <skillsDir>/.history/<id>/<time>.md, and log.json [{ file, at, by, deleted? }], oldest first.
const historyDir = (skillsDir, id) => path.join(skillsDir, '.history', id);
const readLog = (skillsDir, id) => readJsonSafe(path.join(historyDir(skillsDir, id), 'log.json')) ?? [];

function addLog(skillsDir, id, entry) {
  writeFileAtomic(path.join(historyDir(skillsDir, id), 'log.json'), `${JSON.stringify([...readLog(skillsDir, id), entry], null, 2)}\n`);
}

// Records the md as it is now, unless it is the last version recorded. A version nobody saved here (shipped with the app,
// written by the AI, edited in Notepad) has no name.
function keepVersion(skillsDir, id, by = '') {
  const file = skillFile(skillsDir, id);
  if (!fs.existsSync(file)) return;
  const dir = historyDir(skillsDir, id);
  const log = readLog(skillsDir, id);
  const md = fs.readFileSync(file, 'utf8');
  if (log.length && readTextSafe(path.join(dir, log.at(-1).file)) === md) return;
  fs.mkdirSync(dir, { recursive: true });
  const at = (by ? new Date() : fs.statSync(file).mtime).toISOString();
  const name = `${String(log.length + 1).padStart(4, '0')}-${at.replace(/[:.]/g, '-')}.md`;
  writeFileAtomic(path.join(dir, name), md);
  addLog(skillsDir, id, { file: name, at, by });
}

export const lastEdit = (skillsDir, id) => readLog(skillsDir, id).at(-1) ?? null;

const isKnownId = (id) => id === COMMON_RULES || isValidSkillId(id);

/** Versions of a skill or of the common rules, newest first. */
export function skillHistory(skillsDir, id) {
  if (!isKnownId(id)) return [];
  keepVersion(skillsDir, id);
  return readLog(skillsDir, id).reverse();
}

export function readVersion(skillsDir, id, file) {
  if (!isKnownId(id) || !readLog(skillsDir, id).some((v) => v.file === file)) return null;
  return readTextSafe(path.join(historyDir(skillsDir, id), file));
}

/** Skills that were deleted and can be put back from their history. */
export function deletedSkills(skillsDir) {
  const root = path.join(skillsDir, '.history');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root)
    .filter((id) => isValidSkillId(id) && !fs.existsSync(skillFile(skillsDir, id)) && readLog(skillsDir, id).length)
    .map((id) => {
      const last = lastEdit(skillsDir, id);
      return { id, adminLabel: parseFrontmatter(readVersion(skillsDir, id, last.file)).label || id, ...last };
    });
}

// A text without a header keeps the one the skill had, or gets one made from its first lines.
function ensureHeader(md, id, oldMd = '') {
  if (HEADER_RE.test(md)) return md;
  const old = oldMd.match(HEADER_RE)?.[0];
  return old ? `${old}\n${md}` : withHeader(md, {
    name: id,
    label: md.match(/^#\s+(.+)$/m)?.[1] ?? id,
    description: md.match(/^>\s*Nhận diện:\s*(.+)$/m)?.[1] ?? '',
    enabled: true,
    layout: 'basic',
  });
}

/** Writes the md of a skill (made if new) or of the common rules, and records the version under the editor's name. */
export function saveSkillMd(skillsDir, id, content, by = '') {
  const file = skillFile(skillsDir, id);
  const old = readTextSafe(file);
  const md = id === COMMON_RULES ? String(content) : ensureHeader(String(content), id, old);
  if (md === old) return;
  keepVersion(skillsDir, id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, md);
  keepVersion(skillsDir, id, by);
}

/** Puts a version back, also of a deleted skill. The version it replaces stays in the history. */
export function restoreSkillVersion(skillsDir, id, file, by = '') {
  const md = readVersion(skillsDir, id, file);
  if (!md) return null;
  saveSkillMd(skillsDir, id, md, by);
  return getSkillDetail(skillsDir, id);
}

/** An id no skill has or had: a new skill must not take over the history or the learned data of a deleted one. */
export function freeSkillId(skillsDir, name, fallback = 'skill') {
  const root = slugifySkillId(name).slice(0, 56) || fallback;
  for (let n = 1; ; n += 1) {
    const id = n === 1 ? root : `${root}-${n}`;
    const taken = [skillsDir, path.join(skillsDir, '.kits'), path.join(skillsDir, '.history')].some((dir) => fs.existsSync(path.join(dir, id)));
    // Windows has no folder named after a device.
    if (!taken && !RESERVED_STYLE_IDS.has(id) && !/^(con|prn|aux|nul|com\d|lpt\d)$/.test(id)) return id;
  }
}

const NEW_SKILL_BODY = (label) => `# ${label}

## Nhận diện
- Khách, sản phẩm, loại video dùng skill này.

## Chữ
-${' '}

## Hình
-${' '}

## Âm thanh
-${' '}

## Không làm
-${' '}

${HABITS_HEADING}
`;

/** Makes a skill: blank, a copy of another one (from), or from an md file (skillMd). It never replaces a skill. */
export function createSkill(skillsDir, { label = '', hint = '', from = '', skillMd = '' }, by = '') {
  const src = from ? getSkill(skillsDir, from) : null;
  if (from && !src) return null;
  let md = src ? readTextSafe(src.skillMdPath) : skillMd;
  if (md) md = ensureHeader(md, slugifySkillId(label) || 'skill');
  const name = label || (src ? `${src.adminLabel} (bản sao)` : parseFrontmatter(md).label || parseFrontmatter(md).name) || 'Skill mới';
  const id = freeSkillId(skillsDir, name);
  md = withHeader(md || NEW_SKILL_BODY(name), {
    name: id,
    label: name,
    ...(hint || !md ? { description: hint } : {}),
    // Off until its editor has gone through it: "auto" orders choose among the skills that are on.
    enabled: false,
    ...(md ? {} : { layout: 'basic' }),
  });
  if (src && src.kitDir !== src.dir) {
    const kit = path.join(path.resolve(skillsDir), '.kits', id);
    fs.cpSync(src.kitDir, kit, { recursive: true });
    rebaseKit(kit, src.kitDir);
    md = rebase(md, src.kitDir, kit);
    // The same samples keep giving the skill that learned them, not its copy.
    const { learnedHash, ...meta } = readJsonSafe(path.join(kit, 'skill.json')) ?? {};
    writeFileAtomic(path.join(kit, 'skill.json'), `${JSON.stringify({ ...meta, id }, null, 2)}\n`);
  }
  saveSkillMd(skillsDir, id, md, by);
  return getSkillDetail(skillsDir, id);
}

export const HABITS_HEADING = '## Thói quen đã học';

/** Adds habits the editor approved to the last section of a skill, or of the common rules. */
export function addHabits(skillsDir, id, lines, by = '') {
  const md = readTextSafe(skillFile(skillsDir, id));
  if (!md) throw new Error(`Không có skill "${id}".`);
  const fresh = [...new Set(lines.map((l) => `- ${l.replace(/^\s*[-*]\s+/, '').replace(/\s+/g, ' ').trim()}`))].filter((l) => l.length > 2 && !md.includes(l));
  if (!fresh.length) return;
  // The section is always last, so new lines go at the end of the file.
  const base = md.includes(HABITS_HEADING) ? md.trimEnd() : `${md.trimEnd()}\n\n${HABITS_HEADING}`;
  saveSkillMd(skillsDir, id, `${base}\n${fresh.join('\n')}\n`, by);
}

/**
 * Saves what the skill form sends: header fields, style settings (null removes one), text colours and the md, as one version.
 * Returns null without the skill, and { conflict } when someone saved after the version (rev) the editor opened.
 */
export function saveSkill(skillsDir, id, patch = {}, by = '') {
  const current = id === COMMON_RULES ? null : getSkill(skillsDir, id);
  if (!current && id !== COMMON_RULES) return null;
  if (current) foldSkill(current.dir);
  const old = readTextSafe(skillFile(skillsDir, id));
  if (patch.rev && patch.rev !== revOf(old)) {
    keepVersion(skillsDir, id);
    return { conflict: lastEdit(skillsDir, id) };
  }
  let md = typeof patch.skillMd === 'string' ? patch.skillMd : old;
  if (current) {
    md = withHeader(ensureHeader(md, id, old), {
      name: id,
      ...('adminLabel' in patch ? { label: String(patch.adminLabel ?? '').trim() || id } : {}),
      ...('hint' in patch ? { description: patch.hint ?? '' } : {}),
      ...('enabled' in patch ? { enabled: Boolean(patch.enabled) } : {}),
      ...('allowWebImages' in patch ? { web_images: Boolean(patch.allowWebImages) } : {}),
      ...('promptNote' in patch ? { note: patch.promptNote || null } : {}),
      ...(patch.settings ?? {}),
      ...(patch.colors ? {
        ...Object.fromEntries(current.colors.map((c) => [`color_${c.key}`, null])),
        ...Object.fromEntries(patch.colors.map((c) => [`color_${c.key}`, `${c.default} ${c.label}`])),
      } : {}),
    });
  }
  saveSkillMd(skillsDir, id, md, by);
  return getSkillDetail(skillsDir, id);
}

/** Its history and learned data stay, so it can be put back. */
export function deleteSkill(skillsDir, id, by = '') {
  const skill = getSkill(skillsDir, id);
  if (!skill) return false;
  foldSkill(skill.dir);
  keepVersion(skillsDir, id);
  addLog(skillsDir, id, { file: lastEdit(skillsDir, id).file, at: new Date().toISOString(), by, deleted: true });
  fs.rmSync(skill.dir, { recursive: true, force: true });
  return true;
}

// Notes files of the assistant before skills and notes became one, and the skill each went into.
const OLD_NOTES = { chung: COMMON_RULES, 'bltk-gach': 'bltk-01', 'bltk-tbvs-inax': 'bltk-inax', namkhanh: 'namkhanh-01', melia: 'melia', 'ke-chuyen': 'ke-chuyen' };
export const noteLineHash = (line) => crypto.createHash('sha256').update(line.trim()).digest('hex').slice(0, 10);

/**
 * Fills the editors' skills folder: each bundled skill once (never over an editor's version, never back after a delete),
 * and what this machine had of its own: skills learned into app/skills and lines added to the old notes.
 * The old files stay where they are.
 */
export function seedSkills(skillsDir, { dataDir, bundled = BUNDLED_SKILLS } = {}) {
  if (path.resolve(skillsDir) === path.resolve(bundled)) return;
  fs.mkdirSync(skillsDir, { recursive: true });
  const manifest = path.join(skillsDir, '.seeded.json');
  const done = new Set(readJsonSafe(manifest) ?? []);
  const once = (key, fn) => {
    if (done.has(key)) return;
    fn();
    done.add(key);
    writeFileAtomic(manifest, `${JSON.stringify([...done], null, 2)}\n`);
  };

  once(COMMON_RULES, () => {
    const from = path.join(bundled, `${COMMON_RULES}.md`);
    if (fs.existsSync(from) && !fs.existsSync(skillFile(skillsDir, COMMON_RULES))) fs.copyFileSync(from, skillFile(skillsDir, COMMON_RULES));
  });
  for (const skill of loadSkills(bundled)) {
    once(skill.id, () => {
      const dest = path.join(skillsDir, skill.id);
      if (fs.existsSync(dest)) return;
      if (!fs.existsSync(skill.metaPath)) {
        fs.mkdirSync(dest);
        fs.copyFileSync(skill.skillMdPath, path.join(dest, 'SKILL.md'));
        return;
      }
      // Learned on this machine: its texts name its own folder, so they follow the move.
      fs.cpSync(skill.dir, dest, { recursive: true });
      rebaseKit(dest, skill.dir);
      foldSkill(dest);
    });
  }
  // Learned here before a skill was one md.
  for (const skill of loadSkills(skillsDir)) if (strayFiles(skill.dir).length) foldSkill(skill.dir);

  const notesDir = dataDir ? path.join(dataDir, 'editor-notes') : '';
  if (!notesDir || !fs.existsSync(notesDir)) return;
  const shipped = new Set(readJsonSafe(path.join(bundled, 'old-notes.json')) ?? []);
  for (const name of fs.readdirSync(notesDir).filter((f) => f.toLowerCase().endsWith('.md'))) {
    once(`note:${name}`, () => {
      const text = fs.readFileSync(path.join(notesDir, name), 'utf8');
      const target = OLD_NOTES[name.slice(0, -3)];
      if (target) {
        const own = text.split(/\r?\n/).filter((l) => /^\s*[-*]\s/.test(l) && !shipped.has(noteLineHash(l)));
        if (fs.existsSync(skillFile(skillsDir, target))) addHabits(skillsDir, target, own);
        return;
      }
      const id = slugifySkillId(name.slice(0, -3)) || `ghi-nho-${noteLineHash(name)}`;
      if (!RESERVED_STYLE_IDS.has(id) && !fs.existsSync(path.join(skillsDir, id))) saveSkillMd(skillsDir, id, text);
    });
  }
}

// What an order can pick by name: the basic style, then every enabled skill.
const orderStyles = (skillsDir) => [basicStyle(), ...loadSkills(skillsDir).filter((s) => s.enabled && !RESERVED_STYLE_IDS.has(s.id))];

export function adminStylesMap(skillsDir) {
  const out = { auto: AUTO_STYLE.adminLabel };
  for (const skill of orderStyles(skillsDir)) out[skill.id] = skill.adminLabel;
  out[LEARN_STYLE.id] = LEARN_STYLE.adminLabel;
  return out;
}

export function styleColorsMap(skillsDir) {
  const out = {};
  for (const skill of orderStyles(skillsDir)) {
    if (skill.colors.length) out[skill.id] = { slots: skill.colors, font: skill.previewFont };
  }
  return out;
}

export function styleHintsMap(skillsDir) {
  const out = { auto: AUTO_STYLE.hint };
  for (const skill of orderStyles(skillsDir)) out[skill.id] = skill.hint;
  out[LEARN_STYLE.id] = LEARN_STYLE.hint;
  return out;
}

const SYNC_MANIFEST = '.web-order-video-synced.json';

export function syncSkillsToHomes(skillsDir, targetRoots = null) {
  const roots = targetRoots ?? [
    path.join(os.homedir(), '.gemini', 'config', 'skills'),
    path.join(os.homedir(), '.claude', 'skills'),
  ];
  const skills = loadSkills(skillsDir).filter((s) => s.enabled);
  const activeIds = new Set(skills.map((s) => s.id));
  const synced = [];
  for (const root of roots) {
    try {
      fs.mkdirSync(root, { recursive: true });
    } catch {
      continue;
    }
    const manifestPath = path.join(root, SYNC_MANIFEST);
    const prevIds = Array.isArray(readJsonSafe(manifestPath)) ? readJsonSafe(manifestPath) : [];
    for (const oldId of prevIds) {
      if (isValidSkillId(oldId) && !activeIds.has(oldId)) {
        try {
          const oldDir = path.join(root, oldId);
          if (fs.existsSync(oldDir)) fs.rmSync(oldDir, { recursive: true, force: true });
        } catch {
          // Ignore permission errors in restricted environments.
        }
      }
    }
    for (const skill of skills) {
      const dest = path.join(root, skill.id);
      try {
        if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
        fs.cpSync(skill.dir, dest, { recursive: true });
        synced.push({ id: skill.id, dest });
      } catch {
        // Ignore permission errors in restricted environments.
      }
    }
    try {
      fs.writeFileSync(manifestPath, JSON.stringify([...activeIds].sort(), null, 2) + '\n', 'utf8');
    } catch {
      // Ignore permission errors in restricted environments.
    }
  }
  return synced;
}
