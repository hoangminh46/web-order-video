// The video as it will be exported, following the timeline's playhead. A selected text or image can be
// dragged on the frame to move it.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import { PlanVideo } from '../../src/PlanVideo';
import type { Keyframes } from '../../src/types.ts';
import { fmt, toProps } from './api.ts';
import { Icon } from './icons.tsx';
import { FPS, findItem, planEnd, r3, updateItem } from './ops.ts';
import { get, gesture, set, useStore } from './store.ts';

export const playerRef: { current: PlayerRef | null } = { current: null };

export function seek(t: number) {
  const s = get();
  const end = Math.max(0, toProps(s).durationInFrames - 1);
  const f = Math.max(0, Math.min(end, Math.round(t * FPS)));
  set({ time: f / FPS });
  playerRef.current?.seekTo(f);
}

const sourceEl = () => document.querySelector<HTMLVideoElement>('.ed-source video');

export function togglePlay() {
  const src = sourceEl();
  if (src) {
    if (src.paused) src.play();
    else src.pause();
    return;
  }
  const p = playerRef.current;
  if (!p) return;
  if (p.isPlaying()) p.pause();
  else p.play();
}

export function Preview() {
  const plan = useStore((s) => s.plan);
  const media = useStore((s) => s.media);
  const tpl = useStore((s) => s.tpl);
  const props = useMemo(() => toProps({ plan, media, tpl }), [plan, media, tpl]);
  const ref = useRef<PlayerRef>(null);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useEffect(() => {
    playerRef.current = ref.current;
    const p = ref.current;
    if (!p) return;
    const onFrame = (e: { detail: { frame: number } }) => set({ time: e.detail.frame / FPS });
    // Only one thing plays at a time: the video stops the library's sounds and source videos, and they stop it.
    const others = (except?: EventTarget | null) =>
      document.querySelectorAll<HTMLMediaElement>('audio, video').forEach((el) => {
        if (el !== except && !el.closest('.ed-frame')) el.pause();
      });
    const onPlay = () => {
      set({ playing: true });
      others();
    };
    const onPause = () => set({ playing: false });
    const onMediaPlay = (e: Event) => {
      if ((e.target as Element).closest('.ed-frame')) return;
      p.pause();
      others(e.target);
    };
    p.addEventListener('frameupdate', onFrame);
    p.addEventListener('play', onPlay);
    p.addEventListener('pause', onPause);
    // Media 'play' does not bubble, so listen in the capture phase.
    document.addEventListener('play', onMediaPlay, true);
    p.seekTo(Math.round(get().time * FPS));
    return () => {
      p.removeEventListener('frameupdate', onFrame);
      p.removeEventListener('play', onPlay);
      p.removeEventListener('pause', onPause);
      document.removeEventListener('play', onMediaPlay, true);
    };
  }, []);

  // The largest frame of the plan's shape that fits the pane.
  useEffect(() => {
    const el = box.current!;
    const fit = () => {
      const [cw, ch] = plan.canvas;
      const k = Math.min(el.clientWidth / cw, el.clientHeight / ch);
      setSize({ w: Math.floor(cw * k), h: Math.floor(ch * k) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [plan.canvas]);

  return (
    <div className="ed-preview">
      <div className="ed-pane-title">Trình phát</div>
      <div className="ed-stage" ref={box}>
        <div className="ed-frame" style={{ width: size.w, height: size.h }}>
          <Player
            ref={ref}
            component={PlanVideo as unknown as React.FC<Record<string, unknown>>}
            inputProps={props as unknown as Record<string, unknown>}
            durationInFrames={props.durationInFrames}
            fps={props.fps}
            compositionWidth={props.canvas[0]}
            compositionHeight={props.canvas[1]}
            style={{ width: '100%', height: '100%' }}
            clickToPlay={false}
            acknowledgeRemotionLicense
          />
          <MoveHandle scale={size.w / plan.canvas[0]} />
        </div>
        <Source />
      </div>
      <PlayerBar />
    </div>
  );
}

// A library file clicked in the library, laid over the video until something else is clicked.
function Source() {
  const peek = useStore((s) => s.peek);
  useEffect(() => {
    if (!peek) return;
    playerRef.current?.pause();
    const away = (e: PointerEvent) => {
      if (!(e.target as Element).closest('[data-peek], .ed-source')) set({ peek: null });
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && set({ peek: null });
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', esc);
      set({ src: null });
    };
  }, [peek]);
  if (!peek) return null;
  const { kind, item } = peek;
  // The player bar below drives it, as it does the video.
  const sync = (e: React.SyntheticEvent<HTMLMediaElement>) => {
    const el = e.currentTarget;
    set({ src: { t: el.currentTime, dur: Number.isFinite(el.duration) ? el.duration : 0, playing: !el.paused } });
  };
  const media = { src: item.url, autoPlay: true, onTimeUpdate: sync, onPlay: sync, onPause: sync, onLoadedMetadata: sync, onEnded: sync, onClick: togglePlay };
  return (
    <div className="ed-source">
      {kind === 'video' && <video key={item.url} {...media} playsInline />}
      {kind === 'image' && <img src={item.url} alt={item.name} />}
      <div className="ed-source-name">{item.name}</div>
    </div>
  );
}

/** A thin progress line; press or drag on it to seek. */
export function Scrub({ t, dur, label, onSeek }: { t: number; dur: number; label: string; onSeek: (t: number) => void }) {
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    const bar = e.currentTarget;
    const to = (x: number) => {
      const r = bar.getBoundingClientRect();
      if (dur) onSeek(Math.max(0, Math.min(1, (x - r.left) / r.width)) * dur);
    };
    bar.setPointerCapture(e.pointerId);
    to(e.clientX);
    bar.onpointermove = (ev) => to(ev.clientX);
    bar.onpointerup = () => {
      bar.onpointermove = null;
    };
  };
  return (
    <div className="ed-scrub" onPointerDown={down} role="slider" aria-label={label} aria-valuemin={0} aria-valuemax={dur} aria-valuenow={t}>
      <div style={{ width: `${dur ? (t / dur) * 100 : 0}%` }} />
    </div>
  );
}

// Its own component so the frame-by-frame time does not re-render the Player.
function PlayerBar() {
  const time = useStore((s) => s.time);
  const playing = useStore((s) => s.playing);
  const end = useStore((s) => planEnd(s.plan));
  const src = useStore((s) => s.src);
  const still = useStore((s) => s.peek?.kind === 'image');
  // A library file on show takes over the bar.
  const t = src ? src.t : still ? 0 : time;
  const total = src ? src.dur : still ? 0 : end;
  const on = src ? src.playing : playing;
  return (
    <div className="ed-player-bar">
      {src && (
        <Scrub t={src.t} dur={src.dur} label="Tua file nguồn" onSeek={(x) => {
          const el = sourceEl();
          if (el) el.currentTime = x;
        }} />
      )}
      <span className="ed-time"><b>{fmt(t)}</b> / {fmt(total)}</span>
      <button type="button" className="ed-icon ed-play" onClick={togglePlay} disabled={still} title="Phát / dừng (Space)" aria-label={on ? 'Dừng' : 'Phát'}>
        <Icon name={on ? 'pause' : 'play'} size={20} />
      </button>
    </div>
  );
}

// Dragging the dot moves the selected text or image (all its position keyframes move with it).
function MoveHandle({ scale }: { scale: number }) {
  const plan = useStore((s) => s.plan);
  const selected = useStore((s) => s.selected);
  const time = useStore((s) => s.time);
  const hit = selected ? findItem(plan, selected) : null;
  if (!hit || !['text', 'image'].includes(hit.track.type) || time < hit.item.at || time > hit.item.at + hit.item.dur || !scale) return null;
  const { item } = hit;
  const [cw, ch] = plan.canvas;
  const lt = time - item.at;
  const at = (pts: [number, number][] | undefined, fallback: number) => {
    if (!pts?.length) return fallback;
    const i = pts.findIndex(([t]) => t >= lt);
    if (i <= 0) return pts[i < 0 ? pts.length - 1 : 0][1];
    const [t0, v0] = pts[i - 1];
    const [t1, v1] = pts[i];
    return v0 + ((v1 - v0) * (lt - t0)) / (t1 - t0 || 1);
  };
  const x = at(item.keyframes?.x, item.x ?? cw / 2);
  const y = at(item.keyframes?.y, item.y ?? ch / 2);

  const onDown = (e: React.PointerEvent) => {
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const g = gesture();
    const id = item.id;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / scale;
      const dy = (ev.clientY - y0) / scale;
      g.update((p) => {
        const it = findItem(p, id)!.item;
        const kf: Keyframes | undefined = it.keyframes && structuredClone(it.keyframes);
        if (kf?.x) kf.x = kf.x.map(([t, v]) => [t, r3(v + dx)]);
        if (kf?.y) kf.y = kf.y.map(([t, v]) => [t, r3(v + dy)]);
        return updateItem(p, id, { x: Math.round((it.x ?? cw / 2) + dx), y: Math.round((it.y ?? ch / 2) + dy), ...(kf && { keyframes: kf }) });
      });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      g.end();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div
      className="ed-handle"
      title="Kéo để di chuyển"
      style={{ left: x * scale, top: y * scale }}
      onPointerDown={onDown}
    />
  );
}
