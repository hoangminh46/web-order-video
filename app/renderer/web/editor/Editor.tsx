// The editor page, laid out like CapCut: library | properties | player above the timeline.
import React, { useEffect, useRef, useState } from 'react';
import { clearDraft, duplicateSelected, exportMp4, loadDraft, removeSelected, restoreDraft, save, saveDraft, type SavedDraft, select, splitAtPlayhead } from './actions.ts';
import { Icon } from './icons.tsx';
import { FPS, planEnd } from './ops.ts';
import { Inspector } from './Inspector.tsx';
import { Library } from './Library.tsx';
import { Preview, seek, togglePlay } from './Preview.tsx';
import { get, redo, set, undo, useStore } from './store.ts';
import { Timeline } from './Timeline.tsx';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const MOD = IS_MAC ? '⌘' : 'Ctrl+';

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'VIDEO', 'AUDIO'].includes(el.tagName));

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
  else if (k === 'Escape') select(null);
  else if (k === '+' || k === '=') set({ pps: Math.min(600, get().pps * 1.25) });
  else if (k === '-') set({ pps: Math.max(8, get().pps / 1.25) });
}

// Panel sizes in % of .ed-main: --lib (library width), --pl (player width), --tl (timeline height).
type Size = '--lib' | '--pl' | '--tl';
const SIZES_KEY = 'ed-layout';
const DEFAULTS: Record<Size, number> = { '--lib': 41, '--pl': 27, '--tl': 46 };
const sizes: Record<Size, number> = (() => {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SIZES_KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
})();

function applySize(main: HTMLElement, v: Size, pct: number) {
  // Keep the properties column at least 15% wide, whichever side is dragged.
  const max = v === '--tl' ? 80 : 85 - sizes[v === '--lib' ? '--pl' : '--lib'];
  sizes[v] = Math.round(Math.min(max, Math.max(12, pct)) * 10) / 10;
  main.style.setProperty(v, `${sizes[v]}%`);
}

function Splitter({ v, area, label }: { v: Size; area: string; label: string }) {
  const row = v === '--tl';
  const persist = () => localStorage.setItem(SIZES_KEY, JSON.stringify(sizes));
  const main = (el: Element) => el.parentElement as HTMLElement;
  const fromPointer = (el: HTMLElement, e: React.PointerEvent) => {
    const r = main(el).getBoundingClientRect();
    if (v === '--lib') return ((e.clientX - r.left - 4) / r.width) * 100;
    if (v === '--pl') return ((r.right - 4 - e.clientX) / r.width) * 100;
    return ((r.bottom - e.clientY) / r.height) * 100;
  };
  return (
    <div
      className="ed-split"
      style={{ gridArea: area }}
      role="separator"
      tabIndex={0}
      aria-orientation={row ? 'horizontal' : 'vertical'}
      aria-label={label}
      aria-valuenow={sizes[v]}
      aria-valuemin={12}
      aria-valuemax={85}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.classList.add('is-drag');
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) applySize(main(e.currentTarget), v, fromPointer(e.currentTarget, e));
      }}
      onPointerUp={(e) => {
        e.currentTarget.classList.remove('is-drag');
        e.currentTarget.setAttribute('aria-valuenow', String(sizes[v]));
        persist();
      }}
      onKeyDown={(e) => {
        // Arrow keys move the bar the way it points; the player and timeline grow from the far edge.
        const grow = v === '--lib' ? 'ArrowRight' : v === '--pl' ? 'ArrowLeft' : 'ArrowUp';
        const shrink = v === '--lib' ? 'ArrowLeft' : v === '--pl' ? 'ArrowRight' : 'ArrowDown';
        if (e.key !== grow && e.key !== shrink) return;
        e.preventDefault();
        e.stopPropagation();
        applySize(main(e.currentTarget), v, sizes[v] + (e.key === grow ? 1 : -1));
        e.currentTarget.setAttribute('aria-valuenow', String(sizes[v]));
        persist();
      }}
    />
  );
}

export function Editor() {
  const title = useStore((s) => s.title);
  const orderId = useStore((s) => s.orderId);
  const plan = useStore((s) => s.plan);
  const base = useStore((s) => s.base);
  const dirty = useStore((s) => s.dirty);
  const saving = useStore((s) => s.saving);
  const locked = useStore((s) => s.locked);
  const message = useStore((s) => s.message);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const end = useStore((s) => planEnd(s.plan));
  const pps = useStore((s) => s.pps);
  const snap = useStore((s) => s.snap);

  // "Đã lưu" only after a save in this session, not on a fresh open.
  const [saved, setSaved] = useState(false);
  const [draft, setDraft] = useState<SavedDraft | null>(() => {
    const d = loadDraft(orderId);
    // A draft made on an older save can't be restored; drop it.
    if (d && d.base !== base) clearDraft(orderId);
    return d && d.base === base && !locked ? d : null;
  });
  // The plan as last loaded or saved: undoing back to it leaves nothing to keep as a draft.
  const savedPlan = useRef(plan);
  useEffect(() => {
    if (saving) setSaved(true);
  }, [saving]);
  // Autosave unsaved edits to localStorage so a tab reload never loses work.
  useEffect(() => {
    if (!dirty) savedPlan.current = plan;
    if (!dirty || locked) return;
    if (plan === savedPlan.current) {
      clearDraft(orderId);
      return;
    }
    const t = setTimeout(() => saveDraft(orderId, base, plan), 800);
    return () => clearTimeout(t);
  }, [dirty, locked, orderId, base, plan]);

  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    for (const v of Object.keys(sizes) as Size[]) mainRef.current?.style.setProperty(v, `${sizes[v]}%`);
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
    set({ pps: Math.max(8, Math.min(600, (w - 170) / Math.max(1, end))) });
  };

  return (
    <div className="ed-app">
      <header className="ed-top">
        <a className="ed-back" href={`/#/orders/${orderId}`}>← Về order</a>
        <strong className="ed-title">{title}</strong>
        <span className={`ed-state${dirty ? ' is-dirty' : saved && !saving && !locked ? ' is-saved' : ''}`} role="status">
          {locked ? (
            'Agent đang làm order này: chỉ xem'
          ) : saving ? (
            <><span className="ed-spin"><Icon name="loader" size={14} /></span>Đang lưu…</>
          ) : dirty ? (
            'Chưa lưu'
          ) : saved ? (
            <><Icon name="check" size={14} />Đã lưu</>
          ) : null}
        </span>
        <div className="ed-msg-slot" aria-live="polite">
          {draft && !message && (
            <div className="ed-msg ok" role="status">
              <span>Có bản nháp chưa lưu lúc {new Date(draft.savedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}.</span>
              <button type="button" onClick={() => { restoreDraft(draft); setDraft(null); }}>Khôi phục</button>
              <button type="button" onClick={() => { clearDraft(orderId); setDraft(null); }}>Bỏ qua</button>
            </div>
          )}
          {message && <div className={`ed-msg ${message.kind}`} role={message.kind === 'error' ? 'alert' : 'status'}><span>{message.text}</span></div>}
        </div>
        <div className="ed-top-actions">
          <button type="button" className="primary" onClick={save} disabled={locked || saving || !dirty} title={`Lưu (${MOD}S)`}>Lưu</button>
          <button type="button" onClick={exportMp4} disabled={locked || saving} title="Lưu rồi xuất video MP4 thành phẩm">Xuất MP4</button>
        </div>
      </header>
      <main className="ed-main" ref={mainRef}>
        <Library />
        <Splitter v="--lib" area="sa" label="Kéo để đổi độ rộng thư viện" />
        <Inspector />
        <Splitter v="--pl" area="sb" label="Kéo để đổi độ rộng khung phát" />
        <Preview />
        <Splitter v="--tl" area="sh" label="Kéo để đổi chiều cao timeline" />
        <section className="ed-tl-panel">
          <div className="ed-tools">
            <button type="button" className="ed-icon" onClick={undo} disabled={!canUndo} title={`Hoàn tác (${MOD}Z)`} aria-label="Hoàn tác"><Icon name="undo" /></button>
            <button type="button" className="ed-icon" onClick={redo} disabled={!canRedo} title={`Làm lại (${IS_MAC ? '⇧⌘Z' : 'Ctrl+Y'})`} aria-label="Làm lại"><Icon name="redo" /></button>
            <span className="ed-sep" />
            <button type="button" className="ed-icon" onClick={splitAtPlayhead} title="Tách tại đầu phát (S)" aria-label="Tách"><Icon name="split" /></button>
            <button type="button" className="ed-icon" onClick={duplicateSelected} title={`Nhân bản (${MOD}D)`} aria-label="Nhân bản"><Icon name="copy" /></button>
            <button type="button" className="ed-icon" onClick={removeSelected} title="Xoá (Delete)" aria-label="Xoá"><Icon name="trash" /></button>
            <span className="ed-spacer" />
            <button
              type="button"
              className={`ed-icon${snap ? ' is-on' : ''}`}
              aria-pressed={snap}
              onClick={() => set({ snap: !snap })}
              title={`Hít: clip tự hít vào điểm cắt, đầu phát và mép clip khác khi kéo (giữ ${IS_MAC ? 'Option' : 'Alt'} để tạm tắt)`}
              aria-label="Hít"
            >
              <Icon name="magnet" />
            </button>
            <span className="ed-sep" />
            <button type="button" className="ed-icon" onClick={() => set({ pps: Math.max(8, pps / 1.25) })} title="Thu nhỏ timeline" aria-label="Thu nhỏ timeline"><Icon name="zoomOut" /></button>
            <input className="ed-zoom" type="range" min={8} max={600} value={pps} onChange={(e) => set({ pps: Number(e.target.value) })} aria-label="Độ phóng timeline" />
            <button type="button" className="ed-icon" onClick={() => set({ pps: Math.min(600, pps * 1.25) })} title="Phóng to timeline" aria-label="Phóng to timeline"><Icon name="zoomIn" /></button>
            <button type="button" className="ed-icon" onClick={fit} title="Vừa khung" aria-label="Vừa khung"><Icon name="fit" /></button>
          </div>
          <Timeline />
        </section>
      </main>
    </div>
  );
}
