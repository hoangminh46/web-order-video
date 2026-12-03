// Multi-track timeline: drag clips, drag their ends, drop library items, click the ruler to seek.
// The A-roll row is the storyline: dragging a clip reorders it and trimming it pulls everything along.
import React, { useEffect, useRef } from 'react';
import { addMedia, addText, describeItem, select, showError, type LibKind } from './actions.ts';
import { fmt } from './api.ts';
import {
  arollIndex, arollMove, arollTrim, endOf, type EItem, type ETrack, findItem, moveItem, planEnd, type Plan, setTrack, trimItem, updateItem, voiceIndexes,
} from './ops.ts';
import { seek } from './Preview.tsx';
import { edit, get, gesture, set, useStore } from './store.ts';

const HEAD = 150;
const EDGE = 7; // px at each end of a clip that trim instead of move
const SNAP_PX = 8;
export const DRAG_TYPE = 'application/x-plan-item';

const rowHeight = (plan: Plan, ti: number) => {
  const t = plan.tracks[ti];
  if (ti === arollIndex(plan)) return 58;
  return { video: 46, image: 34, text: 30, audio: 34 }[t.type];
};

/** Rows top to bottom: picture tracks with the top layer first (as in CapCut), then sound. */
const rowOrder = (plan: Plan) => [
  ...plan.tracks.map((_, i) => i).filter((i) => plan.tracks[i].type !== 'audio').reverse(),
  ...plan.tracks.map((_, i) => i).filter((i) => plan.tracks[i].type === 'audio'),
];

const TYPE_LABEL: Record<ETrack['type'], string> = { video: 'Video', image: 'Ảnh', text: 'Chữ', audio: 'Âm thanh' };

function snapPoints(plan: Plan, except: string, time: number): number[] {
  const pts = [0, time];
  for (const t of plan.tracks) for (const it of t.items) if (it.id !== except) pts.push(it.at, endOf(it));
  return pts;
}

function snapTo(t: number, pts: number[], pps: number, on: boolean): number {
  if (!on) return t;
  let best = t;
  let dist = SNAP_PX / pps;
  for (const p of pts) {
    if (Math.abs(p - t) < dist) {
      dist = Math.abs(p - t);
      best = p;
    }
  }
  return best;
}

export function Timeline() {
  const plan = useStore((s) => s.plan);
  const pps = useStore((s) => s.pps);
  const time = useStore((s) => s.time);
  const playing = useStore((s) => s.playing);
  const scroller = useRef<HTMLDivElement>(null);
  const end = planEnd(plan);
  const width = Math.max((end + 5) * pps, 600);
  const rows = rowOrder(plan);
  const aroll = arollIndex(plan);
  const voices = voiceIndexes(plan);

  // Keep the playhead in view while playing.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !playing) return;
    const x = HEAD + time * pps;
    if (x > el.scrollLeft + el.clientWidth - 40 || x < el.scrollLeft + HEAD) el.scrollLeft = x - HEAD - 40;
  }, [time, playing, pps]);

  // Ctrl + wheel zooms around the pointer.
  useEffect(() => {
    const el = scroller.current!;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const s = get();
      const x = e.clientX - el.getBoundingClientRect().left + el.scrollLeft - HEAD;
      const t = x / s.pps;
      const pps2 = Math.max(8, Math.min(600, s.pps * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
      set({ pps: pps2 });
      el.scrollLeft = t * pps2 - (x - el.scrollLeft);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const timeAt = (clientX: number) => {
    const el = scroller.current!;
    return Math.max(0, (clientX - el.getBoundingClientRect().left + el.scrollLeft - HEAD) / get().pps);
  };

  const onRuler = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    seek(timeAt(e.clientX));
    const move = (ev: PointerEvent) => seek(timeAt(ev.clientX));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const onDrop = (e: React.DragEvent, ti: number) => {
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    if (!raw) return;
    e.preventDefault();
    try {
      const d = JSON.parse(raw) as { kind: LibKind | 'text' | 'transition'; item: never };
      const at = timeAt(e.clientX);
      if (d.kind === 'transition') dropTransition(ti, at, d.item);
      else if (d.kind === 'text') addText(d.item, ti, at);
      else addMedia(d.kind, d.item, at, ti);
    } catch (err) {
      showError(err);
    }
  };

  return (
    <div className="ed-timeline" ref={scroller}>
      <div className="ed-tl-inner" style={{ width: width + HEAD }}>
        <div className="ed-ruler-row">
          <div className="ed-corner">{fmt(time)}</div>
          <Ruler width={width} pps={pps} onPointerDown={onRuler} />
        </div>
        {rows.map((ti) => {
          const track = plan.tracks[ti];
          const isA = ti === aroll;
          const isVoice = voices.includes(ti);
          return (
            <div key={track.id} data-name={track.name} className={`ed-row ed-${track.type}${isA ? ' ed-aroll' : ''}${track.hidden ? ' ed-hidden' : ''}`} style={{ height: rowHeight(plan, ti) }}>
              <div className="ed-head" title={track.name}>
                <button
                  type="button"
                  className="ed-eye"
                  title={track.hidden ? 'Hiện track' : 'Ẩn track (không xuất)'}
                  aria-label={track.hidden ? 'Hiện track' : 'Ẩn track'}
                  onClick={() => edit((p) => setTrack(p, ti, { hidden: !track.hidden }))}
                >
                  {track.hidden ? '○' : '●'}
                </button>
                <span className="ed-head-name">{track.name || TYPE_LABEL[track.type]}</span>
                {isA && <span className="ed-tag" title="Cắt, xoá, đổi thứ tự hay đổi tốc độ ở đây thì giọng, phụ đề và mọi thứ phía sau tự đi theo">chính</span>}
                {isVoice && <span className="ed-tag" title="Đi theo A-roll, không sửa riêng">giọng</span>}
              </div>
              <div
                className="ed-lane"
                data-ti={ti}
                style={{ width }}
                onPointerDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  select(null);
                  seek(timeAt(e.clientX));
                }}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes(DRAG_TYPE)) e.preventDefault();
                }}
                onDrop={(e) => onDrop(e, ti)}
              >
                {track.items.map((it) => (
                  <Clip key={it.id} item={it} ti={ti} locked={isVoice} isA={isA} timeAt={timeAt} />
                ))}
              </div>
            </div>
          );
        })}
        <div className="ed-playhead" style={{ left: HEAD + time * pps }} />
      </div>
    </div>
  );
}

/** A transition dropped on a video track goes on the cut nearest the drop point (within 0.6s, or 24px). */
function dropTransition(ti: number, at: number, spec: { name: string; dur: number }) {
  const { plan, pps } = get();
  const track = plan.tracks[ti];
  if (track.type !== 'video') throw new Error('Thả chuyển cảnh lên track video, ở chỗ nối hai clip.');
  const starts = new Set(track.items.map((x) => x.at.toFixed(3)));
  // A cut: a clip whose end is where another clip on the track starts.
  const cuts = track.items.filter((x) => starts.has(endOf(x).toFixed(3)));
  const near = cuts.sort((x, y) => Math.abs(endOf(x) - at) - Math.abs(endOf(y) - at))[0];
  if (!near || Math.abs(endOf(near) - at) > Math.max(0.6, 24 / pps)) throw new Error('Thả chuyển cảnh gần chỗ nối giữa hai clip.');
  edit((p) => updateItem(p, near.id, { transition: spec }));
  select(near.id);
}

function Ruler({ width, pps, onPointerDown }: { width: number; pps: number; onPointerDown: (e: React.PointerEvent) => void }) {
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => s * pps >= 70) ?? 60;
  const ticks = [];
  for (let t = 0; t * pps < width; t += step) ticks.push(t);
  return (
    <div className="ed-ruler" style={{ width }} onPointerDown={onPointerDown}>
      {ticks.map((t) => (
        <span key={t} className="ed-tick" style={{ left: t * pps }}>{fmt(t).replace(/\.00$/, '')}</span>
      ))}
    </div>
  );
}

function Clip({ item, ti, locked, isA, timeAt }: { item: EItem; ti: number; locked: boolean; isA: boolean; timeAt: (x: number) => number }) {
  const pps = useStore((s) => s.pps);
  const selected = useStore((s) => s.selected === item.id);
  const left = item.at * pps;
  const w = Math.max(3, item.dur * pps);
  const label = describeItem(item);
  const kfTimes = [...new Set(Object.values(item.keyframes ?? {}).flatMap((pts) => (pts ?? []).map(([t]) => t)))];
  const trans = typeof item.transition === 'string' ? item.transition : item.transition?.name;

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    select(item.id);
    if (locked) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const off = e.clientX - rect.left;
    const mode = off < EDGE ? 'head' : off > rect.width - EDGE ? 'tail' : 'move';
    const s = get();
    const g = gesture();
    const pts = snapPoints(s.plan, item.id, s.time);
    const t0 = timeAt(e.clientX);
    const src = item.file ? s.info[item.file]?.dur ?? s.info[item.file.replace(/\//g, '\\')]?.dur ?? undefined : undefined;
    const speed = item.speed ?? 1;
    let moved = false;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

    const move = (ev: PointerEvent) => {
      const dt = timeAt(ev.clientX) - t0;
      if (!moved && Math.abs(dt * get().pps) < 3) return;
      moved = true;
      const snapOn = get().snap && !ev.altKey;
      g.update((p) => {
        if (isA) {
          if (mode === 'move') {
            // Drop position among the other storyline clips, by their middles.
            const t = timeAt(ev.clientX);
            const others = p.tracks[ti].items.filter((x) => x.id !== item.id);
            const to = others.filter((x) => x.at + x.dur / 2 < t).length;
            return arollMove(p, item.id, to);
          }
          if (mode === 'head') return arollTrim(p, item.id, Math.min(dt, item.dur - 0.05), 0);
          // The end may grow only as far as the source goes.
          const room = src ? (src - (item.from ?? 0)) / speed - item.dur : Infinity;
          return arollTrim(p, item.id, 0, Math.max(-room, Math.min(-dt, item.dur - 0.05)));
        }
        if (mode === 'move') {
          let at = Math.max(0, item.at + dt);
          const a = snapTo(at, pts, get().pps, snapOn);
          const b = snapTo(at + item.dur, pts, get().pps, snapOn) - item.dur;
          at = Math.abs(a - at) <= Math.abs(b - at) ? a : b;
          const under = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-ti]') as HTMLElement | null;
          const to = under ? Number(under.dataset.ti) : ti;
          return moveItem(p, item.id, at, to);
        }
        if (mode === 'head') return trimItem(p, item.id, snapTo(item.at + dt, pts, get().pps, snapOn), endOf(item), src);
        return trimItem(p, item.id, item.at, snapTo(endOf(item) + dt, pts, get().pps, snapOn), src);
      });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      g.end();
      if (!moved) seek(timeAt(ev.clientX));
      // A clip moved onto another track keeps its selection.
      if (!findItem(get().plan, item.id)) select(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div
      className={`ed-clip${selected ? ' is-selected' : ''}${locked ? ' is-locked' : ''}`}
      style={{ left, width: w }}
      title={`${label}\n${fmt(item.at)} – ${fmt(endOf(item))}${item.speed && item.speed !== 1 ? ` · ${item.speed}x` : ''}`}
      onPointerDown={onDown}
    >
      <span className="ed-clip-label">{label}</span>
      {kfTimes.map((t) => (
        <span key={t} className="ed-kf" style={{ left: t * pps }} />
      ))}
      {trans && (
        <button
          type="button"
          className="ed-trans"
          title={`Chuyển cảnh: ${trans}. Bấm để sửa độ dài hoặc xoá.`}
          aria-label={`Chuyển cảnh ${trans}`}
          onPointerDown={(e) => {
            e.stopPropagation();
            select(item.id);
          }}
        >
          ⧓
        </button>
      )}
    </div>
  );
}
