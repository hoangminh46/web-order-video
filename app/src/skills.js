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

// The system's own style, for orders without a skill. Laid out like a skill so it goes through the same pipeline, but it
// is part of the core: not listed, edited or switched off with the skills.
export const BASIC_STYLE = 'basic';
const SKILLKIT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'skillkit');
export const basicStyle = () => getSkill(SKILLKIT_DIR, BASIC_STYLE);

// Style keys the system uses itself, so a skill folder must not take them.
export const RESERVED_STYLE_IDS = new Set(['auto', BASIC_STYLE, LEARN_STYLE.id]);

const SKILL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const HEX_COLOR_RE = /^#[0-9A-F]{6}$/i;

// skill.json "colors": the text colours an order may override; each { key, label, default }.
function normalizeColors(list) {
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

function parseFrontmatter(markdown) {
  const match = String(markdown ?? '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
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
  const styleMdPath = path.join(dir, 'references', 'style.md');
  const analysisPath = path.join(dir, 'references', 'draft_analysis.json');
  const tplPath = path.join(dir, 'assets', 'tpl.json');

  const meta = readJsonSafe(metaPath) ?? {};
  const skillMd = readTextSafe(skillMdPath);
  const fm = parseFrontmatter(skillMd);

  const hasSkillMd = fs.existsSync(skillMdPath);
  const hasStyleMd = fs.existsSync(styleMdPath);
  const hasTpl = fs.existsSync(tplPath);
  const hasMeta = fs.existsSync(metaPath);

  if (!hasMeta && !hasSkillMd) return null;

  const capcutMode = meta.capcutMode === 'plan' ? 'plan' : 'native';
  const adminLabel = String(meta.adminLabel ?? fm.name ?? id).trim() || id;

  return {
    id,
    enabled: meta.enabled !== undefined ? Boolean(meta.enabled) : true,
    adminLabel,
    hint: String(meta.hint ?? fm.description ?? '').trim(),
    capcutMode,
    allowWebImages: Boolean(meta.allowWebImages),
    promptNote: String(meta.promptNote ?? '').trim(),
    learnedFrom: meta.learnedFrom ? String(meta.learnedFrom) : null,
    colors: normalizeColors(meta.colors),
    // A font file in assets/shared/fonts, used for the colour preview on the order form.
    previewFont: /^[\w .-]+\.(ttf|otf)$/i.test(meta.previewFont ?? '') ? meta.previewFont : null,
    dir,
    metaPath,
    skillMdPath,
    styleMdPath,
    analysisPath,
    tplPath,
    hasSkillMd,
    hasStyleMd,
    hasTpl,
    hasAnalysis: fs.existsSync(analysisPath),
  };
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
    styleMd: readTextSafe(skill.styleMdPath),
    analysis: readJsonSafe(skill.analysisPath),
    assetFiles,
  };
}

export function saveSkill(skillsDir, id, patch = {}) {
  const current = getSkill(skillsDir, id);
  if (!current) return null;
  const meta = readJsonSafe(current.metaPath) ?? {};
  const nextMeta = {
    id: current.id,
    enabled: 'enabled' in patch ? Boolean(patch.enabled) : current.enabled,
    adminLabel: 'adminLabel' in patch ? (String(patch.adminLabel ?? '').trim() || current.id) : current.adminLabel,
    hint: 'hint' in patch ? String(patch.hint ?? '').trim() : current.hint,
    capcutMode: 'capcutMode' in patch ? (patch.capcutMode === 'plan' ? 'plan' : 'native') : current.capcutMode,
    allowWebImages: 'allowWebImages' in patch ? Boolean(patch.allowWebImages) : current.allowWebImages,
    promptNote: 'promptNote' in patch ? String(patch.promptNote ?? '').trim() : current.promptNote,
    ...(meta.learnedFrom ? { learnedFrom: meta.learnedFrom } : {}),
    ...(meta.learnedHash ? { learnedHash: meta.learnedHash } : {}),
    ...(meta.colors ? { colors: meta.colors } : {}),
    ...(meta.previewFont ? { previewFont: meta.previewFont } : {}),
  };
  fs.writeFileSync(current.metaPath, JSON.stringify(nextMeta, null, 2) + '\n', 'utf8');
  if (typeof patch.skillMd === 'string') {
    fs.writeFileSync(current.skillMdPath, patch.skillMd, 'utf8');
  }
  if (typeof patch.styleMd === 'string') {
    fs.mkdirSync(path.dirname(current.styleMdPath), { recursive: true });
    fs.writeFileSync(current.styleMdPath, patch.styleMd, 'utf8');
  }
  return getSkillDetail(skillsDir, current.id);
}

export function deleteSkill(skillsDir, id) {
  const dir = resolveSkillDir(skillsDir, id);
  if (!dir || !fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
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
