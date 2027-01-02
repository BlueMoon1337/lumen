import { beforeEach, describe, expect, it } from 'vitest';
import { moveFor, showPlace, type Place } from './components/listPlace';
import { isBroughtUp, useStore } from './store';
import type { LiveSlideRef } from './types';

const s = () => useStore.getState();
const WORDS = 'Uno\n\nDos\n\nTres\n\nCuatro';

describe('where the slides in Show are', () => {
  let songs: string[];
  let entries: string[];
  let playlist: string;

  beforeEach(() => {
    s().clearAll();
    useStore.setState((x) => ({ live: { ...x.live, lastSlide: null, lastAnnouncement: null } }));
    songs = ['Primera', 'Segunda'].map((title) => s().createPresentation({ title }, WORDS));
    songs.push(s().createPresentation({ title: 'Avisos', destination: 'announcements', autoAdvance: { seconds: 8, loop: true } }, WORDS));
    s().createPlaylist('Domingo');
    playlist = s().playlists.at(-1)!.id;
    for (const id of songs) s().addToPlaylist(id, undefined, playlist);
    entries = s()
      .playlists.at(-1)!
      .items.map((it) => it.id);
    s().updateSettings({ continuousPlaylist: true });
    s().setUI({ sidebar: 'playlist', mode: 'show' });
  });

  it('follows the entry picked in a playlist listed whole, not the announcements on screen in it', () => {
    s().goLive(songs[2], 1, entries[2]);
    s().select(songs[0], entries[0]);
    s().goLive(songs[0], 2, entries[0]);
    expect(showPlace(s())).toMatchObject({ list: playlist, part: entries[0], picked: true, index: 2, hidden: false });
    s().advanceLayer('announcement');
    expect(s().live.announcement?.index).toBe(2);
    expect(showPlace(s())).toMatchObject({ part: entries[0], index: 2 });
    // Cleared, it's still at that slide, where the arrow keys go on from.
    s().clearLayers(['slide']);
    expect(showPlace(s())).toMatchObject({ part: entries[0], index: 2 });
    s().select(songs[1], entries[1]);
    expect(showPlace(s())).toMatchObject({ part: entries[1], picked: true, at: null, index: -1 });
  });

  it('goes by the entry on screen with none picked, and by the presentation alone in the library', () => {
    s().goLive(songs[1], 3, entries[1]);
    useStore.setState({ selectedPresentationId: null, selectedPlaylistItemId: null });
    expect(showPlace(s())).toMatchObject({ list: playlist, part: entries[1], picked: false, index: 3 });
    s().setUI({ sidebar: 'library' });
    expect(showPlace(s()).list).toBeNull();
    s().select(songs[1]);
    expect(showPlace(s())).toMatchObject({ part: null, picked: true, index: 3 });
    // The same one twice in a playlist listed one at a time is two lists.
    s().select(songs[1], entries[1]);
    const first = showPlace(s()).list;
    s().select(songs[1], 'another');
    expect(showPlace(s()).list).not.toBe(first);
  });

  it('tells a slide the operator brought up from one that came by itself or moved with an edit', () => {
    s().goLive(songs[2], 0, entries[2]);
    expect(isBroughtUp(s().live.announcement)).toBe(true);
    s().advanceLayer('announcement');
    expect(s().live.announcement).toMatchObject({ presentationId: songs[2], index: 1, playlistItemId: entries[2] });
    expect(isBroughtUp(s().live.announcement)).toBe(false);
    s().select(songs[2], entries[2]);
    s().next();
    expect(isBroughtUp(s().live.announcement)).toBe(true);
    // The slide before it deleted, it's one place further up.
    s().deleteSlides(songs[2], [s().presentations[songs[2]].groups[0].slides[0].id]);
    expect(s().live.announcement?.index).toBe(1);
    expect(isBroughtUp(s().live.announcement)).toBe(false);
  });
});

describe('what the list of slides does as they change', () => {
  const ref = (index: number): LiveSlideRef => ({ presentationId: 'a', index });
  const place = (patch: Partial<Place> = {}): Place => ({ list: 'domingo', part: 'a', picked: true, at: ref(2), index: 2, ...patch });
  const how = { here: false, seen: false, broughtUp: true };
  const byItself = { ...how, broughtUp: false };

  it('opens another list at its place, and goes to an entry picked elsewhere', () => {
    expect(moveFor(null, place(), how)).toBe('open');
    expect(moveFor(place(), place({ list: 'miércoles' }), { ...how, seen: true })).toBe('open');
    expect(moveFor(place(), place({ part: 'b', at: null, index: -1 }), how)).toBe('go');
  });

  it('stays where it is for one picked in it, unless a slide of it was clicked', () => {
    const here = { ...how, here: true };
    expect(moveFor(place(), place({ part: 'b', at: null, index: -1 }), here)).toBeNull();
    expect(moveFor(place(), place({ part: 'b', at: ref(5), index: 5 }), { ...here, seen: true })).toBeNull();
    expect(moveFor(place(), place({ part: 'b', at: ref(5), index: 5 }), here)).toBe('show');
  });

  it('shows the slide the operator moves to, and follows one that comes by itself', () => {
    expect(moveFor(place(), place({ at: ref(3), index: 3 }), how)).toBe('show');
    // The same slide again, after a clear, say.
    expect(moveFor(place(), place({ at: ref(2) }), how)).toBe('show');
    expect(moveFor(place(), place({ at: ref(3), index: 3 }), byItself)).toBe('follow');
    expect(moveFor(place(), place({ at: ref(2) }), byItself)).toBeNull();
    expect(moveFor(place(), place(), { ...how, seen: true })).toBeNull();
  });

  it('stays where it is as the entry picked is taken out of the playlist', () => {
    expect(moveFor(place(), place({ part: null, picked: false, at: null, index: -1 }), how)).toBeNull();
    expect(moveFor(place(), place({ part: 'b', picked: false, at: ref(7), index: 7 }), { ...byItself, seen: true })).toBeNull();
  });
});
