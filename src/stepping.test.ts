import { beforeEach, describe, expect, it } from 'vitest';
import { BIBLE_LIVE_ID, bibleGroups, bibleSettings, buildBibleSlides } from './bibleSlides';
import { clearGroupsOf } from './layers';
import { getSequence } from './lyrics';
import { useStore } from './store';
import type { Settings } from './types';

const s = () => useStore.getState();
const words = (title: string, count: number) => Array.from({ length: count }, (_, i) => `${title} ${i + 1}`).join('\n\n');
const make = (title: string, count: number, extra = {}) => s().createPresentation({ title, ...extra }, words(title, count));

/** What's on the slide layer, as "Song 3" (its words). */
const shown = (layer: 'slide' | 'announcement' = 'slide') => {
  const ref = s().live[layer];
  return ref ? getSequence(s().presentations[ref.presentationId])[ref.index]?.slide.text : null;
};
const highlighted = (id: string) =>
  getSequence(s().presentations[id])
    .filter((e) => s().selectedSlideIds.includes(e.slide.id))
    .map((e) => e.slide.text);
/** A playlist of these songs, open; each song's entry in it is the song's id with "-item" after it. */
const setList = (...ids: string[]) =>
  s().setActivePlaylist(
    s().addPlaylist(
      'Sunday',
      ids.map((presentationId) => ({ id: `${presentationId}-item`, type: 'presentation', presentationId })),
    ),
  );
const fromList = (id: string, index: number) => {
  s().select(id, `${id}-item`);
  s().goLive(id, index, `${id}-item`);
};

beforeEach(() => {
  useStore.setState({
    live: { ...s().live, slide: null, announcement: null, lastSlide: null, lastAnnouncement: null, lastVerse: null },
    sidebar: 'library',
    mode: 'show',
  });
  s().updateSettings({ advanceAcrossItems: true, logoMediaId: undefined });
});

describe('after a clear', () => {
  const clears: [string, () => void][] = [
    ['Clear Slide', () => s().clearSlide()],
    ['Clear All', () => s().clearAll()],
    ['a clear group', () => s().clearLayers(clearGroupsOf(s().settings)[0].layers)],
    ['Clear to Logo', () => s().clearToLogo()],
    ['the Logo button', () => s().pressLogo()],
    ['the Logo button, on and off', () => [1, 2].forEach(() => s().pressLogo())],
  ];

  it.each(clears)('goes on with the next slide, and back brings the one that was up: %s', (_, clear) => {
    useStore.setState({ media: [{ id: 'logo', name: 'Logo', kind: 'image', mime: 'image/png', logo: true }] });
    s().updateSettings({ logoMediaId: 'logo' });
    const song = make('Song', 6);
    s().select(song);
    s().goLive(song, 2);
    clear();
    expect(shown()).toBeNull();
    s().next();
    expect(shown()).toBe('Song 4');
    clear();
    s().prev();
    expect(shown()).toBe('Song 4');
    s().prev();
    expect(shown()).toBe('Song 3');
  });

  it('goes on into the next song after the last slide, and with none after it, starts again', () => {
    const [one, two] = [make('One', 3), make('Two', 2)];
    setList(one, two);
    fromList(one, 2);
    s().clearAll();
    s().next();
    expect(shown()).toBe('Two 1');
    expect(s().selectedPresentationId).toBe(two);
    s().next();
    s().clearAll();
    s().next();
    expect(shown()).toBe('Two 1');
    // Picked in the library, nothing comes after it either.
    s().select(one);
    s().goLive(one, 2);
    s().clearAll();
    s().next();
    expect(shown()).toBe('One 1');
  });

  it('starts a song from the top when another has been shown since', () => {
    const [one, two] = [make('One', 4), make('Two', 4)];
    s().select(one);
    s().goLive(one, 2);
    s().select(two);
    s().next();
    s().clearAll();
    s().select(one);
    s().next();
    expect(shown()).toBe('One 1');
    // Nothing to bring back in one that wasn't the last.
    s().clearAll();
    s().select(two);
    s().prev();
    expect(shown()).toBeNull();
  });

  it('keeps the place while another song is looked at, and shows where it is when it’s opened again', () => {
    const [one, two] = [make('One', 4), make('Two', 4)];
    s().select(one);
    s().goLive(one, 2);
    s().clearSlide();
    s().select(two);
    expect(highlighted(two)).toEqual([]);
    s().select(one);
    expect(highlighted(one)).toEqual(['One 3']);
    s().next();
    expect(shown()).toBe('One 4');
  });

  it('tells a song’s two places in a playlist apart', () => {
    const song = make('Song', 4);
    setList(song);
    s().addToPlaylist(song);
    const again = s()
      .playlists.find((pl) => pl.id === s().activePlaylistId)!
      .items.at(-1)!;
    fromList(song, 1);
    s().clearSlide();
    s().select(song, again.id);
    s().next();
    expect(s().live.slide).toEqual({ presentationId: song, index: 0, playlistItemId: again.id });
  });

  it('jumps to the next group from where it was', () => {
    const song = s().createPresentation(
      { title: 'Song' },
      '[Verse 1]\nv1\n\n[Chorus]\nc\n\n[Verse 2]\nv2\n\n[Bridge]\nb\n\n[Chorus 2]\nc2',
    );
    s().select(song);
    s().goLive(song, 2);
    s().clearSlide();
    s().jumpToGroup('c');
    expect(shown()).toBe('c2');
  });

  it('keeps to its slide as the song is edited', () => {
    const song = make('Song', 6);
    const slides = () => getSequence(s().presentations[song]).map((e) => e.slide.id);
    s().select(song);
    s().goLive(song, 2);
    s().clearSlide();
    s().addSlide(song, slides()[0]);
    s().next();
    expect(shown()).toBe('Song 4');
    // The cleared one deleted, with one before it: the next one still comes next.
    s().clearSlide();
    const at = s().live.lastSlide!.index;
    s().deleteSlides(song, [slides()[0], slides()[at]]);
    s().next();
    expect(shown()).toBe('Song 5');
    // The first one, too.
    s().goLive(song, 0);
    s().clearSlide();
    s().deleteSlides(song, [slides()[0]]);
    const first = getSequence(s().presentations[song])[0].slide.text;
    s().prev();
    expect(shown()).toBeNull();
    s().next();
    expect(shown()).toBe(first);
  });

  it('brings back the last slide there is, when the song got shorter', () => {
    const song = make('Song', 5);
    s().select(song);
    s().goLive(song, 4);
    s().clearSlide();
    s().setPresentationText(song, words('Song', 2));
    s().prev();
    expect(shown()).toBe('Song 2');
  });

  it('is the same on the Announcements layer, apart from the slides', () => {
    const song = make('Song', 4);
    const loop = make('News', 4, { destination: 'announcements' });
    s().select(song);
    s().goLive(song, 1);
    s().goLive(loop, 1);
    s().clearLayers(['announcements']);
    s().next();
    expect(shown()).toBe('Song 3');
    s().select(loop);
    s().next();
    expect([shown(), shown('announcement')]).toEqual(['Song 3', 'News 3']);
  });

  it('starts from the top after a countdown or an outro', () => {
    useStore.setState({
      media: [
        { id: 'count', name: 'Countdown', kind: 'video', mime: 'video/mp4', countdown: true },
        { id: 'loop', name: 'Loop', kind: 'video', mime: 'video/mp4' },
      ],
    });
    const song = make('Song', 4);
    s().select(song);
    s().goLive(song, 1);
    s().clearAll();
    // A background put up in the meantime is no new start.
    s().setLiveMedia('loop');
    s().next();
    expect(shown()).toBe('Song 3');
    s().clearAll();
    s().setLiveMedia('count');
    s().next();
    expect(shown()).toBe('Song 1');
  });
});

describe('with a Bible passage', () => {
  const look = (chapter: number, verses: number[], book = 'John', extra = '') =>
    s().setBibleDraft({
      title: `${book} ${chapter}:${verses[0]}-${verses.at(-1)}`,
      themeId: 'theme-bible',
      ...bibleGroups(
        buildBibleSlides(
          [
            {
              reference: '',
              translation_id: 'TST',
              verses: verses.map((verse) => ({ book_name: book, chapter, verse, text: `${chapter}:${verse}${extra}` })),
            },
          ],
          { ...bibleSettings({} as Settings), translations: [{ bibleId: 'tst', verse: 'text', reference: 'caption' }] },
          500,
        ),
      ),
    });

  it('a sermon goes on where it was before the passage', () => {
    const sermon = make('Sermon', 12);
    s().select(sermon);
    s().goLive(sermon, 6);
    look(3, [16]);
    s().bibleStep(1);
    expect(shown()).toBe('3:16');
    s().next();
    expect(shown()).toBe('Sermon 8');
    s().bibleStep(1);
    s().prev();
    expect(shown()).toBe('Sermon 8');
    // And the passage, after the sermon's slide.
    look(23, [1, 2, 3], 'Psalms');
    s().bibleStep(1);
    s().next();
    expect(shown()).toBe('Sermon 9');
    s().bibleStep(1);
    expect(shown()).toBe('23:2');
  });

  it('the keys show the passage looked up, not the rest of the one on screen', () => {
    look(3, [16, 17, 18]);
    s().bibleStep(1);
    s().bibleStep(1);
    expect(shown()).toBe('3:17');
    look(8, [28], 'Romans');
    // Nothing changes until a key is pressed, and there's nothing before the new passage to go back to.
    expect(shown()).toBe('3:17');
    s().bibleStep(-1);
    expect(shown()).toBe('3:17');
    s().bibleStep(1);
    expect(shown()).toBe('8:28');
    s().bibleStep(1);
    expect(shown()).toBe('8:28');
  });

  it('go on from the verse on screen when the passage is looked up again with more around it', () => {
    look(3, [16]);
    s().bibleStep(1);
    look(3, [14, 15, 16, 17, 18]);
    s().bibleStep(1);
    expect(shown()).toBe('3:17');
    // Another translation: the next verse, in it, and where there's none, the same one.
    look(3, [14, 15, 16, 17, 18], 'John', ' again');
    s().bibleStep(1);
    expect(shown()).toBe('3:18 again');
    look(3, [14, 15, 16, 17, 18], 'John', ' once more');
    s().bibleStep(1);
    expect(shown()).toBe('3:18 once more');
    s().bibleStep(1);
    expect(shown()).toBe('3:18 once more');
  });

  it('go on after a clear, and back brings the verse up again', () => {
    look(3, [16, 17, 18]);
    s().bibleStep(1);
    s().clearAll();
    s().bibleStep(1);
    expect(shown()).toBe('3:17');
    s().clearAll();
    s().bibleStep(-1);
    expect(shown()).toBe('3:17');
    s().bibleStep(1);
    s().clearAll();
    // The end: from the first again.
    s().bibleStep(1);
    expect(shown()).toBe('3:16');
    expect(s().live.slide?.presentationId).toBe(BIBLE_LIVE_ID);
  });
});
