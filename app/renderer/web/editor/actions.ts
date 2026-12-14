// Commands shared by the toolbar, keyboard shortcuts, library and inspector.
import { TRANSITIONS } from '../../src/registry.ts';
import { api, baseName } from './api.ts';
import {
  addItem, arollIndex, deleteItem, duplicateItem, endOf, type EItem, type ETrack, findItem, MIN_DUR, newId, planEnd, type Plan,
  type Palette, recolor, splitItem, updateItem, voiceIndexes, withIds, withoutIds,
} from './ops.ts';
import { edit, get, type LibItem, set } from './store.ts';

/** Only one editor tab per page load; its first save keeps a version of what was there before. */
export const SESSION = Math.random().toString(36).slice(2);

export function select(id: string | null) {
  set({ selected: id, multi: [], selTrans: null });
}

/** Every selected id, the last clicked one included. */
export const selection = (): string[] => {
  const s = get();
  return s.multi.length ? s.multi : s.selected ? [s.selected] : [];
};

/** Sets the whole selection; `primary` (else the last id) is the one the properties panel shows. */
export function selectMany(ids: string[], primary?: string) {
  const uniq = [...new Set(ids)];
  set({ selected: primary && uniq.includes(primary) ? primary : uniq.at(-1) ?? null, multi: uniq.length > 1 ? uniq : [], selTrans: null });
}

/** Ctrl + click: adds the item, or takes it out when it is already in. */
export function toggleSelect(id: string) {
  const cur = selection();
  if (cur.includes(id)) selectMany(cur.filter((x) => x !== id));
  else selectMany([...cur, id], id);
}

/** Selected items a group action may touch: none on a locked track or a voice track. */
function editable(ids: string[], p = get().plan): string[] {
  const voices = voiceIndexes(p);
  return ids.filter((id) => {
    const h = findItem(p, id);
    return h && !h.track.locked && !voices.includes(h.ti);
  });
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

/** A clip on a locked track is left alone, with a note saying why. */
function unlocked(id: string | null): id is string {
  if (!id) return false;
  if (!findItem(get().plan, id)?.track.locked) return true;
  showError('Track đang khoá. Bấm ổ khoá ở đầu track để mở.');
  return false;
}

export function splitAtPlayhead() {
  const id = target();
  if (!unlocked(id)) return;
  const t = get().time;
  edit((p) => splitItem(p, id, t));
}

export function removeSelected() {
  if (get().multi.length) {
    const ids = editable(get().multi);
    if (!ids.length) return showError('Các item đã chọn đều nằm trên track khoá hoặc track giọng.');
    edit((p) => ids.reduce(deleteItem, p));
    return select(null);
  }
  const tid = get().selTrans;
  if (tid && tid === get().selected && unlocked(tid)) {
    edit((p) => updateItem(p, tid, { transition: undefined }));
    return set({ selTrans: null });
  }
  const id = get().selected;
  if (!unlocked(id)) return;
  edit((p) => deleteItem(p, id));
  select(null);
}

export function duplicateSelected() {
  if (get().multi.length) {
    // The storyline cannot take copies, as with one clip.
    const a = arollIndex(get().plan);
    const ids = editable(get().multi).filter((id) => findItem(get().plan, id)!.ti !== a);
    const copies: string[] = [];
    edit((p) => ids.reduce((q, id) => {
      const r = duplicateItem(q, id);
      copies.push(r.id);
      return r.plan;
    }, p));
    if (copies.length) selectMany(copies);
    return;
  }
  const id = get().selected;
  if (!unlocked(id)) return;
  let copy = id;
  edit((p) => {
    const r = duplicateItem(p, id);
    copy = r.id;
    return r.plan;
  });
  select(copy);
}

/** The items an edit in the properties panel changes: the clicked one, plus every editable selected item of its kind. */
export function editTargets(plan: Plan, id: string, multi: string[]): string[] {
  const type = findItem(plan, id)?.track.type;
  return [id, ...editable(multi, plan).filter((x) => x !== id && findItem(plan, x)!.track.type === type)];
}

/** Changes the selected items; a function patch is worked out per item, so each keeps what the edit does not touch. */
export function patchSelected(patch: Partial<EItem> | ((it: EItem) => Partial<EItem>), key = '') {
  const id = get().selected;
  if (!id) return;
  const ids = editTargets(get().plan, id, get().multi);
  edit((p) => ids.reduce((q, x) => updateItem(q, x, typeof patch === 'function' ? patch(findItem(q, x)!.item) : patch), p), key);
}

export async function save() {
  const s = get();
  if (s.saving || s.locked || !s.dirty) return;
  set({ saving: true });
  try {
    const r = await api<{ hash: string; capcut?: string | null }>(`/orders/${s.orderId}/editor`, { method: 'PUT', body: { plan: withoutIds(s.plan), base: s.base, session: SESSION } });
    // Edits made while saving stay unsaved.
    set({ base: r.hash, dirty: get().plan !== s.plan, saving: false });
    clearDraft(s.orderId);
    // The header already shows "Đã lưu"; only CapCut sync news earns a banner.
    if (r.capcut) note(r.capcut);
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
    item = {
      file: lib.path,
      at,
      dur: lib.fullDur ? srcDur : Math.min(srcDur, 3),
      from: 0,
      volume: 0,
      ...(lib.transparent ? { transparent: true } : {}),
    };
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

// ---------- localStorage draft autosave & 1-click theme palettes ----------

const draftKey = (orderId: number) => `ed-draft-${orderId}`;

export type SavedDraft = { base: string; plan: Record<string, unknown>; savedAt: number };

export function saveDraft(orderId: number, base: string, plan: Plan) {
  try {
    localStorage.setItem(draftKey(orderId), JSON.stringify({ base, plan: withoutIds(plan), savedAt: Date.now() }));
  } catch {
    // Ignore storage quota errors.
  }
}

export function loadDraft(orderId: number): SavedDraft | null {
  try {
    const raw = localStorage.getItem(draftKey(orderId));
    return raw ? (JSON.parse(raw) as SavedDraft) : null;
  } catch {
    return null;
  }
}

export function clearDraft(orderId: number) {
  try {
    localStorage.removeItem(draftKey(orderId));
  } catch {
    // Ignore storage errors.
  }
}

export function restoreDraft(draft: SavedDraft) {
  edit(() => withIds(draft.plan as { tracks: ETrack[] } & Record<string, unknown>));
  note('Đã khôi phục bản nháp chưa lưu.');
}

/** Applies a colour palette across unlocked text & callout items in one undo step. */
export function applyPalette(pal: Palette) {
  edit((p) => recolor(p, pal));
  note(`Đã đổi bảng màu: ${pal.name} (Ctrl+Z để hoàn tác)`);
}

