import { describe, expect, it } from 'vitest';
import {
  anotherBible,
  bibleLanguage,
  biblesByLanguage,
  bookLabel,
  findBook,
  KJV,
  loadBibleText,
  lookupLocal,
  lookupRange,
  offlineBibles,
  ONLINE_BIBLES,
  parseReference,
  RV1909,
  STANDARD_BOOKS,
  type BibleMeta,
  type PassageRange,
} from './bible';
import { bibleSettings } from './bibleSlides';
import { useStore } from './store';

const { books: text } = (await loadBibleText(KJV.id))!;
const verses = Object.entries(text).flatMap(([code, chapters]) =>
  chapters.flatMap((chapter, c) => chapter.map((words, v) => ({ at: `${code} ${c + 1}:${v + 1}`, words }))),
);
const read = async (reference: string) => (await lookupLocal(KJV, reference)).verses.map((v) => v.text).join(' ');

describe('The King James Version', () => {
  it('has every verse of the 66 books, under the usual numbers', () => {
    expect(Object.keys(text)).toEqual(STANDARD_BOOKS.map((b) => b.code));
    expect(Object.entries(text).map(([code, chapters]) => [code, chapters.map((c) => c.length)])).toEqual(
      STANDARD_BOOKS.map((b) => [b.code, b.verses]),
    );
    expect(verses).toHaveLength(31102);
  });

  it('is written cleanly', () => {
    const odd = (rx: RegExp) => verses.filter((v) => rx.test(v.words)).map((v) => v.at);
    // No other characters, no missing or stray spaces, no marks twice; no verse that's empty or cut in two.
    expect(odd(/[^ A-Za-z’(),.:;?!—-]/)).toEqual([]);
    expect(odd(/^ | $| {2}| [,.;:?!)’]|\( |[,.;:?!)](?=[A-Za-z])|[,.;:?!]{2}/)).toEqual([]);
    expect(odd(/^.{0,10}$/)).toEqual([]);
    expect(odd(/^[^A-Z(]/)).toEqual([]);
    // Every name is spelled one way, whether or not it has a hyphen, and in the usual capitals.
    const names = new Map<string, Set<string>>();
    for (const { words } of verses)
      for (const word of words.match(/[A-Za-z-]+/g)!) {
        const key = word.replace(/-/g, '').toLowerCase();
        names.set(key, (names.get(key) ?? new Set()).add(word.toLowerCase()));
      }
    expect([...names.values()].filter((spellings) => spellings.size > 1).map((s) => [...s])).toEqual([]);
  });

  it('keeps the capitals of the print: LORD for God’s name, Lord for the title', async () => {
    expect(await read('Genesis 2:4')).toMatch(/the LORD God made the earth/);
    expect(await read('Genesis 15:2')).toMatch(/^And Abram said, Lord GOD, what wilt thou give me/);
    expect(await read('Psalm 110:1')).toMatch(/^The LORD said unto my Lord, Sit thou at my right hand/);
    expect(await read('Psalm 24:1')).toBe('The earth is the LORD’S, and the fulness thereof; the world, and they that dwell therein.');
    expect(await read('Isaiah 6:1')).toMatch(/I saw also the Lord sitting upon a throne/);
    expect(await read('Exodus 3:14')).toMatch(/^And God said unto Moses, I AM THAT I AM: /);
    expect(await read('Revelation 19:16')).toMatch(/KING OF KINGS, AND LORD OF LORDS\.$/);
    // Words the print has in italics, as the translators added them, are like the rest.
    expect(await read('Psalm 23:1')).toBe('The LORD is my shepherd; I shall not want.');
    expect(await read('John 3:16')).toBe(
      'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.',
    );
  });

  it('leaves out the Psalms’ titles, the letters in Psalm 119 and the notes after Paul’s letters, as imported Bibles do', async () => {
    expect(await read('Psalm 3:1')).toMatch(/^LORD, how are they increased that trouble me!/);
    expect(await read('Psalm 119:9')).toMatch(/^Wherewithal shall a young man cleanse his way\?/);
    expect(text.PSA.filter(([first]) => /of David|chief Musician|Song of degrees|Maschil|Aleph/i.test(first))).toEqual([]);
    expect(await read('Psalm 72:20')).toBe('The prayers of David the son of Jesse are ended.');
    expect(await read('Habakkuk 3:19')).toMatch(/To the chief singer on my stringed instruments\.$/);
    for (const code of ['ROM', '1CO', '2CO', 'GAL', 'EPH', 'PHP', 'COL', '1TH', '2TH', '1TI', '2TI', 'TIT', 'PHM', 'HEB'])
      expect(text[code].at(-1)!.at(-1)).toMatch(/ Amen\.$/);
  });

  it('is looked up by its books’ names in English or Spanish, or for short', async () => {
    expect(await lookupLocal(KJV, 'Juan 3:16')).toMatchObject({ reference: 'John 3:16', translation_id: 'KJV' });
    for (const book of KJV.books)
      for (const name of [book.name, book.short, book.abbr, bookLabel(book)])
        if (name) expect([name, findBook(name, KJV.books)?.code]).toEqual([name, book.code]);
  });

  it('gives the same passage as the Spanish one beside it', async () => {
    const range = parseReference('Salmos 133', RV1909.books) as PassageRange;
    const [english, spanish] = await Promise.all([KJV, RV1909].map((b) => lookupRange(b, range)));
    expect(english.verses.map((v) => v.verse)).toEqual(spanish.verses.map((v) => v.verse));
    expect(english.verses[0].text).toMatch(/^Behold, how good and how pleasant it is for brethren to dwell together in unity!/);
    expect(spanish.verses[0].text).toMatch(/habitar los hermanos igualmente en uno!/);
  });

  it('is read until another is chosen, and by whoever used the online one', () => {
    const { settings } = useStore.getInitialState();
    expect(bibleSettings(settings).translations.map((t) => t.bibleId)).toEqual([KJV.id]);
    expect(KJV.id).toBe('kjv');
    expect(ONLINE_BIBLES.map((b) => b.id)).not.toContain(KJV.id);
  });

  it('is listed after the Bibles imported, with the English ones, and is the one put beside Spanish', () => {
    const imported = (id: string, language: string): BibleMeta => ({ ...KJV, id, language });
    expect(bibleLanguage(KJV)).toBe('English');
    const [nlt, rvr] = [imported('nlt', 'eng'), imported('rvr', 'spa')];
    expect(biblesByLanguage(offlineBibles([rvr, nlt])).map(([language, list]) => [language, list.map((b) => b.id)])).toEqual([
      ['English', ['nlt', 'kjv']],
      ['Spanish', ['rvr', 'rv1909']],
    ]);
    expect(anotherBible(['rv1909'], [])).toBe('kjv');
    expect(anotherBible(['rvr'], [rvr])).toBe('kjv');
    expect(anotherBible(['rvr'], [nlt, rvr])).toBe('nlt');
    expect(anotherBible(['kjv'], [])).toBe('rv1909');
    expect(anotherBible(['kjv', 'rv1909'], [])).toBe('web');
  });
});
