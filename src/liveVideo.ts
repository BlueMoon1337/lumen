/**
 * The operator window's copy of the video on the Media layer (src/components/MediaClock.tsx), which
 * keeps its time. Kept apart from the store so output windows can ask too: they have none.
 */
let liveVideo: HTMLMediaElement | null = null;
export const liveVideoElement = () => liveVideo;
export const setLiveVideoElement = (v: HTMLMediaElement | null) => {
  liveVideo = v;
};
