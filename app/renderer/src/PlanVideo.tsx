import React, { useEffect, useState } from 'react';
import { AbsoluteFill, Audio, continueRender, delayRender, Freeze, Img, OffthreadVideo, Sequence, useCurrentFrame, useRemotionEnvironment, useVideoConfig } from 'remotion';
import { type AnimState, gradeParams, interp, overlayAnim, resolveGrade } from './effects';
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
  // Sharpen and clear are not rendered: an SVG convolution made rendering 6x slower.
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
  // Optional preset clip FX (crash-zoom, clip-card, split-top, split-bottom).
  let fxScale = 1;
  let fxDx = 0;
  let fxDy = 0;
  if (item.clipFx === 'crash-zoom') {
    const q = Math.min(1, Math.max(0, lt / 0.28));
    const ease = 1 - (1 - q) ** 4;
    fxScale = 1.38 - 0.38 * ease;
    if (lt >= 0.16 && lt < 0.52) {
      const sh = (1 - (lt - 0.16) / 0.36) ** 2;
      fxDx = Math.sin(frame * 2.7) * 14 * sh;
      fxDy = Math.cos(frame * 3.3) * 10 * sh;
    }
  }
  const sc = Math.max(0.05, interp(kf.scale, lt, item.scale ?? 1)) * punch * fxScale;
  const rot = interp(kf.rotate, lt, item.rotate ?? 0);
  const tx = interp(kf.x, lt, item.x ?? cw / 2) - cw / 2 + fxDx;
  const ty = interp(kf.y, lt, item.y ?? ch / 2) - ch / 2 + fxDy;
  const speed = item.speed ?? 1;
  // shortcut: a clip with no footage before its in-point starts its overlap early instead of freezing; fine for the short overlaps used.
  const trimBefore = Math.max(0, Math.round(((item.from ?? 0) + (seg.start - item.at) * speed) * fps));
  // Global time of this frame (the Sequence starts on the rounded frame), so both clips of a cut and its overlay agree on p.
  const tg = (Math.round(seg.start * fps) + frame) / fps;
  const pIn = cutProgress(seg.cutIn, tg, fps);
  const pOut = cutProgress(seg.cutOut, tg, fps);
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
  const content = item.freeze ? <Freeze frame={0}>{video}</Freeze> : video;
  const splitStyle: React.CSSProperties =
    item.clipFx === 'split-top'
      ? { clipPath: 'inset(0 0 50% 0)' }
      : item.clipFx === 'split-bottom'
        ? { clipPath: 'inset(50% 0 0 0)' }
        : {};
  const cardIn = item.clipFx === 'clip-card' ? 1 - (1 - Math.min(1, Math.max(0, lt / 0.35))) ** 3 : 1;
  const callout = item.callout;
  const callP = callout ? 1 - (1 - Math.min(1, Math.max(0, lt / 0.38))) ** 3 : 0;
  return (
    <AbsoluteFill style={{ overflow: 'hidden', backgroundColor: 'black', ...splitStyle, ...style }}>
      {item.clipFx === 'clip-card' ? (
        <>
          <AbsoluteFill style={{ filter: 'blur(28px) brightness(0.45)', transform: 'scale(1.12)' }}>
            {content}
          </AbsoluteFill>
          <AbsoluteFill style={{ display: 'grid', placeItems: 'center', pointerEvents: 'none' }}>
            <div
              style={{
                width: '82%',
                height: '62%',
                borderRadius: 34,
                overflow: 'hidden',
                boxShadow: '0 28px 80px rgba(0,0,0,0.65), 0 0 0 2px rgba(255,255,255,0.18)',
                transform: `translateY(${(1 - cardIn) * 60}px) scale(${0.92 + 0.08 * cardIn})`,
                opacity: cardIn,
              }}
            >
              <AbsoluteFill style={{ opacity: interp(kf.opacity, lt, item.opacity ?? 1), filter: filterId ? `url(#${filterId})` : undefined }}>
                <AbsoluteFill style={motionStyle}>{content}</AbsoluteFill>
              </AbsoluteFill>
            </div>
          </AbsoluteFill>
        </>
      ) : (
        <AbsoluteFill style={{ overflow: 'hidden', opacity: interp(kf.opacity, lt, item.opacity ?? 1), filter: filterId ? `url(#${filterId})` : undefined }}>
          <AbsoluteFill style={motionStyle}>{content}</AbsoluteFill>
        </AbsoluteFill>
      )}
      {(item.clipFx === 'split-top' || item.clipFx === 'split-bottom') && (
        <div style={{ position: 'absolute', left: 0, right: 0, top: '50%', height: 6, marginTop: -3, background: 'rgba(255,255,255,0.92)', boxShadow: '0 0 18px rgba(0,0,0,0.5)', pointerEvents: 'none' }} />
      )}
      {callout && (
        <AbsoluteFill style={{ pointerEvents: 'none' }}>
          {(() => {
            const cx = callout.x * cw;
            const cy = callout.y * ch;
            const r = callout.r ?? Math.round(cw * 0.11);
            const col = callout.color ?? '#FF3000';
            const labelRight = cx < cw * 0.58;
            return (
              <svg width={cw} height={ch} viewBox={`0 0 ${cw} ${ch}`} style={{ position: 'absolute', inset: 0 }}>
                <g opacity={callP} transform={`translate(${cx} ${cy}) scale(${1.45 - 0.45 * callP}) rotate(${(1 - callP) * 45})`}>
                  <circle r={r} fill="none" stroke={col} strokeWidth={5} strokeDasharray="18 12" />
                  <circle r={r * 0.78} fill="none" stroke="rgba(255,255,255,0.85)" strokeWidth={2.5} />
                  <circle r={6} fill={col} />
                </g>
                {callout.label && callP > 0.3 && (
                  <g opacity={Math.min(1, (callP - 0.3) / 0.5)}>
                    <line
                      x1={cx + (labelRight ? r : -r)}
                      y1={cy}
                      x2={cx + (labelRight ? r + 48 : -(r + 48))}
                      y2={cy - 36}
                      stroke={col}
                      strokeWidth={4}
                    />
                    <rect
                      x={labelRight ? cx + r + 44 : cx - r - 44 - Math.max(180, callout.label.length * 24 + 44)}
                      y={cy - 68}
                      width={Math.max(180, callout.label.length * 24 + 44)}
                      height={60}
                      rx={14}
                      fill={col}
                    />
                    <text
                      x={labelRight ? cx + r + 66 : cx - r - 44 - Math.max(180, callout.label.length * 24 + 44) + 22}
                      y={cy - 28}
                      fill="#FFFFFF"
                      fontSize={32}
                      fontWeight={700}
                      fontFamily="sans-serif"
                    >
                      {callout.label}
                    </text>
                  </g>
                )}
              </svg>
            );
          })()}
        </AbsoluteFill>
      )}
    </AbsoluteFill>
  );
};

const CutLayer: React.FC<{ cut: Cut }> = ({ cut }) => {
  const { fps } = useVideoConfig();
  const frame = useCurrentFrame();
  const p = cutProgress(cut, (Math.round((cut.at - cut.dur / 2) * fps) + frame) / fps, fps) ?? 1;
  return (
    <>
      <TransitionDefs cut={cut} p={p} />
      <TransitionOverlay cut={cut} p={p} frame={frame} />
    </>
  );
};

// Transparent video overlay (e.g. WebM/MOV with alpha): drawn above lower tracks without a black fill.
const TransparentVideoLayer: React.FC<{ item: Item; canvas: [number, number] }> = ({ item, canvas }) => {
  const { fps } = useVideoConfig();
  const frame = useCurrentFrame();
  const lt = frame / fps;
  const [cw, ch] = canvas;
  const kf = item.keyframes ?? {};
  const sc = Math.max(0.05, interp(kf.scale, lt, item.scale ?? 1));
  const rot = interp(kf.rotate, lt, item.rotate ?? 0);
  const tx = interp(kf.x, lt, item.x ?? cw / 2) - cw / 2;
  const ty = interp(kf.y, lt, item.y ?? ch / 2) - ch / 2;
  const op = Math.max(0, Math.min(1, interp(kf.opacity, lt, item.opacity ?? 1)));
  const speed = item.speed ?? 1;
  const trimBefore = Math.max(0, Math.round((item.from ?? 0) * fps));
  const video = (
    <OffthreadVideo
      src={item.file!}
      muted
      transparent
      trimBefore={trimBefore}
      playbackRate={speed}
      style={{ width: '100%', height: '100%', objectFit: 'contain' }}
    />
  );
  const content = item.freeze ? <Freeze frame={0}>{video}</Freeze> : video;
  return (
    <AbsoluteFill
      data-item={(item as { id?: string }).id}
      style={{
        overflow: 'hidden',
        opacity: op,
        transform: `translate(${tx}px, ${ty}px) scale(${sc}) rotate(${rot}deg)`,
        pointerEvents: 'none',
      }}
    >
      {content}
    </AbsoluteFill>
  );
};

// Images and text: centred on (x, y), keyframes on top of the in/out/loop animation.
const Overlay: React.FC<{ item: Item; props: RenderProps; children: (anim: AnimState) => React.ReactNode }> = ({ item, props, children }) => {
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
      {children(a)}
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
  // Transparent video items float above lower tracks instead of replacing them in flattenVideo.
  const segments = flattenVideo(videoTracks.map((t) => t.items.filter((it) => !it.transparent)), props.tpl.trans);
  const cuts = segments.flatMap((s) => (s.cutOut ? [s.cutOut] : []));
  const span = (a: number, b: number) => frameSpan(a, b, fps);

  // All opaque video tracks become one flattened layer at firstVideo; transparent video items render in their own track's z-order.
  const firstVideo = props.tracks.findIndex((t) => t.type === 'video');
  const layers = props.tracks.map((track, ti) => {
    if (track.type === 'audio') return null;
    if (track.type === 'video') {
      const alphas = track.items.filter((it) => it.transparent);
      const alphaLayer = alphas.map((it, i) => (
        <Sequence key={`a${i}`} {...span(it.at, it.at + it.dur)} premountFor={fps}>
          <TransparentVideoLayer item={it} canvas={props.canvas} />
        </Sequence>
      ));
      if (ti !== firstVideo) {
        return alphaLayer.length ? <AbsoluteFill key={ti}>{alphaLayer}</AbsoluteFill> : null;
      }
      return (
        <AbsoluteFill key={ti} style={{ isolation: 'isolate' }}>
          {segments.map((s, i) => (
            // Premount (preview only): the next clip's <video> loads and seeks a second early instead of on the transition's first frame.
            <Sequence key={i} {...span(s.start, s.end)} premountFor={fps}>
              <SegmentLayer seg={s} canvas={props.canvas} filterId={filterIdOf(s.item)} />
            </Sequence>
          ))}
          {/* Light and flashes of the transitions, over the clips and under every image and text. */}
          {cuts.map((c, i) => (
            <Sequence key={`c${i}`} {...span(c.at - c.dur / 2, c.at + c.dur / 2)} layout="none">
              <CutLayer cut={c} />
            </Sequence>
          ))}
          {alphaLayer}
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
                {(anim) => <TextBlock item={it} defaultFont={props.font} anim={anim} />}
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
