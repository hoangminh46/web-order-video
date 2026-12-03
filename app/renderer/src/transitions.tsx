import React from 'react';
import { AbsoluteFill } from 'remotion';
import type { Cut } from './flatten.ts';

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const easeInOut = (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const easeOutExpo = (x: number) => (x >= 1 ? 1 : 1 - 2 ** (-10 * x));
const easeInExpo = (x: number) => (x <= 0 ? 0 : 2 ** (10 * x - 10));
// Deterministic noise from an integer (renders must be repeatable frame by frame).
const hash = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

export type Role = 'out' | 'in';
export type LayerStyle = React.CSSProperties;

/**
 * How a clip is drawn while a transition runs. p goes 0→1 across the transition; the cut is at p = 0.5.
 * For overlap transitions both clips are on screen the whole time (the incoming one on top unless zIndex
 * says otherwise); for the others only the outgoing clip shows before the cut and the incoming one after.
 */
export const layerStyle = (cut: Cut, role: Role, p: number, frame: number): LayerStyle => {
  const out = role === 'out';
  switch (cut.id) {
    case 'zoom-blur': {
      // The old shot rushes into the lens and blurs out; the new one lands from close up.
      const e = easeInOut(p);
      return out
        ? { transform: `scale(${1 + 0.45 * e})`, filter: `blur(${14 * e}px)`, opacity: 1 - clamp01((p - 0.35) / 0.4) }
        : { transform: `scale(${1.45 - 0.45 * e})`, filter: `blur(${14 * (1 - e)}px)`, opacity: clamp01((p - 0.25) / 0.4) };
    }
    case 'corner-tear': {
      // The new shot is torn open from the top-right corner along a ragged diagonal.
      if (out) return {};
      const r = easeInOut(p) * 2.2;
      const pts: string[] = [];
      for (let i = 0; i <= 12; i++) {
        const u = i / 12;
        const jag = (hash(i + 7) - 0.5) * 0.06;
        // Points on the line x' + y' = r measured from the top-right corner, in frame fractions.
        const x = 1 - (r * (1 - u) + jag);
        const y = r * u + jag;
        pts.push(`${(x * 100).toFixed(2)}% ${(y * 100).toFixed(2)}%`);
      }
      return { clipPath: `polygon(100% 0%, ${pts.join(', ')}, 100% ${(r * 100).toFixed(2)}%)` };
    }
    case 'snapshot': {
      // Shutter flash, then the old shot becomes a printed photo that tilts and drops away.
      if (!out) return {};
      const q = clamp01((p - 0.15) / 0.85);
      const e = easeInExpo(q);
      return {
        zIndex: 2,
        transform: `translateY(${e * 115}%) rotate(${-7 * q}deg) scale(${1 - 0.28 * clamp01(q * 3)})`,
        boxShadow: q > 0 ? `0 0 0 ${28 * clamp01(q * 3)}px white, 0 30px 60px rgba(0,0,0,0.45)` : undefined,
      };
    }
    case 'warm-flare':
    case 'light-leak':
      return out ? {} : { opacity: clamp01((p - 0.3) / 0.4) };
    case 'split-wipe': {
      // The new shot slides in behind a vertical divider moving right to left.
      if (out) return {};
      const x = 100 * (1 - easeInOut(p));
      return { clipPath: `inset(0 0 0 ${x}%)` };
    }
    case 'rgb-glitch': {
      const k = 1 - Math.abs(p - 0.5) * 2;
      const jx = (hash(frame) - 0.5) * 60 * k;
      return { transform: `translateX(${jx}px)`, filter: `url(#rgbsplit) saturate(${1 + k})` };
    }
    case 'smoke':
      return out
        ? { zIndex: 2, opacity: 1 - easeInOut(clamp01((p - 0.2) / 0.6)), filter: `blur(${10 * easeInOut(p)}px) brightness(${1 + 0.25 * p})` }
        : {};
    case 'flip': {
      // Turns away to the right on its vertical axis; the new shot turns in from the left.
      const e = easeInOut(p);
      return out
        ? { transform: `perspective(1800px) rotateY(${-180 * e}deg)`, backfaceVisibility: 'hidden', zIndex: p < 0.5 ? 2 : 0 }
        : { transform: `perspective(1800px) rotateY(${180 - 180 * e}deg)`, backfaceVisibility: 'hidden', zIndex: p >= 0.5 ? 2 : 0 };
    }
    case 'iris': {
      if (out) return {};
      return { clipPath: `circle(${(easeInOut(p) * 120).toFixed(2)}% at 50% 50%)` };
    }
    case 'slice-glitch': {
      // The new shot arrives in horizontal bands that pop in out of order, each shoved sideways.
      if (out) return { transform: `translateX(${(hash(frame) - 0.5) * 40}px)` };
      const bands = 16;
      const parts: string[] = [];
      for (let i = 0; i < bands; i++) {
        if (hash(i * 13 + 1) > p * 1.25 - 0.1) continue;
        const y0 = (i / bands) * 1920;
        const dx = (hash(i * 7 + frame) - 0.5) * 120 * (1 - p);
        parts.push(`M${dx} ${y0} H${1080 + dx} V${y0 + 1920 / bands + 1} H${dx} Z`);
      }
      return { clipPath: parts.length ? `path('${parts.join(' ')}')` : 'inset(100%)' };
    }
    case 'whip': {
      // A fast pan: the old shot is flung left, the new one brakes into place (horizontal motion blur).
      if (out) {
        const e = easeInExpo(clamp01(p * 2));
        return { transform: `translateX(${-110 * e}%)`, filter: 'url(#whipblur)' };
      }
      const e = easeOutExpo(clamp01((p - 0.5) * 2));
      return { transform: `translateX(${110 * (1 - e)}%)`, filter: 'url(#whipblur)' };
    }
    default:
      return {};
  }
};

/** Light, flashes and filters drawn on top of the clips during a transition. */
export const TransitionOverlay: React.FC<{ cut: Cut; p: number; frame: number }> = ({ cut, p, frame }) => {
  const u = 1 - Math.abs(p - 0.5) * 2;
  switch (cut.id) {
    case 'glare': {
      const pos = -40 + 180 * p;
      return (
        <AbsoluteFill style={{ pointerEvents: 'none' }}>
          <AbsoluteFill style={{ background: 'white', opacity: u ** 2 * 0.75 }} />
          <AbsoluteFill
            style={{
              mixBlendMode: 'screen',
              opacity: Math.min(1, u * 1.4),
              background: `linear-gradient(115deg, transparent ${pos - 22}%, rgba(255,250,235,0.85) ${pos}%, transparent ${pos + 22}%)`,
            }}
          />
        </AbsoluteFill>
      );
    }
    case 'snapshot':
      return <AbsoluteFill style={{ background: 'white', opacity: clamp01(1 - p / 0.18) * (p < 0.02 ? p / 0.02 : 1) }} />;
    case 'warm-flare':
      return (
        <AbsoluteFill
          style={{
            mixBlendMode: 'screen',
            opacity: u ** 1.3,
            background: 'radial-gradient(circle at 72% 28%, rgba(255,236,190,1), rgba(255,170,90,0.7) 30%, rgba(255,120,60,0.15) 60%, transparent 80%)',
          }}
        />
      );
    case 'light-leak': {
      const x = -30 + 160 * p;
      return (
        <AbsoluteFill
          style={{
            mixBlendMode: 'screen',
            opacity: u,
            background: `radial-gradient(ellipse 60% 90% at ${x}% 40%, rgba(255,150,80,0.95), rgba(255,80,120,0.5) 45%, transparent 75%)`,
          }}
        />
      );
    }
    case 'split-wipe': {
      const x = 100 * (1 - easeInOut(p));
      return <div style={{ position: 'absolute', top: 0, bottom: 0, left: `${x}%`, width: 8, marginLeft: -4, background: 'white', boxShadow: '0 0 24px rgba(0,0,0,0.4)' }} />;
    }
    case 'smoke':
      return (
        <AbsoluteFill
          style={{
            opacity: u * 0.85,
            background: `radial-gradient(ellipse at ${30 + 40 * p}% ${60 - 20 * p}%, rgba(235,235,235,0.95), rgba(200,200,200,0.5) 40%, transparent 75%), radial-gradient(ellipse at ${80 - 30 * p}% ${30 + 30 * p}%, rgba(245,245,245,0.8), transparent 60%)`,
            filter: 'blur(30px)',
          }}
        />
      );
    case 'rgb-glitch':
      return (
        <AbsoluteFill
          style={{
            opacity: u * 0.5,
            background: `repeating-linear-gradient(0deg, rgba(0,0,0,0.35) 0 2px, transparent 2px ${6 + Math.floor(hash(frame) * 10)}px)`,
          }}
        />
      );
    case 'flip':
      return null;
    default:
      // Unknown transition name: a short dip to dark, so the render never fails on it.
      return cut.id ? null : <AbsoluteFill style={{ background: 'black', opacity: u ** 1.4 * 0.35 }} />;
  }
};

/** SVG filters some transitions reference; their strength follows the current frame. */
export const TransitionDefs: React.FC<{ cut: Cut; p: number }> = ({ cut, p }) => {
  const u = 1 - Math.abs(p - 0.5) * 2;
  if (cut.id === 'rgb-glitch') {
    const dx = 18 * u;
    return (
      <svg width={0} height={0} style={{ position: 'absolute' }}>
        <filter id="rgbsplit" colorInterpolationFilters="sRGB">
          <feColorMatrix in="SourceGraphic" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="r" />
          <feOffset in="r" dx={dx} result="r2" />
          <feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="g" />
          <feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="b" />
          <feOffset in="b" dx={-dx} result="b2" />
          <feBlend in="r2" in2="g" mode="screen" result="rg" />
          <feBlend in="rg" in2="b2" mode="screen" />
        </filter>
      </svg>
    );
  }
  if (cut.id === 'whip') {
    // Blur follows the pan's speed: strongest around the cut.
    return (
      <svg width={0} height={0} style={{ position: 'absolute' }}>
        <filter id="whipblur" x="-20%" width="140%">
          <feGaussianBlur stdDeviation={`${(60 * u ** 2).toFixed(1)} 0`} />
        </filter>
      </svg>
    );
  }
  return null;
};
