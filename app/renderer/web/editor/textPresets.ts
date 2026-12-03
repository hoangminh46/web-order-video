// The shared text style library, offered in every order. Looks come from the bltk-style1/2 type system and
// video-shotcraft's typography cards, kept to what the renderer draws (colour, font, italic, stroke, pill, shadow).
// Fonts are files in assets/shared/fonts, matched by file name.
import type { EItem } from './ops.ts';

export type TextPreset = {
  name: string;
  font: string;
  /** Height on the canvas, 0..1; the default is the middle. */
  y?: number;
  style: Partial<EItem>;
};

const MONT = 'Montserrat-Bold.otf';
const NEXA = 'SVN-Nexa Rush Sans Black.ttf';
const JUSTICE = 'SVN-Justice League.otf';
const PRODUCT = 'SVN-Product Sans Bold.otf';
const SCRIPT = 'VL_Aston-Script.otf';

export const TEXT_PRESETS: TextPreset[] = [
  { name: 'Trắng bóng đổ', font: MONT, style: { size: 80, color: '#FFFFFF', italic: true, shadow: 0.9 } },
  { name: 'Đỏ viền trắng', font: MONT, style: { size: 80, color: '#FF3000', italic: true, stroke: { color: '#FFFFFF', width: 0.08 } } },
  { name: 'Pill đỏ', font: MONT, style: { size: 72, color: '#FFFFFF', italic: true, bg: { color: '#FF3000', alpha: 1, radius: 0.2 } } },
  { name: 'Chữ khổng lồ', font: JUSTICE, style: { size: 150, color: '#FFFFFF', shadow: 0.9 } },
  { name: 'Khổng lồ đỏ viền trắng', font: JUSTICE, style: { size: 150, color: '#FF3000', stroke: { color: '#FFFFFF', width: 0.06 } } },
  { name: 'Phụ đề hộp đen', font: NEXA, y: 0.78, style: { size: 56, color: '#FFFFFF', bg: { color: '#000000', alpha: 0.5, radius: 0.2 } } },
  { name: 'Phụ đề vàng', font: NEXA, y: 0.78, style: { size: 56, color: '#FFF089', bg: { color: '#000000', alpha: 0.5, radius: 0.2 } } },
  { name: 'Trắng viền đen', font: NEXA, style: { size: 80, color: '#FFFFFF', stroke: { color: '#000000', width: 0.08 } } },
  { name: 'Vàng viền đen', font: NEXA, style: { size: 80, color: '#FFD400', stroke: { color: '#000000', width: 0.08 } } },
  { name: 'Pill đen', font: PRODUCT, style: { size: 68, color: '#FFFFFF', bg: { color: '#111111', alpha: 1, radius: 1 } } },
  { name: 'Pill trắng', font: PRODUCT, style: { size: 68, color: '#111111', bg: { color: '#FFFFFF', alpha: 1, radius: 1 } } },
  { name: 'Gọn hiện đại', font: PRODUCT, style: { size: 76, color: '#FFFFFF', shadow: 0.6 } },
  { name: 'Xanh viền trắng', font: MONT, style: { size: 80, color: '#00A8E8', italic: true, stroke: { color: '#FFFFFF', width: 0.08 } } },
  { name: 'Thư pháp', font: SCRIPT, style: { size: 110, color: '#FFFFFF', shadow: 0.7 } },
  { name: 'Thư pháp vàng', font: SCRIPT, style: { size: 110, color: '#FFD98A', shadow: 0.8 } },
];
