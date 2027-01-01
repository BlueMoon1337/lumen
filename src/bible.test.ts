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

const { lookupLocal, lookupOnline, parseReference, putBibleText, STANDARD_BOOKS } = await import('./bible');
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
