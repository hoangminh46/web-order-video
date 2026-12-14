// Small line icons (24px grid, drawn with currentColor) for the CapCut-like toolbars.
import React from 'react';

const PATHS = {
  video: 'M3 6h12v12H3z M15 10l6-3v10l-6-3',
  motion: 'M4 5h16v14H4z M10 9l5 3-5 3z M2 9h2 M2 15h2 M20 9h2 M20 15h2',
  image: 'M3 5h18v14H3z M3 16l5-5 4 4 3-3 6 6 M15.5 9.5h.01',
  text: 'M5 6V4h14v2 M12 4v16 M9 20h6',
  effects: 'M12 3l1.8 4.7L18 9.5l-4.2 1.8L12 16l-1.8-4.7L6 9.5l4.2-1.8z M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z',
  transitions: 'M3 5h8v14H3z M13 5h8v14h-8z M9 12h6 M13 10l2 2-2 2',
  sfx: 'M4 9v6h4l5 4V5L8 9z M16 9a4 4 0 0 1 0 6 M19 6a8 8 0 0 1 0 12',
  music: 'M9 18V5l11-2v13 M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0z M20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  kho: 'M3 6h6l2 2h10v11H3z',
  play: 'M7 4l13 8-13 8z',
  pause: 'M7 4h3v16H7z M14 4h3v16h-3z',
  split: 'M12 3v18 M5 7l4 5-4 5 M19 7l-4 5 4 5',
  copy: 'M8 8h12v12H8z M16 8V4H4v12h4',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13',
  magnet: 'M6 3v8a6 6 0 0 0 12 0V3 M6 7h4 M14 7h4 M10 3v8a2 2 0 0 0 4 0V3',
  zoomIn: 'M10 4a6 6 0 1 1 0 12 6 6 0 0 1 0-12z M20 20l-5.5-5.5 M10 7v6 M7 10h6',
  zoomOut: 'M10 4a6 6 0 1 1 0 12 6 6 0 0 1 0-12z M20 20l-5.5-5.5 M7 10h6',
  fit: 'M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5',
  undo: 'M9 14L4 9l5-5 M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'M15 14l5-5-5-5 M20 9H10a6 6 0 0 0 0 12h3',
  plus: 'M12 5v14 M5 12h14',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z M12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6z',
  eyeOff: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z M12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6z M3 3l18 18',
  lock: 'M6 11h12v9H6z M8 11V7a4 4 0 0 1 8 0v4',
  unlock: 'M6 11h12v9H6z M8 11V7a4 4 0 0 1 7.5-2',
  mute: 'M4 9v6h4l5 4V5L8 9z M16 9l5 6 M21 9l-5 6',
  alignLeft: 'M4 6h16 M4 10h10 M4 14h16 M4 18h10',
  alignCenter: 'M4 6h16 M7 10h10 M4 14h16 M7 18h10',
  alignRight: 'M4 6h16 M10 10h10 M4 14h16 M10 18h10',
  check: 'M5 12l5 5 9-10',
  loader: 'M12 3a9 9 0 1 0 9 9',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={name === 'play' || name === 'pause' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
