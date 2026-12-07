import { afterEach, describe, expect, it, vi } from 'vitest';
import { startCapture, useCapture } from './capture';
import { useNotices } from './notices';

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
