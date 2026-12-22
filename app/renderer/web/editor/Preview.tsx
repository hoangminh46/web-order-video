// The video as it will be exported, following the timeline's playhead. A text or image can be picked and
// dragged on the frame to move it.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import { PlanVideo } from '../../src/PlanVideo';
import type { Keyframes } from '../../src/types.ts';
import { select } from './actions.ts';
import { fmt, toProps } from './api.ts';
import { Icon } from './icons.tsx';
import { FPS, findItem, planEnd, r3, updateItem } from './ops.ts';
import { get, gesture, set, useStore } from './store.ts';

export const playerRef: { current: PlayerRef | null } = { current: null };

export function seek(t: number) {
  // Last frame, as toProps counts it (without building the props on every drag move).
  const end = Math.max(0, Math.ceil(planEnd(get().plan) * FPS) - 1);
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

  // The largest frame of the plan's shape that fits the pane. By the numbers: every edit copies the plan, canvas array too.
  const [cw, ch] = plan.canvas;
  useEffect(() => {
    const el = box.current!;
    const fit = () => {
      const k = Math.min(el.clientWidth / cw, el.clientHeight / ch);
      setSize({ w: Math.floor(cw * k), h: Math.floor(ch * k) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [cw, ch]);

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
          <Picker scale={size.w / plan.canvas[0]} />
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
  const loaded = useStore((s) => Boolean(s.src));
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
      <div className="ed-source-name">{item.name}{kind === 'video' && !loaded && ' · đang chuẩn bị bản xem…'}</div>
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

// As in CapCut: press a text or image in the frame to select it, drag it to move it (its position keyframes
// move with it). A box follows the selected one; pressing empty frame clears the selection.
function Picker({ scale }: { scale: number }) {
  const selected = useStore((s) => s.selected);
  const plan = useStore((s) => s.plan);
  const time = useStore((s) => s.time);
  const playing = useStore((s) => s.playing);
  const layer = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ l: number; t: number; w: number; h: number } | null>(null);
  const last = useRef('');

  // The rendered layer moves with animations and the player's own frames, so follow it every paint while playing
  // (one loop for the whole playback), and for a few frames after anything changes when paused (the player draws the
  // new frame a little later); idle, it costs nothing.
  const when = playing ? 'playing' : time;
  useEffect(() => {
    if (!selected) {
      last.current = '';
      return setBox(null);
    }
    let raf = 0;
    let left = 30;
    const tick = () => {
      const frame = layer.current?.parentElement;
      const el = frame?.querySelector(`[data-item="${CSS.escape(selected)}"]`);
      // Measuring forces a layout: skip it when the item is not in the frame (a video clip, or a text not on screen now).
      const r = el?.getBoundingClientRect();
      const f = r?.width ? frame!.getBoundingClientRect() : null;
      const next = f && r ? { l: r.left - f.left, t: r.top - f.top, w: r.width, h: r.height } : null;
      const key = JSON.stringify(next);
      if (key !== last.current) setBox(next);
      last.current = key;
      if (playing || --left > 0) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [selected, plan, when, scale]);

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !scale) return;
    // The top-most text or image under the pointer; the picker layer itself is skipped.
    const hitEl = document.elementsFromPoint(e.clientX, e.clientY)
      .map((el) => el.closest<HTMLElement>('.ed-frame [data-item]'))
      .find(Boolean);
    const id = hitEl?.dataset.item;
    const hit = id ? findItem(get().plan, id) : null;
    if (!id || !hit) return select(null);
    e.preventDefault();
    select(id);
    if (get().locked || hit.track.locked) return;
    const [cw, ch] = get().plan.canvas;
    const g = gesture();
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
    <div className="ed-picker" ref={layer} onPointerDown={onDown}>
      {box && <div className="ed-pick-box" style={{ left: box.l, top: box.t, width: box.w, height: box.h }} />}
    </div>
  );
}
