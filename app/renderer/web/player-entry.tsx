// The order page's preview: the same PlanVideo composition the MP4 render uses, in a Remotion Player.
// Bundled by the app server (src/player-bundle.js) and loaded as /player.js; exposes window.PlanPlayer.
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Player } from '@remotion/player';
import { PlanVideo } from '../src/PlanVideo';
import type { RenderProps } from '../src/types';

function mount(el: HTMLElement, props: RenderProps) {
  const root: Root = createRoot(el);
  root.render(
    <Player
      component={PlanVideo as unknown as React.FC<Record<string, unknown>>}
      inputProps={props as unknown as Record<string, unknown>}
      durationInFrames={props.durationInFrames}
      fps={props.fps}
      compositionWidth={props.canvas[0]}
      compositionHeight={props.canvas[1]}
      controls
      style={{ width: '100%', height: '100%' }}
      acknowledgeRemotionLicense
    />,
  );
  return () => root.unmount();
}

(window as unknown as { PlanPlayer: unknown }).PlanPlayer = { mount };
