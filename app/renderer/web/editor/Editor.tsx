// The editor page: library | preview | properties above the timeline.
import React, { useEffect } from 'react';
import { duplicateSelected, exportMp4, removeSelected, save, splitAtPlayhead } from './actions.ts';
import { fmt } from './api.ts';
import { FPS, planEnd } from './ops.ts';
import { Inspector } from './Inspector.tsx';
import { Library } from './Library.tsx';
import { Preview, seek, togglePlay } from './Preview.tsx';
import { get, redo, set, undo, useStore } from './store.ts';
import { Timeline } from './Timeline.tsx';

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

function onKey(e: KeyboardEvent) {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    save();
    return;
  }
  if (typing(e.target)) return;
  const k = e.key;
  if (mod && k.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
  } else if (mod && k.toLowerCase() === 'y') {
    e.preventDefault();
    redo();
  } else if (mod && k.toLowerCase() === 'd') {
    e.preventDefault();
    duplicateSelected();
  } else if (k === ' ') {
    e.preventDefault();
    togglePlay();
  } else if (k === 's' || k === 'S' || (mod && k.toLowerCase() === 'b')) {
    e.preventDefault();
    splitAtPlayhead();
  } else if (k === 'Delete' || k === 'Backspace') {
    e.preventDefault();
    removeSelected();
  } else if (k === 'ArrowLeft' || k === 'ArrowRight') {
    e.preventDefault();
    seek(get().time + (k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / FPS));
  } else if (k === 'Home') seek(0);
  else if (k === 'End') seek(planEnd(get().plan));
  else if (k === 'Escape') set({ selected: null });
  else if (k === '+' || k === '=') set({ pps: Math.min(600, get().pps * 1.25) });
  else if (k === '-') set({ pps: Math.max(8, get().pps / 1.25) });
}

export function Editor() {
  const title = useStore((s) => s.title);
  const orderId = useStore((s) => s.orderId);
  const dirty = useStore((s) => s.dirty);
  const saving = useStore((s) => s.saving);
  const locked = useStore((s) => s.locked);
  const message = useStore((s) => s.message);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const playing = useStore((s) => s.playing);
  const time = useStore((s) => s.time);
  const end = useStore((s) => planEnd(s.plan));
  const pps = useStore((s) => s.pps);
  const snap = useStore((s) => s.snap);

  useEffect(() => {
    window.addEventListener('keydown', onKey);
    const warn = (e: BeforeUnloadEvent) => {
      if (get().dirty) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', warn);
    };
  }, []);

  const fit = () => {
    const w = document.querySelector('.ed-timeline')?.clientWidth ?? 1000;
    set({ pps: Math.max(8, Math.min(600, (w - 190) / Math.max(1, end))) });
  };

  return (
    <div className="ed-app">
      <header className="ed-top">
        <a className="ed-back" href={`/#/orders/${orderId}`}>← Về order</a>
        <strong className="ed-title">{title}</strong>
        <span className={`ed-state${dirty ? ' is-dirty' : ''}`}>{locked ? 'Agent đang làm order này: chỉ xem' : saving ? 'Đang lưu…' : dirty ? 'Chưa lưu' : 'Đã lưu'}</span>
        <div className="ed-top-actions">
          <button type="button" onClick={undo} disabled={!canUndo} title="Hoàn tác (Ctrl+Z)">↶</button>
          <button type="button" onClick={redo} disabled={!canRedo} title="Làm lại (Ctrl+Y)">↷</button>
          <button type="button" className="primary" onClick={save} disabled={locked || saving || !dirty} title="Lưu (Ctrl+S)">Lưu</button>
          <button type="button" onClick={exportMp4} disabled={locked || saving} title="Lưu rồi xuất video MP4 thành phẩm">Xuất MP4</button>
        </div>
      </header>
      <div className="ed-msg-slot" aria-live="polite">
        {message && <div className={`ed-msg ${message.kind}`} role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</div>}
      </div>
      <main className="ed-main">
        <Library />
        <Preview />
        <Inspector />
      </main>
      <div className="ed-tools">
        <button type="button" onClick={togglePlay} title="Phát / dừng (Space)">{playing ? '❚❚' : '▶'}</button>
        <span className="ed-time">{fmt(time)} / {fmt(end)}</span>
        <button type="button" onClick={splitAtPlayhead} title="Tách tại đầu phát (S)">Tách</button>
        <button type="button" onClick={duplicateSelected} title="Nhân bản (Ctrl+D)">Nhân bản</button>
        <button type="button" onClick={removeSelected} title="Xoá (Delete)">Xoá</button>
        <label className="ed-check" title="Clip tự hít vào điểm cắt, đầu phát và mép clip khác khi kéo (giữ Alt để tạm tắt)">
          <input type="checkbox" checked={snap} onChange={(e) => set({ snap: e.target.checked })} /> Hít
        </label>
        <span className="ed-spacer" />
        <button type="button" onClick={() => set({ pps: Math.max(8, pps / 1.25) })} aria-label="Thu nhỏ timeline">−</button>
        <input type="range" min={8} max={600} value={pps} onChange={(e) => set({ pps: Number(e.target.value) })} aria-label="Độ phóng timeline" />
        <button type="button" onClick={() => set({ pps: Math.min(600, pps * 1.25) })} aria-label="Phóng to timeline">+</button>
        <button type="button" onClick={fit}>Vừa khung</button>
      </div>
      <Timeline />
    </div>
  );
}
