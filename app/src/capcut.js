import { spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEMPLATE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'capcut-template.json');
export const CAPCUT_TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'capcut.mjs');
export const STAGE_PROJECT = 'project';
export const STAGE_NAME = 'order';

const PHOTO_DURATION = 10_800_000_000;
const DEFAULT_TEXT_SIZE = 80;
const OVERLAP_TOLERANCE = 1000;
const TEXT_RENDER_BASE = 14000;
// Measured by the dailychitrang skill: 1 CapCut size unit is 5.05 px on a 1080 wide canvas at scale 1.
const PX_PER_SIZE = 5.05;
// Average glyph width as a share of font size: only good enough to catch a line that plainly runs off the frame.
const AVERAGE_GLYPH_WIDTH = 0.55;
const KF = { x: 'KFTypePositionX', y: 'KFTypePositionY', scale: 'KFTypeScaleX', opacity: 'KFTypeGlobalAlpha' };

const loadTemplate = () => JSON.parse(fs.readFileSync(TEMPLATE_PATH, 'utf8'));
export const animationNames = () => Object.keys(loadTemplate().anim);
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
  const result = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height:stream_side_data=rotation:stream_tags=rotate', '-of', 'json', file], { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(`ffprobe không đọc được ${file}`);
  const info = JSON.parse(result.stdout);
  const video = info.streams.find((s) => s.codec_type === 'video');
  const rotation = Number(video?.tags?.rotate ?? video?.side_data_list?.find((d) => 'rotation' in d)?.rotation ?? 0);
  const swap = Math.abs(rotation) % 180 === 90;
  return {
    duration: Number(info.format.duration) || 0,
    width: (swap ? video?.height : video?.width) ?? 0,
    height: (swap ? video?.width : video?.height) ?? 0,
    hasAudio: info.streams.some((s) => s.codec_type === 'audio'),
  };
}

function checkKeyframes(item, where, errors) {
  for (const [prop, points] of Object.entries(item.keyframes ?? {})) {
    if (!KF[prop]) errors.push(`${where}: keyframes.${prop} không hỗ trợ (chỉ x, y, scale, opacity)`);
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
  const known = animationNames();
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
        for (const color of [item.color, ...(item.runs ?? []).map((r) => r.color)]) {
          if (color !== undefined && !isHex(color)) errors.push(`${where}: màu phải dạng #RRGGBB`);
        }
        // No silent fallback: a default font is how the project ends up looking different from the demo.
        const font = item.font ?? plan.font;
        if (!font) errors.push(`${where}: thiếu font, hãy dùng đúng file font của video demo`);
        else if (!/\.(ttf|otf)$/i.test(font)) errors.push(`${where}: CapCut chỉ đọc font .ttf hoặc .otf (${font})`);
        else if (!path.isAbsolute(font) || !exists(font)) errors.push(`${where}: không thấy font ${font}`);
        for (const name of [item.in, item.out]) {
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

function keyframeList(prop, points, base, speed, convert) {
  return {
    id: newId(),
    material_id: '',
    property_type: KF[prop],
    keyframe_list: points.map(([t, value]) => ({
      id: newId(),
      curveType: 'Line',
      // Keyframe time on video is source time; on text and photos it counts from the segment start.
      time_offset: us(base + t * speed),
      left_control: { x: 0, y: 0 },
      right_control: { x: 0, y: 0 },
      values: [convert(value)],
      string_value: '',
      graphID: '',
    })),
  };
}

// Turns a plan into CapCut's own draft format. Every plan item becomes one segment the user can select by itself.
export function buildDraft(plan, probe = probeMedia) {
  const tpl = loadTemplate();
  const [W, H] = plan.canvas;
  const nx = (x) => (x - W / 2) / (W / 2);
  const ny = (y) => (H / 2 - y) / (H / 2);
  const draft = clone(tpl.draft);
  draft.id = newId();
  draft.canvas_config = { ...draft.canvas_config, width: W, height: H, ratio: W === H ? '1:1' : W > H ? '16:9' : '9:16' };
  draft.tracks = [];
  const store = draft.materials;
  const media = new Map();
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

  const visualMaterial = (file, kind) => {
    if (media.has(file)) return media.get(file);
    const info = probe(file);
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
      duration: us(probe(file).duration),
      source_platform: 0,
      check_flag: 1,
    });
    (store.audios ??= []).push(material);
    media.set(file, material);
    return material;
  };

  const visualSegment = (item, kind, render, isMain) => {
    const material = visualMaterial(item.file, kind);
    const speed = kind === 'image' ? 1 : item.speed ?? 1;
    const from = kind === 'image' ? 0 : item.from ?? 0;
    const segment = clone(tpl.video.seg);
    segment.id = newId();
    segment.material_id = material.id;
    addExtras(segment, tpl.video.extras, speed);
    segment.target_timerange = { start: us(item.at), duration: us(item.dur) };
    segment.source_timerange = { start: us(from), duration: us(item.dur * speed) };
    segment.speed = speed;
    segment.volume = kind === 'image' ? 0 : item.volume ?? (isMain ? 1 : 0);
    segment.last_nonzero_volume = 1;
    segment.render_index = render;
    segment.visible = true;
    // Scale 1 means "fits the canvas", so a small PNG needs scaling down to show at its own pixel size.
    const fit = Math.min(W / material.width, H / material.height) || 1;
    const scaleOf = kind === 'image'
      ? (value) => (value * (item.width || material.width)) / (material.width * fit)
      : (value) => value;
    const first = (prop, fallback) => item.keyframes?.[prop]?.[0]?.[1] ?? fallback;
    const scale = scaleOf(first('scale', item.scale ?? 1));
    segment.clip = {
      ...segment.clip,
      scale: { x: scale, y: scale },
      transform: { x: nx(first('x', item.x ?? W / 2)), y: ny(first('y', item.y ?? H / 2)) },
      alpha: first('opacity', item.opacity ?? 1),
    };
    segment.uniform_scale = { on: true, value: 1 };
    const convert = { x: nx, y: ny, scale: scaleOf, opacity: (v) => v };
    segment.common_keyframes = Object.entries(item.keyframes ?? {})
      .map(([prop, points]) => keyframeList(prop, points, from, kind === 'image' ? 1 : speed, convert[prop]));
    return segment;
  };

  const textSegment = (item, render) => {
    const material = clone(tpl.text.mat);
    material.id = newId();
    const runs = item.runs ?? [{ text: item.text, color: item.color }];
    const font = (item.font ?? plan.font).replaceAll('\\', '/');
    const px = item.size ?? DEFAULT_TEXT_SIZE;
    const size = Math.round((px / PX_PER_SIZE) * 100) / 100;
    const alpha = item.opacity ?? 1;
    const base = JSON.parse(material.content).styles[0];
    let cursor = 0;
    const styles = runs.map((run) => {
      const style = clone(base);
      const color = rgb(run.color ?? item.color ?? '#FFFFFF');
      style.range = [cursor, cursor + run.text.length];
      cursor += run.text.length;
      style.size = size;
      style.font.path = font;
      // Opacity lives in the fill: CapCut resets clip.alpha on text to 1 when it saves.
      style.fill = { alpha, content: { render_type: 'solid', solid: { color, alpha } } };
      if (item.stroke) style.strokes = [{ content: { render_type: 'solid', solid: { color: rgb(item.stroke.color) } }, mode: 0, width: item.stroke.width ?? 0.07 }];
      return style;
    });
    material.content = JSON.stringify({ styles, text: runs.map((run) => run.text).join('') });
    Object.assign(material, {
      type: 'text',
      font_size: size,
      font_path: font,
      text_color: item.color ?? '#FFFFFF',
      text_alpha: alpha,
      alignment: { left: 0, center: 1, right: 2 }[item.align ?? 'center'] ?? 1,
      letter_spacing: item.tracking ?? 0,
    });
    (store.texts ??= []).push(material);
    const segment = clone(tpl.text.seg);
    segment.id = newId();
    segment.material_id = material.id;
    segment.extra_material_refs = [];
    const animations = [[item.in, 0.5], [item.out, 0.3]].filter(([name]) => name).map(([name, share]) => {
      const animation = clone(tpl.anim[name]);
      animation.start = 0;
      animation.duration = Math.floor(Math.min(animation.duration, us(item.dur) * share));
      return animation;
    });
    if (animations.length) {
      const holder = clone(tpl.textAnimMat);
      holder.id = newId();
      holder.animations = animations;
      (store.material_animations ??= []).push(holder);
      segment.extra_material_refs.push(holder.id);
    }
    segment.target_timerange = { start: us(item.at), duration: us(item.dur) };
    segment.render_index = render;
    const first = (prop, fallback) => item.keyframes?.[prop]?.[0]?.[1] ?? fallback;
    const scale = first('scale', 1);
    segment.clip = {
      ...segment.clip,
      scale: { x: scale, y: scale },
      transform: { x: nx(first('x', item.x ?? W / 2)), y: ny(first('y', item.y ?? H / 2)) },
    };
    const convert = { x: nx, y: ny, scale: (v) => v };
    segment.common_keyframes = Object.entries(item.keyframes ?? {})
      .filter(([prop]) => prop !== 'opacity')
      .map(([prop, points]) => keyframeList(prop, points, 0, 1, convert[prop]));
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
    segment.target_timerange = { start: us(item.at), duration: us(item.dur) };
    segment.source_timerange = { start: us(item.from ?? 0), duration: us(item.dur * speed) };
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
  for (const track of plan.tracks) {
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
    for (const item of [...track.items].sort((a, b) => a.at - b.at)) {
      const segment = track.type === 'text' ? textSegment(item, trackRender)
        : track.type === 'audio' ? audioSegment(item, audioKind)
          : visualSegment(item, track.type, trackRender, isMain);
      segment.track_render_index = draft.tracks.length;
      out.segments.push(segment);
      total = Math.max(total, us(item.at) + us(item.dur));
    }
    draft.tracks.push(out);
  }
  draft.duration = total;
  return draft;
}

// CapCut opens whichever copy it likes, so every copy of the timeline has to match.
function writeTimeline(projectDir, draft) {
  const text = JSON.stringify(draft);
  const timeline = path.join(projectDir, 'Timelines', draft.id);
  fs.mkdirSync(timeline, { recursive: true });
  for (const target of ['draft_content.json', 'draft_content.json.bak', 'template-2.tmp']) {
    fs.writeFileSync(path.join(projectDir, target), text);
    fs.writeFileSync(path.join(timeline, target), text);
  }
}

// The stage is a private copy of CapCut's project folder: nothing here can collide with a CapCut that is open.
export function stageDraft(stageRoot, draft) {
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
  fs.writeFileSync(path.join(projectDir, 'draft_meta_info.json'), JSON.stringify({ ...tpl.meta, ...identity }));
  fs.writeFileSync(path.join(stageRoot, 'root_meta_info.json'), JSON.stringify({
    all_draft_store: [{ ...tpl.rootEntry, ...identity, draft_json_file: `${projectFolder}/draft_content.json` }],
    draft_ids: 1,
    root_path: rootFolder,
  }));
}

export const stagedDraftFile = (stageRoot) => path.join(stageRoot, STAGE_PROJECT, 'draft_content.json');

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
  const title = String(order.title).replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 60);
  return `Order ${order.id} - ${title || 'video'}`;
}

function writeJsonAtomic(file, value) {
  const temp = `${file}.web-order.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value));
  fs.renameSync(temp, file);
}

export const installedDraftFile = (draftsRoot, name) => path.join(draftsRoot, name, 'draft_content.json');

// Caller must have checked CapCut is closed: it rewrites its project list on exit, and would drop this entry.
export function installStage(stageRoot, draftsRoot, name, backupRoot) {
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

  const metaFile = path.join(target, 'draft_meta_info.json');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  const duration = JSON.parse(fs.readFileSync(path.join(target, 'draft_content.json'), 'utf8')).duration;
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
    draft_json_file: `${targetFolder}/draft_content.json`,
    tm_draft_create: meta.tm_draft_create ?? now,
  };
  const others = root.all_draft_store.filter((item) => item.draft_name !== name);
  const isNew = others.length === root.all_draft_store.length;
  writeJsonAtomic(rootFile, { ...root, all_draft_store: [entry, ...others], draft_ids: root.draft_ids + (isNew ? 1 : 0) });
  return sha256File(installedDraftFile(draftsRoot, name));
}
