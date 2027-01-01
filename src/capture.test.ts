import { afterEach, describe, expect, it, vi } from 'vitest';
import { CAPTURE_ENCODINGS, Fader, screenBox, ScreenRenderer, startCapture, stopCapture, useCapture, Visibility } from './capture';
import { buildFrame } from './frame';
import { setLiveVideoElement } from './liveVideo';
import * as media from './media';
import { TestCanvas } from './metafile/testCanvas';
import { useNotices } from './notices';
import { useStore } from './store';
import type { OutputFrame } from './types';

vi.mock('./media', async (original) => ({
  ...(await original<typeof import('./media')>()),
  loadMedia: async () => ({ isVideo: true, whole: false, url: 'blob:clip' }),
}));

/** A stand-in for the browser's recorder: data is handed out by the test. */
class FakeRecorder {
  static last: FakeRecorder | null = null;
  static isTypeSupported = () => true;
  state = 'inactive';
  ondataavailable: ((e: { data: { size: number; arrayBuffer: () => Promise<ArrayBuffer> } }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor() {
    FakeRecorder.last = this;
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.onstop?.();
  }
}

/** A canvas whose drawing goes nowhere. */
const context = () => new Proxy({} as Record<string | symbol, unknown>, { get: (t, k) => (k in t ? t[k] : () => ({ addColorStop() {} })) });
const canvas = () => ({ width: 0, height: 0, style: {}, getContext: context, captureStream: () => ({ addTrack() {} }), remove() {} });

describe('Screens ▸ Start Capture', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says the recording stopped short, not that it was saved, when the file can’t be written', async () => {
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('document', { createElement: canvas, body: { append() {} } });
    vi.stubGlobal('window', {
      setInterval,
      clearInterval,
      lumenDesktop: {
        captureOpen: async () => '/Users/me/Movies/Lumen Capture.mp4',
        captureWrite: async () => {
          throw new Error('The disk is full.');
        },
        captureClose: async () => {},
      },
    });
    useNotices.setState({ notices: [] });
    expect(await startCapture()).toBe(true);
    FakeRecorder.last!.ondataavailable!({ data: { size: 3, arrayBuffer: async () => new ArrayBuffer(3) } });
    await vi.waitFor(() => expect(useCapture.getState().recording).toBe(false));
    expect(useNotices.getState().notices.map((n) => [n.kind, n.text])).toEqual([
      ['error', 'The capture stopped: The disk is full.'],
      ['info', 'What was recorded before it stopped is in /Users/me/Movies/Lumen Capture.mp4'],
    ]);
  });
});

describe('finishing a capture', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says so when the file can’t be finished, rather than that it was saved', async () => {
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('document', { createElement: canvas, body: { append() {} } });
    vi.stubGlobal('window', {
      setInterval,
      clearInterval,
      lumenDesktop: {
        captureOpen: async () => '/Volumes/Backup/Lumen Capture.mp4',
        captureWrite: async () => {},
        captureClose: async () => {
          throw new Error('The drive was disconnected.');
        },
      },
    });
    useNotices.setState({ notices: [] });
    expect(await startCapture()).toBe(true);
    await stopCapture();
    expect(useNotices.getState().notices.map((n) => [n.kind, n.text])).toEqual([
      ['error', 'The capture couldn’t be finished: The drive was disconnected.'],
      ['info', 'What was recorded before it stopped is in /Volumes/Backup/Lumen Capture.mp4'],
    ]);
  });
});

describe('a capture’s first frames', () => {
  const ctx = { globalAlpha: 1 } as unknown as CanvasRenderingContext2D;
  const shows = (key: string, drawn: string[]) => ({
    key,
    draw: (c: CanvasRenderingContext2D) => void drawn.push(`${key} ${c.globalAlpha}`),
  });

  it('show what’s up as it is, and only fade what changes after', () => {
    const drawn: string[] = [];
    const layer = new Fader();
    layer.set(shows('song', drawn), 500, 1000);
    layer.draw(ctx, 1000, 1);
    layer.set(shows('verse', drawn), 500, 2000);
    layer.draw(ctx, 2250, 1);
    expect(drawn).toEqual(['song 1', 'song 0.5', 'verse 0.5']);
  });

  it('leave out a layer the look hides from the start, and ease it back when it’s shown', () => {
    const v = new Visibility();
    expect(v.step(false, 500, 1000)).toBe(0);
    expect(v.step(true, 500, 1250)).toBe(0.5);
  });
});

/** A stand-in for a video element: it plays, pauses and seeks. */
class FakeVideo {
  currentTime = 0;
  paused = true;
  readyState = 4;
  videoWidth = 1920;
  videoHeight = 1080;
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  removeAttribute() {}
  load() {}
}

describe('a GIF in a capture', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** What a capture of `frame`, 1920 × 1080 or another size, shows, with every picture a red one of this size. */
  const shown = async (
    frame: Partial<OutputFrame>,
    whole: boolean,
    width: number,
    height: number,
    screenId?: string,
    size: [number, number] = [1920, 1080],
  ) => {
    vi.stubGlobal('HTMLVideoElement', class {});
    vi.stubGlobal('HTMLImageElement', class {});
    vi.stubGlobal('document', { createElement: () => new TestCanvas() });
    vi.stubGlobal('createImageBitmap', async () => ({ width, height, dot: () => [255, 0, 0, 255] }));
    vi.spyOn(media, 'loadMedia').mockResolvedValue({ url: 'blob:picture', isVideo: false, whole });
    vi.spyOn(media, 'getMediaBlob').mockResolvedValue(new Blob(['picture'], { type: 'image/gif' }));
    const renderer = new ScreenRenderer(...size, () => screenId);
    const all = { ...buildFrame(useStore.getState()), ...frame };
    renderer.draw(all);
    await new Promise((r) => setTimeout(r, 0));
    renderer.draw(all);
    const canvas = renderer.canvas as unknown as TestCanvas;
    return (x: number, y: number) => canvas.dot(x, y).slice(0, 3).join();
  };
  const [RED, BLACK, BLUE] = ['255,0,0', '0,0,0', '0,0,255'];
  const gif = { key: 'gif', kind: 'media', mediaId: 'gif' } as const;

  it('is whole, as large as fits, where another picture fills the screen', async () => {
    const square = await shown({ background: gif }, true, 500, 500);
    // 1080 across, in the middle: from 420 to 1500.
    expect([square(415, 540), square(425, 5), square(1495, 1075), square(1505, 540)]).toEqual([BLACK, RED, RED, BLACK]);
    const wide = await shown({ background: gif }, true, 400, 100);
    // 480 down the middle: from 300 to 780.
    expect([wide(960, 295), wide(5, 305), wide(1915, 775), wide(960, 785)]).toEqual([BLACK, RED, RED, BLACK]);
    const photo = await shown({ background: gif }, false, 500, 500);
    expect([photo(5, 540), photo(1915, 5)]).toEqual([RED, RED]);
  });

  it('and any picture stays within the screen in a capture of another shape', async () => {
    // The screen's 450 down the middle of 800: from 175 to 625.
    for (const whole of [true, false]) {
      const tall = await shown({ background: gif }, whole, 300, 900, undefined, [800, 800]);
      expect([tall(400, 170), tall(400, 180), tall(400, 620), tall(400, 630)]).toEqual([BLACK, RED, RED, BLACK]);
      expect(tall(5, 400)).toBe(whole ? BLACK : RED);
    }
  });

  it('hides what’s behind it at its sides too, with the screen’s color', async () => {
    const screens = useStore.getState().screens;
    const blue = { ...screens, screens: screens.screens.map((sc) => ({ ...sc, screenColor: '#0000ff' })) };
    const id = blue.screens[0].id;
    const theme = buildFrame(useStore.getState()).slide?.theme ?? useStore.getState().themes[0];
    const announcement = { key: 'a', text: '', theme, background: gif };
    // Over a white slide background.
    const white = { key: 'white', kind: 'color', color: '#ffffff' } as const;
    const over = await shown({ screens: blue, background: white, announcement }, true, 500, 500, id);
    expect([over(100, 540), over(960, 540), over(1800, 540)]).toEqual([BLUE, RED, BLUE]);
    const wide = await shown({ screens: blue, background: white, announcement }, true, 400, 100, id);
    expect([wide(960, 100), wide(960, 540), wide(960, 1000)]).toEqual([BLUE, RED, BLUE]);
    // The logo is on black, whatever the screen's color.
    const logo = await shown({ screens: blue, background: white, logoMediaId: 'gif' }, true, 500, 500, id);
    expect([logo(100, 540), logo(960, 540), logo(1800, 540)]).toEqual([BLACK, RED, BLACK]);
  });
});

describe('a capture of another shape', () => {
  it('has the whole screen in the middle, and isn’t stretched', () => {
    // Upright for a phone, square, 4:3, and wider than the screen.
    expect(screenBox(1080, 1920)).toEqual({ x: 0, y: 656, w: 1080, h: 608 });
    expect(screenBox(1080, 1080)).toEqual({ x: 0, y: 236, w: 1080, h: 608 });
    expect(screenBox(1024, 768)).toEqual({ x: 0, y: 96, w: 1024, h: 576 });
    expect(screenBox(2560, 1080)).toEqual({ x: 320, y: 0, w: 1920, h: 1080 });
  });

  it('is filled by the screen in the usual sizes, all of them 16:9 to a dot or two', () => {
    for (const { width, height } of CAPTURE_ENCODINGS) expect(screenBox(width, height)).toEqual({ x: 0, y: 0, w: width, h: height });
    expect(screenBox(1366, 768)).toEqual({ x: 0, y: 0, w: 1366, h: 768 });
  });
});

describe('the live video in a capture', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setLiveVideoElement(null);
  });

  it('keeps the screens’ time: where it is, and whether it’s playing', async () => {
    vi.stubGlobal('HTMLVideoElement', FakeVideo);
    vi.stubGlobal('document', { createElement: (tag: string) => (tag === 'video' ? new FakeVideo() : canvas()) });
    useStore.setState((s) => ({ live: { ...s.live, mediaId: 'clip' } }));
    // The operator window's clock of the video, 95 seconds in.
    const clock = Object.assign(new FakeVideo(), { currentTime: 95, paused: false });
    setLiveVideoElement(clock as unknown as HTMLMediaElement);
    const frame: OutputFrame = {
      ...buildFrame(useStore.getState()),
      background: { key: 'clip', kind: 'media', mediaId: 'clip', live: true },
    };
    const renderer = new ScreenRenderer(1280, 720, () => undefined);
    renderer.draw(frame);
    await new Promise((r) => setTimeout(r, 0));
    renderer.draw(frame);
    const copy = (renderer as unknown as { media: Map<string, FakeVideo> }).media.get('clip')!;
    expect([copy.currentTime, copy.paused]).toEqual([95, false]);
    // Paused, and moved back to the start, on the screens.
    Object.assign(clock, { currentTime: 0, paused: true });
    renderer.draw(frame);
    expect([copy.currentTime, copy.paused]).toEqual([0, true]);
  });

  it('stops when the capture does', async () => {
    vi.stubGlobal('HTMLVideoElement', FakeVideo);
    vi.stubGlobal('document', { createElement: (tag: string) => (tag === 'video' ? new FakeVideo() : canvas()) });
    const frame: OutputFrame = { ...buildFrame(useStore.getState()), background: { key: 'clip', kind: 'media', mediaId: 'clip' } };
    const renderer = new ScreenRenderer(1280, 720, () => undefined);
    renderer.draw(frame);
    await new Promise((r) => setTimeout(r, 0));
    const copy = (renderer as unknown as { media: Map<string, FakeVideo> }).media.get('clip')!;
    expect(copy.paused).toBe(false);
    renderer.dispose();
    expect(copy.paused).toBe(true);
  });
});

describe('the words in a capture', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('are drawn once for each slide, and take no more room than what’s on the screen needs', () => {
    const made: ReturnType<typeof canvas>[] = [];
    vi.stubGlobal('document', { createElement: () => (made.push(canvas()), made.at(-1)) });
    const renderer = new ScreenRenderer(1920, 1080, () => undefined);
    const theme = useStore.getState().themes[0];
    const words = (key: string) => ({ key, text: key, theme });
    const base = { ...buildFrame(useStore.getState()), fadeMs: 400 };
    /** Those with anything on them, but for the capture itself. */
    const pictures = () => made.slice(1).filter((c) => c.width).length;
    made.splice(1);
    const most = [0];
    for (let i = 0; i < 30; i++) {
      // A new slide each second, and a new announcement every three, a frame drawn every tenth of one.
      const frame = { ...base, slide: words(`slide ${i}`), announcement: words(`news ${Math.floor(i / 3)}`) } as OutputFrame;
      for (let tenth = 0; tenth < 10; tenth++) {
        renderer.draw(frame, 1000 + i * 1000 + tenth * 100);
        most.push(pictures());
      }
    }
    expect(Math.max(...most)).toBe(4);
    // One picture for each slide and each announcement, not one for each frame.
    expect(made.length - 1).toBe(40);
    renderer.dispose();
    expect(pictures()).toBe(0);
  });
});
