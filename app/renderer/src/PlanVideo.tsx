import React, { useEffect, useState } from 'react';
import { AbsoluteFill, Audio, continueRender, delayRender, Freeze, Img, OffthreadVideo, Sequence, useCurrentFrame, useRemotionEnvironment, useVideoConfig } from 'remotion';
import { type CharStyle, gradeParams, interp, overlayAnim, resolveGrade } from './effects';
import { type Cut, cutProgress, flattenVideo, frameSpan, type Segment } from './flatten';
import { loadFonts } from './fonts';
import { TextBlock } from './TextItem';
import { layerStyle, TransitionDefs, TransitionOverlay } from './transitions';
import type { Grade, Item, RenderProps } from './types';

const fontsOf = (p: RenderProps) =>
  p.tracks
    .filter((t) => t.type === 'text')
    .flatMap((t) => t.items.flatMap((it) => [it.font ?? p.font, ...(it.runs ?? []).map((r) => r.font)]))
    .filter((f): f is string => !!f);

const hasSvgGrade = (grade: Grade) => {
  const g = gradeParams(grade);
  const slope = g.contrast;
  const intercept = 0.5 - 0.5 * slope + g.brightness;
  return slope !== 1 || intercept !== 0 || g.blackSlope !== 1 || g.blackIntercept !== 0 || g.shadowExp !== 1 || g.saturation !== 1 || g.temp !== 0;
};

const GradeFilter: React.FC<{ id: string; grade: Grade }> = ({ id, grade }) => {
  const g = gradeParams(grade);
  const slope = g.contrast;
  const intercept = 0.5 - 0.5 * slope + g.brightness;
  // Sharpen and clear are not here: an SVG convolution made rendering 6x slower, so render.mjs applies them to the source clips with ffmpeg.
  return (
    <svg width={0} height={0} style={{ position: 'absolute' }}>
      <filter id={id} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
        {(slope !== 1 || intercept !== 0) && (
          <feComponentTransfer>
            <feFuncR type="linear" slope={slope} intercept={intercept} />
            <feFuncG type="linear" slope={slope} intercept={intercept} />
            <feFuncB type="linear" slope={slope} intercept={intercept} />
          </feComponentTransfer>
        )}
        {(g.blackSlope !== 1 || g.blackIntercept !== 0) && (
          <feComponentTransfer>
            <feFuncR type="linear" slope={g.blackSlope} intercept={g.blackIntercept} />
            <feFuncG type="linear" slope={g.blackSlope} intercept={g.blackIntercept} />
            <feFuncB type="linear" slope={g.blackSlope} intercept={g.blackIntercept} />
          </feComponentTransfer>
        )}
        {/* Shadow lifts the dark tones (exponent under 1) and leaves white where it is. */}
        {g.shadowExp !== 1 && (
          <feComponentTransfer>
            <feFuncR type="gamma" amplitude={1} exponent={g.shadowExp} offset={0} />
            <feFuncG type="gamma" amplitude={1} exponent={g.shadowExp} offset={0} />
            <feFuncB type="gamma" amplitude={1} exponent={g.shadowExp} offset={0} />
          </feComponentTransfer>
        )}
        {g.saturation !== 1 && <feColorMatrix type="saturate" values={String(g.saturation)} />}
        {/* Temperature shifts the shadows, like ffmpeg colorbalance rs/gs/bs in the demo. */}
        {g.temp !== 0 && (
          <feComponentTransfer>
            <feFuncR type="table" tableValues={`${Math.max(0, g.temp)} 1`} />
            <feFuncG type="table" tableValues={`${Math.max(0, g.temp * 0.2)} 1`} />
            <feFuncB type="table" tableValues={`${Math.max(0, -g.temp)} 1`} />
          </feComponentTransfer>
        )}
      </filter>
    </svg>
  );
};

// One clip as seen in the flattened video stack, drawn from `seg.start` (which may be before the clip's own
// start when a transition overlaps the cut) to `seg.end`.
const SegmentLayer: React.FC<{ seg: Segment; canvas: [number, number]; filterId: string | null }> = ({ seg, canvas, filterId }) => {
  const { fps } = useVideoConfig();
  const { isRendering } = useRemotionEnvironment();
  const frame = useCurrentFrame();
  const t = seg.start + frame / fps;
  const item = seg.item;
  const lt = t - item.at;
  const [cw, ch] = canvas;
  const kf = item.keyframes ?? {};
  const punch = item.punch ? 1 + (item.punch - 1) * Math.min(1, Math.max(0, lt * fps) / 2) : 1;
  const sc = Math.max(0.05, interp(kf.scale, lt, item.scale ?? 1)) * punch;
  const rot = interp(kf.rotate, lt, item.rotate ?? 0);
  const tx = interp(kf.x, lt, item.x ?? cw / 2) - cw / 2;
  const ty = interp(kf.y, lt, item.y ?? ch / 2) - ch / 2;
  const speed = item.speed ?? 1;
  // shortcut: a clip with no footage before its in-point starts its overlap early instead of freezing; fine for the short overlaps used.
  const trimBefore = Math.max(0, Math.round(((item.from ?? 0) + (seg.start - item.at) * speed) * fps));
  const pIn = cutProgress(seg.cutIn, t);
  const pOut = cutProgress(seg.cutOut, t);
  const style = {
    ...(pIn !== null && seg.cutIn ? layerStyle(seg.cutIn, 'in', pIn, frame) : {}),
    ...(pOut !== null && seg.cutOut ? layerStyle(seg.cutOut, 'out', pOut, frame) : {}),
  };
  const hasMotion = Boolean(kf.scale?.length || kf.x?.length || kf.y?.length || kf.rotate?.length || item.punch);
  // In live browser preview, Chrome snaps slow axis-aligned 2D scale/translate on <video> to integer pixels,
  // making slow zoom-in/out keyframes visibly shake. A 3D GPU layer with a tiny 0.01deg rotation forces
  // subpixel bilinear sampling, and clipping the graded container keeps the SVG filter surface a fixed size.
  const motionStyle: React.CSSProperties = !isRendering && hasMotion
    ? {
        transform: `translate3d(${tx}px, ${ty}px, 0) scale(${sc}) rotate(${rot + 0.01}deg)`,
        willChange: 'transform',
        backfaceVisibility: 'hidden',
      }
    : {
        transform: `translate(${tx}px, ${ty}px) scale(${sc}) rotate(${rot}deg)`,
      };
  // A still on a video track (the effect previews in the editor use them) is drawn as a picture.
  const video = /\.(png|jpe?g|webp)$|^data:image\//i.test(item.file ?? '') ? (
    <Img src={item.file!} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
  ) : (
    <OffthreadVideo
      src={item.file!}
      muted
      trimBefore={trimBefore}
      playbackRate={speed}
      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
    />
  );
  return (
    <AbsoluteFill style={{ overflow: 'hidden', backgroundColor: 'black', ...style }}>
      <AbsoluteFill style={{ overflow: 'hidden', opacity: interp(kf.opacity, lt, item.opacity ?? 1), filter: filterId ? `url(#${filterId})` : undefined }}>
        <AbsoluteFill style={motionStyle}>
          {item.freeze ? <Freeze frame={0}>{video}</Freeze> : video}
        </AbsoluteFill>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

const CutLayer: React.FC<{ cut: Cut }> = ({ cut }) => {
  const { fps } = useVideoConfig();
  const frame = useCurrentFrame();
  const p = Math.min(1, frame / Math.max(1, cut.dur * fps));
  return (
    <>
      <TransitionDefs cut={cut} p={p} />
      <TransitionOverlay cut={cut} p={p} frame={frame} />
    </>
  );
};

// Images and text: centred on (x, y), keyframes on top of the in/out/loop animation.
const Overlay: React.FC<{ item: Item; props: RenderProps; children: (chars?: CharStyle) => React.ReactNode }> = ({ item, props, children }) => {
  const { fps } = useVideoConfig();
  const lt = useCurrentFrame() / fps;
  const [cw, ch] = props.canvas;
  const kf = item.keyframes ?? {};
  const a = overlayAnim(item, lt, props.tpl);
  const x = interp(kf.x, lt, item.x ?? cw / 2) + a.dx;
  const y = interp(kf.y, lt, item.y ?? ch / 2) + a.dy;
  const sc = Math.max(0.05, (kf.scale ? interp(kf.scale, lt, 1) : 1) * a.sc);
  const op = interp(kf.opacity, lt, item.opacity ?? 1) * a.alpha;
  return (
    <div
      // The editor finds the item under the pointer by this; the export ignores it.
      data-item={(item as { id?: string }).id}
      style={{
        position: 'absolute',
        left: x,
        top: y,
        opacity: Math.max(0, Math.min(1, op)),
        transform: `translate(-50%, -50%) rotate(${interp(kf.rotate, lt, item.rotate ?? 0)}deg) scale(${sc})`,
        filter: a.filter,
        WebkitMaskImage: a.mask,
        maskImage: a.mask,
      }}
    >
      {children(a.chars)}
    </div>
  );
};

export const PlanVideo: React.FC<RenderProps> = (all) => {
  // A hidden track (eye off in the editor) is left out of the picture; its sound goes by `muted` alone.
  const props = { ...all, tracks: all.tracks.filter((t) => !t.hidden) };
  const { fps } = useVideoConfig();
  // Text measures itself from the loaded fonts, so nothing is drawn until they are in.
  const [handle] = useState(() => delayRender('Loading fonts'));
  const [ready, setReady] = useState(false);
  useEffect(() => {
    loadFonts(fontsOf(props)).then(() => setReady(true));
  }, [all]);
  useEffect(() => {
    if (ready) continueRender(handle);
  }, [ready, handle]);

  const grades = new Map<string, Grade>();
  const filterIdOf = (it: Item) => {
    const g = resolveGrade('grade' in it ? it.grade : props.grade, props.tpl.grade);
    if (!g || !hasSvgGrade(g)) return null;
    const key = JSON.stringify(g);
    if (!grades.has(key)) grades.set(key, g);
    return `grade${[...grades.keys()].indexOf(key)}`;
  };

  const videoTracks = props.tracks.filter((t) => t.type === 'video');
  const segments = flattenVideo(videoTracks.map((t) => t.items), props.tpl.trans);
  const cuts = segments.flatMap((s) => (s.cutOut ? [s.cutOut] : []));
  const span = (a: number, b: number) => frameSpan(a, b, fps);

  // All video tracks become one layer where the first one sits (video tracks are the bottom of every plan).
  const firstVideo = props.tracks.findIndex((t) => t.type === 'video');
  const layers = props.tracks.map((track, ti) => {
    if (track.type === 'audio' || (track.type === 'video' && ti !== firstVideo)) return null;
    if (track.type === 'video') {
      return (
        <AbsoluteFill key={ti} style={{ isolation: 'isolate' }}>
          {segments.map((s, i) => (
            <Sequence key={i} {...span(s.start, s.end)} layout="none">
              <SegmentLayer seg={s} canvas={props.canvas} filterId={filterIdOf(s.item)} />
            </Sequence>
          ))}
          {/* Light and flashes of the transitions, over the clips and under every image and text. */}
          {cuts.map((c, i) => (
            <Sequence key={`c${i}`} {...span(c.at - c.dur / 2, c.at + c.dur / 2)} layout="none">
              <CutLayer cut={c} />
            </Sequence>
          ))}
        </AbsoluteFill>
      );
    }
    return (
      <AbsoluteFill key={ti}>
        {track.items.map((it, i) => (
          <Sequence key={i} {...span(it.at, it.at + it.dur)} layout="none">
            {track.type === 'image' && (
              <Overlay item={it} props={props}>
                {() => <Img src={it.file!} style={{ display: 'block', width: it.width ?? undefined, transform: `scale(${it.keyframes?.scale ? 1 : (it.scale ?? 1)})` }} />}
              </Overlay>
            )}
            {track.type === 'text' && (
              <Overlay item={it} props={props}>
                {(chars) => <TextBlock item={it} defaultFont={props.font} chars={chars} />}
              </Overlay>
            )}
          </Sequence>
        ))}
      </AbsoluteFill>
    );
  });

  if (!ready) return null;
  return (
    <AbsoluteFill style={{ backgroundColor: 'black' }}>
      {[...grades].map(([key, g], i) => <GradeFilter key={key} id={`grade${i}`} grade={g} />)}
      {layers}
      {props.audio && <Audio src={props.audio} />}
      {(props.audioTracks ?? []).filter((t) => !t.muted && !t.hidden).flatMap((t, ti) => t.items.map((it, i) => (
        <Sequence key={`a${ti}-${i}`} {...span(it.at, it.at + it.dur)} layout="none">
          <Audio
            src={it.file!}
            trimBefore={Math.max(0, Math.round((it.from ?? 0) * fps))}
            playbackRate={it.speed ?? 1}
            volume={(f) => {
              const t = f / fps;
              const fade = Math.min(1, it.fadeIn ? t / it.fadeIn : 1, it.fadeOut ? (it.dur - t) / it.fadeOut : 1);
              return Math.max(0, Math.min(1, (it.volume ?? 1) * fade));
            }}
          />
        </Sequence>
      )))}
    </AbsoluteFill>
  );
};
