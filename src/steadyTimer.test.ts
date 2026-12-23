import { afterEach, beforeEach, expect, test, vi } from 'vitest';

type Told = [number, number?];
let hidden = false;
let listeners: (() => void)[] = [];
let workers: FakeWorker[] = [];

/** Stands in for the worker: keeps what it's told, and ticks when the test says so. */
class FakeWorker {
  told: Told[] = [];
  onmessage: ((e: { data: number }) => void) | null = null;
  constructor() {
    workers.push(this);
  }
  postMessage(data: Told) {
    this.told.push(data);
  }
  tick(id: number) {
    this.onmessage?.({ data: id });
  }
}

const show = (visible: boolean) => {
  hidden = !visible;
  listeners.forEach((l) => l());
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  hidden = false;
  listeners = [];
  workers = [];
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('document', {
    get hidden() {
      return hidden;
    },
    addEventListener: (_: string, l: () => void) => void listeners.push(l),
    removeEventListener: (_: string, l: () => void) => void (listeners = listeners.filter((x) => x !== l)),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('a steady timer is an ordinary one while the window shows', async () => {
  const { every } = await import('./steadyTimer');
  const fn = vi.fn();
  const stop = every(50, fn);
  vi.advanceTimersByTime(200);
  expect(fn).toHaveBeenCalledTimes(4);
  expect(workers).toHaveLength(0);
  stop();
  vi.advanceTimersByTime(200);
  expect(fn).toHaveBeenCalledTimes(4);
  expect(listeners).toHaveLength(0);
});

test('a covered window’s timers are ticked by a worker, until it shows again', async () => {
  const { every } = await import('./steadyTimer');
  const fn = vi.fn();
  const stop = every(50, fn);
  show(false);
  expect(workers).toHaveLength(1);
  expect(workers[0].told).toEqual([[1, 50]]);
  workers[0].tick(1);
  expect(fn).toHaveBeenCalledTimes(1);
  // Told the tick was taken, so the next one may come.
  expect(workers[0].told.at(-1)).toEqual([1]);
  // One started while it's covered is ticked too.
  const late = vi.fn();
  const stopLate = every(100, late);
  expect(workers[0].told.at(-1)).toEqual([2, 100]);
  workers[0].tick(2);
  expect(late).toHaveBeenCalledTimes(1);
  show(true);
  expect(workers[0].told.slice(-2)).toEqual([
    [1, 0],
    [2, 0],
  ]);
  stop();
  stopLate();
  workers[0].tick(1);
  expect(fn).toHaveBeenCalledTimes(1);
  expect(listeners).toHaveLength(0);
});

test('a timer stopped by its own tick stays stopped', async () => {
  const { every } = await import('./steadyTimer');
  show(false);
  const fn = vi.fn(() => stop());
  const stop = every(30, fn);
  workers[0].tick(1);
  workers[0].tick(1);
  vi.advanceTimersByTime(300);
  expect(fn).toHaveBeenCalledTimes(1);
  expect(workers[0].told).toContainEqual([1, 0]);
});

test('something due once keeps its time when the window is covered meanwhile', async () => {
  const { after } = await import('./steadyTimer');
  const fn = vi.fn();
  after(5000, fn);
  vi.advanceTimersByTime(2000);
  show(false);
  expect(workers[0].told).toEqual([[1, 3000]]);
  workers[0].tick(1);
  expect(fn).toHaveBeenCalledTimes(1);
  // The page's own late one (and any other tick) finds it done.
  workers[0].tick(1);
  vi.advanceTimersByTime(20_000);
  expect(fn).toHaveBeenCalledTimes(1);
  expect(listeners).toHaveLength(0);
});

test('something due once runs once, or not at all when it’s called off', async () => {
  const { after } = await import('./steadyTimer');
  const fn = vi.fn();
  after(100, fn);
  const off = vi.fn();
  after(100, off)();
  vi.advanceTimersByTime(1000);
  expect(fn).toHaveBeenCalledTimes(1);
  expect(off).not.toHaveBeenCalled();
});

test('without workers, a covered window’s timers go on at the browser’s pace', async () => {
  vi.stubGlobal('Worker', undefined);
  const { every } = await import('./steadyTimer');
  show(false);
  const fn = vi.fn();
  const stop = every(50, fn);
  vi.advanceTimersByTime(100);
  expect(fn).toHaveBeenCalledTimes(2);
  stop();
});
