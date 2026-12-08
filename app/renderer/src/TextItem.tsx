import React from 'react';
import { CAPCUT_LINE, emOf, familyOf } from './fonts';
import type { AnimState, CharStyle } from './effects.ts';
import type { Item } from './types';

const rgba = (hex: string | undefined, alpha = 1) => {
  const h = (hex ?? '#FFFFFF').replace('#', '');
  if (h.length !== 6) return `rgba(255,255,255,${alpha})`;
  return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${alpha})`;
};

const NL = String.fromCharCode(10);

/** Same rule as capcut.js caseOf, so the preview, the MP4 and the CapCut draft agree. */
export const applyCase = (text: string, mode: Item['textCase']) =>
  mode === 'upper' ? text.toLocaleUpperCase('vi')
    : mode === 'lower' ? text.toLocaleLowerCase('vi')
      : mode === 'title' ? text.toLocaleLowerCase('vi').replace(/(^|\s)(\S)/gu, (_, sp, c) => sp + c.toLocaleUpperCase('vi'))
        : text;
const SLANT =Math.tan((10 * Math.PI) / 180);

// One text item centred on (0,0); the caller positions and animates it.
// Metrics mirror render_plan_demo.py (line pitch 0.922×size, stroke width×size, bg padding 0.35×size, 10° italic).
export const TextBlock: React.FC<{ item: Item; defaultFont?: string; chars?: CharStyle; anim?: AnimState }> = ({ item, defaultFont, chars: charsProp, anim }) => {
  const chars = anim?.chars ?? charsProp;
  const charText = anim?.charText;
  const digitRoll = anim?.digitRoll;
  const baseFont = item.font ?? defaultFont ?? '';
  const runs = (item.runs ?? [{ text: item.text ?? '', color: item.color }]).map((r) => ({ ...r, text: applyCase(r.text, item.textCase) }));
  const sizeOf = (r: (typeof runs)[number]) => r.size ?? item.size ?? 80;
  const size = Math.max(...runs.map(sizeOf));
  const lineH = size * CAPCUT_LINE;
  const lines = runs.map((r) => r.text).join('').split('\n').length;

  const sw = item.stroke ? ((w) => (w <= 1 ? w * size : w))(item.stroke.width ?? 0.07) : 0;
  const shadow = item.shadow === false || item.shadow == null || item.shadow === 0
    ? null
    : typeof item.shadow === 'number'
      ? { alpha: Math.min(1, Math.max(0, item.shadow)), color: '#000000' }
      : { alpha: item.shadow.alpha ?? 0.45, color: item.shadow.color ?? '#000000' };

  // Characters counted across runs (line breaks excluded) for per-letter animations.
  const glyphs = (text: string) => [...text.normalize('NFC')].filter((c) => c !== NL);
  const total = runs.reduce((n, r) => n + glyphs(r.text).length, 0);
  const letters = (text: string, offset: number, strokeLayer: boolean) => {
    let k = offset;
    let dIdx = 0;
    const digitCount = digitRoll !== undefined ? [...text].filter((c) => c >= '0' && c <= '9').length : 0;
    const reel = '01234567890123456789';
    return [...text.normalize('NFC')].map((c, j) => {
      if (c === NL) return c;
      const idx = k++;
      if (digitRoll !== undefined && c >= '0' && c <= '9') {
        const target = Number(c);
        const slot = dIdx++;
        // Spread start times evenly; each digit gets a generous 72% window with quintic ease-out so it coasts smoothly to a stop.
        const stagger = digitCount > 1 ? (slot / (digitCount - 1)) * 0.28 : 0;
        const q = Math.max(0, Math.min(1, (digitRoll - stagger) / 0.72));
        const ease = 1 - (1 - q) ** 4;
        const steps = 10 + target;
        const offsetPx = steps * ease * lineH;
        const moving = q > 0.005 && q < 0.995;
        const fadeEdge = moving ? Math.min(1, (1 - q) * 3.5) : 0;
        const edgeMask = fadeEdge > 0.02
          ? `linear-gradient(180deg, rgba(0,0,0,${(1 - fadeEdge).toFixed(2)}) 0%, #000 18%, #000 82%, rgba(0,0,0,${(1 - fadeEdge).toFixed(2)}) 100%)`
          : undefined;
        return (
          <span
            key={j}
            style={{
              display: 'inline-block',
              height: `${lineH}px`,
              lineHeight: `${lineH}px`,
              overflow: 'hidden',
              verticalAlign: 'top',
              fontVariantNumeric: 'tabular-nums',
              WebkitMaskImage: edgeMask,
              maskImage: edgeMask,
            }}
          >
            <span
              style={{
                display: 'inline-flex',
                flexDirection: 'column',
                // translate3d + tiny 0.01deg prevents Chrome from snapping slow tail motion to integer pixels.
                transform: `translate3d(0, ${(-offsetPx).toFixed(3)}px, 0)${moving ? ' rotate(0.01deg)' : ''}`,
                willChange: moving ? 'transform' : undefined,
              }}
            >
              {[...reel.slice(0, steps + 1)].map((d, di) => (
                <span key={di} style={{ height: `${lineH}px`, lineHeight: `${lineH}px` }}>{d}</span>
              ))}
            </span>
          </span>
        );
      }
      const ch = charText ? charText(c, idx, total) : c;
      if (!chars) return ch;
      const st = chars(idx, total);
      // The stroke layer keeps its own colour; it only follows the motion.
      const { color, ...motion } = st;
      return (
        // inline-block letters do not inherit the parent's underline, so each draws its own.
        <span key={j} style={{ display: 'inline-block', whiteSpace: 'pre', textDecoration: item.underline ? 'underline' : undefined, ...(strokeLayer ? motion : st), color: strokeLayer ? undefined : color }}>
          {ch}
        </span>
      );
    });
  };

  const tracking = (item.tracking ?? 0) + (anim?.tracking ?? 0);

  const spans = (strokeLayer: boolean, colorOverride?: string) => {
    let offset = 0;
    return runs.map((r, i) => {
      const start = offset;
      offset += glyphs(r.text).length;
      const font = r.font ?? baseFont;
      const rs = sizeOf(r);
      return (
        <span
          key={i}
          style={{
            fontFamily: `"${familyOf(font)}"`,
            fontSize: rs * CAPCUT_LINE * emOf(font),
            letterSpacing: tracking * rs,
            fontWeight: item.bold ? 700 : undefined,
            textDecoration: item.underline ? 'underline' : undefined,
            color: strokeLayer ? rgba(item.stroke?.color) : rgba(colorOverride ?? r.color ?? item.color),
            // Pillow strokes outside the glyph; CSS strokes centred, so draw twice as wide underneath the fill.
            WebkitTextStroke: strokeLayer ? `${sw * 2}px ${rgba(item.stroke?.color)}` : undefined,
          }}
        >
          {chars || charText || digitRoll !== undefined ? letters(r.text, start, strokeLayer) : r.text}
        </span>
      );
    });
  };

  const layer = (strokeLayer: boolean, extra?: React.CSSProperties, colorOverride?: string) => (
    <div style={{ gridArea: '1 / 1', whiteSpace: 'pre', lineHeight: `${lineH}px`, textAlign: item.align ?? 'center', ...extra }}>
      {spans(strokeLayer, colorOverride)}
    </div>
  );

  const bg = item.bg ? (item.bg === true ? {} : item.bg) : null;
  // shortcut: assumes CapCut scales padding linearly with background_height/width; recalibrate if a CapCut export disagrees.
  const bgPad = size * 0.35 * ((bg?.height ?? 0.14) / 0.14);
  const bgPadX = size * 0.3 * ((bg?.width ?? 0.14) / 0.14);
  const bgH = lines * lineH + bgPad * 2;
  const karaokeMask = anim?.karaoke
    ? `linear-gradient(90deg, #000 ${(anim.karaoke.progress * 108 - 8).toFixed(2)}%, transparent ${(anim.karaoke.progress * 108).toFixed(2)}%)`
    : undefined;
  const sheenPos = anim?.sheen !== undefined ? -25 + 150 * anim.sheen : null;
  const sheenMask = sheenPos !== null
    ? `linear-gradient(110deg, transparent ${(sheenPos - 18).toFixed(1)}%, #000 ${sheenPos.toFixed(1)}%, transparent ${(sheenPos + 18).toFixed(1)}%)`
    : undefined;

  return (
    <div style={{ position: 'relative', display: 'grid', placeItems: 'center' }}>
      {bg && (
        <div
          style={{
            position: 'absolute',
            // CapCut pads the sides less than top/bottom; the box also covers the italic lean.
            left: -bgPadX - (item.italic ? (SLANT * lines * lineH) / 2 : 0),
            right: -bgPadX - (item.italic ? (SLANT * lines * lineH) / 2 : 0),
            top: '50%',
            height: bgH,
            marginTop: -bgH / 2,
            borderRadius: (bg.radius ?? 0.15) * bgH * 0.4,
            background: rgba(bg.color ?? '#000000', bg.alpha ?? 0.4),
          }}
        />
      )}
      <div
        style={{
          // Positioned, so it paints above the absolutely placed background box.
          position: 'relative',
          display: 'grid',
          transform: item.italic ? 'skewX(-10deg)' : undefined,
          filter: shadow
            ? `drop-shadow(3px 4px ${2 * Math.max(1.2, size * 0.03)}px ${rgba(shadow.color, shadow.alpha)})`
            : undefined,
        }}
      >
        {sw > 0 && layer(true)}
        {layer(false)}
        {anim?.karaoke && anim.karaoke.progress > 0 && layer(
          false,
          { WebkitMaskImage: karaokeMask, maskImage: karaokeMask, pointerEvents: 'none' },
          anim.karaoke.color,
        )}
        {sheenMask && layer(
          false,
          { WebkitMaskImage: sheenMask, maskImage: sheenMask, opacity: 0.9, filter: 'brightness(1.8)', pointerEvents: 'none' },
          '#FFFFFF',
        )}
        {anim?.underline && anim.underline.progress > 0.01 && (
          <div
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: -Math.max(4, size * 0.08),
              height: Math.max(6, size * 0.11),
              borderRadius: 999,
              background: anim.underline.color,
              transformOrigin: 'left center',
              transform: `scaleX(${anim.underline.progress.toFixed(4)}) rotate(-0.8deg)`,
              boxShadow: '0 2px 10px rgba(0,0,0,0.3)',
              pointerEvents: 'none',
            }}
          />
        )}
      </div>
    </div>
  );
};
