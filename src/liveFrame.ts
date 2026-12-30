import { create } from 'zustand';
import { useVideoClock } from './components/MediaClock';
import { buildFrame } from './frame';
import { mediaChangeListeners, type MediaChange } from './media';
import { startBroadcasting } from './sync';
import { useStore } from './store';
import type { OutputFrame } from './types';

/** The current output frame, for the operator's own monitors. */
export const useLiveFrame = create<{ frame: OutputFrame }>(() => ({ frame: buildFrame(useStore.getState()) }));

const currentFrame = (): OutputFrame => ({ ...buildFrame(useStore.getState()), videoClock: useVideoClock.getState() });

/** Makes the frame again, before anything has drawn or sent it: what was live has been put back (src/resume.ts). */
export const refreshFrame = () => useLiveFrame.setState({ frame: currentFrame() });

/** Keeps the local frame and every output window in step with the store. Returns a cleanup. */
export function startFrameSync(): () => void {
  const broadcaster = startBroadcasting(() => useLiveFrame.getState().frame);
  let last = '';
  const update = () => {
    const frame = currentFrame();
    const json = JSON.stringify(frame);
    if (json === last) return;
    last = json;
    useLiveFrame.setState({ frame });
    broadcaster.send(frame);
  };
  update();
  const unsubscribe = useStore.subscribe(update);
  const unsubscribeClock = useVideoClock.subscribe(update);
  const mediaChanged = (id: string, change: MediaChange) => void (change === 'gone' || broadcaster.mediaChanged(id));
  mediaChangeListeners.add(mediaChanged);
  return () => {
    unsubscribe();
    unsubscribeClock();
    mediaChangeListeners.delete(mediaChanged);
    broadcaster.close();
  };
}
