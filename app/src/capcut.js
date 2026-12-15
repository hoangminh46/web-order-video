import { spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveLoop, resolveTextAnim, resolveTransition, TEXT_ANIMS, TEXT_LOOPS, TRANSITIONS } from '../renderer/src/registry.ts';

const TEMPLATE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'capcut-template.json');
const GAP_FILLER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'shared', 'black.png').replaceAll('\\', '/');
export const CAPCUT_TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'capcut.mjs');
const STAGE_PROJECT = 'project';
export const STAGE_NAME = 'order';

const PHOTO_DURATION = 10_800_000_000;
const DEFAULT_TEXT_SIZE = 80;
const OVERLAP_TOLERANCE = 1000;
const TEXT_RENDER_BASE = 14000;
// Calibrated against CapCut Windows vs the old Pillow demo renderer: 1 CapCut size unit renders ~6.8 px at scale 1 on 1080px width.
const PX_PER_SIZE = 6.8;
// Average glyph width as a share of font size: only good enough to catch a line that plainly runs off the frame.
const AVERAGE_GLYPH_WIDTH = 0.55;

// CapCut sizes text by the font's OS/2 typo line (ascender - descender), while the demo renderer and the
// skills' Pillow layout use hhea (or typo when USE_TYPO_METRICS is set). Fonts where the two differ
// (UTM-Bebas: hhea 1.254 em, typo 0.700 em) come out 1.79x too big in CapCut unless the size is scaled.
const fontScaleCache = new Map();
export const capcutFontScale = (fontPath) => {
  if (!fontScaleCache.has(fontPath)) {
    let k = 1;
    try {
      const b = fs.readFileSync(fontPath);
      const at = {};
      for (let i = 0, n = b.readUInt16BE(4); i < n; i++) at[b.toString('latin1', 12 + 16 * i, 16 + 16 * i)] = b.readUInt32BE(20 + 16 * i);
      const hhea = b.readInt16BE(at.hhea + 4) - b.readInt16BE(at.hhea + 6);
      const os2 = at['OS/2'];
      const typo = b.readInt16BE(os2 + 68) - b.readInt16BE(os2 + 70);
      const demoLine = b.readUInt16BE(os2 + 62) & 128 ? typo : hhea;
      if (typo > 0 && demoLine > 0) k = typo / demoLine;
    } catch {
      // Unreadable or missing font: keep the plan size as is.
    }
    fontScaleCache.set(fontPath, k);
  }
  return fontScaleCache.get(fontPath);
};
const KF = { x: 'KFTypePositionX', y: 'KFTypePositionY', scale: 'KFTypeScaleX', opacity: 'KFTypeAlpha', rotate: 'KFTypeRotation' };
const TEXT_BG_FLAG = 16;

/** Letter case a text item shows; the renderer's applyCase follows the same rule. */
export const caseOf = (text, mode) =>
  mode === 'upper' ? text.toLocaleUpperCase('vi')
    : mode === 'lower' ? text.toLocaleLowerCase('vi')
      : mode === 'title' ? text.toLocaleLowerCase('vi').replace(/(^|\s)(\S)/gu, (_, sp, c) => sp + c.toLocaleUpperCase('vi'))
        : text;

// Dead cache paths from another OS (e.g. /Users/... on Windows) trigger CapCut "Couldn't apply feature" errors.
const clearMissingCachePath = (obj) => {
  if (obj && typeof obj === 'object' && typeof obj.path === 'string' && obj.path && !fs.existsSync(obj.path)) {
    obj.path = '';
  }
  return obj;
};

const loadTemplate = (templatePath = null) => {
  const base = JSON.parse(fs.readFileSync(TEMPLATE_PATH, 'utf8'));
  base.trans ??= {};
  base.grade ??= {};
  base.effect ??= {};
  if (templatePath && fs.existsSync(templatePath)) {
    const extra = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
    for (const [name, entry] of Object.entries(extra.anim ?? {})) {
      const animObj = Array.isArray(entry?.animations) ? entry.animations[0] : entry;
      if (animObj && typeof animObj === 'object' && animObj.name) {
        base.anim[name] = animObj;
      }
    }
    if (extra.trans && typeof extra.trans === 'object') {
      Object.assign(base.trans, extra.trans);
    }
    if (extra.grade && typeof extra.grade === 'object') {
      base.grade = extra.grade;
    }
    // Video effects learned from a CapCut project: { name: { mat, seg } } as the sample had them.
    if (extra.effect && typeof extra.effect === 'object') {
      Object.assign(base.effect, extra.effect);
    }
  }
  for (const entry of Object.values(base.anim ?? {})) clearMissingCachePath(entry);
  for (const entry of Object.values(base.trans ?? {})) clearMissingCachePath(entry);
  for (const entry of Object.values(base.grade ?? {})) clearMissingCachePath(entry);
  for (const entry of Object.values(base.effect)) clearMissingCachePath(entry?.mat);
  return base;
};
export const templateCapabilities = (templatePath = null) => {
  const tpl = loadTemplate(templatePath);
  return {
    animations: Object.keys(tpl.anim),
    transitions: Object.keys(tpl.trans),
    grade: Object.keys(tpl.grade),
    effects: Object.keys(tpl.effect),
  };
};
const clone = (value) => structuredClone(value);
const us = (seconds) => Math.round(seconds * 1_000_000);
// CapCut's id shape: upper case head, lower case tail.
const newId = () => {
  const id = randomUUID().toUpperCase();
  return id.slice(0, 14) + id.slice(14).toLowerCase();
};
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const isHex = (value) => /^#[0-9a-f]{6}$/i.test(value);
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

export function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// Rotated phone footage reports its stored size, while CapCut needs the size it is displayed at.
export function probeMedia(file) {
  const result = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,r_frame_rate,avg_frame_rate:stream_side_data=rotation:stream_tags=rotate', '-of', 'json', file], { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(`ffprobe không đọc được ${file}`);
  const info = JSON.parse(result.stdout);
  const video = info.streams.find((s) => s.codec_type === 'video');
  const rotation = Number(video?.tags?.rotate ?? video?.side_data_list?.find((d) => 'rotation' in d)?.rotation ?? 0);
  const swap = Math.abs(rotation) % 180 === 90;
  const parseRate = (rate) => {
    if (!rate || typeof rate !== 'string') return 0;
    const [num, den] = rate.split('/').map(Number);
    return den ? num / den : (Number.isFinite(num) ? num : 0);
  };
  return {
    duration: Number(info.format.duration) || 0,
    width: (swap ? video?.height : video?.width) ?? 0,
    height: (swap ? video?.width : video?.height) ?? 0,
    hasAudio: info.streams.some((s) => s.codec_type === 'audio'),
    fps: parseRate(video?.avg_frame_rate) || parseRate(video?.r_frame_rate) || 0,
  };
}

function checkKeyframes(item, where, errors) {
  for (const [prop, points] of Object.entries(item.keyframes ?? {})) {
    if (!KF[prop]) errors.push(`${where}: keyframes.${prop} không hỗ trợ (chỉ x, y, scale, opacity, rotate)`);
    else if (!Array.isArray(points) || points.length < 2) errors.push(`${where}: keyframes.${prop} cần ít nhất 2 điểm [giây, giá trị]`);
    else if (points.some(([t, v]) => !isNumber(t) || !isNumber(v) || t < 0 || t > item.dur + 0.001)) errors.push(`${where}: keyframes.${prop} có điểm nằm ngoài đoạn`);
  }
}

const textOf = (item) => (item.runs ? item.runs.map((run) => run.text).join('') : item.text ?? '');

// Not errors: the estimate cannot tell a narrow font from a wide one, so Claude judges each line itself.
export function planWarnings(plan) {
  const warnings = [];
  for (const track of plan.tracks) {
    if (track.type !== 'text') continue;
    for (const item of track.items) {
      const longest = Math.max(...textOf(item).split('\n').map((line) => line.length));
      const width = longest * (item.size ?? DEFAULT_TEXT_SIZE) * AVERAGE_GLYPH_WIDTH * (item.keyframes?.scale?.[0]?.[1] ?? 1);
      if (width > plan.canvas[0]) warnings.push(`"${textOf(item)}" tại ${item.at}s có thể tràn khung hình: CapCut không tự xuống dòng, hãy thêm \\n hoặc giảm size.`);
    }
  }
  return warnings;
}

// Returns every problem at once, so one Claude retry can fix them all rather than one per run.
export function validatePlan(plan, probe = probeMedia, exists = fs.existsSync) {
  const errors = [];
  if (!Array.isArray(plan?.canvas) || plan.canvas.length !== 2 || !plan.canvas.every((n) => n > 0)) errors.push('canvas phải là [rộng, cao]');
  if (!Array.isArray(plan?.tracks) || !plan.tracks.length) return [...errors, 'plan chưa có track nào'];
  let tplPath = null;
  if (plan.template !== undefined && plan.template !== null && plan.template !== '') {
    if (typeof plan.template !== 'string' || !path.isAbsolute(plan.template)) errors.push('template phải là đường dẫn tuyệt đối tới tpl.json');
    else if (!exists(plan.template)) errors.push(`không thấy template ${plan.template}`);
    else tplPath = plan.template;
  }
  let caps;
  try {
    caps = templateCapabilities(tplPath && fs.existsSync(tplPath) ? tplPath : null);
  } catch {
    errors.push(`template không hợp lệ: ${tplPath}`);
    caps = templateCapabilities(null);
  }
  const known = caps.animations;
  const knownTrans = caps.transitions;
  const durations = new Map();
  const durationOf = (file) => {
    if (!durations.has(file)) durations.set(file, probe(file));
    return durations.get(file);
  };

  plan.tracks.forEach((track, t) => {
    const label = `track ${t} (${track.name || track.type})`;
    if (!['video', 'image', 'text', 'audio'].includes(track.type)) {
      errors.push(`${label}: type phải là video, image, text hoặc audio`);
      return;
    }
    if (!Array.isArray(track.items) || !track.items.length) {
      errors.push(`${label}: chưa có item`);
      return;
    }
    track.items.forEach((item, i) => {
      const where = `${label} item ${i}`;
      if (!isNumber(item.at) || item.at < 0) errors.push(`${where}: thiếu at`);
      if (!isNumber(item.dur) || item.dur <= 0) errors.push(`${where}: dur phải lớn hơn 0`);
      checkKeyframes(item, where, errors);
      if (track.type === 'text') {
        if (!textOf(item)) errors.push(`${where}: thiếu text`);
        for (const color of [item.color, item.bg?.color, item.stroke?.color, ...(item.runs ?? []).map((r) => r.color)]) {
          if (color !== undefined && !isHex(color)) errors.push(`${where}: màu phải dạng #RRGGBB`);
        }
        // No silent fallback: a default font is how the project ends up looking different from the demo.
        const defaultFont = item.font ?? plan.font;
        const fontsToCheck = item.runs?.length
          ? item.runs.map((r) => r.font ?? defaultFont)
          : [defaultFont];
        for (const font of fontsToCheck) {
          if (!font) errors.push(`${where}: thiếu font, hãy dùng đúng file font của video demo`);
          else if (!/\.(ttf|otf)$/i.test(font)) errors.push(`${where}: CapCut chỉ đọc font .ttf hoặc .otf (${font})`);
          else if (!path.isAbsolute(font) || !exists(font)) errors.push(`${where}: không thấy font ${font}`);
        }
        for (const run of item.runs ?? []) {
          if (run.size !== undefined && (!isNumber(run.size) || run.size <= 0)) {
            errors.push(`${where}: run.size phải lớn hơn 0`);
          }
        }
        for (const name of [item.in, item.out, item.loop]) {
          if (name && !known.includes(name)) errors.push(`${where}: không có animation "${name}"`);
        }
        return;
      }
      if (!item.file || !path.isAbsolute(item.file)) {
        errors.push(`${where}: file phải là đường dẫn tuyệt đối`);
        return;
      }
      if (!exists(item.file)) {
        errors.push(`${where}: không thấy file ${item.file}`);
        return;
      }
      if (track.type === 'image') return;
      if (track.type === 'video' && item.transition) {
        const tName = typeof item.transition === 'string' ? item.transition : item.transition.name;
        const tDur = typeof item.transition === 'object' ? item.transition.dur : undefined;
        if (!tName || !knownTrans.includes(tName)) errors.push(`${where}: không có transition "${tName}"`);
        if (tDur !== undefined && (!isNumber(tDur) || tDur <= 0)) errors.push(`${where}: transition.dur phải lớn hơn 0`);
      }
      const available = durationOf(item.file).duration;
      if ((item.from ?? 0) + item.dur * (item.speed ?? 1) > available + 0.05) {
        errors.push(`${where}: vượt quá độ dài file (${available.toFixed(2)}s)`);
      }
    });
    const spans = track.items.filter((i) => isNumber(i.at) && isNumber(i.dur)).sort((a, b) => a.at - b.at);
    for (let i = 1; i < spans.length; i += 1) {
      if (us(spans[i - 1].at + spans[i - 1].dur) > us(spans[i].at) + OVERLAP_TOLERANCE) {
        errors.push(`${label}: hai item chồng nhau tại ${spans[i].at}s, hãy chuyển một item sang track khác`);
      }
    }
  });
  if (plan.effects !== undefined && !Array.isArray(plan.effects)) errors.push('effects phải là danh sách');
  (Array.isArray(plan.effects) ? plan.effects : []).forEach((effect, i) => {
    const where = `effects ${i}`;
    if (!effect?.name || !caps.effects.includes(effect.name)) errors.push(`${where}: không có hiệu ứng "${effect?.name}" trong template`);
    if (!isNumber(effect?.at) || effect.at < 0) errors.push(`${where}: thiếu at`);
    if (!isNumber(effect?.dur) || effect.dur <= 0) errors.push(`${where}: dur phải lớn hơn 0`);
  });
  return errors;
}

// The raw clips one after another, which is the starting point the native skills expect.
export function seedPlan(videos, canvas, probe = probeMedia) {
  const first = probe(videos[0]);
  let at = 0;
  const items = videos.map((file) => {
    const { duration } = probe(file);
    const item = { file: path.resolve(file), at, dur: duration };
    at += duration;
    return item;
  });
  return { canvas: canvas ?? [first.width, first.height], tracks: [{ type: 'video', items }] };
}

function keyframeList(prop, points, baseUs, speed, convert, minUs = 0, maxUs = Infinity) {
  return {
    id: newId(),
    material_id: '',
    property_type: KF[prop],
    keyframe_list: points.map(([t, value]) => ({
      id: newId(),
      curveType: 'Line',
      // Keyframe time on video is source time; on text and photos it counts from the segment start.
      time_offset: Math.max(minUs, Math.min(maxUs, baseUs + us(t * speed))),
      left_control: { x: 0, y: 0 },
      right_control: { x: 0, y: 0 },
      values: [convert(value)],
      string_value: '',
      graphID: '',
    })),
  };
}

function adjustSegment(placeholderId, effectIds, duration) {
  return {
    caption_info: null,
    cartoon: false,
    clip: null,
    common_keyframes: [],
    desc: '',
    enable_adjust: true,
    enable_adjust_mask: true,
    enable_color_correct_adjust: false,
    enable_color_curves: true,
    enable_color_match_adjust: false,
    enable_color_wheels: true,
    enable_hsl: true,
    enable_hsl_curves: true,
    enable_lut: true,
    enable_smart_color_adjust: false,
    enable_video_mask: true,
    extra_material_refs: effectIds,
    group_id: '',
    hdr_settings: null,
    id: newId(),
    intensifies_audio: false,
    is_loop: false,
    is_placeholder: false,
    is_tone_modify: false,
    keyframe_refs: [],
    last_nonzero_volume: 1.0,
    material_id: placeholderId,
    raw_segment_id: '',
    render_index: 0,
    render_timerange: { start: 0, duration: 0 },
    responsive_layout: { enable: false, horizontal_pos_layout: 0, size_layout: 0, target_follow: '', vertical_pos_layout: 0 },
    reverse: false,
    source: 'segmentsourcenormal',
    source_timerange: null,
    speed: 1.0,
    state: 0,
    target_timerange: { start: 0, duration },
    template_id: '',
    template_scene: 'default',
    track_attribute: 0,
    track_render_index: 0,
    uniform_scale: null,
    visible: true,
    volume: 1.0,
  };
}

export const draftFileName = (platform = process.platform) => (platform === 'darwin' ? 'draft_info.json' : 'draft_content.json');

// Turns a plan into CapCut's own draft format. Every plan item becomes one segment the user can select by itself.
export function buildDraft(plan, probe = probeMedia, platform = process.platform) {
  const tpl = loadTemplate(plan.template || null);
  const [W, H] = plan.canvas;
  const nx = (x) => (x - W / 2) / (W / 2);
  const ny = (y) => (H / 2 - y) / (H / 2);
  const draft = clone(tpl.draft);
  if (platform === 'darwin') {
    if (draft.platform) draft.platform.os = 'mac';
    if (draft.last_modified_platform) draft.last_modified_platform.os = 'mac';
  }
  draft.id = newId();
  draft.canvas_config = { ...draft.canvas_config, width: W, height: H, ratio: W === H ? '1:1' : W > H ? '16:9' : '9:16' };
  draft.tracks = [];
  const store = draft.materials;
  const media = new Map();
  const probeCache = new Map();
  const probeCached = (file) => {
    if (!probeCache.has(file)) probeCache.set(file, probe(file));
    return probeCache.get(file);
  };

  // Resolve timeline fps up front so every segment snaps cleanly to exact frame ticks.
  let maxVideoFps = 0;
  for (const track of plan.tracks) {
    if (track.type !== 'video') continue;
    for (const item of track.items ?? []) {
      if (item.kind === 'image' || !item.file) continue;
      const info = probeCached(item.file);
      if (isNumber(info.fps) && info.fps > maxVideoFps) maxVideoFps = info.fps;
    }
  }
  const fps = isNumber(plan.fps) && plan.fps > 0
    ? plan.fps
    : (maxVideoFps > 0 && maxVideoFps <= 35 ? 30 : (draft.fps || 30));
  draft.fps = fps;
  const frameUs = Math.floor(1_000_000 / fps);
  // Adding 1e-9 avoids IEEE-754 drift (e.g. 45.8 + 2.15 = 47.949999999999996) splitting a half-frame boundary.
  const snapUs = (seconds) => Math.floor(Math.round(seconds * fps + 1e-9) * 1_000_000 / fps);
  const targetRange = (at, dur, minStart = 0) => {
    const start = Math.max(minStart, snapUs(at));
    const end = Math.max(start + frameUs, snapUs(at + dur));
    return { start, duration: end - start };
  };

  const addExtras = (segment, extras, speed = 1) => {
    segment.extra_material_refs = [];
    const added = {};
    for (const [kind, proto] of extras) {
      const extra = clone(proto);
      extra.id = newId();
      if (kind === 'speeds') extra.speed = speed;
      (store[kind] ??= []).push(extra);
      segment.extra_material_refs.push(extra.id);
      added[kind] = extra;
    }
    return added;
  };

  const buildGradeEffects = (gradeSpec) => {
    if (!gradeSpec || !Object.keys(tpl.grade).length) return [];
    const entries = gradeSpec === true
      ? Object.entries(tpl.grade).map(([k, eff]) => [k, eff?.value])
      : Object.entries(gradeSpec);
    const ids = [];
    for (const [etype, val] of entries) {
      if (!tpl.grade[etype] || !isNumber(val)) continue;
      const eff = clone(tpl.grade[etype]);
      eff.id = newId();
      eff.value = val;
      (store.effects ??= []).push(eff);
      ids.push(eff.id);
    }
    return ids;
  };

  const visualMaterial = (file, kind) => {
    if (media.has(file)) return media.get(file);
    const info = probeCached(file);
    const material = clone(kind === 'image' ? tpl.photoMat : tpl.video.mat);
    Object.assign(material, {
      id: newId(),
      path: file.replaceAll('\\', '/'),
      material_name: path.basename(file),
      width: info.width,
      height: info.height,
      type: kind === 'image' ? 'photo' : 'video',
      duration: kind === 'image' ? PHOTO_DURATION : us(info.duration),
      has_audio: kind === 'image' ? false : info.hasAudio,
    });
    store.videos.push(material);
    media.set(file, material);
    return material;
  };

  const audioMaterial = (file, kind) => {
    if (media.has(file)) return media.get(file);
    const material = clone(tpl.audioMat);
    Object.assign(material, {
      id: newId(),
      path: file.replaceAll('\\', '/'),
      name: path.basename(file),
      type: kind,
      duration: us(probeCached(file).duration),
      source_platform: 0,
      check_flag: 1,
    });
    (store.audios ??= []).push(material);
    media.set(file, material);
    return material;
  };

  // CapCut Desktop drops VP9 alpha in .webm; keep a sibling ProRes 4444 .mov alongside for transparent overlays.
  const capcutVideoFile = (item) => {
    if (!item.transparent || !item.file || path.extname(item.file).toLowerCase() !== '.webm' || !fs.existsSync(item.file)) return item.file;
    const mov = item.file.replace(/\.webm$/i, '.mov');
    if (fs.existsSync(mov) && fs.statSync(mov).mtimeMs >= fs.statSync(item.file).mtimeMs) return mov;
    const part = `${mov}.part.mov`;
    for (const inputArgs of [['-c:v', 'libvpx-vp9', '-i', item.file], ['-i', item.file]]) {
      const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...inputArgs, '-an', '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', part], { windowsHide: true, timeout: 120_000 });
      if (r.status === 0 && fs.existsSync(part)) {
        fs.renameSync(part, mov);
        return mov;
      }
      fs.rmSync(part, { force: true });
    }
    return item.file;
  };

  const visualSegment = (item, kind, render, isMain) => {
    const file = kind === 'video' ? capcutVideoFile(item) : item.file;
    const material = visualMaterial(file, kind);
    const speed = kind === 'image' ? 1 : item.speed ?? 1;
    const from = kind === 'image' ? 0 : item.from ?? 0;
    const segment = clone(tpl.video.seg);
    segment.id = newId();
    segment.material_id = material.id;
    addExtras(segment, tpl.video.extras, speed);
    const tr = targetRange(item.at, item.dur);
    const srcDur = Math.round(tr.duration * speed);
    let srcStart = kind === 'image' ? 0 : snapUs(from);
    if (kind === 'video' && material.duration > 0 && srcStart + srcDur > material.duration) {
      srcStart = Math.max(0, material.duration - srcDur);
    }
    segment.target_timerange = tr;
    segment.source_timerange = { start: srcStart, duration: srcDur };
    segment.speed = speed;
    segment.volume = kind === 'image' ? 0 : item.volume ?? (isMain ? 1 : 0);
    segment.last_nonzero_volume = 1;
    segment.render_index = render;
    segment.visible = true;
    // CapCut's scale 1 fits the material inside the canvas, so a small PNG needs scaling down to show at its own pixel size.
    // A plan video's scale 1 fills the canvas (as the renderer and web editor draw it), so a landscape clip scales up.
    const fit = Math.min(W / material.width, H / material.height) || 1;
    const cover = Math.max(W / material.width, H / material.height) || 1;
    const scaleOf = kind === 'image'
      ? (value) => (value * (item.width || material.width)) / (material.width * fit)
      : (value) => (value * cover) / fit;
    const first = (prop, fallback) => item.keyframes?.[prop]?.[0]?.[1] ?? fallback;
    const scale = scaleOf(first('scale', item.scale ?? 1));
    segment.clip = {
      ...segment.clip,
      scale: { x: scale, y: scale },
      transform: { x: nx(first('x', item.x ?? W / 2)), y: ny(first('y', item.y ?? H / 2)) },
      rotation: first('rotate', item.rotate ?? 0),
      alpha: first('opacity', item.opacity ?? 1),
    };
    segment.uniform_scale = { on: true, value: 1 };
    const convert = { x: nx, y: ny, scale: scaleOf, opacity: (v) => v, rotate: (v) => v };
    const kfBase = kind === 'image' ? 0 : srcStart;
    const kfMax = kind === 'image' ? tr.duration : srcStart + srcDur;
    segment.common_keyframes = Object.entries(item.keyframes ?? {})
      .map(([prop, points]) => keyframeList(prop, points, kfBase, kind === 'image' ? 1 : speed, convert[prop], kfBase, kfMax));
    if (kind === 'video') {
      // Plan-level grade goes on one shared Adjustment track; only explicit per-item grades attach to the clip.
      if (item.grade && (typeof item.grade === 'object' || !plan.grade)) {
        segment.extra_material_refs.push(...buildGradeEffects(item.grade));
      }
      if (item.transition) {
        const tName = typeof item.transition === 'string' ? item.transition : item.transition.name;
        const tDur = typeof item.transition === 'object' ? item.transition.dur : undefined;
        if (tpl.trans[tName]) {
          const trMat = clone(tpl.trans[tName]);
          trMat.id = newId();
          if (isNumber(tDur)) trMat.duration = Math.max(100_000, Math.round(tDur * 10) * 100_000);
          (store.transitions ??= []).push(trMat);
          segment.extra_material_refs.push(trMat.id);
        }
      }
    }
    return segment;
  };

  const textSegment = (item, render) => {
    const material = clone(tpl.text.mat);
    material.id = newId();
    const runs = (item.runs ?? [{ text: item.text, color: item.color }]).map((run) => ({ ...run, text: caseOf(run.text ?? '', item.textCase) }));
    const font = (item.font ?? plan.font).replaceAll('\\', '/');
    const px = item.size ?? DEFAULT_TEXT_SIZE;
    const size = Math.round((px * capcutFontScale(font) / PX_PER_SIZE) * 100) / 100;
    const alpha = item.opacity ?? 1;
    const bgSpec = item.bg ? (item.bg === true ? {} : item.bg) : null;
    const shadowSpec = item.shadow;
    const hasShadow = shadowSpec === false
      ? false
      : typeof shadowSpec === 'number'
        ? shadowSpec > 0
        : shadowSpec && typeof shadowSpec === 'object'
          ? (shadowSpec.alpha ?? 0.45) > 0
          : Boolean(material.has_shadow);
    const shadowAlpha = hasShadow
      ? (typeof shadowSpec === 'number'
        ? shadowSpec
        : shadowSpec && typeof shadowSpec === 'object'
          ? (shadowSpec.alpha ?? 0.45)
          : (material.shadow_alpha ?? 0.45))
      : 0;
    const shadowColor = shadowSpec && typeof shadowSpec === 'object'
      ? (shadowSpec.color ?? '#000000')
      : (material.shadow_color ?? '#000000');

    const base = JSON.parse(material.content).styles[0];
    let cursor = 0;
    const seenFonts = [];
    const styles = runs.map((run) => {
      const style = clone(base);
      const color = rgb(run.color ?? item.color ?? '#FFFFFF');
      const runFont = (run.font ?? font).replaceAll('\\', '/');
      const runSize = run.size ? Math.round((run.size * capcutFontScale(runFont) / PX_PER_SIZE) * 100) / 100 : size;
      style.range = [cursor, cursor + run.text.length];
      cursor += run.text.length;
      style.size = runSize;
      style.font.path = runFont;
      if (run.italic ?? item.italic) style.italic = true;
      else delete style.italic;
      if (item.bold) style.bold = true;
      else delete style.bold;
      if (item.underline) style.underline = true;
      else delete style.underline;
      if (runFont && !seenFonts.includes(runFont)) seenFonts.push(runFont);
      // Opacity lives in the fill: CapCut resets clip.alpha on text to 1 when it saves.
      style.fill = { alpha, content: { render_type: 'solid', solid: { color, alpha } } };
      if (item.stroke) style.strokes = [{ content: { render_type: 'solid', solid: { color: rgb(item.stroke.color) } }, mode: 0, width: item.stroke.width ?? 0.07 }];
      if (hasShadow) {
        style.shadows = [{
          thickness_projection_distance: 0,
          diffuse: 0.025,
          angle: -45,
          thickness_projection_enable: false,
          content: { render_type: 'solid', solid: { color: rgb(shadowColor) } },
          distance: 5,
          thickness_projection_angle: -45,
          alpha: shadowAlpha,
        }];
      } else {
        delete style.shadows;
      }
      return style;
    });
    material.content = JSON.stringify({ styles, text: runs.map((run) => run.text).join('') });
    const baseCheckFlag = Number.isInteger(material.check_flag) ? material.check_flag : 39;
    Object.assign(material, {
      type: 'text',
      words: { start_time: [], end_time: [], text: [] },
      font_size: styles[0]?.size ?? size,
      font_path: font,
      text_color: item.color ?? '#FFFFFF',
      text_alpha: alpha,
      alignment: { left: 0, center: 1, right: 2 }[item.align ?? 'center'] ?? 1,
      letter_spacing: item.tracking ?? 0,
      is_rich_text: seenFonts.length > 1 || runs.length > 1,
      fonts: seenFonts.length > 1
        ? seenFonts.map((fp) => ({ id: '', path: fp, resource_id: '', title: path.basename(fp, path.extname(fp)) }))
        : material.fonts,
      check_flag: bgSpec ? (baseCheckFlag | TEXT_BG_FLAG) : (baseCheckFlag & ~TEXT_BG_FLAG),
      background_style: bgSpec ? (bgSpec.style ?? 1) : 0,
      background_color: bgSpec ? (bgSpec.color ?? '#000000') : '',
      background_alpha: bgSpec ? (bgSpec.alpha ?? 0.4) : 1.0,
      background_round_radius: bgSpec ? (bgSpec.radius ?? 0.15) : 0.0,
      background_height: bgSpec?.height ?? 0.14,
      background_width: bgSpec?.width ?? 0.14,
      background_fill: '',
      has_shadow: hasShadow,
      shadow_alpha: shadowAlpha,
      shadow_color: shadowColor,
      underline: Boolean(item.underline),
      italic_degree: runs.some((run) => run.italic ?? item.italic) ? 10 : (material.italic_degree ?? 0),
    });
    (store.texts ??= []).push(material);
    const segment = clone(tpl.text.seg);
    segment.id = newId();
    segment.material_id = material.id;
    segment.extra_material_refs = [];
    const tr = targetRange(item.at, item.dur);
    const animations = [[item.in, 0.5, item.inDur], [item.out, 0.3, item.outDur], [item.loop, 1.0]].filter(([name]) => name).map(([name, share, own]) => {
      const animation = clone(tpl.anim[name]);
      animation.start = 0;
      animation.duration = share >= 1 ? tr.duration : Math.floor(Math.min(own ? us(own) : animation.duration, tr.duration * share));
      return animation;
    });
    if (animations.length) {
      const holder = clone(tpl.textAnimMat);
      holder.id = newId();
      holder.animations = animations;
      (store.material_animations ??= []).push(holder);
      segment.extra_material_refs.push(holder.id);
    }
    segment.target_timerange = tr;
    segment.render_index = render;
    const first = (prop, fallback) => item.keyframes?.[prop]?.[0]?.[1] ?? fallback;
    const scale = first('scale', 1);
    segment.clip = {
      ...segment.clip,
      scale: { x: scale, y: scale },
      transform: { x: nx(first('x', item.x ?? W / 2)), y: ny(first('y', item.y ?? H / 2)) },
      rotation: first('rotate', item.rotate ?? 0),
    };
    const convert = { x: nx, y: ny, scale: (v) => v, rotate: (v) => v };
    segment.common_keyframes = Object.entries(item.keyframes ?? {})
      .filter(([prop]) => prop !== 'opacity')
      .map(([prop, points]) => keyframeList(prop, points, 0, 1, convert[prop], 0, tr.duration));
    return segment;
  };

  const audioSegment = (item, kind) => {
    const proto = kind === 'extract_music' ? tpl.musicAudio : tpl.audio;
    const segment = clone(proto.seg);
    segment.id = newId();
    segment.material_id = audioMaterial(item.file, kind).id;
    const speed = item.speed ?? 1;
    const extras = addExtras(segment, proto.extras, speed);
    if (extras.audio_fades) {
      extras.audio_fades.fade_in_duration = us(item.fadeIn ?? 0);
      extras.audio_fades.fade_out_duration = us(item.fadeOut ?? 0);
    }
    const tr = targetRange(item.at, item.dur);
    segment.target_timerange = tr;
    segment.source_timerange = { start: us(item.from ?? 0), duration: Math.round(tr.duration * speed) };
    segment.speed = speed;
    segment.volume = item.volume ?? 1;
    segment.last_nonzero_volume = 1;
    segment.render_index = 0;
    return segment;
  };

  // Plan order is bottom to top. CapCut stacks by render_index, and text starts high, so anything above text has to go higher still.
  let render = 0;
  let hasMain = false;
  let total = 0;
  let adjustInsertAt = -1;
  for (let trackIndex = 0; trackIndex < plan.tracks.length; trackIndex += 1) {
    const track = plan.tracks[trackIndex];
    const type = track.type === 'image' ? 'video' : track.type;
    const isMain = type === 'video' && !hasMain;
    if (isMain) hasMain = true;
    const out = {
      attribute: 0,
      flag: type === 'video' && !isMain ? 2 : 0,
      id: newId(),
      is_default_name: !track.name,
      name: track.name ?? '',
      segments: [],
      type,
    };
    let trackRender = 0;
    if (type === 'text') {
      render = Math.max(render + 1, TEXT_RENDER_BASE);
      trackRender = render;
    } else if (type === 'video') {
      trackRender = isMain ? 0 : (render += 1);
    }
    const audioKind = track.music ? 'extract_music' : 'sound';
    const items = [...track.items].sort((a, b) => a.at - b.at);
    if (isMain) {
      // CapCut's main track is magnetic: on open it pulls every clip left over any gap, so gaps get a black still instead.
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const end = i ? items[i - 1].at + items[i - 1].dur : 0;
        if (items[i].at - end > 0.001) items.splice(i, 0, { file: GAP_FILLER, kind: 'image', at: end, dur: items[i].at - end, width: W });
      }
    }
    let prevEnd = 0;
    for (const item of items) {
      const segment = track.type === 'text' ? textSegment(item, trackRender)
        : track.type === 'audio' ? audioSegment(item, audioKind)
          : visualSegment(item, item.kind ?? track.type, trackRender, isMain);
      // Guard against 4-decimal rounding in plan.json pushing adjacent clips onto opposite sides of a half-frame boundary.
      if (out.segments.length && segment.target_timerange.start < prevEnd) {
        const prev = out.segments[out.segments.length - 1];
        const trimmed = segment.target_timerange.start - prev.target_timerange.start;
        if (trimmed >= frameUs) {
          prev.target_timerange.duration = trimmed;
          if (prev.source_timerange) prev.source_timerange.duration = Math.round(trimmed * (prev.speed ?? 1));
        } else {
          const shift = prevEnd - segment.target_timerange.start;
          segment.target_timerange.start = prevEnd;
          segment.target_timerange.duration = Math.max(frameUs, segment.target_timerange.duration - shift);
          if (segment.source_timerange) segment.source_timerange.duration = Math.round(segment.target_timerange.duration * (segment.speed ?? 1));
        }
      }
      if (track.off) segment.visible = false;
      out.segments.push(segment);
      const tr = segment.target_timerange;
      prevEnd = tr.start + tr.duration;
      total = Math.max(total, prevEnd);
    }
    draft.tracks.push(out);
    // Track the top of the visible footage block (A-roll / B-roll) so the shared Adjustment track grades footage without tinting logos or text.
    if (track.type === 'video' && !track.off && out.segments.length) {
      adjustInsertAt = draft.tracks.length;
    }
  }
  if (plan.grade && total > 0 && adjustInsertAt > 0) {
    const gradeEffectIds = buildGradeEffects(plan.grade);
    if (gradeEffectIds.length) {
      const placeholderId = newId();
      (store.placeholders ??= []).push({ id: placeholderId, material_resource_id: '', name: 'Adjust1', type: 'adjust' });
      draft.tracks.splice(adjustInsertAt, 0, {
        attribute: 0,
        flag: 0,
        id: newId(),
        is_default_name: false,
        name: 'Chỉnh màu',
        segments: [adjustSegment(placeholderId, gradeEffectIds, total)],
        type: 'adjust',
      });
    }
  }
  // CapCut video effects (plan.effects), on effect tracks right above the footage like the learned sample had them.
  const effectLanes = [];
  for (const effect of [...(plan.effects ?? [])].filter((e) => tpl.effect[e?.name]?.mat && tpl.effect[e.name]?.seg).sort((a, b) => a.at - b.at)) {
    const material = clone(tpl.effect[effect.name].mat);
    material.id = newId();
    (store.video_effects ??= []).push(material);
    const segment = clone(tpl.effect[effect.name].seg);
    Object.assign(segment, { id: newId(), material_id: material.id, extra_material_refs: [], common_keyframes: [], visible: true, target_timerange: targetRange(effect.at, effect.dur) });
    const start = segment.target_timerange.start;
    let lane = effectLanes.find((l) => l.end <= start);
    if (!lane) effectLanes.push(lane = { end: 0, track: { attribute: 0, flag: 0, id: newId(), is_default_name: false, name: 'Hiệu ứng', segments: [], type: 'effect' } });
    lane.track.segments.push(segment);
    lane.end = start + segment.target_timerange.duration;
    total = Math.max(total, lane.end);
  }
  if (effectLanes.length) draft.tracks.splice(adjustInsertAt > 0 ? adjustInsertAt : draft.tracks.length, 0, ...effectLanes.map((l) => l.track));
  draft.tracks.forEach((track, idx) => {
    for (const segment of track.segments) segment.track_render_index = idx;
  });
  draft.duration = total;
  return draft;
}

// CapCut opens whichever copy it likes (draft_content.json on Windows, draft_info.json on macOS), so every copy has to match.
function writeTimeline(projectDir, draft) {
  const text = JSON.stringify(draft);
  const timeline = path.join(projectDir, 'Timelines', draft.id);
  fs.mkdirSync(timeline, { recursive: true });
  for (const target of ['draft_content.json', 'draft_content.json.bak', 'draft_info.json', 'draft_info.json.bak', 'template-2.tmp']) {
    fs.writeFileSync(path.join(projectDir, target), text);
    fs.writeFileSync(path.join(timeline, target), text);
  }
}

// The stage is a private copy of CapCut's project folder: nothing here can collide with a CapCut that is open.
export function stageDraft(stageRoot, draft, platform = process.platform) {
  const tpl = loadTemplate();
  const projectDir = path.join(stageRoot, STAGE_PROJECT);
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.mkdirSync(projectDir, { recursive: true });
  writeTimeline(projectDir, draft);
  const now = Date.now() * 1000;
  const projectFolder = projectDir.replaceAll('\\', '/');
  const rootFolder = stageRoot.replaceAll('\\', '/');
  const projectId = newId();
  fs.writeFileSync(path.join(projectDir, 'Timelines', 'project.json'), JSON.stringify({
    config: { color_space: -1, render_index_track_mode_on: false, use_float_render: false },
    create_time: now,
    id: projectId,
    main_timeline_id: draft.id,
    timelines: [{ create_time: now, id: draft.id, is_marked_delete: false, name: 'Dòng thời gian 01', update_time: now }],
    update_time: now,
    version: 0,
  }));
  fs.writeFileSync(path.join(projectDir, 'timeline_layout.json'), JSON.stringify({
    dockItems: [{ dockIndex: 0, ratio: 1, timelineIds: [draft.id], timelineNames: ['Dòng thời gian 01'] }],
    layoutOrientation: 1,
  }));
  const identity = { draft_fold_path: projectFolder, draft_id: newId(), draft_name: STAGE_NAME, draft_root_path: rootFolder, tm_duration: draft.duration, tm_draft_create: now, tm_draft_modified: now };
  const meta = clone(tpl.meta);
  const binItems = [];
  const seenPaths = new Set();
  for (const v of draft.materials?.videos ?? []) {
    if (!v?.path || v.path === GAP_FILLER || seenPaths.has(v.path)) continue;
    seenPaths.add(v.path);
    const isPhoto = v.type === 'photo';
    binItems.push({
      ai_group_type: '',
      create_time: -1,
      duration: isPhoto ? 5_000_000 : (v.duration ?? 0),
      enter_from: 0,
      extra_info: v.material_name || path.basename(v.path),
      file_Path: v.path,
      height: v.height ?? 0,
      id: newId(),
      import_time: -1,
      import_time_ms: -1,
      item_source: 1,
      material_color_tag: '',
      md5: '',
      metetype: isPhoto ? 'photo' : 'video',
      roughcut_time_range: isPhoto ? { duration: -1, start: -1 } : { duration: v.duration ?? 0, start: 0 },
      sub_time_range: { duration: -1, start: -1 },
      type: 0,
      width: v.width ?? 0,
    });
  }
  if (Array.isArray(meta.draft_materials)) {
    const mediaBucket = meta.draft_materials.find((g) => g.type === 0);
    if (mediaBucket) mediaBucket.value = binItems;
  }
  fs.writeFileSync(path.join(projectDir, 'draft_meta_info.json'), JSON.stringify({ ...meta, ...identity }));
  fs.writeFileSync(path.join(stageRoot, 'root_meta_info.json'), JSON.stringify({
    all_draft_store: [{ ...tpl.rootEntry, ...identity, draft_json_file: `${projectFolder}/${draftFileName(platform)}` }],
    draft_ids: 1,
    root_path: rootFolder,
  }));
}

export const stagedDraftFile = (stageRoot) => path.join(stageRoot, STAGE_PROJECT, 'draft_content.json');

// An effect CapCut does not have becomes the nearest one it does: the registry's `capcut` name, else any alias.
// null: a system effect with nothing close in this template, so CapCut gets none. A name the registry
// does not know either is kept, so validatePlan still reports the typo.
const toCapcutName = (name, resolve, table, known) => {
  if (known.includes(name)) return name;
  const info = table[resolve(name)];
  if (!info) return name;
  // A skill's tpl.json may name the CapCut effect in another language: try the names of the entry it falls back to.
  const nearest = table[resolve(info.capcut)];
  return [info.capcut, ...info.aliases, ...(nearest?.aliases ?? [])].find((n) => known.includes(n)) ?? null;
};

/**
 * The plan as CapCut should get it: empty and hidden tracks left out (a hidden video track above the main one stays,
 * switched off), system effects swapped for CapCut ones.
 * `dropped` lists effects with no CapCut counterpart, left out of the project.
 */
export function forCapcut(plan) {
  let caps;
  try {
    caps = templateCapabilities(typeof plan?.template === 'string' && fs.existsSync(plan.template) ? plan.template : null);
  } catch {
    caps = templateCapabilities(null); // validatePlan reports the bad template
  }
  const dropped = new Set();
  const swap = (name, ...rest) => {
    const mapped = toCapcutName(name, ...rest);
    if (mapped === null) dropped.add(name);
    return mapped ?? undefined;
  };
  // A hidden video track above the main one goes to CapCut switched off (e.g. a copy of the speaker kept for CapCut's
  // cut-out); any other hidden track is left out.
  let seenVideo = false;
  const kept = (plan?.tracks ?? []).filter((t) => {
    if (!t.items?.length) return false;
    if (t.hidden) return t.type === 'video' && seenVideo;
    if (t.type === 'video') seenVideo = true;
    return true;
  });
  const tracks = kept.map(({ hidden, muted, locked, ...track }) => ({
    ...track,
    ...(hidden ? { off: true } : {}),
    items: track.items.map((raw) => {
      const item = muted ? { ...raw, volume: 0 } : raw;
      if (track.type === 'text') {
        const out = { ...item };
        for (const key of ['in', 'out']) if (item[key]) out[key] = swap(item[key], resolveTextAnim, TEXT_ANIMS, caps.animations);
        if (item.loop) out.loop = swap(item.loop, resolveLoop, TEXT_LOOPS, caps.animations);
        return out;
      }
      if (track.type !== 'video' || !item.transition) return item;
      const name = typeof item.transition === 'string' ? item.transition : item.transition.name;
      const mapped = swap(name, resolveTransition, TRANSITIONS, caps.transitions);
      if (!mapped) return { ...item, transition: undefined };
      return { ...item, transition: typeof item.transition === 'string' ? mapped : { ...item.transition, name: mapped } };
    }),
  }));
  return { plan: { ...plan, tracks }, dropped: [...dropped] };
}

/** Checks plan.json and builds the CapCut project beside it. Returns the errors, or the built draft. */
export function buildStage(planFile) {
  const { plan, dropped } = forCapcut(JSON.parse(fs.readFileSync(planFile, 'utf8')));
  const errors = validatePlan(plan);
  if (errors.length) return { errors, plan, dropped };
  const draft = buildDraft(plan);
  stageDraft(path.dirname(planFile), draft);
  return { errors, plan, draft, dropped };
}

export function capcutRunning() {
  if (process.platform === 'darwin') {
    const result = spawnSync('pgrep', ['-ix', 'CapCut'], { encoding: 'utf8' });
    return result.status === 0;
  }
  const result = spawnSync('tasklist', ['/FI', 'IMAGENAME eq CapCut.exe', '/NH'], { encoding: 'utf8', windowsHide: true });
  return (result.stdout ?? '').includes('CapCut.exe');
}

// Windows forbids these in folder names, and CapCut lists projects by this name.
export function projectName(order) {
  const title = String(order.title ?? '').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 60);
  return title || 'video';
}

// Avoid colliding with an existing CapCut project of another order (or a manual project) on first install.
export function freeProjectName(draftsRoot, base) {
  if (!draftsRoot || !fs.existsSync(path.join(draftsRoot, base))) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base} (${n})`;
    if (!fs.existsSync(path.join(draftsRoot, candidate))) return candidate;
  }
}

function writeJsonAtomic(file, value) {
  const temp = `${file}.web-order.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value));
  fs.renameSync(temp, file);
}

export const installedDraftFile = (draftsRoot, name, platform = process.platform) => path.join(draftsRoot, name, draftFileName(platform));

// Caller must have checked CapCut is closed: it rewrites its project list on exit, and would drop this entry.
export function installStage(stageRoot, draftsRoot, name, backupRoot, platform = process.platform) {
  const stageDir = path.join(stageRoot, STAGE_PROJECT);
  const target = path.join(draftsRoot, name);
  const targetFolder = target.replaceAll('\\', '/');
  const rootFolder = draftsRoot.replaceAll('\\', '/');
  if (fs.existsSync(target)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.mkdirSync(backupRoot, { recursive: true });
    fs.cpSync(target, path.join(backupRoot, stamp), { recursive: true });
    fs.rmSync(target, { recursive: true, force: true });
  }
  // CapCut's folder can be a junction to another drive, and Node cannot create a new folder through one.
  fs.cpSync(stageDir, path.join(fs.realpathSync(draftsRoot), name), { recursive: true });

  const draftFile = draftFileName(platform);
  const metaFile = path.join(target, 'draft_meta_info.json');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  const contentPath = fs.existsSync(path.join(target, draftFile)) ? path.join(target, draftFile) : path.join(target, 'draft_content.json');
  const duration = JSON.parse(fs.readFileSync(contentPath, 'utf8')).duration;
  const now = Date.now() * 1000;
  const identity = { draft_fold_path: targetFolder, draft_name: name, draft_root_path: rootFolder, tm_duration: duration, tm_draft_modified: now };
  writeJsonAtomic(metaFile, { ...meta, ...identity });

  const rootFile = path.join(draftsRoot, 'root_meta_info.json');
  const root = fs.existsSync(rootFile) ? JSON.parse(fs.readFileSync(rootFile, 'utf8')) : { all_draft_store: [], draft_ids: 0, root_path: rootFolder };
  if (fs.existsSync(rootFile)) fs.copyFileSync(rootFile, `${rootFile}.web-order.bak`);
  const entry = {
    ...loadTemplate().rootEntry,
    ...identity,
    draft_id: meta.draft_id,
    draft_json_file: `${targetFolder}/${draftFile}`,
    tm_draft_create: meta.tm_draft_create ?? now,
  };
  const others = root.all_draft_store.filter((item) => item.draft_name !== name);
  const isNew = others.length === root.all_draft_store.length;
  writeJsonAtomic(rootFile, { ...root, all_draft_store: [entry, ...others], draft_ids: root.draft_ids + (isNew ? 1 : 0) });
  return sha256File(fs.existsSync(installedDraftFile(draftsRoot, name, platform)) ? installedDraftFile(draftsRoot, name, platform) : contentPath);
}
