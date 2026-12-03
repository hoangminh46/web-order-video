import React from 'react';
import { Composition, registerRoot } from 'remotion';
import { PlanVideo } from './PlanVideo';
import type { RenderProps } from './types';

const empty: RenderProps = {
  canvas: [1080, 1920],
  fps: 30,
  durationInFrames: 30,
  tracks: [],
  tpl: { anim: {}, trans: {}, grade: {} },
  audio: null,
};

const Root: React.FC = () =>
  React.createElement(Composition, {
    id: 'Plan',
    component: PlanVideo as React.FC<Record<string, unknown>>,
    defaultProps: empty as unknown as Record<string, unknown>,
    width: 1080,
    height: 1920,
    fps: 30,
    durationInFrames: 30,
    calculateMetadata: ({ props }: { props: Record<string, unknown> }) => {
      const p = props as unknown as RenderProps;
      return { width: p.canvas[0], height: p.canvas[1], fps: p.fps, durationInFrames: p.durationInFrames };
    },
  });

registerRoot(Root);
