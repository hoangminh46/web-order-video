// Commands shared by the toolbar, keyboard shortcuts, library and inspector.
import { TRANSITIONS } from '../../src/registry.ts';
import { api, baseName } from './api.ts';
import {
  addItem, arollIndex, deleteItem, duplicateItem, endOf, type EItem, type ETrack, findItem, MIN_DUR, newId, planEnd, type Plan,
  splitItem, updateItem, withoutIds,
} from './ops.ts';
import { edit, get, type LibItem, set } from './store.ts';

/** Only one editor tab per page load; its first save keeps a version of what was there before. */
export const SESSION = Math.random().toString(36).slice(2);

export function select(id: string | null) {
  set({ selected: id });
}

const note = (text: string, kind: 'ok' | 'error' = 'ok') => {
  set({ message: { kind, text } });
  setTimeout(() => {
    if (get().message?.text === text) set({ message: null });
  }, kind === 'error' ? 6000 : 2500);
};
export const showError = (err: unknown) => note(err instanceof Error ? err.message : String(err), 'error');

/** The item a split or delete acts on: the selected one, else the A-roll clip under the playhead. */
function target(): string | null {
  const s = get();
  if (s.selected) return s.selected;
  const a = arollIndex(s.plan);
  return a < 0 ? null : s.plan.tracks[a].items.find((it) => it.at <= s.time && s.time < endOf(it))?.id ?? null;
}

export function splitAtPlayhead() {
  const id = target();
  if (!id) return;
  const t = get().time;
  edit((p) => splitItem(p, id, t));
}

export function removeSelected() {
  const id = get().selected;
  if (!id) return;
  edit((p) => deleteItem(p, id));
  select(null);
}

export function duplicateSelected() {
  const id = get().selected;
  if (!id) return;
  let copy = id;
  edit((p) => {
    const r = duplicateItem(p, id);
    copy = r.id;
    return r.plan;
  });
  select(copy);
}

export function patchSelected(patch: Partial<EItem>, key = '') {
  const id = get().selected;
  if (id) edit((p) => updateItem(p, id, patch), key);
}

export async function save() {
  const s = get();
  if (s.saving || s.locked || !s.dirty) return;
  set({ saving: true });
  try {
    const r = await api<{ hash: string; capcut?: string | null }>(`/orders/${s.orderId}/editor`, { method: 'PUT', body: { plan: withoutIds(s.plan), base: s.base, session: SESSION } });
    // Edits made while saving stay unsaved.
    set({ base: r.hash, dirty: get().plan !== s.plan, saving: false });
    note(r.capcut ?? 'Đã lưu');
  } catch (err) {
    set({ saving: false });
    showError(err);
  }
}

/** Saves if needed, then queues the finished MP4 of the saved plan. */
export async function exportMp4() {
  if (get().dirty) await save();
  if (get().dirty) return;
  try {
    await api(`/orders/${get().orderId}/render`, { method: 'POST' });
    note('Đã đưa vào hàng đợi xuất MP4. Theo dõi tiến độ ở trang order.');
  } catch (err) {
    showError(err);
  }
}

// ---------- adding from the library ----------

export type LibKind = 'video' | 'image' | 'sfx' | 'music';

/** Adds a library file at time `at`, on track `ti` when it fits there. Returns the new item's id. */
export function addMedia(kind: LibKind, lib: LibItem, at: number, ti = -1): string {
  set({ media: { ...get().media, [lib.path]: lib.url }, info: { ...get().info, [lib.path]: { dur: lib.dur, w: lib.w, h: lib.h } } });
  const s = get();
  const [cw, ch] = s.plan.canvas;
  const srcDur = lib.dur ?? 3;
  let type: ETrack['type'];
  let item: Omit<EItem, 'id'>;
  if (kind === 'video') {
    type = 'video';
    item = { file: lib.path, at, dur: Math.min(srcDur, 3), from: 0, volume: 0 };
  } else if (kind === 'image') {
    type = 'image';
    const w = lib.w && lib.h ? Math.min(cw * 0.5, lib.w) : cw * 0.4;
    item = { file: lib.path, at, dur: 3, x: cw / 2, y: ch / 2, width: Math.round(w) };
  } else {
    type = 'audio';
    const music = kind === 'music';
    item = music
      ? { file: lib.path, at, dur: Math.min(srcDur, Math.max(MIN_DUR, planEnd(s.plan) - at)), from: 0, volume: 0.2, fadeIn: 0.3, fadeOut: 0.8 }
      : { file: lib.path, at, dur: srcDur, volume: 0.6 };
  }
  // A B-roll never goes on the A-roll track; another video track (or a new one) takes it.
  const wanted = ti >= 0 && ti !== arollIndex(s.plan) && s.plan.tracks[ti].type === type ? ti : -1;
  let id = '';
  edit((p) => {
    const r = addItem(p, type, item, wanted);
    id = r.id;
    if (kind === 'music') {
      const t = findItem(r.plan, id)!.track;
      if (t.items.length === 1) t.music = true;
    }
    return r.plan;
  });
  select(id);
  return id;
}

/** Text styles already in the plan, so new text looks like the rest of the video. */
export function textStyles(plan: Plan): EItem[] {
  const seen = new Map<string, EItem>();
  for (const t of plan.tracks) {
    if (t.type !== 'text') continue;
    for (const it of t.items) {
      const { at: _a, dur: _d, id: _i, text: _t, runs, x: _x, y: _y, keyframes: _k, ...style } = it;
      const key = JSON.stringify({ ...style, run: runs?.[0] && { ...runs[0], text: '' } });
      if (!seen.has(key)) seen.set(key, { ...it, text: it.text ?? runs?.map((r) => r.text).join('') ?? '' });
    }
  }
  return [...seen.values()].slice(0, 12);
}

export function addText(style: Partial<EItem> | null, ti = -1, at = get().time) {
  const s = get();
  const [cw, ch] = s.plan.canvas;
  const base: Omit<EItem, 'id'> = style
    ? { ...structuredClone(style), at, dur: Math.max(1, style.dur ?? 2) }
    : { at, dur: 2, text: 'Chữ mới', size: 72, color: '#FFFFFF', x: cw / 2, y: ch / 2, align: 'center', shadow: 0.9, in: 'Mini Zoom' };
  delete (base as Partial<EItem>).id;
  if (style?.runs?.length) {
    // A styled run line becomes plain text in the first run's look.
    const r = style.runs[0];
    base.text = style.runs.map((x) => x.text).join('').trim() || 'Chữ mới';
    base.color = r.color ?? base.color;
    base.size = r.size ?? base.size;
    base.font = r.font ?? base.font;
    delete base.runs;
  }
  let id = '';
  edit((p) => {
    const r = addItem(p, 'text', base, ti);
    id = r.id;
    return r.plan;
  });
  select(id);
}

/** Transitions are stored under their CapCut name when they have one, so a CapCut export can still use them. */
export const transitionName = (key: string) => {
  const t = TRANSITIONS[key];
  return t.aliases.includes(t.capcut) ? t.capcut : key;
};

export const describeItem = (it: EItem) => it.text ?? it.runs?.map((r) => r.text).join('') ?? baseName(it.file);

