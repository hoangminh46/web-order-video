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
// the style in plain words. A style learned from samples also keeps its measured data and media beside it.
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
const LAYOUTS = {
  basic: { template: path.join(SKILLKIT_DIR, 'basic', 'scripts', 'plan_template.py'), guide: null },
  editorial: { template: path.join(SKILLKIT_DIR, 'layouts', 'editorial_plan.py'), guide: path.join(SKILLKIT_DIR, 'layouts', 'editorial.md') },
  glass: { template: path.join(SKILLKIT_DIR, 'layouts', 'glass_plan.py'), guide: path.join(SKILLKIT_DIR, 'layouts', 'glass.md') },
};
// Header fields the layout libraries read (work/style.json, plancore.SKILL_STYLE).
const STYLE_FIELDS = ['font', 'max_shot', 'text_anim', 'text_anim_dur', 'transition_sfx', 'cover', 'banned_sfx'];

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

// Sets header fields and leaves every other line, and the body, as the editor wrote them.
function withHeader(markdown, fields) {
  const match = markdown.match(HEADER_RE);
  const lines = match ? match[1].split(/\r?\n/) : [];
  for (const [key, raw] of Object.entries(fields)) {
    const value = String(raw).replace(/\s*[\r\n]+\s*/g, ' ').trim();
    // Quoted when free text: Claude reads the same header as YAML, where ": " inside a value is an error.
    const line = `${key}: ${/[:"'#]/.test(value) && !HEX_COLOR_RE.test(value.slice(0, 7)) ? `"${value.replace(/"/g, "'")}"` : value}`;
    const i = lines.findIndex((l) => l.startsWith(`${key}:`));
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
  const metaPath = path.join(dir, 'skill.json');
  const skillMdPath = path.join(dir, 'SKILL.md');
  const analysisPath = path.join(dir, 'references', 'draft_analysis.json');
  const tplPath = path.join(dir, 'assets', 'tpl.json');
  const ownTemplate = path.join(dir, 'scripts', 'plan_template.py');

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
    allowWebImages: fm.web_images !== undefined ? fm.web_images === 'true' : Boolean(meta?.allowWebImages),
    promptNote: String(fm.note ?? meta?.promptNote ?? '').trim(),
    learnedFrom: meta?.learnedFrom ? String(meta.learnedFrom) : null,
    colors: normalizeColors(fm, meta?.colors),
    // A font file in assets/shared/fonts, used for the colour preview on the order form.
    previewFont: /^[\w .-]+\.(ttf|otf)$/i.test(font) ? font : null,
    settings: Object.fromEntries(STYLE_FIELDS.filter((k) => fm[k]).map((k) => [k, fm[k]])),
    layout,
    planTemplate,
    layoutGuide: planTemplate === ownTemplate ? null : LAYOUTS[layout].guide,
    dir,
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

export function getSkillDetail(skillsDir, id) {
  const skill = getSkill(skillsDir, id);
  if (!skill) return null;
  const assetsDir = path.join(skill.dir, 'assets');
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
  return {
    ...skill,
    skillMd: readTextSafe(skill.skillMdPath),
    analysis: readJsonSafe(skill.analysisPath),
    assetFiles,
  };
}

// One md per skill: the style text and header fields an older or freshly learned skill keeps in other files move into it.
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
}

function writeFileAtomic(file, content) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

export const skillFile = (skillsDir, id) => (id === COMMON_RULES
  ? path.join(skillsDir, `${COMMON_RULES}.md`)
  : path.join(skillsDir, id, 'SKILL.md'));

// The version being replaced is kept, so a skill can be put back. Outside the skill folder: a deleted skill keeps its history.
function keepVersion(skillsDir, id) {
  const file = skillFile(skillsDir, id);
  if (!fs.existsSync(file)) return;
  const dir = path.join(skillsDir, '.history', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(file, path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.md`));
}

/** Writes the md of a skill (made if new) or of the common rules. A text sent without a header keeps the one it had. */
export function saveSkillMd(skillsDir, id, content) {
  const file = skillFile(skillsDir, id);
  let md = String(content);
  if (id !== COMMON_RULES && !HEADER_RE.test(md)) {
    const old = readTextSafe(file).match(HEADER_RE)?.[0];
    md = old ? `${old}\n${md}` : withHeader(md, {
      name: id,
      label: md.match(/^#\s+(.+)$/m)?.[1] ?? id,
      description: md.match(/^>\s*Nhận diện:\s*(.+)$/m)?.[1] ?? '',
      enabled: true,
      layout: 'basic',
    });
  }
  keepVersion(skillsDir, id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, md);
}

export const HABITS_HEADING = '## Thói quen đã học';

/** Adds habits the editor approved to the last section of a skill, or of the common rules. */
export function addHabits(skillsDir, id, lines) {
  const md = readTextSafe(skillFile(skillsDir, id));
  if (!md) throw new Error(`Không có skill "${id}".`);
  const fresh = [...new Set(lines.map((l) => `- ${l.replace(/^\s*[-*]\s+/, '').replace(/\s+/g, ' ').trim()}`))].filter((l) => l.length > 2 && !md.includes(l));
  if (!fresh.length) return;
  // The section is always last, so new lines go at the end of the file.
  const base = md.includes(HABITS_HEADING) ? md.trimEnd() : `${md.trimEnd()}\n\n${HABITS_HEADING}`;
  saveSkillMd(skillsDir, id, `${base}\n${fresh.join('\n')}\n`);
}

export function saveSkill(skillsDir, id, patch = {}) {
  const current = getSkill(skillsDir, id);
  if (!current) return null;
  foldSkill(current.dir);
  if (typeof patch.skillMd === 'string') saveSkillMd(skillsDir, id, patch.skillMd);
  const fields = {
    ...('adminLabel' in patch ? { label: String(patch.adminLabel ?? '').trim() || id } : {}),
    ...('hint' in patch ? { description: patch.hint ?? '' } : {}),
    ...('enabled' in patch ? { enabled: Boolean(patch.enabled) } : {}),
    ...('allowWebImages' in patch ? { web_images: Boolean(patch.allowWebImages) } : {}),
    ...('promptNote' in patch ? { note: patch.promptNote ?? '' } : {}),
  };
  if (Object.keys(fields).length) saveSkillMd(skillsDir, id, withHeader(readTextSafe(current.skillMdPath), fields));
  return getSkillDetail(skillsDir, id);
}

export function deleteSkill(skillsDir, id) {
  const dir = resolveSkillDir(skillsDir, id);
  if (!dir || !fs.existsSync(dir)) return false;
  keepVersion(skillsDir, id);
  fs.rmSync(dir, { recursive: true, force: true });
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
      for (const rel of ['SKILL.md', 'references/style.md', 'scripts/plan_template.py']) {
        const file = path.join(dest, rel);
        if (!fs.existsSync(file)) continue;
        const text = fs.readFileSync(file, 'utf8');
        fs.writeFileSync(file, text.replaceAll(skill.dir, dest).replaceAll(skill.dir.replaceAll('\\', '/'), dest.replaceAll('\\', '/')));
      }
      foldSkill(dest);
    });
  }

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
