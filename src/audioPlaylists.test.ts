import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installHistory, redo, undo } from './history';
import { AUDIO_LIBRARY, nextAudio, upcomingAudio, useStore } from './store';
import type { MediaItem } from './types';

const s = () => useStore.getState();
const track = (id: string): MediaItem => ({ id, name: `Track ${id}`, kind: 'audio', mime: 'audio/mpeg' });
const items = (id: string) => s().audioPlaylists.find((pl) => pl.id === id)?.items;

beforeEach(() => {
  s().clearAll();
  useStore.setState({
    media: [track('a'), track('b'), track('c'), { id: 'v', name: 'v', kind: 'video', mime: 'video/mp4' }],
    audioPlaylists: [],
  });
});

describe('audio playlists', () => {
  it('hold audio tracks in an order; adding one already there moves it', () => {
    const pl = s().createAudioPlaylist('Walk-in');
    s().addToAudioPlaylist(pl, ['a', 'b', 'v', 'a']);
    expect(items(pl)).toEqual(['a', 'b']);
    s().addToAudioPlaylist(pl, ['c'], 'a');
    expect(items(pl)).toEqual(['c', 'a', 'b']);
    s().addToAudioPlaylist(pl, ['b'], 'c');
    expect(items(pl)).toEqual(['b', 'c', 'a']);
    // Added again with no place given (Add to Playlist): it stays where it is.
    s().addToAudioPlaylist(pl, ['b']);
    expect(items(pl)).toEqual(['b', 'c', 'a']);
    // Dropped at the end of its own playlist: it moves there.
    s().addToAudioPlaylist(pl, ['b'], null);
    expect(items(pl)).toEqual(['c', 'a', 'b']);
    s().addToAudioPlaylist(pl, ['b'], 'c');
    s().removeFromAudioPlaylist(pl, 'c');
    expect(items(pl)).toEqual(['b', 'a']);
    s().renameAudioPlaylist(pl, 'Offering');
    expect(s().audioPlaylists[0].name).toBe('Offering');
  });

  it('go on from the track playing when it is taken out of the playlist', () => {
    useStore.setState({ media: [...s().media, track('d')] });
    const pl = s().createAudioPlaylist('Walk-in');
    s().addToAudioPlaylist(pl, ['a', 'b', 'c', 'd']);
    s().playAudio('b', pl);
    s().removeFromAudioPlaylist(pl, 'b');
    expect(upcomingAudio(s())).toEqual(['c', 'd']);
    s().audioEnded();
    expect(s().live.audioId).toBe('c');
    s().audioEnded();
    s().audioEnded();
    expect(s().live.audioId).toBeNull();
  });

  it('move up and down the list', () => {
    const [a, b, c] = ['A', 'B', 'C'].map((n) => s().createAudioPlaylist(n));
    s().moveAudioPlaylists([c], a);
    expect(s().audioPlaylists.map((pl) => pl.name)).toEqual(['C', 'A', 'B']);
    s().moveAudioPlaylists([c], null);
    expect(s().audioPlaylists.map((pl) => pl.name)).toEqual(['A', 'B', 'C']);
    s().moveAudioPlaylists([a], c);
    expect(s().audioPlaylists.map((pl) => pl.id)).toEqual([b, a, c]);
  });

  it('loop only the track playing, until it stops or another plays', () => {
    s().loopAudio(true);
    expect(s().live.audioLoop).toBe(false);
    s().playAudio('a');
    s().loopAudio(true);
    expect(s().live.audioLoop).toBe(true);
    s().playAudio('b');
    expect(s().live.audioLoop).toBe(false);
    s().loopAudio(true);
    s().clearLayers(['audio']);
    expect(s().live.audioLoop).toBe(false);
  });

  it('play their tracks one after another, and start over if they loop', () => {
    const pl = s().createAudioPlaylist('Walk-in');
    s().addToAudioPlaylist(pl, ['a', 'b']);
    s().playAudio('a', pl);
    expect(s().live).toMatchObject({ audioId: 'a', audioFrom: pl });
    s().audioEnded();
    expect(s().live).toMatchObject({ audioId: 'b', audioFrom: pl });
    s().audioEnded();
    expect(s().live).toMatchObject({ audioId: null, audioFrom: null });
    s().updateAudioPlaylist(pl, { loop: true });
    expect(nextAudio(s(), 'b', pl)).toBe('a');
    s().playAudio('b', pl);
    s().audioEnded();
    expect(s().live.audioId).toBe('a');
  });

  it('don’t go on to another track when one was played on its own', () => {
    const pl = s().createAudioPlaylist('Walk-in');
    s().addToAudioPlaylist(pl, ['a', 'b']);
    s().playAudio('a');
    s().audioEnded();
    expect(s().live.audioId).toBeNull();
  });

  it('lose deleted tracks, and undo', () => {
    installHistory();
    const pl = s().createAudioPlaylist('Walk-in');
    s().addToAudioPlaylist(pl, ['a', 'b']);
    s().deleteMedia('a');
    expect(items(pl)).toEqual(['b']);
    undo();
    expect(items(pl)).toEqual(['a', 'b']);
    s().deleteAudioPlaylist(pl);
    expect(s().audioPlaylists).toEqual([]);
    undo();
    expect(items(pl)).toEqual(['a', 'b']);
    redo();
    expect(s().audioPlaylists).toEqual([]);
  });

  it('play on after undoing the deletion of the one playing', () => {
    installHistory();
    const pl = s().createAudioPlaylist('Walk-in');
    s().addToAudioPlaylist(pl, ['a', 'b', 'c']);
    s().playAudio('a', pl);
    s().deleteAudioPlaylist(pl);
    expect(upcomingAudio(s())).toEqual([]);
    undo();
    expect(upcomingAudio(s())).toEqual(['b', 'c']);
  });
});

describe('shuffle', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Plays from `from` until the Audio layer clears; the tracks it played. */
  const playThrough = (limit = 10) => {
    const out: string[] = [];
    while (s().live.audioId && out.length < limit) {
      out.push(s().live.audioId!);
      s().audioEnded();
    }
    return out;
  };

  it('plays a playlist’s tracks in a random order, each once, then stops (or goes round again if it loops)', () => {
    const pl = s().createAudioPlaylist('Walk-in');
    s().addToAudioPlaylist(pl, ['a', 'b', 'c']);
    s().updateAudioPlaylist(pl, { shuffle: true });
    for (let i = 0; i < 5; i++) {
      s().shuffleAudio(pl);
      expect(playThrough().sort()).toEqual(['a', 'b', 'c']);
    }
    s().updateAudioPlaylist(pl, { loop: true });
    s().shuffleAudio(pl);
    const many = playThrough(9);
    expect(many).toHaveLength(9);
    // No track twice in a row.
    expect(many.every((id, i) => i === 0 || id !== many[i - 1])).toBe(true);
    s().clearLayers(['audio']);
  });

  it('follows the random choice', () => {
    const pl = s().createAudioPlaylist('Walk-in');
    s().addToAudioPlaylist(pl, ['a', 'b', 'c']);
    s().updateAudioPlaylist(pl, { shuffle: true });
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    s().shuffleAudio(pl);
    expect(s().live.audioId).toBe('c');
    expect(nextAudio(s(), 'c', pl, ['c'])).toBe('b');
  });

  it('shuffles the whole Audio Library', () => {
    s().shuffleAudio(AUDIO_LIBRARY);
    expect(s().live.audioFrom).toBe(AUDIO_LIBRARY);
    expect(playThrough().sort()).toEqual(['a', 'b', 'c']);
  });

  it('plays audio imported while the Audio Library shuffles in the same round', () => {
    s().shuffleAudio(AUDIO_LIBRARY);
    s().addMedia([track('d')]);
    expect(upcomingAudio(s())).toContain('d');
    expect(playThrough().sort()).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('skipping songs', () => {
  it('goes to the next and the previous song in the playlist, and from the start at the first', () => {
    const pl = s().createAudioPlaylist('Worship');
    s().addToAudioPlaylist(pl, ['a', 'b', 'c']);
    s().playAudio('a', pl);
    s().nextTrack();
    expect(s().live.audioId).toBe('b');
    s().nextTrack();
    s().nextTrack();
    expect(s().live.audioId).toBe('c');
    s().previousTrack();
    expect(s().live.audioId).toBe('b');
    s().previousTrack();
    const restarts = s().live.audioRestart;
    s().previousTrack();
    expect(s().live).toMatchObject({ audioId: 'a', audioRestart: restarts + 1 });
  });

  it('goes back through what was played when shuffled', () => {
    const pl = s().createAudioPlaylist('Shuffled');
    s().addToAudioPlaylist(pl, ['a', 'b', 'c']);
    s().updateAudioPlaylist(pl, { shuffle: true });
    s().playAudio('b', pl);
    s().nextTrack();
    const second = s().live.audioId;
    expect(second).not.toBe('b');
    s().previousTrack();
    expect(s().live).toMatchObject({ audioId: 'b', audioFrom: pl, audioPlayed: ['b'] });
  });
});

describe('up next', () => {
  beforeEach(() => {
    useStore.setState({ media: ['a', 'b', 'c', 'd', 'e'].map(track) });
  });

  it('is the rest of the playlist, in order (and round again when it loops)', () => {
    const pl = s().createAudioPlaylist('Walk-in');
    s().addToAudioPlaylist(pl, ['a', 'b', 'c', 'd']);
    s().playAudio('b', pl);
    expect(upcomingAudio(s())).toEqual(['c', 'd']);
    s().updateAudioPlaylist(pl, { loop: true });
    expect(upcomingAudio(s())).toEqual(['c', 'd', 'a']);
    s().clearLayers(['audio']);
    expect(upcomingAudio(s())).toEqual([]);
  });

  it('shuffled, is the order the tracks will really play in', () => {
    const pl = s().createAudioPlaylist('Shuffled');
    s().addToAudioPlaylist(pl, ['a', 'b', 'c', 'd', 'e']);
    s().updateAudioPlaylist(pl, { shuffle: true });
    s().shuffleAudio(pl);
    const first = s().live.audioId!;
    const queue = upcomingAudio(s());
    expect(new Set([first, ...queue])).toEqual(new Set(['a', 'b', 'c', 'd', 'e']));
    // Each next track is the head of the queue, and the rest stay in order.
    for (const expected of queue) {
      s().nextTrack();
      expect(s().live.audioId).toBe(expected);
    }
    expect(upcomingAudio(s())).toEqual([]);
  });

  it('shuffled, keeps its order when a track is added, and when going back', () => {
    const pl = s().createAudioPlaylist('Shuffled');
    s().addToAudioPlaylist(pl, ['a', 'b', 'c', 'd']);
    s().updateAudioPlaylist(pl, { shuffle: true });
    s().shuffleAudio(pl);
    const queue = upcomingAudio(s());
    s().addToAudioPlaylist(pl, ['e']);
    expect(upcomingAudio(s())).toEqual([...queue, 'e']);
    const now = s().live.audioId;
    s().nextTrack();
    s().previousTrack();
    expect(s().live.audioId).toBe(now);
    expect(upcomingAudio(s())).toEqual([...queue, 'e']);
  });

  it('can be rearranged, for this time through: in order', () => {
    const pl = s().createAudioPlaylist('Walk-in');
    s().addToAudioPlaylist(pl, ['a', 'b', 'c', 'd', 'e']);
    s().playAudio('a', pl);
    s().moveInAudioQueue(['e'], 'b');
    expect(upcomingAudio(s())).toEqual(['e', 'b', 'c', 'd']);
    s().nextTrack();
    expect(s().live.audioId).toBe('e');
    expect(upcomingAudio(s())).toEqual(['b', 'c', 'd']);
    // Back goes to what played before, and the track gone back from is next again.
    s().previousTrack();
    expect(s().live.audioId).toBe('a');
    expect(upcomingAudio(s())).toEqual(['e', 'b', 'c', 'd']);
    // The playlist itself keeps its order.
    expect(items(pl)).toEqual(['a', 'b', 'c', 'd', 'e']);
    // Played through, then the music stops (it doesn't loop), with nothing played twice.
    const order = [];
    for (let i = 0; i < 6 && s().live.audioId; i++) {
      order.push(s().live.audioId);
      s().audioEnded();
    }
    expect(order).toEqual(['a', 'e', 'b', 'c', 'd']);
  });

  it('rearranged, a looping playlist starts over in its own order', () => {
    const pl = s().createAudioPlaylist('Loop');
    s().addToAudioPlaylist(pl, ['a', 'b', 'c']);
    s().updateAudioPlaylist(pl, { loop: true });
    s().playAudio('a', pl);
    s().moveInAudioQueue(['c'], 'b');
    const order = [];
    for (let i = 0; i < 6; i++) {
      order.push(s().live.audioId);
      s().audioEnded();
    }
    expect(order).toEqual(['a', 'c', 'b', 'a', 'b', 'c']);
  });

  it('can be rearranged, for this time through: shuffled', () => {
    const pl = s().createAudioPlaylist('Shuffled');
    s().addToAudioPlaylist(pl, ['a', 'b', 'c', 'd', 'e']);
    s().updateAudioPlaylist(pl, { shuffle: true });
    s().shuffleAudio(pl);
    const queue = upcomingAudio(s());
    const last = queue[queue.length - 1];
    s().moveInAudioQueue([last], queue[0]);
    expect(upcomingAudio(s())).toEqual([last, ...queue.slice(0, -1)]);
    s().nextTrack();
    expect(s().live.audioId).toBe(last);
  });

  it('shuffle turned on while a playlist plays queues the rest of it', () => {
    const pl = s().createAudioPlaylist('Walk-in');
    s().addToAudioPlaylist(pl, ['a', 'b', 'c', 'd']);
    s().playAudio('a', pl);
    s().updateAudioPlaylist(pl, { shuffle: true });
    const queue = upcomingAudio(s());
    expect([...queue].sort()).toEqual(['b', 'c', 'd']);
    s().nextTrack();
    expect(s().live.audioId).toBe(queue[0]);
  });
});

describe('a random countdown', () => {
  it('brings the logo up when it ends (unless turned off)', () => {
    useStore.setState({
      media: [
        { id: 'cd1', name: 'Countdown 1', kind: 'video', mime: 'video/mp4', countdown: true, playback: 'stop' },
        { id: 'logo', name: 'Logo', kind: 'image', mime: 'image/png', logo: true },
      ],
    });
    s().updateSettings({ logoMediaId: 'logo' });
    s().setLiveMedia('cd1');
    s().mediaEnded();
    expect(s().live).toMatchObject({ logo: true, mediaId: null });
    s().clearLayers(['logo']);
    s().updateSettings({ logoAfterCountdown: false });
    s().setLiveMedia('cd1');
    s().mediaEnded();
    expect(s().live).toMatchObject({ logo: false, mediaId: 'cd1' });
  });

  it('puts one of the countdown videos up, not the one already up', () => {
    useStore.setState({
      media: [
        { id: 'cd1', name: 'Countdown 1', kind: 'video', mime: 'video/mp4', countdown: true },
        { id: 'cd2', name: 'Countdown 2', kind: 'video', mime: 'video/mp4', countdown: true },
        { id: 'v', name: 'v', kind: 'video', mime: 'video/mp4' },
      ],
    });
    for (let i = 0; i < 6; i++) {
      const before = s().live.mediaId;
      s().playRandomCountdown();
      expect(['cd1', 'cd2']).toContain(s().live.mediaId);
      if (before) expect(s().live.mediaId).not.toBe(before);
    }
  });

  it('starts the chosen playlist with it, and keeps it going for the next countdown', () => {
    useStore.setState({
      media: [track('a'), track('b'), { id: 'cd1', name: 'Countdown 1', kind: 'video', mime: 'video/mp4', countdown: true }],
    });
    s().playRandomCountdown();
    expect(s().live.audioId).toBeNull();
    const pl = s().createAudioPlaylist('Pre-Service');
    s().addToAudioPlaylist(pl, ['a', 'b']);
    s().updateSettings({ countdownPlaylistId: pl });
    s().playRandomCountdown();
    expect(s().live).toMatchObject({ mediaId: 'cd1', audioId: 'a', audioFrom: pl });
    s().audioEnded();
    s().playRandomCountdown();
    expect(s().live.audioId).toBe('b');
  });

  it('clears everything else on screen, and music other than its own', () => {
    useStore.setState({
      media: [track('a'), track('b'), { id: 'cd1', name: 'Countdown 1', kind: 'video', mime: 'video/mp4', countdown: true }],
    });
    s().updateSettings({ countdownPlaylistId: undefined });
    const song = s().createPresentation({ title: 'Song' }, 'Amazing grace');
    s().goLive(song, 0);
    s().playAudio('b');
    s().showMessage(s().messages[0]?.id ?? null);
    s().setVideoInput({ deviceId: 'cam', label: 'Camera' } as never);
    s().playRandomCountdown();
    expect(s().live).toMatchObject({ mediaId: 'cd1', slide: null, audioId: null, messageId: null, videoInput: null, logo: false });
  });
});
