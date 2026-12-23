import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopBridge, DesktopOutputRequest } from './outputs';
import type { DetectedDisplay } from './screens';

const laptop: DetectedDisplay = { id: 1, label: 'Built-in', width: 1512, height: 982, internal: true, primary: true, current: true };
const projector: DetectedDisplay = { id: 9, label: 'EPSON PJ', width: 1280, height: 800, internal: false, primary: false, current: false };

let plug: (displays: DetectedDisplay[]) => void;
let sent: DesktopOutputRequest[][];
let stop: () => void;

/** The desktop app started with these displays connected, over a stand-in for its Rust half. */
async function start(displays: DetectedDisplay[]) {
  vi.resetModules();
  sent = [];
  const bridge: Partial<DesktopBridge> = {
    getDisplays: async () => displays,
    onDisplaysChanged: (cb) => ((plug = cb), () => {}),
    onOutputsChanged: () => () => {},
    setOutputs: async (outputs) => void sent.push(outputs),
  };
  vi.stubGlobal('window', { lumenDesktop: bridge });
  const outputs = await import('./outputs');
  const { useStore } = await import('./store');
  stop = outputs.startScreenManager();
  await vi.waitFor(() => expect(outputs.useDisplays.getState().displays).toEqual(displays));
  await Promise.resolve();
  return { ...outputs, store: () => useStore.getState() };
}

/** The outputs showing: the display each is on, or "window". */
const showing = () => sent.at(-1)!.map((o) => o.displayId ?? 'window');

beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => {
  stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a projector unplugged in the desktop app', () => {
  it('leaves nothing over the controls, and its output comes back with it', async () => {
    const { useDisplays } = await start([laptop, projector]);
    await vi.waitFor(() => expect(showing()).toEqual([9]));
    plug([laptop]);
    expect(showing()).toEqual([]);
    expect(useDisplays.getState().waiting).toHaveLength(1);
    // The list may change again meanwhile, with the display still out.
    plug([{ ...laptop, width: 1920 }]);
    expect(showing()).toEqual([]);
    plug([laptop, projector]);
    expect(showing()).toEqual([9]);
    expect(useDisplays.getState().waiting).toEqual([]);
  });

  it('opens it as a window when asked to: clicking Audience, or turning it off and on', async () => {
    const { reopenOutputs, setScreensEnabled } = await start([laptop, projector]);
    await vi.waitFor(() => expect(showing()).toEqual([9]));
    plug([laptop]);
    reopenOutputs();
    expect(showing()).toEqual(['window']);
    plug([laptop, projector]);
    plug([laptop]);
    expect(showing()).toEqual([]);
    setScreensEnabled('audience', false);
    setScreensEnabled('audience', true);
    expect(showing()).toEqual(['window']);
  });

  it('still opens a window for a screen turned on with no display to go to', async () => {
    const { setScreensEnabled } = await start([laptop]);
    setScreensEnabled('audience', true);
    expect(showing()).toEqual(['window']);
    plug([laptop, projector]);
    expect(showing()).toEqual([9]);
  });
});
