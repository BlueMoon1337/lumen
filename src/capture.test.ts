import { afterEach, describe, expect, it, vi } from 'vitest';
import { Fader, ScreenRenderer, startCapture, stopCapture, useCapture, Visibility } from './capture';
import { buildFrame } from './frame';
import { setLiveVideoElement } from './liveVideo';
import { useNotices } from './notices';
import { useStore } from './store';
import type { OutputFrame } from './types';

vi.mock('./media', async (original) => ({
  ...(await original<typeof import('./media')>()),
  loadMedia: async () => ({ isVideo: true, url: 'blob:clip' }),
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
