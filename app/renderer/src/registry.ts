// The renderer's own effect names. Plans may still use CapCut names (from a skill's tpl.json); they resolve
// through `aliases`. `capcut` is the CapCut name to fall back to when a plan is also exported to CapCut.
// Pure data, imported by the page, render.mjs and the tests.

export type EffectInfo = { label: string; aliases: string[]; capcut: string; dur: number; overlap?: boolean };

export const TEXT_ANIMS: Record<string, EffectInfo> = {
  'pop-zoom': { label: 'Thu nhỏ vào', aliases: ['Mini Zoom', 'Thu nhỏ 2'], capcut: 'Mini Zoom', dur: 0.8 },
  'wipe-right': { label: 'Hiện từ trái sang', aliases: ['Showing Right', 'Hiện sang phải'], capcut: 'Showing Right', dur: 1.97 },
  fade: { label: 'Mờ dần', aliases: ['Fade In', 'Mờ hiện ra', 'Mờ dần', 'Rõ dần', 'Chữ rõ dần'], capcut: 'Fade In', dur: 0.5 },
  rise: { label: 'Trồi lên', aliases: ['Showing Up', 'Lên trên', 'Trượt lên', 'Mờ dâng hiện ra'], capcut: 'Showing Up', dur: 0.5 },
  glitch: { label: 'Nhiễu màu', aliases: ['Glitch'], capcut: 'Glitch', dur: 0.5 },
  'blur-slide': { label: 'Trượt mờ', aliases: [], capcut: 'Fade In', dur: 0.5 },
  'letter-drop': { label: 'Rơi từng chữ', aliases: ['Rơi hiện ra'], capcut: 'Showing Up', dur: 0.7 },
  pop: { label: 'Bật ra', aliases: ['Bật ra', 'Bật lên', 'Nhảy ra bất ngờ'], capcut: 'Mini Zoom', dur: 0.5 },
  typewriter: { label: 'Máy chữ', aliases: ['Máy chữ', 'Hiện ra lần lượt'], capcut: 'Showing Right', dur: 1.0 },
  // Inspired by video-shotcraft (Apache-2.0), see THIRD_PARTY.md.
  'split-rise': { label: 'Trồi từng chữ', aliases: [], capcut: 'Showing Up', dur: 0.7 },
  'drift-in': { label: 'Tụ chữ', aliases: [], capcut: 'Fade In', dur: 0.85 },
  'letter-expand': { label: 'Giãn chữ vào', aliases: [], capcut: 'Fade In', dur: 0.75 },
  'marker-underline': { label: 'Gạch chân bút', aliases: [], capcut: 'Showing Right', dur: 0.85 },
  scramble: { label: 'Giải mã chữ', aliases: [], capcut: 'Glitch', dur: 0.85 },
  'digit-roll': { label: 'Cuộn số', aliases: [], capcut: 'Showing Up', dur: 1.1 },
};

// Loop animations run for the whole item.
export const TEXT_LOOPS: Record<string, EffectInfo> = {
  'letter-pulse': { label: 'Phóng từng chữ', aliases: ['Enlarge Letters', 'Phóng to chữ'], capcut: 'Enlarge Letters', dur: 1.43 },
  karaoke: { label: 'Tô màu theo lời', aliases: [], capcut: 'Enlarge Letters', dur: 0 },
  sway: { label: 'Lắc lư', aliases: ['Lắc lư', 'Lắc lư 2'], capcut: 'Enlarge Letters', dur: 1.0 },
  beat: { label: 'Nhịp', aliases: ['Thu phóng theo nhịp', 'Nhảy nhẹ', 'Tiếng nhảy lên xuống'], capcut: 'Enlarge Letters', dur: 0.5 },
  // Inspired by video-shotcraft (Apache-2.0), see THIRD_PARTY.md.
  sheen: { label: 'Quét ánh sáng', aliases: [], capcut: 'Enlarge Letters', dur: 1.6 },
  'weight-pump': { label: 'Nhịp phồng chữ', aliases: [], capcut: 'Enlarge Letters', dur: 0.6 },
};

export const TRANSITIONS: Record<string, EffectInfo> = {
  glare: { label: 'Loá sáng', aliases: ['Glare II', 'Chói lòa 2', 'Chói loà 2'], capcut: 'Glare II', dur: 0.47, overlap: false },
  'zoom-blur': { label: 'Phóng mờ', aliases: ['Delay Zoom', 'Thu phóng nhanh dần'], capcut: 'Delay Zoom', dur: 0.4, overlap: true },
  'corner-tear': { label: 'Xé góc', aliases: ['Corner Tear'], capcut: 'Corner Tear', dur: 0.73, overlap: true },
  snapshot: { label: 'Chụp ảnh', aliases: ['Snapshot'], capcut: 'Snapshot', dur: 0.8, overlap: true },
  'warm-flare': { label: 'Loá ấm', aliases: ['Blissful Flare'], capcut: 'Blissful Flare', dur: 0.8, overlap: true },
  'split-wipe': { label: 'Vạch so sánh', aliases: ['Comparison II'], capcut: 'Comparison II', dur: 0.8, overlap: true },
  'rgb-glitch': { label: 'Nhiễu màu', aliases: ['Color Glitch'], capcut: 'Color Glitch', dur: 0.47, overlap: false },
  smoke: { label: 'Khói', aliases: ['Blown Smoke'], capcut: 'Blown Smoke', dur: 0.87, overlap: true },
  flip: { label: 'Lật', aliases: ['Right Flip'], capcut: 'Right Flip', dur: 0.67, overlap: true },
  // From video-shotcraft (Apache-2.0), see THIRD_PARTY.md.
  iris: { label: 'Vòng tròn mở', aliases: [], capcut: 'Delay Zoom', dur: 0.6, overlap: true },
  'light-leak': { label: 'Vệt sáng', aliases: [], capcut: 'Blissful Flare', dur: 0.7, overlap: true },
  'slice-glitch': { label: 'Cắt lát nhiễu', aliases: [], capcut: 'Color Glitch', dur: 0.5, overlap: true },
  whip: { label: 'Lia nhanh', aliases: [], capcut: 'Right Flip', dur: 0.5, overlap: true },
  'barn-door': { label: 'Mở cửa đôi', aliases: [], capcut: 'Comparison II', dur: 0.65, overlap: true },
  blinds: { label: 'Cửa chớp', aliases: [], capcut: 'Right Flip', dur: 0.7, overlap: true },
  'push-up': { label: 'Đẩy từ dưới', aliases: [], capcut: 'Right Flip', dur: 0.55, overlap: true },
  'ink-bleed': { label: 'Loang mực', aliases: [], capcut: 'Blown Smoke', dur: 0.8, overlap: true },
  'swipe-cut': { label: 'Lướt che', aliases: [], capcut: 'Right Flip', dur: 0.45, overlap: false },
  'versus-slam': { label: 'Đập chéo', aliases: [], capcut: 'Snapshot', dur: 0.6, overlap: true },
};

const index = (table: Record<string, EffectInfo>) => {
  const map = new Map<string, string>();
  for (const [id, info] of Object.entries(table)) {
    map.set(id.toLowerCase(), id);
    for (const a of info.aliases) map.set(a.toLowerCase(), id);
  }
  return map;
};
const TEXT_INDEX = index(TEXT_ANIMS);
const LOOP_INDEX = index(TEXT_LOOPS);
const TRANS_INDEX = index(TRANSITIONS);

const lookup = (map: Map<string, string>) => (name: string | undefined | null): string | null =>
  name ? (map.get(name.trim().toLowerCase()) ?? null) : null;

export const resolveTextAnim = lookup(TEXT_INDEX);
export const resolveLoop = lookup(LOOP_INDEX);
export const resolveTransition = lookup(TRANS_INDEX);
