// Media and effects to add: click "+" to add at the playhead, or drag onto a track.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { resolveLoop, resolveTextAnim, resolveTransition, TEXT_ANIMS, TEXT_LOOPS, TRANSITIONS } from '../../src/registry.ts';
import { type Demo, EffectPreview } from './EffectPreview.tsx';
import { addMedia, addText, applyPalette, type LibKind, patchSelected, showError } from './actions.ts';
import { api, baseName, fmt } from './api.ts';
import { arollIndex, type EItem, endOf, findItem, MIN_DUR, PALETTES, updateItem } from './ops.ts';
import { effectName } from './Inspector.tsx';
import { emOf, familyOf, loadFonts } from '../../src/fonts.ts';
import { TEXT_PRESETS } from './textPresets.ts';
import { edit, get, type LibItem, set, useStore } from './store.ts';
import { DRAG_TYPE } from './Timeline.tsx';
import { Scrub } from './Preview.tsx';
import { Icon } from './icons.tsx';

type Tab = LibKind | 'text' | 'effects' | 'transitions' | 'kho';
const TABS: [Tab, string][] = [['video', 'Video'], ['image', 'Ảnh'], ['text', 'Chữ'], ['effects', 'Hiệu ứng chữ'], ['transitions', 'Chuyển cảnh'], ['sfx', 'SFX'], ['music', 'Nhạc'], ['kho', 'Kho']];

const cache = new Map<string, Promise<{ items: LibItem[]; kho: boolean }>>();
const load = (orderId: number, kind: LibKind, fresh = false) => {
  if (fresh || !cache.has(kind)) cache.set(kind, api(`/orders/${orderId}/editor/library?kind=${kind}`));
  return cache.get(kind)!;
};

// As in CapCut: tabs keep their size and scroll sideways; arrows appear on the side that has more.
function TabBar({ tab, setTab }: { tab: Tab; setTab: (t: Tab) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  const check = () => {
    const el = ref.current;
    if (el) setMore({ left: el.scrollLeft > 1, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 });
  };
  useEffect(() => {
    const ro = new ResizeObserver(check);
    ro.observe(ref.current!);
    return () => ro.disconnect();
  }, []);
  const go = (dir: number) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.7, behavior: 'smooth' });
  return (
    <div className="ed-tabs-wrap">
      {more.left && <button type="button" className="ed-tabs-arrow is-left" onClick={() => go(-1)} aria-label="Tab trước">‹</button>}
      <div className="ed-tabs" role="tablist" ref={ref} onScroll={check}>
        {TABS.map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={(e) => { setTab(k); e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); }}>
            <Icon name={k} size={17} />
            <span>{l}</span>
          </button>
        ))}
      </div>
      {more.right && <button type="button" className="ed-tabs-arrow is-right" onClick={() => go(1)} aria-label="Tab sau">›</button>}
    </div>
  );
}

export function Library() {
  const [tab, setTab] = useState<Tab>('video');
  return (
    <div className="ed-library">
      <TabBar tab={tab} setTab={setTab} />
      <div className="ed-lib-body">
        {(tab === 'video' || tab === 'image' || tab === 'sfx' || tab === 'music') && <MediaList key={tab} kind={tab} />}
        {tab === 'text' && <TextList />}
        {tab === 'effects' && <EffectList />}
        {tab === 'transitions' && <TransitionList />}
        {tab === 'kho' && <Kho onDone={(kind) => setTab(kind)} />}
      </div>
    </div>
  );
}

// Clicking a file shows it in the player; clicking it again or anywhere else goes back to the video.
const peekAt = (kind: 'video' | 'image', item: LibItem) => {
  set({ peek: get().peek?.item.path === item.path ? null : { kind, item } });
};

/** 00:13, as CapCut labels media. */
const clock = (t: number) => {
  const s = Math.round(t);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

const dragProps = (kind: LibKind | 'text' | 'transition', item: unknown) => ({
  draggable: true,
  onDragStart: (e: React.DragEvent) => {
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind, item }));
    e.dataTransfer.effectAllowed = 'copy';
  },
});

// A still from the server instead of a <video> per tile: a big library would otherwise open one video decoder per file.
// If the server cannot make one, the tile falls back to the video itself.
function Poster({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <video src={`${url}#t=0.5`} preload="metadata" muted playsInline />;
  return <img src={`${url}/poster`} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />;
}

function MediaList({ kind }: { kind: LibKind }) {
  const orderId = useStore((s) => s.orderId);
  // Only the selected clip's track type, so dragging clips does not re-render the whole library.
  const selType = useStore((s) => (s.selected ? findItem(s.plan, s.selected)?.track.type : undefined));
  const peeked = useStore((s) => s.peek?.item.path);
  const [items, setItems] = useState<LibItem[] | null>(null);
  const [q, setQ] = useState('');
  const [listening, setListening] = useState<string | null>(null);
  useEffect(() => {
    load(orderId, kind).then((r) => setItems(r.items)).catch((err) => {
      cache.delete(kind);
      showError(err);
      setItems([]);
    });
  }, [orderId, kind]);
  const canReplace = (kind === 'video' && selType === 'video') || (kind === 'image' && selType === 'image') || ((kind === 'sfx' || kind === 'music') && selType === 'audio');
  const replace = (lib: LibItem) => {
    const { plan, selected } = get();
    const sel = selected ? findItem(plan, selected) : null;
    if (!sel) return;
    set({ media: { ...get().media, [lib.path]: lib.url }, info: { ...get().info, [lib.path]: { dur: lib.dur, w: lib.w, h: lib.h } } });
    const speed = sel.item.speed ?? 1;
    // The new file plays from its start; the clip keeps its place and is shortened if the file is shorter.
    const dur = lib.dur && kind !== 'image' ? Math.max(MIN_DUR, Math.min(sel.item.dur, lib.dur / speed)) : sel.item.dur;
    edit((p) => updateItem(p, sel.item.id, { file: lib.path, ...(kind !== 'image' && { from: 0 }), dur }));
  };
  if (!items) return <p className="ed-hint">Đang tải…</p>;
  const shown = items.filter((it) => !q || it.name.toLowerCase().includes(q.toLowerCase()));
  const groups = [...new Set(shown.map((it) => it.group))];
  return (
    <>
      <input className="ed-search" placeholder="Tìm theo tên" value={q} onChange={(e) => setQ(e.target.value)} />
      {!items.length && <p className="ed-hint">Chưa có file nào.</p>}
      {groups.map((g) => (
        <div key={g} className="ed-group">
          <h4>{g}</h4>
          {kind === 'video' || kind === 'image' ? (
            <div className="ed-grid">
              {shown.filter((it) => it.group === g).map((it) => (
                <div key={it.path} className={`ed-card${peeked === it.path ? ' is-on' : ''}`} data-peek {...dragProps(kind, it)} title={`${it.name}
Kéo vào timeline, hoặc bấm + để thêm tại đầu phát`}>
                  <button type="button" className="ed-thumb" onClick={() => peekAt(kind, it)} aria-pressed={peeked === it.path} aria-label={`Xem ${it.name} trên trình phát`}>
                    {kind === 'video'
                      ? <Poster url={it.url} />
                      : <img src={it.url} alt="" loading="lazy" />}
                    {it.dur ? <span className="ed-dur">{clock(it.dur)}</span> : null}
                  </button>
                  <button type="button" className="ed-card-add" onClick={() => addMedia(kind, it, get().time)} aria-label={`Thêm ${it.name}`}><Icon name="plus" size={14} /></button>
                  {canReplace && <button type="button" className="ed-card-replace" onClick={() => replace(it)} title="Thay file của clip đang chọn">Thay</button>}
                  <div className="ed-card-name">{it.name}</div>
                </div>
              ))}
            </div>
          ) : shown.filter((it) => it.group === g).map((it) => (
            <AudioItem key={it.path} kind={kind} it={it} active={listening === it.path} onActivate={() => setListening(it.path)}>
              {canReplace && <button type="button" onClick={() => replace(it)} title="Thay file của clip đang chọn">Thay</button>}
            </AudioItem>
          ))}
        </div>
      ))}
    </>
  );
}

/** A sound in the list: play it right here, with its own seek line, without touching the player. */
function AudioItem({ kind, it, active, onActivate, children }: { kind: LibKind; it: LibItem; active: boolean; onActivate: () => void; children?: React.ReactNode }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [st, setSt] = useState({ t: 0, dur: it.dur ?? 0, paused: true });
  const sync = () => {
    const el = audio.current!;
    setSt({ t: el.currentTime, dur: Number.isFinite(el.duration) ? el.duration : st.dur, paused: el.paused });
  };
  const toggle = () => {
    const el = audio.current;
    if (!active || !el) return onActivate();
    if (el.paused) el.play();
    else el.pause();
  };
  const on = active && !st.paused;
  return (
    <div className={`ed-audio-item${active ? ' is-on' : ''}`}>
      {/* Only the row drags, so seeking on the line below does not start a drag. */}
      <div className="ed-lib-item" {...dragProps(kind, it)} title="Kéo vào timeline, hoặc bấm + để thêm tại đầu phát">
        <button type="button" className="ed-icon ed-audio-play" onClick={toggle} aria-label={on ? `Dừng ${it.name}` : `Nghe ${it.name}`}>
          <Icon name={on ? 'pause' : 'play'} size={14} />
        </button>
        <button type="button" className="ed-lib-name" onClick={toggle}>{it.name}</button>
        <span className="ed-hint">{active ? `${clock(st.t)} / ${clock(st.dur)}` : it.dur ? clock(it.dur) : ''}</span>
        {children}
        <button type="button" onClick={() => addMedia(kind, it, get().time)} aria-label={`Thêm ${it.name}`}>+</button>
      </div>
      {active && (
        <div className="ed-audio-bar">
          <audio ref={audio} src={it.url} autoPlay onTimeUpdate={sync} onPlay={sync} onPause={sync} onLoadedMetadata={sync} onEnded={sync} />
          <Scrub t={st.t} dur={st.dur} label={`Tua ${it.name}`} onSeek={(x) => {
            if (audio.current) audio.current.currentTime = x;
          }} />
        </div>
      )}
    </div>
  );
}

function TextList() {
  const plan = useStore((s) => s.plan);
  const media = useStore((s) => s.media);
  const fonts = useStore((s) => s.fonts);
  const [cw, ch] = plan.canvas;
  // Each preset as a text item, its font found among the shared fonts by file name.
  const presets = useMemo(() => TEXT_PRESETS.map((pr) => {
    const f = fonts.find((x) => x.name.toLowerCase() === pr.font.toLowerCase());
    const item = { text: 'Chữ mới', x: cw / 2, y: Math.round((pr.y ?? 0.5) * ch), align: 'center', in: 'Mini Zoom', ...pr.style, ...(f && { font: f.path }) } as EItem;
    return { name: pr.name, item, url: f?.url };
  }), [fonts, cw, ch]);
  const [, setLoaded] = useState(0);
  // The tiles draw in the presets' own fonts once they have loaded.
  useEffect(() => {
    loadFonts(presets.map((p) => p.url).filter((u): u is string => Boolean(u))).then(() => setLoaded((n) => n + 1));
  }, [presets]);
  // The player needs the preset fonts' URLs as soon as one is added (by click or by drag).
  useEffect(() => {
    const add = Object.fromEntries(presets.filter((p) => p.url && !media[p.item.font!]).map((p) => [p.item.font!, p.url!]));
    if (Object.keys(add).length) set({ media: { ...get().media, ...add } });
  }, [presets, media]);
  return (
    <>
      <h4>Đổi bảng màu toàn video</h4>
      <div className="ed-palettes">
        {PALETTES.map((pal) => (
          <button
            key={pal.id}
            type="button"
            className="ed-palette"
            onClick={() => applyPalette(pal)}
            title={`Áp dụng bảng màu ${pal.name} cho toàn bộ chữ & chú thích (1 bước hoàn tác)`}
          >
            <span style={{ background: pal.pill, boxShadow: `0 0 0 1px ${pal.highlight}` }} />
            {pal.name}
          </button>
        ))}
      </div>
      <h4>Kho mẫu chữ</h4>
      <div className="ed-grid ed-text-grid">
        <TextTile style={null} label="Chữ trắng mặc định" />
        {presets.map((p) => <TextTile key={p.name} style={p.item} label={p.name} font={p.url} />)}
      </div>
    </>
  );
}

/**
 * A CapCut-style tile: "ART" drawn in the preset's look, the same height in every font (sized the way the
 * renderer sizes text) and shrunk to fit the tile; click or drag it onto a track to add it.
 */
function TextTile({ style: st, label, font }: { style: EItem | null; label: string; font?: string }) {
  const color = st?.color ?? '#fff';
  const box = st?.bg ? (st.bg === true ? {} : st.bg) : null;
  const hex = (box?.color ?? '#000000').replace('#', '');
  const bg = box ? `rgba(${[0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) || 0).join(',')},${box.alpha ?? 0.4})` : undefined;
  const shadow = st ? st.shadow : 0.9;
  const size = 30 * (font ? emOf(font) : 1);
  const stroke = st?.stroke ? Math.min(0.12, st.stroke.width ?? 0.07) * size * 2 : 0;
  const fit = useRef<HTMLSpanElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const el = fit.current!;
    setScale(Math.min(1, (el.parentElement!.clientWidth - 20) / (el.offsetWidth || 1)));
  });
  const css: React.CSSProperties = {
    color,
    fontFamily: font ? `"${familyOf(font)}", sans-serif` : undefined,
    fontSize: size,
    WebkitTextStroke: stroke ? `${stroke}px ${st!.stroke!.color ?? '#000'}` : undefined,
    paintOrder: 'stroke fill',
    background: bg,
    padding: bg ? '0.12em 0.35em' : undefined,
    borderRadius: (box?.radius ?? 0.15) >= 1 ? 999 : `${(box?.radius ?? 0.15) * 0.8}em`,
    filter: shadow ? 'drop-shadow(1.5px 2px 1.5px rgba(0,0,0,.75))' : undefined,
    transform: `scale(${scale})${st?.italic ? ' skewX(-10deg)' : ''}`,
  };
  return (
    <div className="ed-card ed-text-tile" {...dragProps('text', st)} title={`${label} · bấm để thêm tại đầu phát, hoặc kéo vào track chữ`}>
      <button type="button" className="ed-thumb" onClick={() => addText(st)} aria-label={`Thêm chữ: ${label}`}>
        <span ref={fit} className="ed-text-sample" style={css}>ART</span>
      </button>
      <span className="ed-card-add" aria-hidden="true"><Icon name="plus" size={14} /></span>
    </div>
  );
}

/** One effect tile: a still sample that plays the effect while hovered; click applies it. */
function EffectTile({ label, demo, on, disabled, onPick, drag }: {
  label: string; demo: Demo; on: boolean; disabled?: boolean; onPick: () => void; drag?: React.HTMLAttributes<HTMLDivElement>;
}) {
  const [hover, setHover] = useState(false);
  return (
    <div className={`ed-card ed-fx-tile${on ? ' is-on' : ''}${disabled ? ' is-off' : ''}`} {...drag} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button type="button" className="ed-thumb" onClick={onPick} aria-pressed={on} aria-label={label} onFocus={() => setHover(true)} onBlur={() => setHover(false)}>
        {hover ? <EffectPreview demo={demo} /> : demo.kind === 'transition' ? <span className="ed-fx-still ed-fx-ab"><i>A</i><i>B</i></span> : <span className="ed-fx-still">ART</span>}
        {on && <span className="ed-fx-check" aria-hidden="true">✓</span>}
      </button>
      <div className="ed-card-name">{label}</div>
    </div>
  );
}

type FxTab = 'in' | 'out' | 'loop';

function EffectList() {
  const plan = useStore((s) => s.plan);
  const selected = useStore((s) => s.selected);
  const [tab, setTab] = useState<FxTab>('in');
  const sel = selected ? findItem(plan, selected) : null;
  const target = sel && (sel.track.type === 'text' || (sel.track.type === 'image' && tab !== 'loop')) ? sel.item : null;
  const table = tab === 'loop' ? TEXT_LOOPS : TEXT_ANIMS;
  const resolve = tab === 'loop' ? resolveLoop : resolveTextAnim;
  const current = target ? resolve(target[tab]) : null;
  const pick = (k: string) => {
    if (!target) return showError(new Error(tab === 'loop' ? 'Chọn một chữ trên timeline trước.' : 'Chọn một chữ hoặc ảnh trên timeline trước.'));
    // Clicking the effect already on the item takes it off, as in CapCut.
    patchSelected(current === k ? { [tab]: undefined, ...(tab !== 'loop' && { [`${tab}Dur`]: undefined }) } : { [tab]: effectName(k, table[k]) });
  };
  return (
    <>
      <div className="ed-subtabs" role="tablist">
        {([['in', 'Vào'], ['out', 'Ra'], ['loop', 'Lặp']] as [FxTab, string][]).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {!target && <p className="ed-hint">{tab === 'loop' ? 'Chọn một chữ' : 'Chọn một chữ hoặc ảnh'} trên timeline để gắn hiệu ứng. Rê chuột vào ô để xem thử.</p>}
      <div className="ed-grid ed-fx-grid">
        {Object.entries(table).map(([k, v]) => (
          <EffectTile key={k} label={v.label} demo={{ kind: tab, name: k }} on={current === k} disabled={!target} onPick={() => pick(k)} />
        ))}
      </div>
    </>
  );
}

function TransitionList() {
  const plan = useStore((s) => s.plan);
  // The selected video clip, else the storyline clip whose end is nearest the playhead (an id, so playback re-renders only when it changes).
  const targetId = useStore((s) => {
    const sel = s.selected ? findItem(s.plan, s.selected) : null;
    if (sel?.track.type === 'video') return sel.item.id;
    const a = arollIndex(s.plan);
    let best: EItem | undefined;
    if (a >= 0) for (const x of s.plan.tracks[a].items) if (!best || Math.abs(endOf(x) - s.time) < Math.abs(endOf(best) - s.time)) best = x;
    return best?.id;
  });
  const target = targetId ? findItem(plan, targetId) : null;
  const current = target ? resolveTransition(typeof target.item.transition === 'string' ? target.item.transition : target.item.transition?.name) : null;
  const pick = (k: string) => {
    if (!target) return;
    const v = TRANSITIONS[k];
    edit((p) => updateItem(p, target.item.id, { transition: current === k ? undefined : { name: effectName(k, v), dur: v.dur } }));
  };
  return (
    <>
      <p className="ed-hint">
        {target
          ? `Bấm để gắn vào điểm cắt cuối clip "${baseName(target.item.file)}" (${fmt(endOf(target.item))}), hoặc kéo thả lên chỗ nối hai clip trên timeline.`
          : 'Chọn một clip video trên timeline, hoặc kéo thả lên chỗ nối hai clip.'}
      </p>
      <div className="ed-grid ed-fx-grid">
        {Object.entries(TRANSITIONS).map(([k, v]) => (
          <EffectTile
            key={k}
            label={v.label}
            demo={{ kind: 'transition', name: k, dur: v.dur }}
            on={current === k}
            disabled={!target}
            onPick={() => pick(k)}
            drag={dragProps('transition', { name: effectName(k, v), dur: v.dur })}
          />
        ))}
      </div>
    </>
  );
}

type KhoItem = { name: string; type: 'dir' | 'video' | 'audio'; size: number; path: string };

function Kho({ onDone }: { onDone: (kind: LibKind) => void }) {
  const orderId = useStore((s) => s.orderId);
  const [dir, setDir] = useState('');
  const [data, setData] = useState<{ configured: boolean; items?: KhoItem[]; more?: boolean } | null>(null);
  const [busy, setBusy] = useState('');
  useEffect(() => {
    setData(null);
    api(`/library?dir=${encodeURIComponent(dir)}`).then(setData).catch((err) => {
      showError(err);
      setData({ configured: true, items: [] });
    });
  }, [dir]);
  const take = async (it: KhoItem) => {
    setBusy(it.path);
    try {
      await api(`/orders/${orderId}/editor/import`, { method: 'POST', body: { path: it.path } });
      const kind: LibKind = it.type === 'video' ? 'video' : 'music';
      await load(orderId, kind, true);
      onDone(kind);
    } catch (err) {
      showError(err);
    } finally {
      setBusy('');
    }
  };
  if (!data) return <p className="ed-hint">Đang tải…</p>;
  if (!data.configured) return <p className="ed-hint">Máy chủ chưa cấu hình kho source (KHO_SOURCE).</p>;
  const up = dir.split('/').slice(0, -1).join('/');
  return (
    <>
      <p className="ed-hint">Kho: /{dir}</p>
      {dir && (
        <div className="ed-lib-item">
          <button type="button" className="ed-lib-name" onClick={() => setDir(up)}>↩ Lên một cấp</button>
        </div>
      )}
      {(data.items ?? []).map((it) => (
        <div key={it.path} className="ed-lib-item">
          {it.type === 'dir'
            ? <button type="button" className="ed-lib-name" onClick={() => setDir(it.path)}>📁 {it.name}</button>
            : <span className="ed-lib-name">{it.name}</span>}
          {it.type !== 'dir' && (
            <button type="button" disabled={Boolean(busy)} onClick={() => take(it)}>{busy === it.path ? 'Đang lấy…' : 'Lấy về'}</button>
          )}
        </div>
      ))}
      {data.more && <p className="ed-hint">Thư mục có nhiều file, chỉ hiện một phần.</p>}
    </>
  );
}
