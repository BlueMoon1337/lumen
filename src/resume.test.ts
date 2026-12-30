import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppState } from './store';

// The web view's storages, which node doesn't have, before the store looks for them. The library and
// what's live outlast a page; the rest of the modules start afresh with each.
const { library, session, navigation } = vi.hoisted(() => {
  const storage = () => {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    };
  };
  return { library: storage(), session: storage(), navigation: { type: 'navigate' } };
});

const HOUR = 3_600_000;
const START = 1_800_000_000_000;
const closed = vi.fn();

/** A page of Lumen's window: loaded afresh, it goes on from what the one before it kept. */
async function page({ desktop = true } = {}) {
  vi.resetModules();
  vi.stubGlobal('localStorage', library);
  vi.stubGlobal('sessionStorage', session);
  const events = { addEventListener: () => {}, removeEventListener: () => {} };
  vi.stubGlobal('window', { ...events, ...(desktop && { lumenDesktop: { captureClose: async () => closed() } }) });
  vi.stubGlobal('performance', { now: () => Date.now(), getEntriesByType: () => [navigation] });
  // One at a time: they import each other.
  const { useStore } = await import('./store');
  const { useVideoClock, useMediaStatus, videoPlace } = await import('./components/MediaClock');
  const { useAudioStatus } = await import('./components/AudioPlayer');
  const { useLiveFrame } = await import('./liveFrame');
  const { useCapture } = await import('./capture');
  const { useDisplays, useWindowedOutputs, openWindowedOutput } = await import('./outputs');
  const { useNotices } = await import('./notices');
  const { buildFrame } = await import('./frame');
  const { resume, startKeeping, forgetLive } = await import('./resume');
  resume();
  // What the screens would be sent first.
  const frame = useLiveFrame.getState().frame;
  const stop = startKeeping();
  return {
    s: () => useStore.getState(),
    set: (state: Partial<AppState>) => useStore.setState(state),
    ...{ useVideoClock, useMediaStatus, useAudioStatus, useCapture, useDisplays, useWindowedOutputs },
    ...{ videoPlace, openWindowedOutput, buildFrame, forgetLive, frame },
    notices: () => useNotices.getState().notices.map((n) => n.text),
    /** The page is gone, as in a crash: nothing more is kept. */
    gone: stop,
  };
}

/** A song with a chorus sung twice, and its id. */
function song(s: AppState) {
  const id = s.createPresentation({ title: 'Song' });
  s.setPresentationText(id, '[Verse]\nOne\n\nTwo\n\n[Chorus]\nThree');
  return id;
}
const item = (id: string, kind: 'video' | 'audio' | 'image') => ({ id, kind, name: id, mime: '', size: 1, addedAt: 0 });

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  library.map.clear();
  session.map.clear();
  navigation.type = 'navigate';
  closed.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Lumen’s window starting again', () => {
  it('opens with nothing live, the first time', async () => {
    const p = await page();
    expect(p.frame.slide).toBeNull();
    expect(p.notices()).toEqual([]);
  });

  it('sends the screens just what they had', async () => {
    let p = await page();
    const id = song(p.s());
    p.set({ media: [item('loop', 'video'), item('track', 'audio')] as AppState['media'] });
    p.s().select(id);
    p.s().goLive(id, 1);
    p.s().setLiveMedia('loop');
    p.s().restartMedia();
    p.s().seekMedia(4);
    p.s().setStageMessage('Two minutes');
    p.useMediaStatus.setState({ time: 4, duration: 60 });
    p.useVideoClock.setState({ endsAt: START + 56_000, remainingMs: null, endedAt: null });
    await vi.advanceTimersByTimeAsync(1000);
    const { live } = p.s();
    const before = JSON.stringify({ ...p.buildFrame(p.s()), videoClock: p.useVideoClock.getState() });
    p.gone();

    p = await page();
    expect(JSON.stringify(p.frame)).toBe(before);
    expect(p.frame.slide?.text).toBe('Two');
    expect(p.s().live).toEqual(live);
    expect(p.s().selectedPresentationId).toBe(id);
    expect(p.notices()).toEqual(['Lumen’s window had to start again. Your screens kept going.']);
  });

  it('goes on with the music where it was, and not with the next track partway through', async () => {
    let p = await page();
    p.set({ media: [item('one', 'audio'), item('two', 'audio')] as AppState['media'] });
    p.s().playAudio('one', null);
    p.useAudioStatus.setState({ time: 61.4, duration: 200 });
    // About once a second is enough.
    p.useAudioStatus.setState({ time: 61.9 });
    await vi.advanceTimersByTimeAsync(1000);
    p.gone();

    p = await page();
    expect(p.s().live.audioId).toBe('one');
    expect(p.useAudioStatus.getState().time).toBe(61.4);
    expect(p.notices()).toEqual(['Lumen’s window had to start again.']);
    // Again before it had begun to play.
    vi.advanceTimersByTime(HOUR);
    p.gone();
    p = await page();
    expect(p.useAudioStatus.getState().time).toBe(61.4);
    // The next one had only just been started.
    p.s().playAudio('two', null);
    vi.advanceTimersByTime(HOUR);
    p.gone();
    p = await page();
    expect(p.s().live.audioId).toBe('two');
    expect(p.useAudioStatus.getState().time).toBe(0);
  });

  it('keeps a countdown running, and ends one that ran out meanwhile', async () => {
    let p = await page();
    p.s().setTimer({ durationMs: 60_000 });
    p.s().startTimer();
    await vi.advanceTimersByTimeAsync(20_000);
    p.gone();
    p = await page();
    expect(p.s().timer).toMatchObject({ running: true, endsAt: START + 60_000 });
    await vi.advanceTimersByTimeAsync(39_000);
    expect(p.s().timer.running).toBe(true);
    await vi.advanceTimersByTimeAsync(1100);
    expect(p.s().timer).toMatchObject({ running: false, remainingMs: 60_000 });
    expect(p.s().timer.endedAt).toBeGreaterThanOrEqual(START + 60_000);

    p.s().startTimer();
    await vi.advanceTimersByTimeAsync(1000);
    p.gone();
    vi.setSystemTime(Date.now() + HOUR);
    p = await page();
    await vi.advanceTimersByTimeAsync(1);
    expect(p.s().timer).toMatchObject({ running: false, remainingMs: 60_000 });
    expect(p.s().timer.endedAt).toBeGreaterThanOrEqual(Date.now() - 1);
  });

  it('is back in Show, or Bible, with what was selected', async () => {
    let p = await page();
    const id = song(p.s());
    p.set({ selectedPresentationId: id, mode: 'edit', liveTab: 'timers', showMediaBin: false, sidebar: 'library' });
    await vi.advanceTimersByTimeAsync(1000);
    p.gone();
    p = await page();
    expect(p.s()).toMatchObject({ selectedPresentationId: id, mode: 'show', liveTab: 'timers', showMediaBin: false, sidebar: 'library' });
    p.s().setUI({ mode: 'bible' });
    vi.advanceTimersByTime(HOUR);
    p.gone();
    p = await page();
    expect(p.s().mode).toBe('bible');
  });

  it('leaves out what the library no longer has', async () => {
    let p = await page();
    const id = song(p.s());
    p.set({ media: [item('loop', 'video')] as AppState['media'] });
    await vi.advanceTimersByTimeAsync(1000);
    // Put up, but not saved in the library before the page was gone.
    const saved = new Map(library.map);
    const other = song(p.s());
    p.s().select(other);
    p.s().goLive(other, 0);
    p.s().showOnStage(id, 9);
    p.set({
      media: [...p.s().media, item('new', 'image')] as AppState['media'],
      live: { ...p.s().live, mediaId: 'new', messageId: 'gone' },
    });
    p.gone();
    await vi.advanceTimersByTimeAsync(1000);
    library.map.clear();
    saved.forEach((v, k) => library.map.set(k, v));

    p = await page();
    expect(p.s().live).toMatchObject({ slide: null, stageSlide: null, mediaId: null, messageId: null });
    expect(p.s().selectedPresentationId).toBeNull();
    expect(p.notices()).toEqual(['Lumen’s window had to start again.']);
  });

  it('starts with nothing live when it has to start again right after', async () => {
    let p = await page();
    const id = song(p.s());
    p.s().goLive(id, 0);
    await vi.advanceTimersByTimeAsync(1000);
    p.gone();
    p = await page();
    expect(p.frame.slide?.text).toBe('One');
    // Not even once drawn: nothing was kept by this page.
    p.gone();
    vi.setSystemTime(Date.now() + 10_000);
    p = await page();
    expect(p.frame.slide).toBeNull();
    expect(p.notices()[0]).toContain('twice in a row');
    // Later on, it's as ever.
    p.s().goLive(id, 1);
    vi.setSystemTime(Date.now() + HOUR);
    p.gone();
    p = await page();
    expect(p.frame.slide?.text).toBe('Two');
  });

  it('starts afresh once the library is erased', async () => {
    let p = await page();
    p.s().goLive(song(p.s()), 0);
    await vi.advanceTimersByTimeAsync(1000);
    p.forgetLive();
    // Changes still coming as the page goes.
    p.s().clearAll();
    p.gone();
    p = await page();
    expect(p.frame.slide).toBeNull();
    expect(p.notices()).toEqual([]);
  });

  it('finishes the file being recorded to, and says where it is', async () => {
    let p = await page();
    p.useCapture.setState({ recording: true, file: '/Movies/Lumen Capture.mp4' });
    p.gone();
    p = await page();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(p.notices()).toEqual(['Lumen’s window had to start again. The recording stopped: what it had is in /Movies/Lumen Capture.mp4.']);
    // Done with, though its name is still there.
    p.useCapture.setState({ recording: false, file: '/Movies/Lumen Capture.mp4' });
    vi.advanceTimersByTime(HOUR);
    p.gone();
    p = await page();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('keeps windowed outputs open, and those waiting for their display waiting', async () => {
    let p = await page();
    song(p.s());
    const { id } = p.s().screens.screens[0];
    p.openWindowedOutput(id);
    p.openWindowedOutput(id);
    p.useDisplays.setState({ waiting: ['audience'] });
    p.gone();
    await vi.advanceTimersByTimeAsync(1000);
    p = await page();
    expect(p.useWindowedOutputs.getState().windows).toEqual([
      { key: 'windowed-1', screenId: id },
      { key: 'windowed-2', screenId: id },
    ]);
    expect(p.useDisplays.getState().waiting).toEqual(['audience']);
    // The next is one of its own.
    p.openWindowedOutput(id);
    expect(p.useWindowedOutputs.getState().windows[2].key).toBe('windowed-3');
  });

  it('goes on in a browser after a reload, not in a tab opened again', async () => {
    let p = await page({ desktop: false });
    p.s().goLive(song(p.s()), 0);
    await vi.advanceTimersByTimeAsync(1000);
    p.gone();
    const kept = session.map.get('lumen-live')!;
    p = await page({ desktop: false });
    expect(p.frame.slide).toBeNull();
    p.gone();
    session.map.set('lumen-live', kept);
    navigation.type = 'reload';
    p = await page({ desktop: false });
    expect(p.frame.slide?.text).toBe('One');
    // The operator asked for it.
    expect(p.notices()).toEqual([]);
  });
});

describe('a video live as the window starts again', () => {
  it('goes on where the screens have it', async () => {
    const { videoPlace } = await page();
    const at = (clock: { endsAt?: number; remainingMs?: number }, loop = false, now = START) =>
      videoPlace({ endsAt: null, remainingMs: null, ...clock }, 60, loop, now);
    expect(at({ endsAt: START + 20_000 })).toBe(40);
    expect(at({ remainingMs: 15_000 })).toBe(45);
    // Gone round again meanwhile, or about to end.
    expect(at({ endsAt: START - 2000 }, true)).toBe(2);
    expect(at({ endsAt: START - 125_000 }, true)).toBe(5);
    expect(at({ endsAt: START - 2000 })).toBeCloseTo(59.95);
    // Its file hadn't loaded.
    expect(at({})).toBe(0);
  });

  it('stays at its end when it had ended', async () => {
    let p = await page();
    p.set({ media: [{ ...item('intro', 'video'), playback: 'stop' }] as AppState['media'] });
    p.s().setLiveMedia('intro');
    p.useMediaStatus.setState({ time: 60, duration: 60 });
    p.useVideoClock.setState({ endsAt: null, remainingMs: 0, endedAt: START });
    await vi.advanceTimersByTimeAsync(1000);
    p.gone();
    p = await page();
    // Paused, so its sound isn't heard again.
    expect(p.s().live).toMatchObject({ mediaId: 'intro', mediaPaused: true });
    expect(p.videoPlace(p.useVideoClock.getState(), 60, false)).toBe(60);
  });
});
