/**
 * Timers that keep their pace while Lumen's window is covered, minimized or on another desktop. A
 * web view slows a page's own to one a second there: a recording got one picture a second, music
 * faded in steps, and timed slides came late. A worker's aren't slowed, so one ticks for them
 * meanwhile.
 */

/** Ticks each timer it's told of ([id, ms]) until told [id, 0]; one tick at a time, so a busy page isn't flooded with them. */
const WORKER = `
const timers = new Map(), waiting = new Set();
onmessage = ({ data: [id, ms] }) => {
  waiting.delete(id);
  if (ms === undefined) return;
  clearInterval(timers.get(id));
  timers.delete(id);
  if (ms) timers.set(id, setInterval(() => waiting.has(id) || (waiting.add(id), postMessage(id)), ms));
};`;

/** `due`: when a timer that runs once does. */
const running = new Map<number, { ms: number; due?: number; fn: () => void }>();
let last = 0;
let worker: Worker | null | undefined;
/** (Tests have no page.) */
const page = typeof document === 'undefined' ? null : document;

/** The worker, made the first time the window is hidden with something running; null where there can't be one. */
function ticker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    const made = new Worker(URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' })));
    made.onmessage = ({ data: id }: MessageEvent<number>) => {
      running.get(id)?.fn();
      made.postMessage([id]);
    };
    worker = made;
  } catch {
    worker = null;
  }
  return worker;
}

const follow = (id: number, ms: number, due = performance.now() + ms) =>
  page?.hidden && ticker()?.postMessage([id, Math.max(1, Math.round(due - performance.now()))]);
const onVisibility = () => {
  if (page?.hidden) running.forEach(({ ms, due }, id) => follow(id, ms, due));
  else if (worker) for (const id of running.keys()) worker.postMessage([id, 0]);
};

function start(ms: number, fn: () => void, due?: number): () => void {
  const timer = setInterval(fn, ms);
  const id = ++last;
  if (!running.size) page?.addEventListener('visibilitychange', onVisibility);
  running.set(id, { ms, due, fn });
  follow(id, ms, due);
  return () => {
    clearInterval(timer);
    if (!running.delete(id)) return;
    worker?.postMessage([id, 0]);
    if (!running.size) page?.removeEventListener('visibilitychange', onVisibility);
  };
}

/** Runs `fn` every `ms` until the function it returns is called. (Hidden, the page's own slow ticks come as well.) */
export const every = (ms: number, fn: () => void) => start(ms, fn);

/** Runs `fn` once, `ms` from now, unless the function it returns is called first. */
export function after(ms: number, fn: () => void): () => void {
  const stop = start(
    ms,
    () => {
      stop();
      fn();
    },
    performance.now() + ms,
  );
  return stop;
}
