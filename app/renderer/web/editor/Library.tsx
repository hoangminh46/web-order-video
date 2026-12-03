// Media and effects to add: click "+" to add at the playhead, or drag onto a track.
import React, { useEffect, useMemo, useState } from 'react';
import { TEXT_ANIMS, TEXT_LOOPS, TRANSITIONS } from '../../src/registry.ts';
import { addMedia, addText, describeItem, type LibKind, patchSelected, showError, textStyles } from './actions.ts';
import { api, baseName, fmt } from './api.ts';
import { arollIndex, endOf, findItem, MIN_DUR, updateItem } from './ops.ts';
import { effectName } from './Inspector.tsx';
import { edit, get, type LibItem, set, useStore } from './store.ts';
import { DRAG_TYPE } from './Timeline.tsx';

type Tab = LibKind | 'text' | 'effects' | 'transitions' | 'kho';
const TABS: [Tab, string][] = [['video', 'Video'], ['image', 'Ảnh'], ['text', 'Chữ'], ['effects', 'Hiệu ứng chữ'], ['transitions', 'Chuyển cảnh'], ['sfx', 'SFX'], ['music', 'Nhạc'], ['kho', 'Kho']];

const cache = new Map<string, Promise<{ items: LibItem[]; kho: boolean }>>();
const load = (orderId: number, kind: LibKind, fresh = false) => {
  if (fresh || !cache.has(kind)) cache.set(kind, api(`/orders/${orderId}/editor/library?kind=${kind}`));
  return cache.get(kind)!;
};

export function Library() {
  const [tab, setTab] = useState<Tab>('video');
  const [peek, setPeek] = useState<{ kind: LibKind; item: LibItem } | null>(null);
  return (
    <div className="ed-library">
      <div className="ed-tabs" role="tablist">
        {TABS.map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {peek && <Peek {...peek} onClose={() => setPeek(null)} />}
      <div className="ed-lib-body">
        {(tab === 'video' || tab === 'image' || tab === 'sfx' || tab === 'music') && <MediaList key={tab} kind={tab} onPeek={setPeek} />}
        {tab === 'text' && <TextList />}
        {tab === 'effects' && <EffectList />}
        {tab === 'transitions' && <TransitionList />}
        {tab === 'kho' && <Kho onDone={(kind) => setTab(kind)} />}
      </div>
    </div>
  );
}

function Peek({ kind, item, onClose }: { kind: LibKind; item: LibItem; onClose: () => void }) {
  return (
    <div className="ed-peek">
      {kind === 'video' && <video src={item.url} controls autoPlay muted playsInline />}
      {kind === 'image' && <img src={item.url} alt={item.name} />}
      {(kind === 'sfx' || kind === 'music') && <audio src={item.url} controls autoPlay />}
      <button type="button" className="ed-link" onClick={onClose} aria-label="Đóng xem thử">×</button>
    </div>
  );
}

const dragProps = (kind: LibKind | 'text', item: unknown) => ({
  draggable: true,
  onDragStart: (e: React.DragEvent) => {
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind, item }));
    e.dataTransfer.effectAllowed = 'copy';
  },
});

function MediaList({ kind, onPeek }: { kind: LibKind; onPeek: (p: { kind: LibKind; item: LibItem }) => void }) {
  const orderId = useStore((s) => s.orderId);
  const selected = useStore((s) => s.selected);
  const plan = useStore((s) => s.plan);
  const [items, setItems] = useState<LibItem[] | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    load(orderId, kind).then((r) => setItems(r.items)).catch((err) => {
      cache.delete(kind);
      showError(err);
      setItems([]);
    });
  }, [orderId, kind]);
  const sel = selected ? findItem(plan, selected) : null;
  const canReplace = sel && ((kind === 'video' && sel.track.type === 'video') || (kind === 'image' && sel.track.type === 'image') || ((kind === 'sfx' || kind === 'music') && sel.track.type === 'audio'));
  const replace = (lib: LibItem) => {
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
          {shown.filter((it) => it.group === g).map((it) => (
            <div key={it.path} className="ed-lib-item" {...dragProps(kind, it)} title="Kéo vào timeline, hoặc bấm + để thêm tại đầu phát">
              <button type="button" className="ed-lib-name" onClick={() => onPeek({ kind, item: it })}>{it.name}</button>
              <span className="ed-hint">{it.dur ? `${it.dur.toFixed(1)}s` : ''}</span>
              {canReplace && <button type="button" onClick={() => replace(it)} title="Thay file của clip đang chọn">Thay</button>}
              <button type="button" onClick={() => addMedia(kind, it, get().time)} aria-label={`Thêm ${it.name}`}>+</button>
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

function TextList() {
  const plan = useStore((s) => s.plan);
  const styles = useMemo(() => textStyles(plan), [plan]);
  return (
    <>
      <div className="ed-lib-item" {...dragProps('text', null)}>
        <button type="button" className="ed-lib-name" onClick={() => addText(null)}>Chữ mới</button>
        <button type="button" onClick={() => addText(null)} aria-label="Thêm chữ mới">+</button>
      </div>
      <h4>Mẫu chữ đang có trong video</h4>
      <p className="ed-hint">Thêm chữ cùng font, màu, viền và animation với chữ đã có.</p>
      {styles.map((st) => {
        const color = st.runs?.[0]?.color ?? st.color ?? '#fff';
        return (
          <div key={st.id} className="ed-lib-item ed-style" {...dragProps('text', st)}>
            <button type="button" className="ed-lib-name" onClick={() => addText(st)} title={`Cỡ ${st.size ?? st.runs?.[0]?.size}`}>
              <span className="ed-swatch" style={{ color, WebkitTextStroke: st.stroke ? `1px ${st.stroke.color}` : undefined, background: st.bg ? '#000' : undefined, fontStyle: st.italic ? 'italic' : undefined }}>
                {describeItem(st).slice(0, 24)}
              </span>
            </button>
            <button type="button" onClick={() => addText(st)} aria-label="Thêm chữ theo mẫu này">+</button>
          </div>
        );
      })}
    </>
  );
}

function EffectList() {
  const plan = useStore((s) => s.plan);
  const selected = useStore((s) => s.selected);
  const sel = selected ? findItem(plan, selected) : null;
  const ok = sel && (sel.track.type === 'text' || sel.track.type === 'image');
  const apply = (field: 'in' | 'out' | 'loop', name: string) => (ok ? patchSelected({ [field]: name }) : showError(new Error('Chọn một chữ hoặc ảnh trên timeline trước.')));
  return (
    <>
      {!ok && <p className="ed-hint">Chọn một chữ hoặc ảnh trên timeline rồi bấm hiệu ứng để gắn.</p>}
      <h4>Vào / ra</h4>
      {Object.entries(TEXT_ANIMS).map(([k, v]) => (
        <div key={k} className="ed-lib-item">
          <span className="ed-lib-name">{v.label}</span>
          <button type="button" onClick={() => apply('in', effectName(k, v))}>Vào</button>
          <button type="button" onClick={() => apply('out', effectName(k, v))}>Ra</button>
        </div>
      ))}
      <h4>Lặp suốt clip</h4>
      {Object.entries(TEXT_LOOPS).map(([k, v]) => (
        <div key={k} className="ed-lib-item">
          <span className="ed-lib-name">{v.label}</span>
          <button type="button" onClick={() => sel?.track.type === 'text' ? patchSelected({ loop: effectName(k, v) }) : showError(new Error('Chọn một chữ trên timeline trước.'))}>Gắn</button>
        </div>
      ))}
    </>
  );
}

function TransitionList() {
  const plan = useStore((s) => s.plan);
  const selected = useStore((s) => s.selected);
  const time = useStore((s) => s.time);
  // The selected video clip, else the storyline clip whose end is nearest the playhead.
  const sel = selected ? findItem(plan, selected) : null;
  const a = arollIndex(plan);
  const targetId = sel?.track.type === 'video'
    ? sel.item.id
    : a >= 0 ? [...plan.tracks[a].items].sort((x, y) => Math.abs(endOf(x) - time) - Math.abs(endOf(y) - time))[0]?.id : undefined;
  const target = targetId ? findItem(plan, targetId) : null;
  return (
    <>
      <p className="ed-hint">
        {target ? `Gắn vào điểm cắt ở cuối clip "${baseName(target.item.file)}" (${fmt(endOf(target.item))}).` : 'Chọn một clip video trên timeline.'}
      </p>
      {target?.item.transition && (
        <div className="ed-lib-item">
          <span className="ed-lib-name">Bỏ chuyển cảnh</span>
          <button type="button" onClick={() => edit((p) => updateItem(p, target.item.id, { transition: undefined }))}>Bỏ</button>
        </div>
      )}
      {Object.entries(TRANSITIONS).map(([k, v]) => (
        <div key={k} className="ed-lib-item">
          <span className="ed-lib-name">{v.label}</span>
          <span className="ed-hint">{v.dur.toFixed(2)}s</span>
          <button type="button" disabled={!target} onClick={() => target && edit((p) => updateItem(p, target.item.id, { transition: { name: effectName(k, v), dur: v.dur } }))}>Gắn</button>
        </div>
      ))}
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
