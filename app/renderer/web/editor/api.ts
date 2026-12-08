// Talking to the app server, and turning the plan into the composition's props.
import type { RenderProps, Track } from '../../src/types.ts';
import { FPS, planEnd, type Plan } from './ops.ts';
import type { State } from './store.ts';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T = any>(path: string, { method = 'GET', body }: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'x-app-request': '1', ...(body !== undefined && { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) location.href = '/';
  if (!res.ok) throw new ApiError(res.status, data.error || 'Có lỗi xảy ra.');
  return data as T;
}

/** The plan as the Player draws it: file paths become media URLs, audio plays clip by clip. */
export function toProps(s: Pick<State, 'plan' | 'media' | 'tpl'>): RenderProps {
  const url = (f?: string) => (f ? s.media[f] ?? s.media[f.replace(/\//g, '\\')] ?? undefined : undefined);
  const map = (t: Track): Track => ({
    ...t,
    items: t.items.map((it) => ({ ...it, file: url(it.file), font: url(it.font), runs: it.runs?.map((r) => ({ ...r, font: url(r.font) })) }))
      // A clip whose file the server could not find is left out rather than breaking the preview.
      .filter((it, i) => !t.items[i].file || it.file),
  });
  const plan = s.plan as Plan & { font?: string; grade?: RenderProps['grade'] };
  return {
    canvas: plan.canvas,
    fps: FPS,
    durationInFrames: Math.max(1, Math.ceil(planEnd(plan) * FPS)),
    font: url(plan.font),
    grade: plan.grade,
    tpl: s.tpl,
    audio: null,
    tracks: plan.tracks.filter((t) => t.type !== 'audio').map(map),
    audioTracks: plan.tracks.filter((t) => t.type === 'audio').map(map),
  };
}

export const fmt = (t: number) => {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
};
export const baseName = (f?: string) => (f ? f.split(/[\\/]/).pop() ?? f : '');
