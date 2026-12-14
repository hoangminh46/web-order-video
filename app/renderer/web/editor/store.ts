// Editor state in one small store (React reads it through useStore), with undo and redo of the plan.
import { useSyncExternalStore } from 'react';
import type { Plan } from './ops.ts';

export type Info = Record<string, { dur?: number | null; w?: number | null; h?: number | null } | null>;
export type LibItem = {
  group: string; name: string; path: string; url: string;
  dur?: number | null; w?: number | null; h?: number | null;
  transparent?: boolean; fullDur?: boolean;
};

export type State = {
  orderId: number;
  title: string;
  plan: Plan;
  /** plan.json content hash the next save replaces. */
  base: string;
  media: Record<string, string>;
  info: Info;
  tpl: { anim: Record<string, number>; trans: Record<string, number>; grade: Record<string, number> };
  fonts: LibItem[];
  locked: boolean;
  selected: string | null;
  /** Every selected id when two or more are (Ctrl + click, drag a box); `selected` is the one clicked last. */
  multi: string[];
  /** Id of the clip whose end transition was clicked on the timeline; the panel then shows only that transition. */
  selTrans?: string | null;
  /** A library file shown in the player in place of the video, as CapCut does when a source is clicked. */
  peek?: { kind: 'video' | 'image'; item: LibItem } | null;
  /** Where that file is playing, for the player bar. */
  src?: { t: number; dur: number; playing: boolean } | null;
  time: number;
  playing: boolean;
  pps: number;
  snap: boolean;
  dirty: boolean;
  saving: boolean;
  message: { kind: 'error' | 'ok'; text: string } | null;
  past: Plan[];
  future: Plan[];
};

let state: State;
const listeners = new Set<() => void>();

export const get = () => state;
export function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}
export const init = (s: State) => {
  state = s;
};
// One function for every hook: a new one on each render would make React unsubscribe and subscribe again.
function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
export function useStore<T>(pick: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => pick(state));
}

let lastKey = '';
let lastAt = 0;

/**
 * Changes the plan as one undo step. Edits sharing `key` within 2 seconds (typing in a field) merge into one step.
 */
export function edit(fn: (p: Plan) => Plan, key = '') {
  const next = fn(state.plan);
  if (next === state.plan) return;
  const now = Date.now();
  const merge = key && key === lastKey && now - lastAt < 2000;
  lastKey = key;
  lastAt = now;
  set({ plan: next, past: merge ? state.past : [...state.past.slice(-99), state.plan], future: [], dirty: true });
}

/**
 * A drag: the plan at its start, live updates computed from it, one undo step at the end.
 * Updates are applied at most once per screen frame (the pointer can move 1000 times a second); end() applies the last one.
 */
export function gesture() {
  const start = state.plan;
  lastKey = '';
  let pending: ((p: Plan) => Plan) | null = null;
  let frame = 0;
  const flush = () => {
    frame = 0;
    if (!pending) return;
    const plan = pending(start);
    pending = null;
    set({ plan, dirty: state.dirty || plan !== start });
  };
  return {
    start,
    update(fn: (p: Plan) => Plan) {
      pending = fn;
      if (typeof requestAnimationFrame !== 'function') return flush();
      if (!frame) frame = requestAnimationFrame(flush);
    },
    end() {
      if (frame) cancelAnimationFrame(frame);
      flush();
      if (state.plan !== start) set({ past: [...state.past.slice(-99), start], future: [] });
    },
  };
}

export function undo() {
  const prev = state.past.at(-1);
  if (!prev) return;
  set({ plan: prev, past: state.past.slice(0, -1), future: [state.plan, ...state.future], dirty: true });
}

export function redo() {
  const next = state.future[0];
  if (!next) return;
  set({ plan: next, past: [...state.past, state.plan], future: state.future.slice(1), dirty: true });
}
