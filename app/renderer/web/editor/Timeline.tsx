// Multi-track timeline: drag clips, drag their ends, drop library items, click the ruler to seek.
// The A-roll row is the storyline: dragging a clip reorders it and trimming it pulls everything along.
import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { addMedia, addText, describeItem, select, selection, selectMany, showError, toggleSelect, type LibKind } from './actions.ts';
import { fmt } from './api.ts';
import {
  arollIndex, arollMove, arollTrim, endOf, type EItem, type ETrack, findItem, moveItem, planEnd, type Plan, setTrack, trimItem, updateItem, voiceIndexes,
} from './ops.ts';
import { resolveTransition, TRANSITIONS } from '../../src/registry.ts';
import { seek } from './Preview.tsx';
import { Icon, type IconName } from './icons.tsx';
import { edit, get, gesture, set, useStore } from './store.ts';

const HEAD = 150;
const EDGE = 7; // px at each end of a clip that trim instead of move
const SNAP_PX = 8;
export const DRAG_TYPE = 'application/x-plan-item';

const rowHeight = (plan: Plan, ti: number) => {
  const t = plan.tracks[ti];
  if (ti === arollIndex(plan)) return 74;
  return { video: 62, image: 50, text: 30, audio: 44 }[t.type];
};

/** Rows top to bottom: picture tracks with the top layer first (as in CapCut), then sound. */
const rowOrder = (plan: Plan) => [
  ...plan.tracks.map((_, i) => i).filter((i) => plan.tracks[i].type !== 'audio').reverse(),
  ...plan.tracks.map((_, i) => i).filter((i) => plan.tracks[i].type === 'audio'),
];

const TYPE_LABEL: Record<ETrack['type'], string> = { video: 'Video', image: 'Ảnh', text: 'Chữ', audio: 'Âm thanh' };
const TYPE_ICON: Record<ETrack['type'], IconName> = { video: 'video', image: 'image', text: 'text', audio: 'music' };

/** A CapCut-style head button: icon[0]/label[0] when on, icon[1]/label[1] when off. */
function HeadToggle({ on, icon, label, onClick }: { on: boolean; icon: [IconName, IconName]; label: [string, string]; onClick: () => void }) {
  const text = on ? label[0] : label[1];
  return (
    <button type="button" className={`ed-head-btn${on ? ' is-on' : ''}`} title={text} aria-label={text} aria-pressed={on} onClick={onClick}>
      <Icon name={on ? icon[0] : icon[1]} size={15} />
    </button>
  );
}

function snapPoints(plan: Plan, except: string[], time: number): number[] {
  const pts = [0, time];
  for (const t of plan.tracks) for (const it of t.items) if (!except.includes(it.id)) pts.push(it.at, endOf(it));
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
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [band, setBand] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const end = planEnd(plan);
  const width = Math.max((end + 5) * pps, 600);
  const rows = rowOrder(plan);
  const aroll = arollIndex(plan);
  const voices = voiceIndexes(plan);

  // Ctrl/Cmd + wheel (and Mac trackpad pinch, which sets ctrlKey) zooms around the pointer.
  useEffect(() => {
    const el = scroller.current!;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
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

  // Stable, so clips (memoised) are not re-rendered just because the timeline was.
  const timeAt = useCallback((clientX: number) => {
    const el = scroller.current!;
    return Math.max(0, (clientX - el.getBoundingClientRect().left + el.scrollLeft - HEAD) / get().pps);
  }, []);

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

  // Pressing empty lane seeks; dragging from there draws a box that selects every clip it touches (Ctrl adds to the selection).
  // shortcut: the box does not follow a scroll made mid-drag; add auto-scroll if long timelines need it.
  const onLaneDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return;
    e.preventDefault();
    const add = e.ctrlKey || e.metaKey;
    const base = add ? selection() : [];
    if (!add) select(null);
    seek(timeAt(e.clientX));
    const x0 = e.clientX;
    const y0 = e.clientY;
    const move = (ev: PointerEvent) => {
      const l = Math.min(x0, ev.clientX), r = Math.max(x0, ev.clientX);
      const t = Math.min(y0, ev.clientY), b = Math.max(y0, ev.clientY);
      if (r - l < 4 && b - t < 4) return;
      const box = inner.current!.getBoundingClientRect();
      setBand({ x: l - box.left, y: t - box.top, w: r - l, h: b - t });
      const hit = [...inner.current!.querySelectorAll<HTMLElement>('.ed-clip:not(.is-locked)')].filter((el) => {
        const c = el.getBoundingClientRect();
        return c.left < r && c.right > l && c.top < b && c.bottom > t;
      });
      selectMany([...base, ...hit.map((el) => el.dataset.id!)]);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setBand(null);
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
      <div className="ed-tl-inner" ref={inner} style={{ width: width + HEAD }}>
        <div className="ed-ruler-row">
          <Clock />
          <Ruler width={width} pps={pps} onPointerDown={onRuler} />
        </div>
        {rows.map((ti) => {
          const track = plan.tracks[ti];
          const isA = ti === aroll;
          const isVoice = voices.includes(ti);
          return (
            <div key={track.id} data-name={track.name} className={`ed-row ed-${track.type}${isA ? ' ed-aroll' : ''}${track.hidden ? ' ed-hidden' : ''}${track.muted ? ' ed-muted' : ''}${track.locked ? ' ed-locked' : ''}`} style={{ height: rowHeight(plan, ti) }}>
              <div className="ed-head">
                <span
                  className="ed-head-type"
                  title={`${track.name || TYPE_LABEL[track.type]}${isA ? '\nTrack chính: cắt, xoá, đổi thứ tự hay tốc độ ở đây thì giọng, phụ đề và mọi thứ phía sau tự đi theo' : ''}${isVoice ? '\nGiọng: đi theo A-roll, không sửa riêng' : ''}`}
                >
                  <Icon name={TYPE_ICON[track.type]} size={16} />
                </span>
                <HeadToggle on={!!track.locked} icon={['lock', 'unlock']} label={['Mở khoá track', 'Khoá track (không sửa được)']}
                  onClick={() => edit((p) => setTrack(p, ti, { locked: !track.locked }))} />
                {track.type !== 'audio' ? (
                  <HeadToggle on={!!track.hidden} icon={['eyeOff', 'eye']} label={['Hiện track', 'Ẩn track (không hiện hình khi xem và xuất)']}
                    onClick={() => edit((p) => setTrack(p, ti, { hidden: !track.hidden }))} />
                ) : <span className="ed-head-btn" />}
                {track.type === 'video' || track.type === 'audio' ? (
                  <HeadToggle on={!!track.muted} icon={['mute', 'sfx']} label={['Bật tiếng track', isA ? 'Tắt tiếng track (cả giọng A-roll)' : 'Tắt tiếng track']}
                    onClick={() => edit((p) => setTrack(p, ti, { muted: !track.muted }))} />
                ) : <span className="ed-head-btn" />}
              </div>
              <div
                className="ed-lane"
                data-ti={ti}
                style={{ width }}
                onPointerDown={onLaneDown}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes(DRAG_TYPE)) e.preventDefault();
                }}
                onDrop={(e) => onDrop(e, ti)}
              >
                {track.items.map((it) => (
                  <Clip key={it.id} item={it} ti={ti} locked={isVoice || !!track.locked} isA={isA} timeAt={timeAt} />
                ))}
              </div>
            </div>
          );
        })}
        <Playhead scroller={scroller} />
        {band && <div className="ed-band" style={{ left: band.x, top: band.y, width: band.w, height: band.h }} />}
      </div>
    </div>
  );
}

// The playhead and the clock follow the time on their own, so playback re-renders them and not the whole timeline.
function Clock() {
  const time = useStore((s) => s.time);
  return <div className="ed-corner">{fmt(time)}</div>;
}

function Playhead({ scroller }: { scroller: React.RefObject<HTMLDivElement | null> }) {
  const time = useStore((s) => s.time);
  const pps = useStore((s) => s.pps);
  const playing = useStore((s) => s.playing);
  // Keep the playhead in view while playing.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !playing) return;
    const x = HEAD + time * pps;
    if (x > el.scrollLeft + el.clientWidth - 40 || x < el.scrollLeft + HEAD) el.scrollLeft = x - HEAD - 40;
  }, [time, playing, pps, scroller]);
  return <div className="ed-playhead" style={{ left: HEAD + time * pps }} />;
}

/** A transition dropped on a video track goes on the cut nearest the drop point (within 0.6s, or 24px). */
function dropTransition(ti: number, at: number, spec: { name: string; dur: number }) {
  const { plan, pps } = get();
  const track = plan.tracks[ti];
  if (track.type !== 'video') throw new Error('Thả chuyển cảnh lên track video, ở chỗ nối hai clip.');
  if (track.locked) throw new Error('Track đang khoá. Bấm ổ khoá ở đầu track để mở.');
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

type ClipProps = { item: EItem; ti: number; locked: boolean; isA: boolean; timeAt: (x: number) => number };
// Every edit deep-copies the plan, so an unchanged clip is told by its content, not its object.
const sameClip = (a: ClipProps, b: ClipProps) =>
  a.ti === b.ti && a.locked === b.locked && a.isA === b.isA && a.timeAt === b.timeAt && (a.item === b.item || JSON.stringify(a.item) === JSON.stringify(b.item));

const Clip = memo(ClipView, sameClip);

function ClipView({ item, ti, locked, isA, timeAt }: ClipProps) {
  const pps = useStore((s) => s.pps);
  const selected = useStore((s) => s.selected === item.id || s.multi.includes(item.id));
  const left = item.at * pps;
  const w = Math.max(3, item.dur * pps);
  const label = describeItem(item);
  const kfTimes = [...new Set(Object.values(item.keyframes ?? {}).flatMap((pts) => (pts ?? []).map(([t]) => t)))];
  const trans = typeof item.transition === 'string' ? item.transition : item.transition?.name;
  // Same default as flattenVideo, so the box spans the window the render uses.
  // The clip right after the cut on this track; the render never makes a transition longer than either clip it joins.
  const nextDur = useStore((s) => s.plan.tracks[ti]?.items.find((x) => x.id !== item.id && Math.abs(x.at - endOf(item)) < 1e-3)?.dur ?? Infinity);
  const asked = !trans ? 0 : (typeof item.transition === 'object' && item.transition.dur) || TRANSITIONS[resolveTransition(trans) ?? '']?.dur || 0.45;
  const transDur = Math.max(1 / 30, Math.min(asked, item.dur, nextDur));
  // The keyframe under the playhead (a primitive, so playback re-renders a clip only when it changes).
  const kfOn = useStore((s) => kfTimes.find((t) => Math.abs(item.at + t - s.time) < 0.02) ?? -1);

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) return toggleSelect(item.id);
    // Pressing a clip of a multi-selection keeps the group, to drag it together.
    const group = get().multi.includes(item.id) ? get().multi : null;
    if (group) selectMany(group, item.id);
    else select(item.id);
    if (locked) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const off = e.clientX - rect.left;
    const mode = off < EDGE ? 'head' : off > rect.width - EDGE ? 'tail' : 'move';
    const s = get();
    const g = gesture();
    const pts = snapPoints(s.plan, group ?? [item.id], s.time);
    // The group moves by one offset on its own tracks; the storyline, voice and locked tracks cannot follow it.
    const a = arollIndex(s.plan);
    const voices = voiceIndexes(s.plan);
    const members = (group ?? []).map((id) => findItem(s.plan, id)).filter((h) => !!h);
    const blocked = members.some((h) => h.ti === a || h.track.locked || voices.includes(h.ti));
    const minAt = Math.min(...members.map((h) => h.item.at));
    const t0 = timeAt(e.clientX);
    const src = item.file ? s.info[item.file]?.dur ?? s.info[item.file.replace(/\//g, '\\')]?.dur ?? undefined : undefined;
    const speed = item.speed ?? 1;
    let moved = false;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

    const move = (ev: PointerEvent) => {
      const dt = timeAt(ev.clientX) - t0;
      if (!moved && Math.abs(dt * get().pps) < 3) return;
      if (group && mode === 'move' && blocked) {
        if (!moved) showError('Nhóm có clip A-roll, giọng hoặc track khoá nên không kéo dời cả nhóm được.');
        moved = true;
        return;
      }
      moved = true;
      const snapOn = get().snap && !ev.altKey;
      g.update((p) => {
        if (group && mode === 'move') {
          let at = item.at + dt;
          const sa = snapTo(at, pts, get().pps, snapOn);
          const sb = snapTo(at + item.dur, pts, get().pps, snapOn) - item.dur;
          at = Math.abs(sa - at) <= Math.abs(sb - at) ? sa : sb;
          const d = Math.max(-minAt, at - item.at);
          // Leading clip first, so no member lands on one that has not moved yet.
          const order = [...members].sort((x, y) => (d > 0 ? y.item.at - x.item.at : x.item.at - y.item.at));
          return order.reduce((q, h) => moveItem(q, h.item.id, h.item.at + d), p);
        }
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
      if (!moved) {
        seek(timeAt(ev.clientX));
        // A plain click inside a group narrows the selection to that clip, as in CapCut.
        if (group) select(item.id);
      }
      // A clip moved onto another track keeps its selection.
      if (!findItem(get().plan, item.id)) select(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <>
    <div
      className={`ed-clip${selected ? ' is-selected' : ''}${locked ? ' is-locked' : ''}`}
      data-id={item.id}
      style={{ left, width: w }}
      title={`${label}\n${fmt(item.at)} – ${fmt(endOf(item))}${item.speed && item.speed !== 1 ? ` · ${item.speed}x` : ''}`}
      onPointerDown={onDown}
    >
      <ClipMedia item={item} ti={ti} w={w} pps={pps} />
      <span className="ed-clip-label">{label}</span>
      {kfTimes.map((t) => (
        <button
          key={t}
          type="button"
          className={`ed-kf${t === kfOn ? ' is-on' : ''}`}
          style={{ left: t * pps }}
          title={`Keyframe ${fmt(item.at + t)}`}
          aria-label={`Tới keyframe ${fmt(item.at + t)}`}
          onPointerDown={(e) => {
            e.stopPropagation();
            select(item.id);
            seek(item.at + t);
          }}
        />
      ))}
    </div>
    {/* Outside the clip (it clips overflow) so the box can straddle the cut like the render's window. */}
    {trans && (
      <button
        type="button"
        className="ed-trans"
        style={{ left: endOf(item) * pps, width: Math.max(16, transDur * pps) }}
        title={`Chuyển cảnh: ${trans} · ${transDur.toFixed(2)}s. Bấm để sửa độ dài hoặc xoá.`}
        aria-label={`Chuyển cảnh ${trans}`}
        onPointerDown={(e) => {
          e.stopPropagation();
          select(item.id);set({ selTrans: item.id });
        }}
      >
        ⧓
      </button>
    )}
    </>
  );
}

// Waveforms and frame strips come from the server once per file and are shared by every clip of that file.
type Strip = { url: string; frames: number; dur: number; fw: number; fh: number };
const peaksCache = new Map<string, Promise<Uint8Array | null>>();
const stripCache = new Map<string, Promise<Strip | null>>();
const PEAKS_PER_SEC = 100;
const PIC_TOP = 18; // keep in step with .ed-pics in editor.css
const PIC_BOTTOM = 6;

function loadPeaks(url: string) {
  if (!peaksCache.has(url)) {
    peaksCache.set(url, fetch(`${url}/peaks`).then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => (b ? new Uint8Array(b) : null), () => null));
  }
  return peaksCache.get(url)!;
}

function loadStrip(url: string) {
  if (!stripCache.has(url)) {
    stripCache.set(url, (async () => {
      const r = await fetch(`${url}/strip`);
      if (!r.ok) return null;
      const frames = Number(r.headers.get('X-Frames'));
      const dur = Number(r.headers.get('X-Duration'));
      // The page's CSP allows no blob: images, so the strip is shown from its URL (the second load hits the HTTP cache).
      const src = `${url}/strip`;
      await r.blob();
      const img = new Image();
      img.src = src;
      await img.decode();
      return { url: src, frames, dur, fw: img.naturalWidth / frames, fh: img.naturalHeight };
    })().catch(() => null));
  }
  return stripCache.get(url)!;
}

function useLoaded<T>(load: ((url: string) => Promise<T | null>) | null, url: string | undefined) {
  const [v, setV] = React.useState<T | null>(null);
  useEffect(() => {
    setV(null);
    if (!load || !url) return;
    let live = true;
    load(url).then((x) => live && setV(x));
    return () => {
      live = false;
    };
  }, [load, url]);
  return v;
}

function ClipMedia({ item, ti, w, pps }: { item: EItem; ti: number; w: number; pps: number }) {
  const media = useStore((s) => s.media);
  const type = useStore((s) => s.plan.tracks[ti]?.type);
  // Clip box (3px margin + 1px border each side) less the name band above and the edge below the pictures.
  const frameH = useStore((s) => rowHeight(s.plan, ti)) - 8 - PIC_TOP - PIC_BOTTOM;
  const url = item.file ? media[item.file] ?? media[item.file.replace(/\//g, '\\')] : undefined;
  const peaks = useLoaded(type === 'audio' ? loadPeaks : null, url);
  const strip = useLoaded(type === 'video' ? loadStrip : null, url);
  const from = item.from ?? 0;
  const speed = item.speed ?? 1;
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !peaks) return;
    // shortcut: canvas capped at 8000px and stretched past that; fine until clips get that wide at max zoom.
    const cw = Math.min(8000, Math.ceil(w));
    const ch = c.clientHeight || 30;
    c.width = cw;
    c.height = ch;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, cw, ch);
    g.fillStyle = '#ffffff8c';
    const secPerPx = item.dur / cw;
    for (let x = 0; x < cw; x++) {
      const a = Math.floor((from + x * secPerPx * speed) * PEAKS_PER_SEC);
      const b = Math.max(a + 1, Math.floor((from + (x + 1) * secPerPx * speed) * PEAKS_PER_SEC));
      let m = 0;
      for (let i = a; i < b && i < peaks.length; i++) if (peaks[i] > m) m = peaks[i];
      const h = Math.max(1, (m / 255) * ch);
      g.fillRect(x, ch - h, 1, h);
    }
  }, [peaks, w, from, speed, item.dur]);

  if (type === 'image' && url) return <div className="ed-clip-media ed-pics" style={{ backgroundImage: `url("${url}")`, backgroundSize: 'auto 100%', backgroundRepeat: 'repeat-x' }} />;
  if (peaks) return <canvas ref={canvas} className="ed-clip-media ed-wave" />;
  if (!strip) return null;
  // One tile per frame-width along the clip, each showing the source frame under its left edge.
  const tileW = strip.fw * (frameH / strip.fh);
  const tiles = [];
  for (let x = 0, k = 0; x < w && k < 400; x += tileW, k++) {
    const t = from + (x / pps) * speed;
    const i = Math.min(strip.frames - 1, Math.max(0, Math.floor((t / strip.dur) * strip.frames)));
    tiles.push(
      <span
        key={k}
        style={{ left: x, width: tileW, backgroundImage: `url("${strip.url}")`, backgroundSize: `${strip.frames * tileW}px ${frameH}px`, backgroundPosition: `${-i * tileW}px 0` }}
      />,
    );
  }
  return <div className="ed-clip-media ed-pics ed-frames">{tiles}</div>;
}
