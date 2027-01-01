import { describe, expect, it } from 'vitest';
import { STANDARD_BOOKS, bibleLanguage, biblesByLanguage, formatRange, parseReference, referenceIn, type Passage } from './bible';
import {
  BIBLE_DRAFT_ID,
  BIBLE_LIVE_ID,
  bibleGroups,
  SPLIT_COLORS,
  bibleSettings,
  buildBibleSlides,
  rangeLabel,
  sameBibleSlides,
  slideCapacity,
  splitText,
  verseTag,
  verseTagColor,
} from './bibleSlides';
import { getSequence } from './lyrics';
import { useStore } from './store';
import { defaultThemes } from './seed';
import type { BibleSettings, Settings } from './types';

// Made-up verse text: the tests only care how verses are laid out.
const passage = (book: string, abbr: string, reference: string, verses: [number, number, string][]): Passage => ({
  reference,
  translation_id: abbr,
  verses: verses.map(([chapter, verse, text]) => ({ book_name: book, chapter, verse, text })),
});

const english = passage('Genesis', 'TST', 'Genesis 25:30-32', [
  [25, 30, 'First verse text.'],
  [25, 31, 'Second   verse\ntext.'],
  [25, 32, 'Third verse text.'],
]);
const spanish = passage('Génesis', 'PRB', 'Génesis 25:30-32', [
  [25, 30, 'Primer versículo.'],
  [25, 31, 'Segundo versículo.'],
  [25, 32, 'Tercer versículo.'],
]);

const settings = (patch: Partial<BibleSettings> = {}): BibleSettings => ({
  ...bibleSettings({} as Settings),
  translations: [{ bibleId: 'tst', verse: 'text', reference: 'caption' }],
  ...patch,
});

describe('Bible slides', () => {
  it('puts each verse on its own slide, with its reference in the caption box', () => {
    const slides = buildBibleSlides([english], settings(), 500);
    expect(slides.map((s) => [s.label, s.text, s.caption])).toEqual([
      ['Genesis 25:30', 'First verse text.', 'Genesis 25:30'],
      ['Genesis 25:31', 'Second verse text.', 'Genesis 25:31'],
      ['Genesis 25:32', 'Third verse text.', 'Genesis 25:32'],
    ]);
  });

  it('fills slides with as many verses as fit when not breaking on each verse', () => {
    const slides = buildBibleSlides([english], settings({ breakOnNewVerse: false }), 40);
    expect(slides.map((s) => s.label)).toEqual(['Genesis 25:30-31', 'Genesis 25:32']);
    expect(slides[0].text).toBe('First verse text. Second verse text.');
  });

  it('shows verse numbers as superscripts', () => {
    const [first] = buildBibleSlides([english], settings({ showVerseNumbers: true, breakOnNewVerse: false }), 500);
    expect(first.text).toBe('³⁰ First verse text. ³¹ Second verse text. ³² Third verse text.');
  });

  it('places references by the chosen style, with the translation if asked', () => {
    const captions = (references: BibleSettings['references'], displayTranslation = false) =>
      buildBibleSlides([english], settings({ references, displayTranslation }), 500).map((s) => s.caption);
    expect(captions('passage-each')).toEqual(['Genesis 25:30-32', 'Genesis 25:30-32', 'Genesis 25:30-32']);
    expect(captions('passage-last')).toEqual([undefined, undefined, 'Genesis 25:30-32']);
    expect(captions('none')).toEqual([undefined, undefined, undefined]);
    expect(captions('verse', true)[0]).toBe('Genesis 25:30 TST');
  });

  it('follows the Verse and Reference box choices', () => {
    const [both] = buildBibleSlides([english], settings({ translations: [{ bibleId: 'tst', verse: 'text', reference: 'text' }] }), 500);
    expect([both.text, both.caption]).toEqual(['First verse text.\nGenesis 25:30', undefined]);
    const [swapped] = buildBibleSlides(
      [english],
      settings({ translations: [{ bibleId: 'tst', verse: 'caption', reference: 'text' }] }),
      500,
    );
    expect([swapped.text, swapped.caption]).toEqual(['Genesis 25:30', 'First verse text.']);
  });

  it('lines up a second translation verse by verse', () => {
    const s = settings({
      translations: [
        { bibleId: 'tst', verse: 'text', reference: 'caption' },
        { bibleId: 'prb', verse: 'text', reference: 'none' },
      ],
    });
    const [first] = buildBibleSlides([english, spanish], s, 500);
    expect(first.text).toBe('First verse text.\n\nPrimer versículo.');
    expect(first.caption).toBe('Genesis 25:30');
  });

  it('labels ranges across chapters and makes one group per slide', () => {
    const across = passage('Genesis', 'TST', '', [
      [25, 34, 'a'],
      [26, 1, 'b'],
    ]).verses;
    expect(rangeLabel(across)).toBe('Genesis 25:34-26:1');
    const { groups, arrangement } = bibleGroups(buildBibleSlides([english], settings(), 500));
    expect(groups.map((g) => g.name)).toEqual(['Genesis 25:30', 'Genesis 25:31', 'Genesis 25:32']);
    expect(arrangement).toEqual(groups.map((g) => g.id));
  });

  it('estimates how much text the template holds', () => {
    const bible = defaultThemes.find((t) => t.id === 'theme-bible')!;
    expect(slideCapacity(bible)).toBeGreaterThan(150);
    expect(slideCapacity({ ...bible, fontSize: 300 })).toBeLessThan(slideCapacity(bible));
  });
});

describe('standard versification', () => {
  it('knows every book, chapter and verse count for online translations', () => {
    expect(STANDARD_BOOKS).toHaveLength(66);
    expect(STANDARD_BOOKS.reduce((n, b) => n + b.verses.length, 0)).toBe(1189);
    expect(STANDARD_BOOKS.reduce((n, b) => n + b.verses.reduce((m, v) => m + v, 0), 0)).toBe(31102);
    const range = parseReference('Gen 25:30-34', STANDARD_BOOKS);
    expect(range).toMatchObject({ chapter: 25, verse: 30, endVerse: 34 });
    expect(parseReference('Psalm 119', STANDARD_BOOKS)).toMatchObject({ endVerse: 176 });
  });

  it('says how many chapters a book has, one or several', () => {
    expect(parseReference('Jude 1:2-3:1', STANDARD_BOOKS)).toEqual({ error: 'Jude has 1 chapter.' });
    expect(parseReference('Ruth 9', STANDARD_BOOKS)).toEqual({ error: 'Ruth has 4 chapters.' });
  });

  it('reads a one-chapter book’s numbers as verses, as it’s cited', () => {
    const range = (ref: string) => {
      const r = parseReference(ref, STANDARD_BOOKS);
      return 'error' in r ? r.error : formatRange(r);
    };
    expect(range('Jude 24-25')).toBe('Jude 1:24-25');
    expect(range('Philemon 6')).toBe('Philemon 1:6');
    expect(range('3 John 1:4')).toBe('3 John 1:4');
    // "Jude 1" is the whole book, as with any chapter.
    expect(range('Jude 1')).toBe('Jude 1');
    expect(range('Jude 1-4')).toBe('Jude 1:1-4');
    expect(range('Jude 30')).toBe('Jude 1 has 25 verses.');
  });

  it('reads books written with their number as a word, and Revelations', () => {
    const range = (ref: string) => {
      const r = parseReference(ref, STANDARD_BOOKS);
      return 'error' in r ? r.error : formatRange(r);
    };
    expect(range('First John 1:9')).toBe('1 John 1:9');
    expect(range('2nd Kings 2')).toBe('2 Kings 2');
    expect(range('Third John 4')).toBe('3 John 1:4');
    expect(range('Revelations 22:21')).toBe('Revelation 22:21');
    expect(range('John 3 16')).toBe('John 3:16');
  });
});

describe('Bible mode in the store', () => {
  const draftOf = (slides: ReturnType<typeof buildBibleSlides>) => ({
    title: 'Genesis 25:30-32 (TST)',
    themeId: 'theme-bible',
    ...bibleGroups(slides),
  });

  it('shows a copy, so a new passage typed meanwhile leaves the screen alone', () => {
    const s = useStore.getState();
    s.setBibleDraft(draftOf(buildBibleSlides([english], settings(), 500)));
    s.showBibleSlide(1);
    expect(useStore.getState().live.slide).toMatchObject({ presentationId: BIBLE_LIVE_ID, index: 1 });
    s.setBibleDraft(draftOf(buildBibleSlides([spanish], settings(), 500)));
    const live = useStore.getState().presentations[BIBLE_LIVE_ID];
    expect(live.groups[1].slides[0].text).toBe('Second verse text.');
    expect(live.hidden).toBe(true);
  });

  it('tells a passage made again from another one, or the same in another theme', () => {
    const [once, again] = [english, english].map((p) => draftOf(buildBibleSlides([p], settings(), 500)));
    expect(again.groups[0].id).not.toBe(once.groups[0].id);
    // As it's saved, too.
    expect(sameBibleSlides(JSON.parse(JSON.stringify(once)) as typeof once, again)).toBe(true);
    expect(sameBibleSlides(once, draftOf(buildBibleSlides([spanish], settings(), 500)))).toBe(false);
    expect(sameBibleSlides(once, { ...again, themeId: 'theme-classic' })).toBe(false);
  });

  it('steps through the verses on screen with the arrow keys', () => {
    const s = useStore.getState();
    s.setBibleDraft(draftOf(buildBibleSlides([english], settings(), 500)));
    s.showBibleSlide(1);
    s.bibleStep(1);
    expect(useStore.getState().live.slide?.index).toBe(2);
    s.bibleStep(1);
    expect(useStore.getState().live.slide?.index).toBe(2);
    s.bibleStep(-1);
    expect(useStore.getState().live.slide?.index).toBe(1);
  });

  it('saves the passage to a library and playlist, or into the selected presentation', () => {
    const s = useStore.getState();
    s.setBibleDraft(draftOf(buildBibleSlides([english], settings(), 500)));
    const playlist = useStore.getState().playlists[0];
    const id = s.saveBible({ title: 'Genesis 25:30-32', category: 'scripture', playlistId: playlist.id })!;
    const saved = useStore.getState().presentations[id];
    expect([saved.title, saved.category, saved.themeId, saved.hidden]).toEqual(['Genesis 25:30-32', 'scripture', 'theme-bible', undefined]);
    expect(saved.groups[0].id).not.toBe(useStore.getState().presentations[BIBLE_DRAFT_ID].groups[0].id);
    expect(useStore.getState().playlists[0].items.some((i) => i.type === 'presentation' && i.presentationId === id)).toBe(true);

    const target = s.createPresentation({ title: 'Sermon' }, '[Intro]\nWelcome');
    s.copyBibleTo(target);
    const sermon = useStore.getState().presentations[target];
    expect(getSequence(sermon).map((e) => e.slide.text)).toEqual([
      'Welcome',
      'First verse text.',
      'Second verse text.',
      'Third verse text.',
    ]);
  });
});

describe('long verses', () => {
  const long = passage('Exodus', 'TST', 'Exodus 1:1-2', [
    [1, 1, 'Short verse.'],
    [
      1,
      2,
      'Then he arose and went to the town, and when he came to the gate of the city, behold, a widow was there gathering sticks; and he called to her and said, bring me a little water in a vessel, that I may drink.',
    ],
  ]);
  const otro = passage('Éxodo', 'PRB', 'Éxodo 1:1-2', [
    [1, 1, 'Versículo corto.'],
    [
      1,
      2,
      'Entonces él se levantó y se fue a la ciudad, y cuando llegó a la puerta, he aquí una viuda que estaba allí recogiendo leña; y él la llamó, y le dijo: te ruego que me traigas un poco de agua en un vaso, para que beba.',
    ],
  ]);

  it('go over several slides, each with the verse as its reference, as in ProPresenter', () => {
    const slides = buildBibleSlides([long], settings(), 120);
    expect(slides.map((s) => s.label)).toEqual(['Exodus 1:1', 'Exodus 1:2', 'Exodus 1:2']);
    expect(slides[1].caption).toBe('Exodus 1:2');
    // Split at the end of a clause, with nothing lost.
    expect(slides[1].text).toMatch(/[;,]$/);
    expect(`${slides[1].text} ${slides[2].text}`).toBe(long.verses[1].text);
  });

  it('fit on one slide when the template has room', () => {
    expect(buildBibleSlides([long], settings(), 1000)).toHaveLength(2);
  });

  it('split a second translation into as many parts', () => {
    const slides = buildBibleSlides(
      [long, otro],
      settings({
        translations: [
          { bibleId: 'tst', verse: 'text', reference: 'caption' },
          { bibleId: 'prb', verse: 'text', reference: 'caption' },
        ],
      }),
      120,
    );
    expect(slides).toHaveLength(3);
    expect(slides[1].text.split('\n\n')).toHaveLength(2);
    expect(slides[2].text).toContain('para que beba.');
  });

  it('only number the first part of a verse', () => {
    const slides = buildBibleSlides([long], settings({ showVerseNumbers: true }), 120);
    expect(slides[1].text.startsWith('² ')).toBe(true);
    expect(slides[2].text.startsWith('²')).toBe(false);
  });

  it("put a split verse's slides in one group, each labelled with the verse", () => {
    const { groups, arrangement } = bibleGroups(buildBibleSlides([long], settings(), 120));
    expect(groups.map((g) => [g.name, g.slides.length])).toEqual([
      ['Exodus 1:1', 1],
      ['Exodus 1:2', 2],
    ]);
    expect(groups[1].slides.map((sl) => sl.label?.name)).toEqual(['Exodus 1:2', 'Exodus 1:2']);
    expect(arrangement).toEqual(groups.map((g) => g.id));
  });

  it("color a split verse's labels, a different color for each split verse in a row", () => {
    const two = passage('Exodus', 'TST', 'Exodus 1:1-3', [
      [1, 1, 'Short verse.'],
      [1, 2, long.verses[1].text],
      [1, 3, long.verses[1].text],
    ]);
    const { groups } = bibleGroups(buildBibleSlides([two], settings(), 120));
    const colors = groups.map((g) => [...new Set(g.slides.map((sl) => sl.label?.color))]);
    expect(colors[0]).toEqual([groups[0].color]);
    expect(colors[1]).toEqual([SPLIT_COLORS[0]]);
    expect(colors[2]).toEqual([SPLIT_COLORS[1]]);
  });

  it('take the colors chosen in Settings, in their order', () => {
    const { groups } = bibleGroups(buildBibleSlides([long], settings(), 120), ['#123456']);
    expect(groups[1].slides.map((sl) => sl.label?.color)).toEqual(['#123456', '#123456']);
  });

  it('keep reading a Bible imported again, or another one when it is removed', () => {
    const meta = (id: string, name: string, abbreviation: string) => ({ id, name, abbreviation, books: [] });
    const s = useStore.getState();
    s.addBible(meta('one', 'Primera', 'PRI'));
    s.addBible(meta('two', 'Segunda', 'SEG'));
    const rows = (...ids: string[]) => ids.map((bibleId) => ({ bibleId, verse: 'text' as const, reference: 'none' as const }));
    s.updateSettings({ bible: { translations: rows('two', 'one') } });
    const reading = () => useStore.getState().settings.bible?.translations?.map((t) => t.bibleId);
    // The same file imported again: a new copy, read in its place.
    s.addBible(meta('two-again', 'Segunda', 'SEG'));
    expect(reading()).toEqual(['two-again', 'one']);
    // Removed: the other imported Bible takes its place rather than appearing twice.
    s.deleteBible('two-again');
    expect(reading()).toEqual(['one']);
    // The last one removed: the English one that comes with Lumen.
    s.deleteBible('one');
    expect(reading()).toEqual(['kjv']);
  });

  it('name the passage the new translation’s way when the main translation changes', () => {
    const spanish = [
      { code: 'JHN', name: 'San Juan', short: 'Juan', abbr: 'Jn', verses: STANDARD_BOOKS.find((b) => b.code === 'JHN')!.verses },
    ];
    expect(referenceIn('Juan 3:16-18', spanish, STANDARD_BOOKS)).toBe('John 3:16-18');
    expect(referenceIn('Juan 3', spanish, STANDARD_BOOKS)).toBe('John 3');
    expect(referenceIn('John 3:16', STANDARD_BOOKS, spanish)).toBe('Juan 3:16');
    // Typed for short, or not a reference at all: left as typed.
    expect(referenceIn('Jn 3:16', spanish, STANDARD_BOOKS)).toBe('Jn 3:16');
    expect(referenceIn('Hechos 2', spanish, STANDARD_BOOKS)).toBe('Hechos 2');
  });

  it('splits text into even parts at clause ends', () => {
    expect(splitText('One two three. Four five six.', 2)).toEqual(['One two three.', 'Four five six.']);
    expect(splitText('abc', 1)).toEqual(['abc']);
    // Text too short for that many pieces (a parallel translation's shorter verse) isn't cut inside a word.
    expect(splitText('Two b.', 4)).toEqual(['Two', 'b.', '', '']);
    // Writing without spaces still splits, between characters.
    expect(splitText('起初神創造天地地是空虛混沌', 2)).toEqual(['起初神創造天地', '地是空虛混沌']);
  });

  it('a template with a bigger font holds fewer characters', () => {
    const t = defaultThemes[0];
    expect(slideCapacity({ ...t, fontSize: 140 })).toBeLessThan(slideCapacity({ ...t, fontSize: 70 }));
  });
});

describe('a saved Bible passage in Show mode', () => {
  const slides = (labels: string[]) => bibleGroups(labels.map((label) => ({ label, text: label })));
  it('tags each slide with its verse number, as Bible mode does', () => {
    const p = slides(['1 Tesalonicenses 5:12', '1 Tesalonicenses 5:13']);
    expect(p.groups.flatMap((g) => g.slides.map((sl) => verseTag(p, g.name, sl)))).toEqual(['12', '13']);
    // A run of verses, and verses from two chapters (the chapter then shows too).
    const two = slides(['Genesis 25:30-31', 'Genesis 25:34-26:2']);
    expect(two.groups.map((g) => verseTag(two, g.name, g.slides[0]))).toEqual(['25:30-31', '25:34-26:2']);
    const one = slides(['Jeremías 3:15']);
    expect(verseTag(one, one.groups[0].name, one.groups[0].slides[0])).toBe('15');
    // A single run into the next chapter keeps both chapters, as Bible mode shows it.
    const across = slides(['1 Juan 1:10-2:1']);
    expect(verseTag(across, across.groups[0].name, across.groups[0].slides[0])).toBe('1:10-2:1');
  });
  it('colors each verse’s number as Bible mode does: the Split Verse Colors in turn', () => {
    const colors = ['#111111', '#222222', '#333333'];
    const p = slides(['Proverbios 1:1', 'Proverbios 1:2', 'Proverbios 1:3', 'Proverbios 1:4']);
    expect(p.groups.map((g) => verseTagColor(p, g, g.slides[0], colors))).toEqual(['#111111', '#222222', '#333333', '#111111']);
    // A verse over two slides: both in its color.
    const split = bibleGroups([
      { label: 'Juan 3:16', text: 'a' },
      { label: 'Juan 3:17', text: 'b' },
      { label: 'Juan 3:17', text: 'c' },
    ]);
    expect(split.groups[1].slides.map((sl) => verseTagColor(split, split.groups[1], sl, colors))).toEqual(['#222222', '#222222']);
    // A run of verses on one slide is more than one verse too.
    const run = slides(['Juan 3:16-18']);
    expect(verseTagColor(run, run.groups[0], run.groups[0].slides[0], colors)).toBe('#111111');
  });
  it('colors no number when the passage is one verse, nor a slide that isn’t a verse’s', () => {
    const one = slides(['Jeremías 3:15']);
    expect(verseTagColor(one, one.groups[0], one.groups[0].slides[0], ['#111111'])).toBeUndefined();
    const p = slides(['Juan 3:16', 'Juan 3:17']);
    expect(verseTagColor(p, p.groups[0], { label: { name: 'Pastor reads', color: '' } }, ['#111111'])).toBeUndefined();
  });
  it('leaves other labels as they are', () => {
    const song = {
      groups: [{ id: 'g', name: 'Verse 1', color: '', slides: [{ id: 's', text: '', label: { name: 'Key change', color: '' } }] }],
    };
    expect(verseTag(song, 'Verse 1', song.groups[0].slides[0])).toBeNull();
    // A label of its own on a Bible slide.
    expect(verseTag(song, 'Juan 3:16', { label: { name: 'Pastor reads', color: '' } })).toBeNull();
  });
});

describe('Bibles by language', () => {
  const book = (name: string) => [{ code: 'JHN', name, short: name, abbr: '', verses: [1] }];
  it('groups English first, then Spanish, from the file’s language or its book names', () => {
    const bibles = [
      { id: 'rvr', name: 'Biblia Reina Valera 1960', language: 'spa', books: book('San Juan') },
      { id: 'niv', name: 'New International Version', books: book('John') },
      { id: 'nvi', name: 'Nueva Versión Internacional - Español', books: book('Juan') },
      { id: 'kjv', name: 'King James Version', language: 'eng', books: book('John') },
      { id: 'lsg', name: 'Louis Segond', language: 'fra', books: book('Jean') },
    ];
    expect(biblesByLanguage(bibles).map(([language, list]) => [language, list.map((b) => b.id)])).toEqual([
      ['English', ['niv', 'kjv']],
      ['Spanish', ['rvr', 'nvi']],
      ['French', ['lsg']],
    ]);
    expect(bibleLanguage({ books: book('Jean') })).toBe('Other Languages');
  });

  it('goes by the language, not the region', () => {
    expect(bibleLanguage({ language: 'en-US', books: book('John') })).toBe('English');
    expect(bibleLanguage({ language: 'es-419', books: book('Juan') })).toBe('Spanish');
    expect(bibleLanguage({ language: 'es_MX', books: book('Juan') })).toBe('Spanish');
    expect(bibleLanguage({ language: 'pt-BR', books: book('João') })).toBe('Portuguese');
  });

  it('goes by the book names when the code names no one language', () => {
    expect(bibleLanguage({ language: 'und', books: book('Juan') })).toBe('Spanish');
    expect(bibleLanguage({ language: 'mul', books: book('John') })).toBe('English');
    expect(bibleLanguage({ language: 'zxx', books: book('Jean') })).toBe('Other Languages');
  });
});

describe('verses apart', () => {
  const some: Passage = {
    reference: 'Juan 3:16,18-19',
    translation_id: 'RV',
    verses: [16, 18, 19].map((verse) => ({
      book_name: 'Juan',
      chapter: 3,
      verse,
      text: `Versículo ${verse}.`,
      ...(verse === 18 ? { apart: true as const } : {}),
    })),
  };

  it('are named with a comma where they don’t go on', () => {
    expect(rangeLabel(some.verses)).toBe('Juan 3:16,18-19');
    expect(rangeLabel(some.verses.slice(1))).toBe('Juan 3:18-19');
    const row = [{ bibleId: 'a', verse: 'text' as const, reference: 'caption' as const }];
    const each = buildBibleSlides([some], settings({ translations: row }), 400);
    expect(each.map((s) => [s.label, s.caption])).toEqual(['16', '18', '19'].map((v) => [`Juan 3:${v}`, `Juan 3:${v}`]));
    const [together] = buildBibleSlides([some], settings({ translations: row, breakOnNewVerse: false, showVerseNumbers: true }), 400);
    expect(together).toEqual({
      label: 'Juan 3:16,18-19',
      text: '¹⁶ Versículo 16. ¹⁸ Versículo 18. ¹⁹ Versículo 19.',
      caption: 'Juan 3:16,18-19',
    });
    // Saved, it's tagged and colored as other verses are.
    const p = bibleGroups([together]);
    expect(verseTag(p, p.groups[0].name, p.groups[0].slides[0])).toBe('16,18-19');
    expect(verseTagColor(p, p.groups[0], p.groups[0].slides[0], ['#111111'])).toBe('#111111');
  });

  it('are named another translation’s way, without the name of the Bible they were copied from', () => {
    const spanish = STANDARD_BOOKS.map((b) => (b.code === 'JHN' ? { ...b, name: 'Juan', short: 'Juan' } : b));
    expect(referenceIn('Juan 3:16,18', spanish, STANDARD_BOOKS)).toBe('John 3:16,18');
    expect(referenceIn('Juan 3:16 RVR1960', spanish, STANDARD_BOOKS)).toBe('John 3:16');
    expect(referenceIn('Jn 3:16,18', spanish, STANDARD_BOOKS)).toBe('Jn 3:16,18');
  });
});

describe('verses joined in one', () => {
  // A Bible whose translators joined Genesis 1:6-7, beside one that has them apart, and the slides of both.
  const verse = (n: number, text: string, end?: number) => ({ book_name: 'Génesis', chapter: 1, verse: n, ...(end ? { end } : {}), text });
  const joined: Passage = {
    reference: 'Génesis 1:5-8',
    translation_id: 'TLA',
    verses: [verse(5, 'cinco'), verse(6, 'seis y siete', 7), verse(8, 'ocho')],
  };
  const apart: Passage = {
    reference: 'Genesis 1:5-8',
    translation_id: 'KJV',
    verses: [verse(5, 'five'), verse(6, 'six'), verse(7, 'seven'), verse(8, 'eight')].map((v) => ({ ...v, book_name: 'Genesis' })),
  };
  const settings = (patch: Partial<BibleSettings> = {}): BibleSettings => ({
    ...bibleSettings(useStore.getState().settings),
    translations: [
      { bibleId: 'a', verse: 'text', reference: 'caption' },
      { bibleId: 'b', verse: 'text', reference: 'none' },
    ],
    showVerseNumbers: true,
    ...patch,
  });

  it('are named with all their numbers', () => {
    expect(rangeLabel(joined.verses)).toBe('Génesis 1:5-8');
    expect(rangeLabel([joined.verses[1]])).toBe('Génesis 1:6-7');
    expect(rangeLabel(joined.verses.slice(0, 2))).toBe('Génesis 1:5-7');
    expect(buildBibleSlides([joined], settings(), 400).map((s) => [s.label, s.text])).toEqual([
      ['Génesis 1:5', '⁵ cinco'],
      ['Génesis 1:6-7', '⁶⁻⁷ seis y siete'],
      ['Génesis 1:8', '⁸ ocho'],
    ]);
  });

  it('are beside each of the same verses in a Bible that has them apart, and the other way around', () => {
    expect(buildBibleSlides([joined, apart], settings(), 400).map((s) => s.text)).toEqual([
      '⁵ cinco\n\n⁵ five',
      '⁶⁻⁷ seis y siete\n\n⁶ six ⁷ seven',
      '⁸ ocho\n\n⁸ eight',
    ]);
    expect(buildBibleSlides([apart, joined], settings(), 400).map((s) => s.text)).toEqual([
      '⁵ five\n\n⁵ cinco',
      '⁶ six\n\n⁶⁻⁷ seis y siete',
      '⁷ seven\n\n⁶⁻⁷ seis y siete',
      '⁸ eight\n\n⁸ ocho',
    ]);
    // Once on a slide with all of them.
    expect(buildBibleSlides([apart, joined], settings({ breakOnNewVerse: false }), 400).map((s) => s.text)).toEqual([
      '⁵ five ⁶ six ⁷ seven ⁸ eight\n\n⁵ cinco ⁶⁻⁷ seis y siete ⁸ ocho',
    ]);
  });

  it('a translation that isn’t there is left out, the first one too', () => {
    expect(buildBibleSlides([null, apart], settings(), 400).map((s) => [s.label, s.text])[0]).toEqual(['Genesis 1:5', '⁵ five']);
    expect(buildBibleSlides([null, null], settings(), 400)).toEqual([]);
  });
});
