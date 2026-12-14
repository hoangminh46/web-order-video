// Properties of the selected item, by kind. Typing in a field is one undo step per field.
import React from 'react';
import { type EffectInfo, resolveTextAnim, TEXT_ANIMS, TEXT_LOOPS, TRANSITIONS } from '../../src/registry.ts';
import type { Keyframes, Points } from '../../src/types.ts';
import { editTargets, patchSelected, removeSelected, duplicateSelected, splitAtPlayhead } from './actions.ts';
import { baseName, fmt } from './api.ts';
import { arollIndex, endOf, type EItem, findItem, moveItem, r3, trimItem, voiceIndexes } from './ops.ts';
import { seek } from './Preview.tsx';
import { Icon } from './icons.tsx';
import { edit, get, set, useStore } from './store.ts';

/** A registry effect is stored under its CapCut name when that is one of its names, else its own id. */
export const effectName = (key: string, info: EffectInfo) => (info.aliases.includes(info.capcut) ? info.capcut : key);

type NumProps = {
  label: string; value: number | undefined; onChange: (v: number) => void; step?: number; min?: number; max?: number; unit?: string; disabled?: boolean;
};

// The number box alone: a prefix (X, Y) on the left, the unit on the right.
function NumBox({ label, value, onChange, step = 1, min, max, unit, disabled, prefix }: NumProps & { prefix?: string }) {
  return (
    <span className="ed-num">
      {prefix && <i>{prefix}</i>}
      <input
        type="number"
        aria-label={label}
        value={value === undefined ? '' : Number(value.toFixed(3))}
        placeholder="-"
        step={step}
        min={min}
        max={max}
        disabled={disabled}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (e.target.value !== '' && Number.isFinite(v)) onChange(min !== undefined ? Math.max(min, max !== undefined ? Math.min(max, v) : v) : v);
        }}
      />
      {unit && <em>{unit}</em>}
    </span>
  );
}

/** A labelled number; with `slider` [lo, hi] the label sits above a slider and the box, as in CapCut. */
function Num({ slider, ...props }: NumProps & { slider?: [number, number] }) {
  if (!slider) {
    return (
      <div className="ed-field">
        <span>{props.label}</span>
        <NumBox {...props} />
      </div>
    );
  }
  return (
    <div className="ed-field is-stack">
      <span>{props.label}</span>
      <div className="ed-slider">
        <input type="range" aria-label={props.label} min={slider[0]} max={slider[1]} step={props.step ?? 1} disabled={props.disabled}
          value={props.value ?? slider[0]} onChange={(e) => props.onChange(Number(e.target.value))} />
        <NumBox {...props} />
      </div>
    </div>
  );
}

function Color({ label, value, onChange }: { label: string; value: string | undefined; onChange: (v: string) => void }) {
  return (
    <label className="ed-field">
      <span>{label}</span>
      <span className="ed-color">
        <input type="color" value={(value ?? '#ffffff').slice(0, 7)} onChange={(e) => onChange(e.target.value.toUpperCase())} />
        <code>{value ?? '-'}</code>
      </span>
    </label>
  );
}

function Switch({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return <input type="checkbox" role="switch" className="ed-switch" aria-label={label} checked={value} onChange={(e) => onChange(e.target.checked)} />;
}

function Check({ label, value, onChange, title }: { label: string; value: boolean; onChange: (v: boolean) => void; title?: string }) {
  return (
    <label className="ed-field" title={title}>
      <span>{label}</span>
      <Switch label={label} value={value} onChange={onChange} />
    </label>
  );
}

/** Buttons in one pill; each option is [value, content, tooltip]. */
function Seg({ label, value, options, onChange }: { label: string; value: string | undefined; options: [string, React.ReactNode, string][]; onChange: (v: string) => void }) {
  return (
    <div className="ed-field">
      <span>{label}</span>
      <div className="ed-seg" role="group" aria-label={label}>
        {options.map(([v, content, tip]) => (
          <button key={v} type="button" title={tip} aria-label={tip} aria-pressed={v === value} className={v === value ? 'is-on' : ''} onClick={() => onChange(v)}>{content}</button>
        ))}
      </div>
    </div>
  );
}

const MIXED = '\u0000';

/** A dropdown; an undefined value (items that differ) shows "-". */
function Pick({ label, value, options, onChange }: { label: string; value: string | undefined; options: [string, string][]; onChange: (v: string) => void }) {
  const known = value === undefined || options.some(([v]) => v === value);
  return (
    <label className="ed-field">
      <span>{label}</span>
      <select value={value ?? MIXED} onChange={(e) => e.target.value !== MIXED && onChange(e.target.value)}>
        {value === undefined && <option value={MIXED}>-</option>}
        {!known && <option value={value}>{baseName(value)}</option>}
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

/** The value every selected item shares, else undefined (shown as "-"). */
type Shared = <T>(f: (it: EItem) => T) => T | undefined;
const pct = (x: number | undefined) => (x === undefined ? undefined : Math.round(x * 100));

const effectOptions = (table: Record<string, EffectInfo>): [string, string][] => [['', 'Không có'], ...Object.entries(table).map(([k, v]) => [effectName(k, v), v.label] as [string, string])];

/** A collapsible group. `onReset` adds a reset button; `on`/`onToggle` put a switch in the header that hides the body when off. */
function Section({ title, children, onReset, on, onToggle, closed }: {
  title: string; children?: React.ReactNode; onReset?: () => void; on?: boolean; onToggle?: (v: boolean) => void; closed?: boolean;
}) {
  const [open, setOpen] = React.useState(!closed);
  return (
    <section className="ed-sec">
      <div className="ed-sec-head">
        <button type="button" className="ed-sec-title" aria-expanded={open} onClick={() => setOpen(!open)}>
          {title} <span className={`ed-caret${open ? ' is-open' : ''}`} aria-hidden="true">▾</span>
        </button>
        {onReset && <button type="button" className="ed-sec-btn" title="Đặt lại" aria-label={`Đặt lại ${title}`} onClick={onReset}><Icon name="undo" size={15} /></button>}
        {onToggle && <Switch label={title} value={Boolean(on)} onChange={onToggle} />}
      </div>
      {open && on !== false && children !== undefined && <div className="ed-sec-body">{children}</div>}
    </section>
  );
}

export function Inspector() {
  const plan = useStore((s) => s.plan);
  const selected = useStore((s) => s.selected);
  const fonts = useStore((s) => s.fonts);
  const tpl = useStore((s) => s.tpl);
  const multiIds = useStore((s) => s.multi);
  const selTrans = useStore((s) => s.selTrans);
  // An animation's own length, shown until the item sets its own.
  const animDur = (name: string) => r3(tpl.anim[name] ?? TEXT_ANIMS[resolveTextAnim(name) ?? '']?.dur ?? 0.5);
  const hit = selected ? findItem(plan, selected) : null;
  const multi = multiIds.length;
  // Items all of one kind share the normal panel, and its edits go to all of them.
  const sameKind = !!hit && multiIds.every((x) => findItem(plan, x)?.track.type === hit.track.type);
  if (multi > 1 && !sameKind) {
    return (
      <div className="ed-inspector">
        <div className="ed-ins-head"><strong>Đã chọn {multi} item</strong></div>
        <div className="ed-row-buttons">
          <button type="button" onClick={duplicateSelected} title="Nhân bản (Ctrl+D)">Nhân bản</button>
          <button type="button" className="danger" onClick={removeSelected} title="Xoá (Delete)">Xoá</button>
        </div>
        <p className="ed-hint">Kéo một item để dời cả nhóm. Ctrl + bấm để thêm hoặc bỏ item, Esc để bỏ chọn.</p>
      </div>
    );
  }
  if (!hit) {
    return (
      <div className="ed-inspector ed-empty-note">
        <p>Bấm vào một clip trên timeline để sửa.</p>
        <p className="ed-hint">Kéo thân clip để di chuyển, kéo hai đầu để cắt. Trên track chính (A-roll), kéo clip để đổi thứ tự; giọng, phụ đề và mọi thứ phía sau tự đi theo.</p>
        <Keys />
      </div>
    );
  }
  const { item, track, ti } = hit;
  const id = item.id;
  // A transition clicked on the timeline gets its own panel (CapCut style): type, duration, delete.
  if (selTrans === id && item.transition && track.type === 'video') {
    const setT = (t: EItem['transition'], key = '') => patchSelected({ transition: t }, key ? `${id}:${key}` : '');
    const cur = typeof item.transition === 'string' ? item.transition : item.transition.name;
    const dur = typeof item.transition === 'object' ? item.transition.dur : 0.5;
    return (
      <div className="ed-inspector">
        <div className="ed-ins-head"><strong>Chuyển cảnh</strong><span className="ed-hint">{cur}</span></div>
        <div className="ed-row-buttons">
          <button type="button" className="danger" onClick={() => { setT(undefined); set({ selTrans: null }); }} title="Xoá chuyển cảnh">Xoá</button>
          <button type="button" onClick={() => set({ selTrans: null })}>Về clip</button>
        </div>
        <Section title="Thời gian">
          <Num label="Độ dài" unit="s" step={0.05} min={0.1} max={2} slider={[0.1, 2]} value={dur}
            onChange={(d) => setT({ name: cur, dur: r3(d) }, 'tdur')} />
        </Section>
        <p className="ed-hint">Độ dài tối đa bị giới hạn bởi clip ngắn hơn trong hai clip ở hai bên điểm cắt. Chọn hiệu ứng khác ở tab Chuyển cảnh.</p>
      </div>
    );
  }
  const isA = ti === arollIndex(plan);
  const isVoice = voiceIndexes(plan).includes(ti);
  const p = (patch: Partial<EItem> | ((it: EItem) => Partial<EItem>), key = '') => patchSelected(patch, key ? `${id}:${key}` : '');
  // With several items selected (as in CapCut) only the shared look is shown; a field they differ on reads "-".
  const items = editTargets(plan, id, multiIds).map((x) => findItem(plan, x)!.item);
  const many = items.length > 1;
  const v: Shared = (f) => {
    const first = JSON.stringify(f(items[0]));
    return items.every((it) => JSON.stringify(f(it)) === first) ? f(item) : undefined;
  };
  const [cw, ch] = plan.canvas;
  const src = item.file ? get().info[item.file]?.dur ?? get().info[item.file.replace(/\//g, '\\')]?.dur ?? undefined : undefined;

  return (
    <div className="ed-inspector">
      <div className="ed-ins-head">
        <strong>{{ video: isA ? 'Clip chính (A-roll)' : 'Video', image: 'Ảnh', text: 'Chữ', audio: isVoice ? 'Giọng A-roll' : 'Âm thanh' }[track.type]}</strong>
        <span className="ed-hint">{track.name}</span>
      </div>
      {many && <p className="ed-hint">Đang sửa {items.length} item cùng lúc. Ô hiện "-" là các item đang khác nhau.</p>}
      {track.locked && <p className="ed-hint">Track đang khoá. Bấm ổ khoá ở đầu track để mở rồi sửa.</p>}
      {!track.locked && <>
      <div className="ed-row-buttons">
        {!many && <button type="button" onClick={splitAtPlayhead} title="Tách tại đầu phát (S)">Tách</button>}
        {!isA && !isVoice && <button type="button" onClick={duplicateSelected} title="Nhân bản (Ctrl+D)">Nhân bản</button>}
        {!isVoice && <button type="button" className="danger" onClick={removeSelected} title="Xoá (Delete)">Xoá</button>}
      </div>
      {isVoice && <p className="ed-hint">Giọng đi theo clip A-roll cùng vị trí. Cắt, xoá hay đổi tốc độ clip A-roll thì giọng tự đổi theo.</p>}

      {!isVoice && !many && (
        <Section title="Thời gian">
          <Num label="Bắt đầu" unit="s" step={0.05} min={0} value={item.at} disabled={isA}
            onChange={(v) => edit((pl) => moveItem(pl, id, v), `${id}:at`)} />
          <Num label="Độ dài" unit="s" step={0.05} min={0.05} value={item.dur}
            onChange={(v) => edit((pl) => trimItem(pl, id, item.at, item.at + v, src), `${id}:dur`)} />
          {item.file && track.type !== 'image' && (
            <Num label="Từ giây nguồn" unit="s" step={0.05} min={0} max={src ? Math.max(0, src - item.dur * (item.speed ?? 1)) : undefined} value={item.from ?? 0}
              onChange={(v) => p({ from: r3(v) }, 'from')} />
          )}
          {item.file && track.type !== 'image' && (
            <Num label="Tốc độ" unit="x" step={0.1} min={0.1} max={10} slider={[0.1, 5]} value={item.speed ?? 1} onChange={(v) => p({ speed: r3(v) }, 'speed')} />
          )}
          <p className="ed-hint">{fmt(item.at)} – {fmt(endOf(item))}{src ? ` · nguồn dài ${src.toFixed(1)}s` : ''}</p>
        </Section>
      )}

      {track.type === 'text' && <TextFields item={item} p={p} fonts={fonts} many={many} v={v} />}

      {track.type !== 'audio' && (
        <Section title="Biến đổi" onReset={() => p({ x: undefined, y: undefined, scale: undefined, opacity: undefined, rotate: undefined })}>
          {track.type !== 'text' && <Num label="Tỉ lệ" unit="%" step={1} min={5} slider={[5, 400]} value={pct(v((it) => it.scale ?? 1))} onChange={(v) => p({ scale: r3(v / 100) }, 'scale')} />}
          {!many && <>
          <div className="ed-field">
            <span>Vị trí</span>
            <div className="ed-pair">
              <NumBox label="Ngang (x)" prefix="X" value={item.x ?? cw / 2} onChange={(v) => p({ x: Math.round(v) }, 'x')} />
              <NumBox label="Dọc (y)" prefix="Y" value={item.y ?? ch / 2} onChange={(v) => p({ y: Math.round(v) }, 'y')} />
            </div>
          </div>
          <div className="ed-field">
            <span>Xoay</span>
            <div className="ed-pair">
              <NumBox label="Xoay" unit="°" step={1} min={-360} max={360} value={item.rotate ?? 0} onChange={(v) => p({ rotate: r3(v) || undefined }, 'rot')} />
              <span className="ed-dial" aria-hidden="true" style={{ transform: `rotate(${item.rotate ?? 0}deg)` }} />
            </div>
          </div>
          </>}
          {track.type === 'image' && <Num label="Rộng" unit="px" step={1} min={4} value={v((it) => it.width)} onChange={(v) => p({ width: Math.round(v) }, 'w')} />}
          <Num label="Độ đậm" unit="%" step={1} min={0} max={100} slider={[0, 100]} value={pct(v((it) => it.opacity ?? 1))} onChange={(v) => p({ opacity: r3(v / 100) }, 'op')} />
          {many ? null : track.type === 'video' ? <p className="ed-hint">Xoay hoặc thu nhỏ clip sẽ lộ nền đen ở các góc, giống CapCut.</p> : <p className="ed-hint">Hoặc kéo chấm tròn trên khung xem trước.</p>}
        </Section>
      )}

      {(track.type === 'text' || track.type === 'image') && (
        <Section title="Animation">
          <Pick label="Vào" value={v((it) => it.in ?? '')} options={effectOptions(TEXT_ANIMS)} onChange={(v) => p({ in: v || undefined, inDur: undefined })} />
          {item.in && (
            <Num label="Thời lượng vào" unit="s" step={0.05} min={0.1} max={Math.max(0.1, r3(item.dur * 0.5))} slider={[0.1, Math.max(0.1, r3(item.dur * 0.5))]} value={v((it) => it.inDur ?? animDur(it.in ?? ''))}
              onChange={(v) => p({ inDur: r3(v) }, 'indur')} />
          )}
          <Pick label="Ra" value={v((it) => it.out ?? '')} options={effectOptions(TEXT_ANIMS)} onChange={(v) => p({ out: v || undefined, outDur: undefined })} />
          {item.out && (
            <Num label="Thời lượng ra" unit="s" step={0.05} min={0.1} max={Math.max(0.1, r3(item.dur * 0.3))} slider={[0.1, Math.max(0.1, r3(item.dur * 0.3))]} value={v((it) => it.outDur ?? animDur(it.out ?? ''))}
              onChange={(v) => p({ outDur: r3(v) }, 'outdur')} />
          )}
          {track.type === 'text' && <Pick label="Lặp" value={v((it) => it.loop ?? '')} options={effectOptions(TEXT_LOOPS)} onChange={(v) => p({ loop: v || undefined })} />}
          {(item.loop === 'karaoke' || item.in === 'marker-underline') && <Color label="Màu tô / gạch" value={v((it) => it.karaokeColor)} onChange={(v) => p({ karaokeColor: v }, 'kc')} />}
        </Section>
      )}

      {track.type === 'video' && (
        <Section title="Chuyển cảnh">
          <Pick label="Ở cuối clip" value={v((it) => (typeof it.transition === 'string' ? it.transition : it.transition?.name) ?? '')}
            options={effectOptions(TRANSITIONS)}
            onChange={(v) => p({ transition: v ? { name: v, dur: TRANSITIONS[Object.keys(TRANSITIONS).find((k) => effectName(k, TRANSITIONS[k]) === v) ?? '']?.dur ?? 0.5 } : undefined })} />
          {item.transition && typeof item.transition === 'object' && (
            <Num label="Thời lượng" unit="s" step={0.05} min={0.1} max={2} slider={[0.1, 2]} value={v((it) => (typeof it.transition === 'object' ? it.transition?.dur : undefined))}
              onChange={(d) => p((it) => (typeof it.transition === 'object' && it.transition ? { transition: { ...it.transition, dur: r3(d) } } : {}), 'tdur')} />
          )}
          {item.transition && <button type="button" className="danger" onClick={() => p({ transition: undefined })}>Xoá chuyển cảnh</button>}
        </Section>
      )}

      {track.type === 'video' && (
        <Section title="Hình ảnh">
          {!isA && (
            <Check
              label="Nền trong suốt"
              value={Boolean(v((it) => !!it.transparent))}
              onChange={(on) => p({ transparent: on || undefined })}
              title="Giữ kênh trong suốt để đặt đè lên cảnh quay phía dưới (dùng cho clip hoạt họa nền trong suốt)"
            />
          )}
          <Check label="Chỉnh màu theo style" value={Boolean(v((it) => Boolean('grade' in it ? it.grade : plan.grade)))} onChange={(v) => p({ grade: v })} />
          <Check label="Dừng hình" value={Boolean(v((it) => !!it.freeze))} onChange={(v) => p({ freeze: v || undefined })} title="Giữ khung hình đầu tiên suốt clip" />
          <Num label="Zoom giật đầu clip" unit="x" step={0.02} min={1} max={1.5} slider={[1, 1.5]} value={v((it) => it.punch ?? 1)} onChange={(v) => p({ punch: v > 1.001 ? r3(v) : undefined }, 'punch')} />
          <Pick
            label="Hiệu ứng khung"
            value={v((it) => it.clipFx ?? '')}
            options={[
              ['', 'Toàn màn hình'],
              ['crash-zoom', 'Zoom đập + rung'],
              ['clip-card', 'Thẻ nổi bo góc'],
              ['split-top', 'Nửa trên (so sánh)'],
              ['split-bottom', 'Nửa dưới (so sánh)'],
            ]}
            onChange={(val) => p({ clipFx: (val || undefined) as EItem['clipFx'] })}
          />
          <Check
            label="Khung ngắm chú thích"
            value={Boolean(v((it) => !!it.callout))}
            onChange={(on) => p({ callout: on ? { x: 0.5, y: 0.45, label: 'Điểm nổi bật', color: '#FF3000' } : undefined })}
            title="Vẽ vòng ngắm + nhãn chỉ vào chi tiết sản phẩm (rất hợp khi bật Dừng hình)"
          />
          {!many && item.callout && (
            <>
              <label className="ed-field">
                <span>Nhãn</span>
                <input type="text" value={item.callout.label ?? ''} onChange={(e) => p({ callout: { ...item.callout!, label: e.target.value } }, 'clbl')} />
              </label>
              <div className="ed-field">
                <span>Tâm ngắm</span>
                <div className="ed-pair">
                  <NumBox label="X (%)" prefix="X" min={0} max={100} value={Math.round(item.callout.x * 100)} onChange={(x) => p({ callout: { ...item.callout!, x: r3(x / 100) } }, 'cx')} />
                  <NumBox label="Y (%)" prefix="Y" min={0} max={100} value={Math.round(item.callout.y * 100)} onChange={(y) => p({ callout: { ...item.callout!, y: r3(y / 100) } }, 'cy')} />
                </div>
              </div>
              <Color label="Màu ngắm" value={item.callout.color ?? '#FF3000'} onChange={(c) => p({ callout: { ...item.callout!, color: c } }, 'ccol')} />
            </>
          )}
          {!many && <p className="ed-hint">File: {baseName(item.file)}. Muốn thay cảnh: chọn clip này rồi bấm "Thay" ở thư viện Video.</p>}
        </Section>
      )}

      {track.type === 'video' && (
        <Section title="Âm thanh gốc">
          <Num label="Âm lượng" unit="%" step={1} min={0} max={200} slider={[0, 200]} value={pct(v((it) => it.volume ?? 0))} onChange={(v) => p({ volume: r3(v / 100) }, 'vol')} />
        </Section>
      )}

      {track.type === 'audio' && !isVoice && (
        <Section title="Âm thanh">
          <Num label="Âm lượng" unit="%" step={1} min={0} max={200} slider={[0, 200]} value={pct(v((it) => it.volume ?? 0.6))} onChange={(v) => p({ volume: r3(v / 100) }, 'vol')} />
          <Num label="Hiện dần" unit="s" step={0.1} min={0} max={item.dur} slider={[0, Math.min(item.dur, 5)]} value={v((it) => it.fadeIn ?? 0)} onChange={(v) => p({ fadeIn: v > 0 ? r3(v) : undefined }, 'fi')} />
          <Num label="Tắt dần" unit="s" step={0.1} min={0} max={item.dur} slider={[0, Math.min(item.dur, 5)]} value={v((it) => it.fadeOut ?? 0)} onChange={(v) => p({ fadeOut: v > 0 ? r3(v) : undefined }, 'fo')} />
          {!many && <p className="ed-hint">File: {baseName(item.file)}. Khi xuất MP4, âm thanh được chuẩn hoá về -14 LUFS nên bản xem trước có thể to nhỏ hơn một chút.</p>}
        </Section>
      )}

      {track.type !== 'audio' && !many && <KeyframeFields item={item} />}
      </>}
    </div>
  );
}

/** The one colour of a text item, or null when its runs have several. */
const colorOf = (it: EItem) => {
  if (!it.runs) return it.color;
  const all = new Set(it.runs.map((r) => r.color ?? it.color));
  return all.size === 1 ? [...all][0] : null;
};

function TextFields({ item, p, fonts, many, v }: {
  item: EItem; p: (patch: Partial<EItem> | ((it: EItem) => Partial<EItem>), key?: string) => void; fonts: { path: string; name: string; url: string }[]; many: boolean; v: Shared;
}) {
  const fontOptions: [string, string][] = fonts.map((f) => [f.path, f.name.replace(/\.(ttf|otf)$/i, '')]);
  // Plans written by the agent use / and the server lists \ on Windows: the same font either way.
  const same = (a: string, b: string) => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
  const current = v((it) => (it.font ?? it.runs?.[0]?.font ?? '').replace(/\\/g, '/').toLowerCase());
  const shown = current === undefined ? undefined : fonts.find((f) => same(f.path, current))?.path ?? item.font ?? item.runs?.[0]?.font ?? '';
  const setFont = (path: string) => {
    const f = fonts.find((x) => x.path === path);
    if (f) set({ media: { ...get().media, [f.path]: f.url } });
    return path;
  };
  // Font, size and colour live on the runs of a styled line too; its words stay.
  const withRuns = (patch: Partial<EItem>, run: Partial<NonNullable<EItem['runs']>[number]>) => (it: EItem) => (it.runs ? { ...patch, runs: it.runs.map((r) => ({ ...r, ...run })) } : patch);
  const stroke = item.stroke;
  const bg = typeof item.bg === 'object' ? item.bg : item.bg ? {} : null;
  const bgOf = (it: EItem) => (typeof it.bg === 'object' ? it.bg : it.bg ? {} : null);
  const textCase = v((it) => it.textCase ?? '');
  return (
    <>
      <Section title="Chữ">
        {many ? null : item.runs ? (
          <div className="ed-runs">
            {item.runs.map((r, i) => (
              <div key={i} className="ed-run">
                <input value={r.text} aria-label={`Cụm chữ ${i + 1}`} onChange={(e) => p({ runs: item.runs!.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)) }, `run${i}`)} />
                <input type="color" aria-label={`Màu cụm ${i + 1}`} value={(r.color ?? item.color ?? '#ffffff').slice(0, 7)} onChange={(e) => p({ runs: item.runs!.map((x, k) => (k === i ? { ...x, color: e.target.value.toUpperCase() } : x)) }, `runc${i}`)} />
              </div>
            ))}
            <p className="ed-hint">Mỗi dòng là một cụm chữ có màu riêng (ví dụ cụm được tô nổi bật).</p>
          </div>
        ) : (
          <textarea className="ed-text" rows={3} aria-label="Nội dung chữ" value={item.text ?? ''} onChange={(e) => p({ text: e.target.value }, 'text')} />
        )}
        <Pick label="Font" value={shown} options={[['', 'Font mặc định'], ...fontOptions]}
          onChange={(f) => p(withRuns({ font: setFont(f) || undefined }, { font: f || undefined }))} />
        <Num label="Cỡ chữ" step={1} min={4} max={600} slider={[4, 300]} value={v((it) => it.size ?? it.runs?.[0]?.size)}
          onChange={(n) => p(withRuns({ size: n }, { size: n }), 'size')} />
        <div className="ed-field">
          <span>Kiểu</span>
          <div className="ed-pair">
            {([['bold', 'Đậm', <b>B</b>], ['underline', 'Gạch chân', <u>U</u>], ['italic', 'Nghiêng', <i style={{ fontFamily: 'serif', fontWeight: 700 }}>I</i>]] as const).map(([k, tip, glyph]) => {
              const on = v((it) => !!it[k]);
              return <button key={k} type="button" title={tip} aria-label={tip} aria-pressed={!!on} className={`ed-tog${on ? ' is-on' : ''}`} onClick={() => p({ [k]: !on || undefined })}>{glyph}</button>;
            })}
          </div>
        </div>
        {/* Clicking the case already on turns it off: the text shows as typed. */}
        <Seg label="Hoa / thường" value={textCase} onChange={(c) => p({ textCase: c === textCase ? undefined : (c as EItem['textCase']) })}
          options={[['upper', 'TT', 'Viết hoa tất cả'], ['lower', 'tt', 'Viết thường tất cả'], ['title', 'Tt', 'Viết hoa chữ đầu mỗi từ']]} />
        {/* One item with coloured runs sets them above; several get one colour for the whole line, as in CapCut. */}
        {(many || !item.runs) && <Color label="Màu" value={v(colorOf) ?? undefined} onChange={(c) => p(withRuns({ color: c }, { color: c }), 'color')} />}
        <Num label="Giãn chữ" step={0.01} min={-0.2} max={1} slider={[-0.2, 0.5]} value={v((it) => it.tracking ?? 0)} onChange={(n) => p({ tracking: r3(n) }, 'tr')} />
        <Seg label="Căn lề" value={v((it) => it.align ?? 'center')} onChange={(a) => p({ align: a as EItem['align'] })}
          options={[['left', <Icon name="alignLeft" size={16} />, 'Căn trái'], ['center', <Icon name="alignCenter" size={16} />, 'Căn giữa'], ['right', <Icon name="alignRight" size={16} />, 'Căn phải']]} />
      </Section>
      <Section title="Viền" on={Boolean(stroke)} onToggle={(on) => p({ stroke: on ? { color: '#FFFFFF', width: 0.04 } : undefined })}>
        {stroke && <Color label="Màu" value={v((it) => it.stroke?.color)} onChange={(c) => p((it) => ({ stroke: { width: 0.04, ...it.stroke, color: c } }), 'sc')} />}
        {stroke && <Num label="Độ dày" step={0.01} min={0} max={0.3} slider={[0, 0.3]} value={v((it) => it.stroke?.width ?? 0.04)} onChange={(n) => p((it) => ({ stroke: { color: '#FFFFFF', ...it.stroke, width: r3(n) } }), 'sw')} />}
      </Section>
      <Section title="Nền" on={Boolean(bg)} onToggle={(on) => p({ bg: on ? { color: '#000000', alpha: 0.5, radius: 0.2 } : undefined })}>
        {bg && <Color label="Màu" value={v((it) => bgOf(it)?.color)} onChange={(c) => p((it) => ({ bg: { ...bgOf(it), color: c } }), 'bc')} />}
        {bg && <Num label="Độ đậm" unit="%" step={1} min={0} max={100} slider={[0, 100]} value={pct(v((it) => bgOf(it)?.alpha ?? 1))} onChange={(n) => p((it) => ({ bg: { ...bgOf(it), alpha: r3(n / 100) } }), 'ba')} />}
        {bg && <Num label="Bo góc" step={0.05} min={0} max={1} slider={[0, 1]} value={v((it) => bgOf(it)?.radius ?? 0)} onChange={(n) => p((it) => ({ bg: { ...bgOf(it), radius: r3(n) } }), 'br')} />}
      </Section>
      <Section title="Bóng đổ" on={Boolean(item.shadow)} onToggle={(on) => p({ shadow: on ? 0.9 : false })} />
    </>
  );
}

const KF_PROPS: [keyof Keyframes, string, number][] = [['scale', 'Phóng to', 0.01], ['x', 'Ngang (x)', 1], ['y', 'Dọc (y)', 1], ['opacity', 'Độ đậm', 0.05], ['rotate', 'Xoay (°)', 1]];

// Points of each animated property, in seconds from the clip's start.
// Only this section follows the playhead, so playback does not re-render the whole panel.
function KeyframeFields({ item }: { item: EItem }) {
  const plan = useStore((s) => s.plan);
  const time = useStore((s) => s.time);
  const [cw, ch] = plan.canvas;
  const kf = item.keyframes ?? {};
  const local = r3(Math.min(item.dur, Math.max(0, time - item.at)));
  const setKf = (next: Keyframes, key = '') => {
    const clean = Object.fromEntries(Object.entries(next).filter(([, pts]) => pts && pts.length)) as Keyframes;
    patchSelected({ keyframes: Object.keys(clean).length ? clean : undefined }, key);
  };
  const base = (prop: keyof Keyframes) => ({ scale: item.scale ?? 1, x: item.x ?? cw / 2, y: item.y ?? ch / 2, opacity: item.opacity ?? 1, rotate: item.rotate ?? 0 })[prop];
  const add = (prop: keyof Keyframes) => {
    const pts: Points = [...(kf[prop] ?? [])].filter(([t]) => Math.abs(t - local) > 1e-3);
    pts.push([local, pts.length ? interp(pts, local) : base(prop)]);
    pts.sort((a, b) => a[0] - b[0]);
    setKf({ ...kf, [prop]: pts });
  };
  return (
    <Section title="Keyframe" closed={!item.keyframes}>
      <p className="ed-hint">Thời điểm tính từ đầu clip. Đầu phát đang ở {local.toFixed(2)}s của clip.</p>
      {KF_PROPS.map(([prop, label, step]) => (
        <div key={prop} className="ed-kf-block">
          <div className="ed-kf-head">
            <span>{label}</span>
            <button type="button" onClick={() => add(prop)} title="Thêm điểm tại đầu phát">+ điểm</button>
          </div>
          {(kf[prop] ?? []).map(([t, v], i) => (
            <div key={i} className="ed-kf-row">
              <button type="button" className="ed-link" onClick={() => seek(item.at + t)} title="Tới điểm này">◆</button>
              <input type="number" step={0.05} min={0} max={item.dur} value={t} aria-label="Giây"
                onChange={(e) => setKf({ ...kf, [prop]: kf[prop]!.map((q, k) => (k === i ? [r3(Number(e.target.value)), q[1]] : q)).sort((a, b) => a[0] - b[0]) }, `${item.id}:kft${prop}${i}`)} />
              <input type="number" step={step} value={v} aria-label="Giá trị"
                onChange={(e) => setKf({ ...kf, [prop]: kf[prop]!.map((q, k) => (k === i ? [q[0], Number(e.target.value)] : q)) }, `${item.id}:kfv${prop}${i}`)} />
              <button type="button" className="ed-link danger" aria-label="Xoá điểm" onClick={() => setKf({ ...kf, [prop]: kf[prop]!.filter((_, k) => k !== i) })}>×</button>
            </div>
          ))}
        </div>
      ))}
    </Section>
  );
}

function interp(pts: Points, t: number) {
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (t <= pts[i][0]) {
      const [t0, v0] = pts[i - 1];
      const [t1, v1] = pts[i];
      return r3(v0 + ((v1 - v0) * (t - t0)) / (t1 - t0 || 1));
    }
  }
  return pts[pts.length - 1][1];
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const MOD = IS_MAC ? '⌘' : 'Ctrl+';

function Keys() {
  return (
    <dl className="ed-keys">
      <dt>Space</dt><dd>Phát / dừng</dd>
      <dt>S</dt><dd>Tách tại đầu phát</dd>
      <dt>Delete</dt><dd>Xoá clip đang chọn</dd>
      <dt>{MOD}D</dt><dd>Nhân bản</dd>
      <dt>{MOD}Z / {IS_MAC ? '⇧⌘Z' : 'Ctrl+Y'}</dt><dd>Hoàn tác / làm lại</dd>
      <dt>{MOD}S</dt><dd>Lưu</dd>
      <dt>← →</dt><dd>Lùi / tiến 1 khung (Shift: 1 giây)</dd>
      <dt>{MOD}cuộn</dt><dd>Phóng to / thu nhỏ timeline</dd>
      <dt>{IS_MAC ? 'Option' : 'Alt'} khi kéo</dt><dd>Tắt hít vào điểm cắt</dd>
      <dt>{MOD}bấm</dt><dd>Chọn thêm / bỏ chọn item</dd>
      <dt>Kéo chỗ trống</dt><dd>Khoanh vùng chọn nhiều item</dd>
    </dl>
  );
}
