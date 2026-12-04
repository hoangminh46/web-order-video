import React from 'react';
import { CAPCUT_LINE, emOf, familyOf } from './fonts';
import type { CharStyle } from './effects.ts';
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
export const TextBlock: React.FC<{ item: Item; defaultFont?: string; chars?: CharStyle }> = ({ item, defaultFont, chars }) => {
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
    return [...text.normalize('NFC')].map((c, j) => {
      if (c === NL) return c;
      const st = chars!(k++, total);
      // The stroke layer keeps its own colour; it only follows the motion.
      const { color, ...motion } = st;
      return (
        // inline-block letters do not inherit the parent's underline, so each draws its own.
        <span key={j} style={{ display: 'inline-block', whiteSpace: 'pre', textDecoration: item.underline ? 'underline' : undefined, ...(strokeLayer ? motion : st), color: strokeLayer ? undefined : color }}>
          {c}
        </span>
      );
    });
  };

  const spans = (strokeLayer: boolean) => {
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
            letterSpacing: (item.tracking ?? 0) * rs,
            fontWeight: item.bold ? 700 : undefined,
            textDecoration: item.underline ? 'underline' : undefined,
            color: strokeLayer ? rgba(item.stroke?.color) : rgba(r.color ?? item.color),
            // Pillow strokes outside the glyph; CSS strokes centred, so draw twice as wide underneath the fill.
            WebkitTextStroke: strokeLayer ? `${sw * 2}px ${rgba(item.stroke?.color)}` : undefined,
          }}
        >
          {chars ? letters(r.text, start, strokeLayer) : r.text}
        </span>
      );
    });
  };

  const layer = (strokeLayer: boolean) => (
    <div style={{ gridArea: '1 / 1', whiteSpace: 'pre', lineHeight: `${lineH}px`, textAlign: item.align ?? 'center' }}>
      {spans(strokeLayer)}
    </div>
  );

  const bg = item.bg ? (item.bg === true ? {} : item.bg) : null;
  const bgPad = size * 0.35;
  const bgH = lines * lineH + bgPad * 2;

  return (
    <div style={{ position: 'relative', display: 'grid', placeItems: 'center' }}>
      {bg && (
        <div
          style={{
            position: 'absolute',
            // CapCut pads the sides less than top/bottom; the box also covers the italic lean.
            left: -(size * 0.3) - (item.italic ? (SLANT * lines * lineH) / 2 : 0),
            right: -(size * 0.3) - (item.italic ? (SLANT * lines * lineH) / 2 : 0),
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
      </div>
    </div>
  );
};
