// CapCut-style effect tiles: a still "ART" (or A|B for a transition) that plays the real effect, drawn by the
// same composition as the export, while the pointer is over it. One small Player at a time.
import React, { useMemo } from 'react';
import { Player } from '@remotion/player';
import { PlanVideo } from '../../src/PlanVideo';
import type { RenderProps } from '../../src/types.ts';
import { FPS } from './ops.ts';
import { useStore } from './store.ts';

const SIZE = 240;

/** Two flat sample shots for transitions, drawn once. */
let shots: [string, string] | null = null;
function sampleShots(): [string, string] {
  if (shots) return shots;
  const draw = (from: string, to: string, letter: string) => {
    const c = document.createElement('canvas');
    c.width = c.height = SIZE;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, SIZE, SIZE);
    grad.addColorStop(0, from);
    grad.addColorStop(1, to);
    g.fillStyle = grad;
    g.fillRect(0, 0, SIZE, SIZE);
    g.fillStyle = '#ffffffd9';
    g.font = `800 ${SIZE * 0.42}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(letter, SIZE / 2, SIZE / 2 + 4);
    return c.toDataURL('image/png');
  };
  shots = [draw('#1d6fd6', '#22c3d6', 'A'), draw('#ff7a1a', '#ff3d6e', 'B')];
  return shots;
}

export type Demo = { kind: 'in' | 'out' | 'loop'; name: string } | { kind: 'transition'; name: string; dur: number };

export function EffectPreview({ demo }: { demo: Demo }) {
  const tpl = useStore((s) => s.tpl);
  const font = useStore((s) => s.fonts.find((f) => f.name.toLowerCase() === 'montserrat-bold.otf')?.url);
  const props = useMemo<RenderProps>(() => {
    const base = { canvas: [SIZE, SIZE] as [number, number], fps: FPS, font, tpl, audio: null, audioTracks: [] };
    if (demo.kind === 'transition') {
      const [a, b] = sampleShots();
      const half = 1.1;
      return {
        ...base,
        durationInFrames: Math.round(half * 2 * FPS),
        tracks: [{ type: 'video', items: [
          { at: 0, dur: half, file: a, transition: { name: demo.name, dur: demo.dur } },
          { at: half, dur: half, file: b },
        ] }],
      } as RenderProps;
    }
    // Room after an entrance and before an exit, so the motion reads before the loop restarts.
    const dur = demo.kind === 'loop' ? 2 : 1.6;
    const sample = demo.name === 'digit-roll' ? '499K' : 'ART';
    const text = { at: 0, dur, text: sample, size: demo.name === 'digit-roll' ? 68 : 78, color: '#FFFFFF', shadow: 0.9, x: SIZE / 2, y: SIZE / 2, [demo.kind]: demo.name };
    return { ...base, durationInFrames: Math.round(dur * FPS), tracks: [{ type: 'text', items: [text] }] } as RenderProps;
  }, [demo, tpl, font]);
  return (
    <Player
      component={PlanVideo as unknown as React.FC<Record<string, unknown>>}
      inputProps={props as unknown as Record<string, unknown>}
      durationInFrames={props.durationInFrames}
      fps={FPS}
      compositionWidth={SIZE}
      compositionHeight={SIZE}
      style={{ width: '100%', height: '100%' }}
      autoPlay
      loop
      initiallyMuted
      clickToPlay={false}
      acknowledgeRemotionLicense
    />
  );
}
