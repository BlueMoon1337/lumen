/**
 * How loud a media element plays: by its own volume, until the capture takes its sound into
 * Lumen's audio graph (for good: the browser allows that once), and by a gain there from then on.
 * On Windows the web view applies an element's volume to what it gives the graph, on a Mac it
 * doesn't, so with the element's turned down as well, every fade was made twice on Windows.
 */
const taken = new WeakMap<HTMLMediaElement, { gain: GainNode; level: number }>();

export const volumeOf = (el: HTMLMediaElement): number => taken.get(el)?.level ?? el.volume;

export function setVolume(el: HTMLMediaElement, level: number) {
  const t = taken.get(el);
  if (!t) {
    el.volume = level;
    return;
  }
  t.level = level;
  t.gain.gain.value = el.muted ? 0 : level;
}

/** From now on the element's volume is this gain's, starting where the element's was. */
export function takeVolume(el: HTMLMediaElement, gain: GainNode) {
  const t = { gain, level: volumeOf(el) };
  taken.set(el, t);
  const follow = () => (gain.gain.value = el.muted ? 0 : t.level);
  follow();
  el.addEventListener('volumechange', follow);
  el.volume = 1;
}
