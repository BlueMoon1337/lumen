import { afterEach, describe, expect, it, vi } from 'vitest';

/** The imported Bibles' words: a stand-in for the browser's database. */
const db = vi.hoisted(() => new Map<string, unknown>());
vi.mock('./idb', () => ({
  idbRequest: async (_store: string, _mode: string, run: (s: unknown) => { result: unknown }) =>
    run({
      get: (id: string) => ({ result: db.get(id) }),
      put: (value: unknown, id: string) => ({ result: db.set(id, value) }),
      delete: (id: string) => ({ result: db.delete(id) }),
    }).result,
}));

const { findBook, formatRange, lookupLocal, lookupOnline, parseReference, putBibleText, RV1909, STANDARD_BOOKS } = await import('./bible');
type BibleMeta = import('./bible').BibleMeta;
type BibleText = import('./bible').BibleText;
type PassageRange = import('./bible').PassageRange;

/** A Bible of Genesis 1 and Matthew 17, its words its own references: joined verses have none of their own. */
async function bible(id: string, text: BibleText): Promise<BibleMeta> {
  await putBibleText(id, text);
  const books = Object.entries(text.books).map(([code, chapters]) => ({
    ...STANDARD_BOOKS.find((b) => b.code === code)!,
    verses: chapters.map((c) => c.length),
  }));
  return { id, name: id, abbreviation: 'TLA', books };
}
const books = { GEN: [['1', '2', '3-5', '', '', '6', '7-8', '']], MAT: [...Array<string[]>(16).fill(['x']), ['1', '2', '', '4']] };
const joined = { GEN: { '1:3': 5, '1:7': 8 }, MAT: {} };
const found = async (meta: BibleMeta, reference: string) => {
  const p = await lookupLocal(meta, reference);
  return [p.reference, ...p.verses.map((v) => v.text)];
};

describe('a Bible that joins verses in one', () => {
  it('shows them for any of their numbers, and says which they are', async () => {
    const meta = await bible('new', { books, joined });
    for (const one of ['Genesis 1:3', 'Genesis 1:4', 'Genesis 1:5', 'Genesis 1:3-4', 'Genesis 1:4-5'])
      expect(await found(meta, one), one).toEqual(['Genesis 1:3-5', '3-5']);
    expect(await found(meta, 'Genesis 1:1')).toEqual(['Genesis 1:1', '1']);
    expect(await found(meta, 'Genesis 1:2-4')).toEqual(['Genesis 1:2-5', '2', '3-5']);
    expect(await found(meta, 'Genesis 1:5-7')).toEqual(['Genesis 1:3-8', '3-5', '6', '7-8']);
    expect(await found(meta, 'Genesis 1:8')).toEqual(['Genesis 1:7-8', '7-8']);
    expect(await found(meta, 'Genesis 1')).toEqual(['Genesis 1', '1', '2', '3-5', '6', '7-8']);
    expect((await lookupLocal(meta, 'Genesis 1:4')).verses[0]).toMatchObject({ verse: 3, end: 5 });
    expect((await lookupLocal(meta, 'Genesis 1:6')).verses[0]).not.toHaveProperty('end');
  });

  it('does so too when it was imported before Lumen kept which they are', async () => {
    const meta = await bible('old', { books });
    expect(await found(meta, 'Genesis 1:4')).toEqual(['Genesis 1:3-5', '3-5']);
    expect(await found(meta, 'Genesis 1:8')).toEqual(['Genesis 1:7-8', '7-8']);
  });

  it('doesn’t pass the verse before off as one it leaves out', async () => {
    // Not joined, as its file says, or one that newer translations leave out (Matthew 17:21).
    const meta = await bible('new', { books, joined });
    await expect(found(meta, 'Matthew 17:3')).rejects.toThrow('TLA doesn’t have Matthew 17:3. Some Bibles leave it out.');
    expect(await found(meta, 'Matthew 17:2-4')).toEqual(['Matthew 17:2-4', '2', '4']);
    const verses = Array.from({ length: 22 }, (_, i) => (i === 20 ? '' : String(i + 1)));
    const old = await bible('old', { books: { MAT: [...Array<string[]>(16).fill(['x']), verses] } });
    await expect(found(old, 'Matthew 17:21')).rejects.toThrow('TLA doesn’t have Matthew 17:21.');
    expect(await found(old, 'Matthew 17:20')).toEqual(['Matthew 17:20', '20']);
  });
});

describe('a reference', () => {
  const read = (reference: string, books = RV1909.books) => {
    const r = parseReference(reference, books);
    return 'error' in r ? `No: ${r.error}` : formatRange(r);
  };
  const all = (references: string[], is: string) => {
    for (const r of references) expect(read(r), r).toBe(is);
  };

  it('may have verses apart, which are in order and a range where they meet', () => {
    all(
      ['Juan 3:16,18', 'Juan 3:16, 18', 'Jn 3.16 y 18', 'Juan 3,16,18', 'Juan 3 16;18', 'John 3:16 and 18', 'Juan 3:18 & 16'],
      'Juan 3:16,18',
    );
    all(['Juan 3:16-18,20-21', 'Juan 3:16-18a, 20 - 21b', 'Juan 3:20,21,16-17,18'], 'Juan 3:16-18,20-21');
    all(['Juan 3:16,17', 'Juan 3:17, 16', 'Juan 3:16-17,17'], 'Juan 3:16-17');
    all(['1 Juan 1:7,9', 'I Juan capítulo 1, versículos 7 y 9'], '1 Juan 1:7,9');
    expect(read('Juan 3:16,30-99')).toBe('Juan 3:16,30-36');
    expect(read('Juan 3:16,37')).toBe('No: Juan 3 has 36 verses.');
    expect(read('Juan 3:16,20-18')).toBe('No: The end of the range comes before the start.');
    // Chapters are still chapters.
    expect(read('Salmos 23 y 24')).toBe('Salmos 23-24');
    expect(read('Salmos 1, 2')).toBe('Salmos 1:2');
  });

  it('may have the name of a Bible after it, or the verse’s own words, as it’s copied', () => {
    all(
      ['Juan 3:16 RVR1960', 'juan 3:16 nvi', 'Juan 3:16 (RVR 60)', 'Juan 3:16 [NVI]', 'Juan 3:16 – RV1909', '“Juan 3:16” (NTV)'].concat([
        'Juan 3:16 Reina-Valera 1960 (RVR1960)',
        'John 3:16 King James Version',
        'Juan 3:16 Palabras del versículo, 12 de ellas.',
      ]),
      'Juan 3:16',
    );
    all(['1 Juan 3 NVI', 'Primera de Juan 3 (RVR1960)'], '1 Juan 3');
    expect(read('Juan 3:16,18 RVR1960')).toBe('Juan 3:16,18');
    // What's wrong with it is said without the name; and another passage isn't a name.
    expect(read('Jaun 3:16 RVR1960')).toBe('No: No book matches “Jaun”.');
    expect(read('Juan 22:1 NVI')).toBe('No: Juan has 21 chapters.');
    for (const two of ['Juan 3:16 Romanos 8:28', 'Juan 3:16 y Romanos 8', 'Salmos 23, Salmos 24'])
      expect(read(two), two).toMatch(/^No: No book/);
  });

  it('may end in “ss” or “ff”, for the rest of the chapter, and have a semicolon for its colon', () => {
    all(['Juan 3:16ss', 'Juan 3:16 ss.', 'Juan 3:16 y ss', 'John 3:16ff'], 'Juan 3:16-36');
    all(['Juan 3;16-18', 'Juan 3; 16-18'], 'Juan 3:16-18');
  });

  it('finds books by the short names of any Bible', () => {
    const short =
      'JDG Jc,Jg,Jgs,Jue|1SA 1 Sm|JOB Jb|PRO Prv|ECC Qo,Qoh,Qohélet|SNG Ct,Cnt,Sg|EZK Ez,Ezq|HAG Ag,Hg|MAL Ml|GAL Ga,Gl|PHP Fp,Flp,Fil,Php|COL Cl|1TI 1 Tm,1Ti|TIT Tt,Tit|PHM Flm,Phm|JAS St,Stg,Jm|2PE 2 Pd,2 P|JUD Jds,Jd,Jud|REV Ap,Apc,Rv';
    for (const books of [RV1909.books, STANDARD_BOOKS])
      for (const entry of short.split('|'))
        for (const name of entry.slice(4).split(',')) expect(findBook(name, books)?.code, name).toBe(entry.slice(0, 3));
  });
});

describe('verses apart', () => {
  it('are all that’s looked up, with those joined with them', async () => {
    const meta = await bible('apart', { books, joined });
    expect(await found(meta, 'Mateo 17:1,4')).toEqual(['Matthew 17:1,4', '1', '4']);
    expect(await found(meta, 'Génesis 1:1,4')).toEqual(['Genesis 1:1,3-5', '1', '3-5']);
    expect(await found(meta, 'Génesis 1:4,5')).toEqual(['Genesis 1:3-5', '3-5']);
    // Joined with one before it, it's there once.
    expect(await found(meta, 'Génesis 1:3,5')).toEqual(['Genesis 1:3-5', '3-5']);
    expect(await found(meta, 'Génesis 1:5-6,8')).toEqual(['Genesis 1:3-8', '3-5', '6', '7-8']);
    const { verses } = await lookupLocal(meta, 'Mateo 17:1-2,4');
    expect(verses.map((v) => [v.verse, v.apart])).toEqual([
      [1, undefined],
      [2, undefined],
      [4, true],
    ]);
  });
});

describe('an online Bible', () => {
  const range = parseReference('John 3:16', STANDARD_BOOKS) as PassageRange;
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('has so long to answer, and its request is given up then', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
      signal = init.signal!;
      return new Promise(() => {});
    });
    const late = expect(lookupOnline('web', range)).rejects.toThrow('The online Bible service took too long to answer.');
    await vi.advanceTimersByTimeAsync(7900);
    expect(signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await late;
    expect(signal!.aborted).toBe(true);
  });

  it('is asked for verses apart', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(decodeURIComponent(url));
      return {
        ok: true,
        json: async () => ({ verses: [16, 18, 19].map((verse) => ({ book_name: 'x', chapter: 3, verse, text: 'Words.' })) }),
      };
    });
    const { reference, verses } = await lookupOnline('web', parseReference('Juan 3:16,18-19', RV1909.books) as PassageRange);
    expect(asked).toEqual(['https://bible-api.com/John 3:16,18-19?translation=web']);
    expect(reference).toBe('John 3:16,18-19');
    expect(verses.map((v) => !!v.apart)).toEqual([false, true, false]);
  });

  it('that answers isn’t given up later', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      signal = init.signal!;
      return { ok: true, json: async () => ({ verses: [{ book_name: 'x', chapter: 3, verse: 16, text: 'Words.' }] }) };
    });
    expect((await lookupOnline('web', range)).verses[0]).toMatchObject({ book_name: 'John', text: 'Words.' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(signal!.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
