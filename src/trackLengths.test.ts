import { afterEach, describe, expect, it, vi } from 'vitest';
import { askLength, knownLength } from './trackLengths';

/** A stand-in for the web view's player: it holds its file open until it's let go of. */
class FakeAudio {
  static open = new Set<FakeAudio>();
  static most = 0;
  static lengths: Record<string, number> = {};
  static asked: string[] = [];
  preload = '';
  duration = NaN;
  currentTime = 0;
  onloadedmetadata: (() => void) | null = null;
  ondurationchange: (() => void) | null = null;
  onerror: (() => void) | null = null;
  #src = '';
  get src() {
    return this.#src;
  }
  set src(url: string) {
    this.#src = url;
    FakeAudio.asked.push(url);
    FakeAudio.open.add(this);
    FakeAudio.most = Math.max(FakeAudio.most, FakeAudio.open.size);
    setTimeout(() => {
      if (this.#src !== url) return;
      const seconds = FakeAudio.lengths[url];
      if (seconds === undefined) return this.onerror?.();
      this.duration = seconds;
      this.onloadedmetadata?.();
    }, 5);
  }
  removeAttribute(name: string) {
    if (name === 'src') this.#src = '';
  }
  load() {
    if (!this.#src) FakeAudio.open.delete(this);
  }
}

const url = (n: number) => `http://127.0.0.1:1/k/Media/Audio/track${n}.mp3`;

afterEach(() => vi.unstubAllGlobals());

describe('track lengths', () => {
  it('reads every track in a long list, two files at a time, letting go of each', async () => {
    vi.stubGlobal('Audio', FakeAudio);
    for (let n = 0; n < 13; n++) FakeAudio.lengths[url(n)] = 60 + n;
    const shown: Record<string, number> = {};
    await Promise.all(
      Array.from({ length: 13 }, (_, n) => new Promise<void>((done) => askLength(url(n), (s) => ((shown[url(n)] = s), done())))),
    );
    expect(Object.keys(shown)).toHaveLength(13);
    expect(shown[url(12)]).toBe(72);
    expect(FakeAudio.most).toBeLessThanOrEqual(2);
    expect(FakeAudio.open.size).toBe(0);
    expect(knownLength(url(3))).toBe(63);
  });

  it('skips the rows no longer shown, and tries a file that couldn’t be read again later', async () => {
    vi.stubGlobal('Audio', FakeAudio);
    const gone = vi.fn();
    const stop = askLength(url(100), gone);
    stop();
    // Not in FakeAudio.lengths: it errors.
    const first = await new Promise<number>((done) => askLength(url(101), done));
    expect(first).toBe(0);
    expect(knownLength(url(101))).toBe(0);
    FakeAudio.lengths[url(101)] = 200;
    expect(await new Promise<number>((done) => askLength(url(101), done))).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(gone).not.toHaveBeenCalled();
    expect(FakeAudio.open.size).toBe(0);
  });

  it('measures the rows just shown first, in the order they’re shown', async () => {
    vi.stubGlobal('Audio', FakeAudio);
    FakeAudio.asked = [];
    const list = [200, 201, 202, 203, 204, 205];
    for (const n of [...list, 300, 301]) FakeAudio.lengths[url(n)] = n;
    const all = list.map((n) => new Promise((done) => askLength(url(n), done)));
    // Opened a moment later ("Show more"), while the list is still being measured.
    await new Promise((r) => setTimeout(r, 1));
    const later = [300, 301].map((n) => new Promise((done) => askLength(url(n), done)));
    await Promise.all([...all, ...later]);
    expect(FakeAudio.asked).toEqual([200, 201, 300, 301, 202, 203, 204, 205].map(url));
  });
});
