/**
 * Track lengths for the Audio tab's lists (the Audio Library, playlists and Up Next), read from
 * the tracks' files a couple at a time.
 */

/** Track lengths found, by the file's address (a file reconnected or replaced in Finder has a new one). */
const lengths = new Map<string, number>();
/** The rows waiting for each track's length. */
const waiting = new Map<string, Set<(seconds: number) => void>>();
/** Tracks still to measure, in turn. */
const toMeasure: string[] = [];
/**
 * Tracks just asked for: they go ahead of the rest, in the order they were asked (the order the
 * rows are shown in), so the rows just opened (Up Next's "Show more") don't wait for a long list.
 */
let fresh: string[] = [];
let measuring = 0;
/** How many tracks are measured at once. */
const AT_ONCE = 2;

/**
 * Reads a track's length from its file, then lets go of it. A player left holding its file kept
 * its connection to Lumen's media server open, and macOS's web view opens only six to it: the
 * tracks after the first few in a list never got a length (and the next song could wait too).
 */
function readLength(url: string): Promise<number> {
  return new Promise((resolve) => {
    const a = new Audio();
    const done = (seconds: number) => {
      clearTimeout(timer);
      a.onloadedmetadata = a.ondurationchange = a.onerror = null;
      a.removeAttribute('src');
      a.load();
      resolve(Number.isFinite(seconds) && seconds > 0 ? seconds : 0);
    };
    // A file that never answers doesn't hold its turn for good.
    const timer = setTimeout(() => done(0), 15000);
    a.preload = 'metadata';
    a.onloadedmetadata = () => {
      if (Number.isFinite(a.duration)) return done(a.duration);
      // Some files (a WebM without its length up front) say "Infinity" until asked for their end.
      a.ondurationchange = () => Number.isFinite(a.duration) && done(a.duration);
      a.currentTime = 1e9;
    };
    a.onerror = () => done(0);
    a.src = url;
  });
}

function putFirst() {
  const first = fresh;
  fresh = [];
  const rest = toMeasure.filter((url) => !first.includes(url));
  toMeasure.splice(0, toMeasure.length, ...first, ...rest);
  measureNext();
}

function measureNext() {
  while (measuring < AT_ONCE && toMeasure.length) {
    const url = toMeasure.shift()!;
    // Its rows are gone (scrolled away, the list closed): measured when they're back.
    if (!waiting.get(url)?.size) {
      waiting.delete(url);
      continue;
    }
    measuring++;
    void readLength(url).then((seconds) => {
      measuring--;
      // One that couldn't be read is tried again the next time it's shown.
      if (seconds > 0) lengths.set(url, seconds);
      const rows = waiting.get(url);
      waiting.delete(url);
      rows?.forEach((show) => show(seconds));
      measureNext();
    });
  }
}

/** Asks for a track's length, shown with `show` once it's known; gives the way to stop waiting. */
export function askLength(url: string, show: (seconds: number) => void): () => void {
  const known = lengths.get(url);
  if (known !== undefined) {
    show(known);
    return () => {};
  }
  let rows = waiting.get(url);
  if (!rows) waiting.set(url, (rows = new Set()));
  rows.add(show);
  // Not being measured already: to the front of the line.
  if ((rows.size === 1 || toMeasure.includes(url)) && !fresh.includes(url)) {
    if (!fresh.length) queueMicrotask(putFirst);
    fresh.push(url);
  }
  return () => {
    rows.delete(show);
  };
}

/** A track's length if it's been read (0 if not). */
export const knownLength = (url: string | undefined) => (url && lengths.get(url)) || 0;
