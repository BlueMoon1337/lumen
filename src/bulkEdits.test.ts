import { beforeEach, describe, expect, it } from 'vitest';
import { clearHistory, installHistory, redo, undo, useHistory } from './history';
import { getSequence } from './lyrics';
import { useStore } from './store';

installHistory();

const s = () => useStore.getState();
const make = (title: string, text = '[Verse 1]\na\n\nb\n\n[Chorus]\nc\n\nd\n\n[Verse 2]\ne\n\nf') =>
  s().createPresentation({ title }, text);
const slides = (id: string) => s().presentations[id].groups.flatMap((g) => g.slides);
const texts = (id: string) => slides(id).map((sl) => sl.text);
const steps = () => {
  let n = 0;
  while (useHistory.getState().undo && n < 50) {
    undo();
    n++;
  }
  for (let i = 0; i < n; i++) redo();
  return n;
};

beforeEach(() => {
  useStore.setState({ live: { ...s().live, slide: null, announcement: null, stageSlide: null } });
  clearHistory();
});

describe('many presentations at once', () => {
  it('move to a library, or are deleted, in one step that Undo takes back', () => {
    const ids = ['One', 'Two', 'Three'].map((t) => make(t));
    const kept = make('Four');
    const before = s().presentations;
    clearHistory();
    s().updatePresentations([...ids, 'gone'], { category: 'other' });
    expect(ids.map((id) => s().presentations[id].category)).toEqual(['other', 'other', 'other']);
    expect(s().presentations[kept]).toBe(before[kept]);
    expect(useHistory.getState().undo).toBe('Move to Library');
    expect(steps()).toBe(1);
    undo();
    expect(ids.map((id) => s().presentations[id].category)).toEqual(['song', 'song', 'song']);

    clearHistory();
    ids.forEach((id) => s().addToPlaylist(id));
    clearHistory();
    const playlist = () => s().playlists.find((p) => p.id === s().activePlaylistId)!.items.length;
    const had = playlist();
    const [other] = s().playlists.filter((p) => p.id !== s().activePlaylistId);
    s().select(ids[1]);
    s().goLive(ids[0], 0);
    s().showOnStage(kept, 1);
    s().deletePresentations(ids);
    expect(ids.some((id) => id in s().presentations)).toBe(false);
    expect(playlist()).toBe(had - 3);
    // One that didn't have them is left as it was.
    if (other) expect(s().playlists.find((p) => p.id === other.id)).toBe(other);
    expect(s().selectedPresentationId).toBeNull();
    expect(s().live.slide).toBeNull();
    expect(s().live.stageSlide?.presentationId).toBe(kept);
    expect(useHistory.getState().undo).toBe('Delete 3 Presentations');
    expect(steps()).toBe(1);
    undo();
    expect(ids.map((id) => s().presentations[id].title)).toEqual(['One', 'Two', 'Three']);
    expect(playlist()).toBe(had);
  });

  it('deleted one at a time is the same', () => {
    const id = make('Alone');
    clearHistory();
    s().deletePresentation(id);
    expect(s().presentations[id]).toBeUndefined();
    expect(useHistory.getState().undo).toBe('Delete Presentation');
  });
});

describe('many slides at once', () => {
  it('deleted, together or one by one, leave the one on screen in its place in the song, or the next in its stead', () => {
    // Every set of slides deleted, with every slide on screen, and the chorus sung twice.
    const id = make('Song');
    const [v1, chorus, v2] = s().presentations[id].groups.map((g) => g.id);
    s().updatePresentation(id, { arrangement: [v1, chorus, v2, chorus] });
    const song = s().presentations[id];
    const all = slides(id).map((sl) => sl.id);
    const sung = [0, 1, 2, 3, 4, 5, 2, 3].map((i) => ({ id: all[i], text: 'abcdef'[i] }));
    // The slide on screen and those Next would bring, up to the end.
    const rest = () =>
      getSequence(s().presentations[id])
        .slice(s().live.slide!.index)
        .map((e) => e.slide.text);
    for (let live = 0; live < sung.length; live++)
      for (let set = 1; set < 64; set++) {
        const gone = all.filter((_, i) => set & (1 << i));
        const left = sung.slice(live).flatMap((x) => (gone.includes(x.id) ? [] : [x.text]));
        for (const [how, remove] of [
          ['together', () => s().deleteSlides(id, gone)],
          ['one by one', () => gone.forEach((slide) => s().deleteSlide(id, slide))],
          ['backwards', () => [...gone].reverse().forEach((slide) => s().deleteSlide(id, slide))],
        ] as const) {
          useStore.setState({ presentations: { ...s().presentations, [id]: song } });
          s().goLive(id, live);
          remove();
          expect({ how, live, set, rest: rest() }).toEqual({ how, live, set, rest: left });
        }
      }
  });

  it('keep a chorus on screen its time round when the order changes, or an edit is undone', () => {
    const id = make('Song', '[Verse 1]\na\n\n[Chorus]\nc\n\n[Verse 2]\ne');
    const [v1, chorus, v2] = s().presentations[id].groups.map((g) => g.id);
    const order = (...arrangement: string[]) => s().updatePresentation(id, { arrangement });
    const place = () => s().live.slide!.index;
    order(v1, chorus, chorus, v2);
    // The verse before it deleted: the chorus is still to be sung once more.
    s().goLive(id, 1);
    s().deleteSlide(id, slides(id)[0].id);
    expect(place()).toBe(0);
    undo();
    expect(place()).toBe(1);
    redo();
    expect(place()).toBe(0);
    undo();
    // The last time round: a verse taken out before it, put back, and one added after it.
    order(v1, chorus, v2, chorus, chorus);
    s().goLive(id, 3);
    order(chorus, v2, chorus, chorus);
    expect(place()).toBe(2);
    order(v1, chorus, v2, chorus, chorus);
    expect(place()).toBe(3);
    order(v1, chorus, v2, chorus, chorus, v2);
    expect(place()).toBe(3);
    // Verse 1 swapped for a chorus: nothing on screen has moved.
    order(v1, chorus);
    s().goLive(id, 1);
    order(chorus, chorus);
    expect(place()).toBe(1);
    // Moved up the song.
    order(v1, v2, chorus);
    s().goLive(id, 2);
    order(chorus, v1, v2);
    expect(place()).toBe(0);
  });

  it('duplicated and deleted are one step each, ids that aren’t there left out', () => {
    const id = make('Song');
    const [a, , c] = slides(id).map((sl) => sl.id);
    clearHistory();
    const copies = s().duplicateSlides(id, [c, 'gone', a]);
    expect(texts(id)).toEqual(['a', 'a', 'b', 'c', 'c', 'd', 'e', 'f']);
    expect(copies).toHaveLength(2);
    expect(new Set(slides(id).map((sl) => sl.id)).size).toBe(8);
    s().deleteSlides(id, [...copies, 'gone']);
    expect(texts(id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(steps()).toBe(2);
    s().deleteSlides(
      id,
      slides(id).map((sl) => sl.id),
    );
    expect(s().presentations[id]).toMatchObject({ groups: [], arrangement: [] });
    undo();
    expect(texts(id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });
});

describe('an edit that changes nothing', () => {
  it('leaves no Undo step, and nothing to redo is lost', () => {
    const id = make('Song');
    const slide = slides(id)[0];
    clearHistory();
    s().updatePresentation(id, { title: 'Hymn' });
    undo();
    expect(useHistory.getState().redo).toBe('Rename');
    // The same title typed again, a slide's text left as it was, a color picked again.
    s().updatePresentation(id, { title: 'Song' });
    s().updateSlide(id, slide.id, { text: slide.text, style: undefined });
    s().updateSettings({ groupPresets: s().settings.groupPresets && structuredClone(s().settings.groupPresets) });
    s().updateTheme(s().themes[0].id, { name: s().themes[0].name });
    expect(useHistory.getState().undo).toBeNull();
    redo();
    expect(s().presentations[id].title).toBe('Hymn');
  });
});
