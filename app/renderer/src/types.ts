// Shape of capcut/plan.json (see `node scripts/capcut.mjs help`), after render.mjs turned file paths into URLs.
export type Points = [number, number][];
export type Keyframes = Partial<Record<'x' | 'y' | 'scale' | 'opacity' | 'rotate', Points>>;
export type Grade = Record<string, number>;
export type TransitionSpec = string | { name: string; dur?: number };

export type Item = {
  at: number;
  dur: number;
  file?: string;
  from?: number;
  speed?: number;
  x?: number;
  y?: number;
  scale?: number;
  width?: number;
  opacity?: number;
  keyframes?: Keyframes;
  transition?: TransitionSpec;
  grade?: boolean | Grade;
  /** Video: hold the first frame for the whole item (freeze frame). */
  freeze?: boolean;
  /** Video: snap zoom (e.g. 1.12) in the first frames of the item. */
  punch?: number;
  /** Video: clip has an alpha channel (e.g. WebM/MOV motion overlay), drawn above lower video tracks. */
  transparent?: boolean;
  /** Text: highlight colour for the karaoke loop. */
  karaokeColor?: string;
  /** Text: optional per-word timings (seconds relative to item.at) from Whisper for word-synced karaoke. */
  words?: { w: string; s: number; e: number }[];
  /** Video: preset camera/clip motion ('crash-zoom' | 'clip-card' | 'split-top' | 'split-bottom'). */
  clipFx?: 'crash-zoom' | 'clip-card' | 'split-top' | 'split-bottom';
  /** Video: callout reticle + label over the clip; x, y are fractions (0..1) of the canvas. */
  callout?: { x: number; y: number; r?: number; label?: string; color?: string };
  volume?: number;
  fadeIn?: number;
  fadeOut?: number;
  /** Degrees clockwise, images and text. */
  rotate?: number;
  in?: string;
  out?: string;
  /** Seconds the in / out animation lasts; default the animation's own length. */
  inDur?: number;
  outDur?: number;
  loop?: string;
  // text
  text?: string;
  runs?: { text: string; color?: string; size?: number; font?: string }[];
  size?: number;
  color?: string;
  font?: string;
  align?: 'left' | 'center' | 'right';
  tracking?: number;
  italic?: boolean;
  bold?: boolean;
  underline?: boolean;
  /** Letter case shown, the text itself unchanged: upper, lower or each word capitalised. */
  textCase?: 'upper' | 'lower' | 'title';
  stroke?: { color?: string; width?: number };
  bg?: boolean | { color?: string; alpha?: number; radius?: number; height?: number; width?: number }; // height/width = CapCut background_height/width (default 0.14)
  shadow?: false | number | { alpha?: number; color?: string };
};

export type Track = { type: 'video' | 'image' | 'text' | 'audio'; name?: string; items: Item[]; hidden?: boolean; muted?: boolean; locked?: boolean };

// Durations in seconds and grade values read from the skill's tpl.json.
export type TplMeta = { anim: Record<string, number>; trans: Record<string, number>; grade: Grade };

export type RenderProps = {
  canvas: [number, number];
  fps: number;
  durationInFrames: number;
  font?: string;
  grade?: boolean | Grade;
  tracks: Track[];
  tpl: TplMeta;
  audio: string | null;
  /** Editor preview: audio clips played one by one instead of the mastered mix. */
  audioTracks?: Track[];
};
