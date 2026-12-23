import { beforeEach, describe, expect, it, vi } from 'vitest';
import { shownTimer, shownVideoClock, timerRemaining } from './clock';
import { buildFrame } from './frame';
import { mergeSaved, useStore, type LibraryData } from './store';
import { foldText, formatDuration, parseDuration } from './util';

const titled = (title: string) => Object.values(useStore.getState().presentations).find((p) => p.title === title)!;

const playlistItem = (title: string) => {
  const s = useStore.getState();
  const id = titled(title).id;
  return s.playlists[0].items.find((it) => it.type === 'presentation' && it.presentationId === id)!;
};

describe('live control', () => {
  beforeEach(() => {
    const s = useStore.getState();
    s.clearAll();
    s.updateSettings({ advanceAcrossItems: true });
  });

  it('starts the selected presentation from the top', () => {
    const s = useStore.getState();
    s.select(titled('Amazing Grace').id);
    s.next();
    expect(useStore.getState().live.slide).toMatchObject({ presentationId: titled('Amazing Grace').id, index: 0 });
  });

  it('leaves a presentation out of view alone: one picked in the library, with the continuous playlist showing', () => {
    const s = useStore.getState();
    const outside = s.createPresentation({ title: 'Not In The Set' }, 'One\n\nTwo');
    s.updateSettings({ continuousPlaylist: true });
    useStore.setState({ sidebar: 'library', activePlaylistId: s.playlists[0].id });
    s.select(outside);
    useStore.setState({ sidebar: 'playlist' });
    try {
      s.next();
      expect(useStore.getState().live.slide).toBeNull();
      // On view (the playlist shown one at a time), it starts as before.
      s.updateSettings({ continuousPlaylist: false });
      s.next();
      expect(useStore.getState().live.slide).toMatchObject({ presentationId: outside, index: 0 });
    } finally {
      useStore.setState({ sidebar: 'library' });
      s.updateSettings({ continuousPlaylist: undefined });
      s.deletePresentation(outside);
    }
  });

  it('continues into the next playlist item after the last slide', () => {
    const s = useStore.getState();
    const holy = playlistItem('Holy, Holy, Holy');
    s.select(titled('Holy, Holy, Holy').id, holy.id);
    s.goLive(titled('Holy, Holy, Holy').id, 7, holy.id);
    s.next();
    const live = useStore.getState().live.slide!;
    expect(live.presentationId).toBe(titled('Amazing Grace').id);
    expect(live.index).toBe(0);
    expect(useStore.getState().selectedPresentationId).toBe(titled('Amazing Grace').id);

    useStore.getState().prev();
    expect(useStore.getState().live.slide).toMatchObject({ presentationId: titled('Holy, Holy, Holy').id, index: 7 });
  });

  it('treats the same song twice in a playlist as two items', () => {
    const s = useStore.getState();
    const grace = titled('Amazing Grace').id;
    const first = playlistItem('Amazing Grace');
    s.addToPlaylist(grace);
    const again = useStore.getState().playlists[0].items.at(-1)!;
    s.select(grace, first.id);
    s.goLive(grace, 3, first.id);
    // Selecting the reprise and pressing → starts it from the top, as with any other song.
    useStore.getState().select(grace, again.id);
    useStore.getState().next();
    expect(useStore.getState().live.slide).toEqual({ presentationId: grace, index: 0, playlistItemId: again.id });
    useStore.getState().next();
    expect(useStore.getState().live.slide).toMatchObject({ index: 1, playlistItemId: again.id });
    // Selected from the library instead, the song goes on from where it is.
    useStore.getState().select(grace);
    useStore.getState().next();
    expect(useStore.getState().live.slide).toMatchObject({ index: 2, playlistItemId: again.id });
  });

  it('passes over a playlist item with no slides', () => {
    const s = useStore.getState();
    const holy = playlistItem('Holy, Holy, Holy');
    const empty = s.createPresentation({ title: 'Empty' }, '');
    const at = useStore.getState().playlists[0].items.findIndex((it) => it.id === holy.id);
    s.addToPlaylist(empty, at + 1);
    s.select(titled('Holy, Holy, Holy').id, holy.id);
    s.goLive(titled('Holy, Holy, Holy').id, 7, holy.id);
    s.next();
    expect(useStore.getState().live.slide).toMatchObject({ presentationId: titled('Amazing Grace').id, index: 0 });
    useStore.getState().prev();
    expect(useStore.getState().live.slide).toMatchObject({ presentationId: titled('Holy, Holy, Holy').id, index: 7 });
  });

  it('leaves the slide on screen when the selected presentation has no slides', () => {
    const s = useStore.getState();
    const holy = playlistItem('Holy, Holy, Holy');
    s.goLive(titled('Holy, Holy, Holy').id, 3, holy.id);
    s.select(s.createPresentation({ title: 'Nothing Yet' }, ''));
    useStore.getState().next();
    expect(useStore.getState().live.slide).toMatchObject({ presentationId: titled('Holy, Holy, Holy').id, index: 3 });
  });

  it('stops at the end when continuing is turned off', () => {
    const s = useStore.getState();
    s.updateSettings({ advanceAcrossItems: false });
    const holy = playlistItem('Holy, Holy, Holy');
    s.select(titled('Holy, Holy, Holy').id, holy.id);
    s.goLive(titled('Holy, Holy, Holy').id, 7, holy.id);
    s.next();
    expect(useStore.getState().live.slide?.index).toBe(7);
  });

  it('jumps to groups by first letter', () => {
    const s = useStore.getState();
    const doxology = titled('Doxology');
    s.select(doxology.id);
    s.jumpToGroup('t');
    const frame = buildFrame(useStore.getState());
    expect(frame.stage.currentLabel).toBe('Doxology · Tag');
  });

  it('jumps in the presentation on view, not in one picked before that isn’t', () => {
    const s = useStore.getState();
    const outside = s.createPresentation({ title: 'Not In The Set' }, '[Tag]\nOne\n\n[Verse]\nTwo');
    s.updateSettings({ continuousPlaylist: true });
    useStore.setState({ sidebar: 'library', activePlaylistId: s.playlists[0].id });
    s.select(outside);
    useStore.setState({ sidebar: 'playlist' });
    try {
      // Nothing on view is picked, and nothing's live: nothing to jump in.
      s.jumpToGroup('t');
      expect(useStore.getState().live.slide).toBeNull();
      // It goes on in the song that's live, as the arrow keys do.
      const doxology = playlistItem('Doxology');
      s.goLive(titled('Doxology').id, 0, doxology.id);
      useStore.setState({ selectedPresentationId: outside, selectedPlaylistItemId: null });
      s.jumpToGroup('t');
      expect(useStore.getState().live.slide).toMatchObject({ presentationId: titled('Doxology').id, playlistItemId: doxology.id });
      expect(buildFrame(useStore.getState()).stage.currentLabel).toBe('Doxology · Tag');
    } finally {
      useStore.setState({ sidebar: 'library' });
      s.updateSettings({ continuousPlaylist: undefined });
      s.deletePresentation(outside);
    }
  });

  it('shows the next slide on the stage display, across items', () => {
    const s = useStore.getState();
    const holy = playlistItem('Holy, Holy, Holy');
    s.goLive(titled('Holy, Holy, Holy').id, 7, holy.id);
    const frame = buildFrame(useStore.getState());
    expect(frame.stage.nextLabel).toBe('Amazing Grace · Verse 1');
  });

  it('keeps the theme background under the slide unless media is live', () => {
    const s = useStore.getState();
    s.goLive(titled('Amazing Grace').id, 0);
    expect(buildFrame(useStore.getState()).background?.kind).toBe('gradient');
    s.setLiveMedia('m1');
    expect(buildFrame(useStore.getState()).background).toMatchObject({ kind: 'media', mediaId: 'm1' });
    s.clearSlide();
    s.clearMedia();
    expect(buildFrame(useStore.getState()).background).toBeNull();
  });

  it('clear all keeps the stage message', () => {
    const s = useStore.getState();
    s.setStageMessage('hi');
    s.goLive(titled('Amazing Grace').id, 0);
    s.clearAll();
    expect(useStore.getState().live).toMatchObject({ slide: null, stageMessage: 'hi' });
  });

  it('keeps the slide on screen while slides before it are added, deleted or moved', () => {
    const s = useStore.getState();
    const id = s.createPresentation({ title: 'Live Edits' }, '[Verse 1]\na\n\nb\n\n[Chorus]\nc\n\nd\n\n[Verse 2]\ne');
    const get = () => useStore.getState().presentations[id];
    const [v1, chorus, v2] = get().groups;
    // The chorus twice: the second time round is live.
    s.updatePresentation(id, { arrangement: [v1.id, chorus.id, v2.id, chorus.id] });
    s.goLive(id, 6);
    const shown = () => buildFrame(useStore.getState()).slide?.text;
    const key = () => buildFrame(useStore.getState()).slide?.key;
    expect(shown()).toBe('d');
    const before = key();
    s.deleteSlide(id, v1.slides[0].id);
    expect(shown()).toBe('d');
    // The same slide: its transition doesn't play again.
    expect(key()).toBe(before);
    expect(useStore.getState().live.slide?.index).toBe(5);
    s.addSlide(id, get().groups[0].slides[0].id);
    expect(shown()).toBe('d');
    s.updatePresentation(id, { arrangement: [chorus.id, v1.id, v2.id, chorus.id] });
    expect(useStore.getState().live.slide?.index).toBe(6);
    // Gone (both times round), the next one shows in its place: here there's none.
    s.deleteSlide(id, chorus.slides[1].id);
    expect(useStore.getState().live.slide?.index).toBe(5);
    expect(shown()).toBeUndefined();
    // A one-slide chorus twice in a row: the second time round comes in as a new slide.
    s.updatePresentation(id, { arrangement: [chorus.id, chorus.id] });
    s.goLive(id, 0);
    const first = key();
    s.next();
    expect(key()).not.toBe(first);
  });
});

describe('timer', () => {
  it('is as it was set at the next launch, ready to start', () => {
    const s = useStore.getState();
    s.setTimer({ mode: 'duration', durationMs: 10 * 60_000 });
    s.setTimer({ mode: 'toTime', targetTime: '10:30' });
    s.startTimer();
    const saved = JSON.parse(JSON.stringify({ settings: useStore.getState().settings }));
    s.resetTimer();
    s.setTimer({ mode: 'duration', durationMs: 5 * 60_000, targetTime: '10:00' });
    expect(mergeSaved(saved, useStore.getState()).timer).toMatchObject({
      mode: 'toTime',
      durationMs: 10 * 60_000,
      targetTime: '10:30',
      running: false,
      remainingMs: 10 * 60_000,
    });
  });

  it('counts down and pauses', () => {
    const s = useStore.getState();
    s.setTimer({ mode: 'duration', durationMs: 60_000 });
    s.startTimer();
    const { endsAt, running } = useStore.getState().timer;
    expect(running).toBe(true);
    expect(endsAt! - Date.now()).toBeGreaterThan(59_000);
    s.pauseTimer();
    expect(useStore.getState().timer.remainingMs).toBeLessThanOrEqual(60_000);
    s.resetTimer();
    expect(useStore.getState().timer.remainingMs).toBe(60_000);
  });

  it('counts down to a time of day before it starts, and stops rather than pausing', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 0, 4, 9, 0, 0));
      const s = useStore.getState();
      s.setTimer({ mode: 'toTime', targetTime: '09:30', durationMs: 5 * 60_000 });
      expect(timerRemaining(useStore.getState().timer, Date.now())).toBe(30 * 60_000);
      s.startTimer();
      vi.advanceTimersByTime(5 * 60_000);
      s.pauseTimer();
      expect(useStore.getState().timer).toMatchObject({ running: false, endsAt: null });
      // Stopped, it still shows the time left until then, and starting again doesn't jump.
      expect(shownTimer(useStore.getState().timer, Date.now())).toBe(25 * 60_000);
      s.startTimer();
      expect(timerRemaining(useStore.getState().timer, Date.now())).toBe(25 * 60_000);
      s.resetTimer();
      s.setTimer({ mode: 'duration' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops at 0:00, with no overtime, back at its length (and takes the music it was fading with it)', () => {
    vi.useFakeTimers();
    try {
      const s = useStore.getState();
      useStore.setState({ media: [{ id: 'song', name: 'Song', kind: 'audio', mime: 'audio/mpeg' }] });
      s.setTimer({ mode: 'duration', durationMs: 30_000 });
      s.startTimer();
      s.playAudio('song');
      vi.advanceTimersByTime(29_000);
      expect(timerRemaining(useStore.getState().timer, Date.now())).toBe(1_000);
      expect(timerRemaining(useStore.getState().timer, Date.now() + 5_000)).toBe(0);
      vi.advanceTimersByTime(1_000);
      expect(useStore.getState().timer).toMatchObject({ running: false, endsAt: null, remainingMs: 30_000 });
      expect(useStore.getState().live.audioId).toBeNull();
      // The stage shows 0:00 for five seconds, then no timer, until it's started or reset.
      expect(shownTimer(useStore.getState().timer, Date.now() + 4_900)).toBe(0);
      expect(shownTimer(useStore.getState().timer, Date.now() + 5_000)).toBeNull();
      s.resetTimer();
      expect(shownTimer(useStore.getState().timer, Date.now() + 5_000)).toBe(30_000);
      // Paused before the end, it doesn't stop by itself.
      s.startTimer();
      vi.advanceTimersByTime(10_000);
      s.pauseTimer();
      vi.advanceTimersByTime(60_000);
      expect(useStore.getState().timer).toMatchObject({ running: false, remainingMs: 20_000 });
      // Without Countdown Fade's Timer switch, the music plays on.
      s.updateSettings({ countdownFadeTimer: false });
      s.resetTimer();
      s.startTimer();
      s.playAudio('song');
      vi.advanceTimersByTime(30_000);
      expect(useStore.getState().timer.running).toBe(false);
      expect(useStore.getState().live.audioId).toBe('song');
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits out a countdown longer than a browser’s timers can', () => {
    vi.useFakeTimers();
    const waits = vi.spyOn(globalThis, 'setTimeout');
    try {
      const s = useStore.getState();
      // 1000 hours: a wait past 2³¹ ms fires at once, over and over.
      s.setTimer({ mode: 'duration', durationMs: 1000 * 3_600_000 });
      s.startTimer();
      vi.advanceTimersByTime(999 * 3_600_000);
      expect(useStore.getState().timer.running).toBe(true);
      expect(Math.max(...waits.mock.calls.map((c) => Number(c[1] ?? 0)))).toBeLessThan(2 ** 31);
      vi.advanceTimersByTime(3_600_000);
      expect(useStore.getState().timer.running).toBe(false);
    } finally {
      waits.mockRestore();
      vi.useRealTimers();
      useStore.getState().setTimer({ durationMs: 300_000 });
    }
  });

  it('show a countdown video’s 0:00 on the stage for five seconds after it ends, then nothing', () => {
    const t = 1_000_000;
    expect(shownVideoClock({ endsAt: t + 4_200, remainingMs: null }, t)).toBe(4_200);
    expect(shownVideoClock({ endsAt: null, remainingMs: 9_000 }, t)).toBe(9_000);
    expect(shownVideoClock({ endsAt: null, remainingMs: 0, endedAt: t }, t + 4_900)).toBe(0);
    expect(shownVideoClock({ endsAt: null, remainingMs: 0, endedAt: t }, t + 5_000)).toBeNull();
    // Played again, it counts down again.
    expect(shownVideoClock({ endsAt: t + 60_000, remainingMs: null, endedAt: null }, t)).toBe(60_000);
    expect(shownVideoClock(undefined, t)).toBeNull();
  });

  it('formats and parses durations', () => {
    expect(formatDuration(65_000)).toBe('1:05');
    expect(formatDuration(3_725_000)).toBe('1:02:05');
    expect(formatDuration(-5_000)).toBe('-0:05');
    expect(parseDuration('5')).toBe(300_000);
    expect(parseDuration('2:30')).toBe(150_000);
    expect(parseDuration('abc')).toBeNull();
    // An emptied box keeps the length it had.
    expect(parseDuration('  ')).toBeNull();
  });
});

describe('searching by name', () => {
  it('ignores accents and case, so "cancion" finds "Canción" and "senor" finds "Señor"', () => {
    expect(foldText('Canción del SEÑOR')).toBe('cancion del senor');
    expect(foldText('Canción').includes(foldText('cancion'))).toBe(true);
    expect(foldText('Ñandú')).toBe('nandu');
  });
});

describe('restoring a backup', () => {
  it('opens a library the backup has, so new presentations show up', () => {
    const s = () => useStore.getState();
    const { presentations, themes, playlists, media, messages, activePlaylistId, settings, screens, bibles, fonts } = s();
    const { mediaPlaylists, audioPlaylists, libraries, looks, liveLook, stageLayouts } = s();
    const backup: LibraryData = structuredClone({
      ...{ presentations, themes, playlists, media, messages, activePlaylistId, settings, screens, bibles, fonts },
      ...{ mediaPlaylists, audioPlaylists, libraries, looks, liveLook, stageLayouts },
    });
    s().createLibrary('Made after the backup');
    s().importLibrary(backup);
    expect(s().libraries.map((l) => l.id)).toContain(s().libraryCategory);
  });

  it('brings back the countdown it was made with, unless one is running', () => {
    const s = () => useStore.getState();
    const { presentations, themes, playlists, media, messages, activePlaylistId, settings } = s();
    const backup = structuredClone({ presentations, themes, playlists, media, messages, activePlaylistId, settings }) as LibraryData;
    backup.settings.countdown = { mode: 'duration', durationMs: 90_000, targetTime: '09:30' };
    s().setTimer({ durationMs: 300_000 });
    s().importLibrary(structuredClone(backup));
    expect(s().timer).toMatchObject({ durationMs: 90_000, remainingMs: 90_000, targetTime: '09:30', running: false });
    s().setTimer({ durationMs: 300_000 });
    s().startTimer();
    s().importLibrary(structuredClone(backup));
    expect(s().timer).toMatchObject({ durationMs: 300_000, running: true });
    s().resetTimer();
  });

  it('keeps the Bibles, fonts and screens of this computer when the backup has none', () => {
    const s = () => useStore.getState();
    const bible = { id: 'bible-y', name: 'Test Bible', abbreviation: 'TB', books: [] };
    const font = { id: 'font-y', family: 'Test Serif', weight: 400, italic: false, fileName: 'serif.ttf' };
    useStore.setState({ bibles: [bible], fonts: [font] });
    s().addScreen('stage');
    const screens = s().screens;
    const { presentations, themes, playlists, media, messages, activePlaylistId, settings } = s();
    const old = structuredClone({ presentations, themes, playlists, media, messages, activePlaylistId, settings });
    // A favorite screen picked since: the backup doesn't know about it.
    const favoriteDisplays = [{ label: 'Sanctuary TV', width: 1920, height: 1080 }];
    s().updateSettings({ favoriteDisplays });
    s().importLibrary(old as LibraryData);
    expect(s().bibles).toEqual([bible]);
    expect(s().fonts).toEqual([font]);
    expect(s().screens).toBe(screens);
    expect(s().settings.favoriteDisplays).toEqual(favoriteDisplays);
  });
});
