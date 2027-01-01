/**
 * The operator window's copy of the video on the Media layer (src/components/MediaClock.tsx), which
 * keeps its time. Kept apart from the store so output windows can ask too: they have none.
 */
let liveVideo: HTMLMediaElement | null = null;
export const liveVideoElement = () => liveVideo;
export const setLiveVideoElement = (v: HTMLMediaElement | null) => {
  liveVideo = v;
};

/** Moves a copy of the live video. One that had played to its end had stopped there: it plays on from the new place. */
export function seekTo(v: HTMLMediaElement, seconds: number, paused: boolean) {
  v.currentTime = seconds;
  // (At its very end, playing would start it over.)
  if (!paused && v.paused && seconds < v.duration) void v.play().catch(() => {});
}
