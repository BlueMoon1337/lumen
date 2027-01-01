import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bibleSettings } from './bibleSlides';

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

const { formatRange, KJV, parseReference, putBibleText, RV1909, STANDARD_BOOKS } = await import('./bible');
const { useNotices } = await import('./notices');
const { useStore } = await import('./store');
const verses = await import('./verseOfDay');
const { closeVerse, isVerseShown, PASSAGES, pickVerse, quoted, showVerse, useVerse, verseBibles, verseOnOpening } = verses;
type BibleMeta = import('./bible').BibleMeta;
type PassageRange = import('./bible').PassageRange;

const SPANISH: Record<string, string> = { PSA: 'Salmos', JHN: 'Juan', ISA: 'Isaías' };

/** A Bible with the usual chapters and verses, its words its own reference: "NLT JHN 3:16.". */
async function bible(
  abbreviation: string,
  { books = STANDARD_BOOKS, names = {} as Record<string, string>, words = (ref: string): string => `${abbreviation} ${ref}.` } = {},
): Promise<BibleMeta> {
  const meta: BibleMeta = {
    id: `id-${abbreviation}`,
    name: `${abbreviation} Bible`,
    abbreviation,
    books: books.map((b) => ({ ...b, name: names[b.code] ?? b.name, short: names[b.code] ?? b.short })),
  };
  await putBibleText(meta.id, {
    books: Object.fromEntries(
      books.map((b) => [b.code, b.verses.map((n, c) => Array.from({ length: n }, (_, v) => words(`${b.code} ${c + 1}:${v + 1}`)))]),
    ),
  });
  return meta;
}

const range = (name: string) => parseReference(name, STANDARD_BOOKS) as PassageRange;
const kept = new Map<string, string>();
const session = new Map<string, string>();
const storage = (map: Map<string, string>) => ({
  getItem: (k: string) => map.get(k) ?? null,
  setItem: (k: string, v: string) => void map.set(k, v),
  removeItem: (k: string) => void map.delete(k),
});
/** What bible-api.com does: answers, refuses (no internet) or never answers. */
let online: 'answers' | 'gone' | 'silent' = 'answers';
const asked: string[] = [];

const before = useStore.getState();
beforeEach(() => {
  vi.stubGlobal('localStorage', storage(kept));
  vi.stubGlobal('sessionStorage', storage(session));
  vi.stubGlobal('fetch', async (url: string) => {
    const at = new URL(url);
    asked.push(`${decodeURIComponent(at.pathname.slice(1))} ${at.searchParams.get('translation')}`);
    if (online === 'gone') throw new TypeError('Failed to fetch');
    if (online === 'silent') return new Promise(() => {});
    const { verse } = range(decodeURIComponent(at.pathname.slice(1)));
    return { ok: true, json: async () => ({ verses: [{ book_name: 'x', chapter: 1, verse, text: 'Online words.\n' }] }) };
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  for (const m of [db, kept, session]) m.clear();
  asked.length = 0;
  online = 'answers';
  useStore.setState({ bibles: [], settings: before.settings });
  useNotices.setState({ notices: [] });
  closeVerse();
});

describe('The verses', () => {
  it('are each in the Bible under the usual numbers, and none is there twice', () => {
    const all = new Set<string>();
    for (const name of PASSAGES) {
      const r = range(name);
      expect(formatRange(r)).toBe(name);
      for (let v = r.verse; v <= r.endVerse; v++) {
        const one = `${r.book.code} ${r.chapter}:${v}`;
        expect(all.has(one), one).toBe(false);
        all.add(one);
      }
    }
    expect(PASSAGES.length).toBeGreaterThan(200);
  });

  it('are quoted in one paragraph, with … where one starts or stops partway through a sentence', () => {
    const of = (...text: string[]) =>
      quoted({ reference: '', translation_id: '', verses: text.map((t, i) => ({ book_name: '', chapter: 1, verse: i + 1, text: t })) });
    expect(of('Trust in the LORD\n  with all your heart.\n', 'In all your ways.')).toBe(
      'Trust in the LORD with all your heart. In all your ways.',
    );
    expect(of('but those who hope in the LORD will soar.')).toBe('…but those who hope in the LORD will soar.');
    expect(of('“if my people will pray,')).toBe('…“if my people will pray…');
    expect(of('and forget not all his benefits—')).toBe('…and forget not all his benefits…');
    expect(of('Él es mi fortaleza;')).toBe('Él es mi fortaleza…');
    expect(of('¿Quién contra nosotros?')).toBe('¿Quién contra nosotros?');
    expect(of('“Be strong!”')).toBe('“Be strong!”');
  });
});

describe('The Bibles it’s read from', () => {
  it('are Bible mode’s until some are chosen', async () => {
    const [nlt, rvr] = [await bible('NLT'), await bible('RVR')];
    const settings = before.settings;
    expect(verseBibles(settings, [])).toEqual([KJV.id]);
    expect(verseBibles(settings, [nlt, rvr])).toEqual([nlt.id]);
    expect(verseBibles({ ...settings, lastBible: rvr.id }, [nlt, rvr])).toEqual([rvr.id]);
    const parallel = [nlt, rvr].map((b) => ({ ...bibleSettings(settings).translations[0], bibleId: b.id }));
    expect(verseBibles({ ...settings, bible: { translations: parallel } }, [nlt, rvr])).toEqual([nlt.id, rvr.id]);
    expect(verseBibles({ ...settings, bible: { translations: parallel }, verseSecondBible: 'none' }, [nlt, rvr])).toEqual([nlt.id]);
  });

  it('are the one or two chosen; one that’s been removed gives way', async () => {
    const [nlt, rvr] = [await bible('NLT'), await bible('RVR')];
    const chosen = { ...before.settings, lastBible: nlt.id, verseBible: rvr.id, verseSecondBible: 'web' };
    expect(verseBibles(chosen, [nlt, rvr])).toEqual([rvr.id, 'web']);
    expect(verseBibles(chosen, [nlt])).toEqual([nlt.id, 'web']);
    expect(verseBibles({ ...chosen, verseSecondBible: nlt.id }, [nlt])).toEqual([nlt.id]);
    expect(verseBibles({ ...chosen, verseSecondBible: rvr.id }, [nlt, rvr])).toEqual([rvr.id]);
    // The ones that come with Lumen are always there, and need nothing imported.
    expect(verseBibles({ ...before.settings, verseSecondBible: RV1909.id }, [])).toEqual([KJV.id, RV1909.id]);
    expect(verseBibles({ ...before.settings, verseBible: RV1909.id }, [])).toEqual([RV1909.id]);
    // A library from another computer, whose Bibles aren't here.
    const elsewhere = [{ ...bibleSettings(before.settings).translations[0], bibleId: 'elsewhere' }];
    expect(verseBibles({ ...chosen, verseBible: 'gone', verseSecondBible: 'none', bible: { translations: elsewhere } }, [nlt])).toEqual([
      nlt.id,
    ]);
  });

  it('stay chosen when one is imported again', async () => {
    const [nlt, rvr] = [await bible('NLT'), await bible('RVR')];
    useStore.setState({ bibles: [nlt, rvr], settings: { ...before.settings, verseBible: nlt.id, verseSecondBible: rvr.id } });
    useStore.getState().addBible({ ...rvr, id: 'newer' });
    expect(verseBibles(useStore.getState().settings, useStore.getState().bibles)).toEqual([nlt.id, 'newer']);
    useStore.getState().addBible({ ...nlt, id: 'newest' });
    expect(useStore.getState().settings).toMatchObject({ verseBible: 'newest', verseSecondBible: 'newer' });
  });
});

describe('Picking one', () => {
  it('gives the same passage from both, as each names it', async () => {
    const [nlt, rvr] = [await bible('NLT'), await bible('RVR', { names: SPANISH })];
    kept.set('lumen-verses-seen', JSON.stringify(PASSAGES.filter((p) => p !== 'John 3:16')));
    expect(await pickVerse([nlt.id, rvr.id], [nlt, rvr])).toEqual([
      { bible: 'NLT', reference: 'John 3:16', text: 'NLT JHN 3:16.' },
      { bible: 'RVR', reference: 'Juan 3:16', text: 'RVR JHN 3:16.' },
    ]);
  });

  it('shows each once before any comes round again, and the last one not next', async () => {
    const nlt = await bible('NLT');
    const shown: string[] = [];
    for (let i = 0; i < PASSAGES.length + 1; i++) shown.push((await pickVerse([nlt.id], [nlt]))[0].reference!);
    expect(new Set(shown.slice(0, PASSAGES.length)).size).toBe(PASSAGES.length);
    expect(shown.at(-1)).not.toBe(shown.at(-2));
    expect(JSON.parse(kept.get('lumen-verses-seen')!)).toHaveLength(2);
  });

  /** What's picked when only one passage hasn't been shown yet: that one, unless a Bible is left without it. */
  const withOnly = async (name: string, ...list: BibleMeta[]) => {
    kept.set('lumen-verses-seen', JSON.stringify(PASSAGES.filter((p) => p !== name)));
    const parts = await pickVerse(
      list.map((b) => b.id),
      list,
    );
    return parts[0].reference === name;
  };

  it('leaves out what one of the Bibles hasn’t, or has under other numbers', async () => {
    const nlt = await bible('NLT');
    const newTestament = await bible('NT', { books: STANDARD_BOOKS.slice(39) });
    expect(await withOnly('Isaiah 9:6', nlt)).toBe(true);
    expect(await withOnly('Isaiah 9:6', nlt, newTestament)).toBe(false);
    expect(await withOnly('John 3:16', nlt, newTestament)).toBe(true);
    /** With some chapters of a book under other numbers. */
    const renumbered = (abbreviation: string, code: string, verses: (usual: number[]) => number[]) =>
      bible(abbreviation, { books: STANDARD_BOOKS.map((b) => (b.code === code ? { ...b, verses: verses(b.verses) } : b)) });
    // As the Hebrew has them: Isaiah 9 starts a verse later, so its verse 5 is the others' 6.
    const hebrew = await renumbered('HEB', 'ISA', (v) => [...v.slice(0, 7), v[7] + 1, v[8] - 1, ...v.slice(9)]);
    expect(await withOnly('Isaiah 9:6', nlt, hebrew)).toBe(false);
    expect(await withOnly('Isaiah 41:10', nlt, hebrew)).toBe(true);
    // The Psalms as the Greek numbers them: 9 and 10 are one, so its 133 is the others' 134, which has as many verses.
    const greek = await renumbered('GRK', 'PSA', (v) => [...v.slice(0, 8), v[8] + v[9], ...v.slice(10), 1]);
    expect(await withOnly('Psalms 133:1', nlt, greek)).toBe(false);
    expect(await withOnly('Psalms 133:1', nlt)).toBe(true);
    expect(await withOnly('John 3:16', nlt, greek)).toBe(true);
    // The end of 3 John is one verse in some and two in others.
    const longer = await renumbered('ESV', '3JN', ([n]) => [n + 1]);
    expect(await withOnly('3 John 1:2', nlt, longer)).toBe(true);
  });

  it('has every one in the Spanish Bible that comes with Lumen, beside an English one', async () => {
    const nlt = await bible('NLT');
    const spanish = new Map<string, string>();
    for (let i = 0; i < PASSAGES.length; i++) {
      const [english, beside] = await pickVerse([nlt.id, RV1909.id], [nlt]);
      expect(beside.problem, english.reference).toBeUndefined();
      spanish.set(english.reference!, `${beside.reference} (${beside.bible}): ${beside.text}`);
    }
    expect([...spanish.keys()].sort()).toEqual([...PASSAGES].sort());
    expect(spanish.get('John 3:16')).toMatch(/^Juan 3:16 \(RV1909\): Porque de tal manera amó Dios al mundo, .* mas tenga vida eterna\.$/);
    expect(spanish.get('Psalms 23:5')).toMatch(/^Salmos 23:5 \(RV1909\): Aderezarás mesa delante de mí/);
  });

  it('tries another when a Bible has no words there', async () => {
    // Some run verses together: the second one's words are with the first's.
    const gaps = await bible('GAP', { words: (ref) => (/:(16|13|1|28)$/.test(ref) ? '' : `GAP ${ref}.`) });
    for (let i = 0; i < 30; i++) {
      const [{ reference, text }] = await pickVerse([gaps.id], [gaps]);
      expect(text, reference).toContain(`:${range(reference!).verse}.`);
    }
  });

  it('gives the one it can read, and why it can’t the other', async () => {
    const [nlt, rvr] = [await bible('NLT'), await bible('RVR')];
    // Its words didn't come with a library from another computer.
    await putBibleText(rvr.id, { books: {} });
    const [first, second] = await pickVerse([nlt.id, rvr.id], [nlt, rvr]);
    expect(first.text).toMatch(/^NLT /);
    expect(second).toEqual({ bible: 'RVR', problem: expect.stringMatching(/^The text of RVR is missing/) });
    expect(JSON.parse(kept.get('lumen-verses-seen')!)).toEqual([first.reference]);
  });

  it('gives the one more of the Bibles have, of those tried', async () => {
    const some = await bible('SOME', { words: (ref) => (ref === 'JHN 3:16' ? 'For God so loved the world.' : '') });
    const none = await bible('NONE', { words: () => '' });
    for (let i = 0; i < 12; i++) {
      kept.set('lumen-verses-seen', JSON.stringify(PASSAGES.filter((p) => !['John 3:16', 'Romans 8:28'].includes(p))));
      expect((await pickVerse([some.id, none.id], [some, none]))[0].text).toBe('For God so loved the world.');
    }
  });

  it('reads an online Bible, not waiting for one that doesn’t answer', async () => {
    const nlt = await bible('NLT');
    expect((await pickVerse(['asv'], []))[0]).toMatchObject({ bible: 'ASV', text: 'Online words.' });
    expect(asked[0]).toMatch(/ asv$/);
    online = 'gone';
    asked.length = 0;
    const offline = await pickVerse([nlt.id, 'web'], [nlt]);
    expect(offline[0].text).toMatch(/^NLT /);
    expect(offline[1]).toEqual({ bible: 'WEB', problem: expect.stringMatching(/^Could not reach/) });
    // Once: another verse wouldn't be there either.
    expect(asked).toHaveLength(1);
    online = 'silent';
    vi.useFakeTimers();
    const waiting = pickVerse([nlt.id, 'web'], [nlt]);
    await vi.advanceTimersByTimeAsync(6000);
    expect((await waiting)[1].problem).toMatch(/took too long/);
  });

  it('shows one also when there’s no room to note it', async () => {
    const nlt = await bible('NLT');
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    expect((await pickVerse([nlt.id], [nlt]))[0].text).toMatch(/^NLT /);
  });
});

describe('Showing one', () => {
  const notices = () => useNotices.getState().notices.map((n) => n.text);

  it('comes once each time Lumen opens, and stays until it’s closed', async () => {
    const nlt = await bible('NLT');
    useStore.setState({ bibles: [nlt] });
    expect(isVerseShown()).toBe(false);
    await verseOnOpening();
    expect(useVerse.getState().shown?.[0].text).toMatch(/^NLT /);
    closeVerse();
    expect(isVerseShown()).toBe(false);
    // The window reloading.
    await verseOnOpening();
    expect(isVerseShown()).toBe(false);
    // Lumen opened again.
    session.clear();
    await verseOnOpening();
    expect(isVerseShown()).toBe(true);
  });

  it('doesn’t come when it’s turned off, unless asked for', async () => {
    useStore.setState({ bibles: [await bible('NLT')], settings: { ...before.settings, verseOfDay: false } });
    await verseOnOpening();
    expect(isVerseShown()).toBe(false);
    await showVerse();
    expect(isVerseShown()).toBe(true);
  });

  it('needs nothing imported, nor the internet', async () => {
    online = 'gone';
    await verseOnOpening();
    expect(useVerse.getState().shown).toEqual([{ bible: 'KJV', reference: expect.any(String), text: expect.any(String) }]);
    expect([notices(), asked]).toEqual([[], []]);
  });

  it('says why there’s none, but not without the internet when the online Bible wasn’t chosen for it', async () => {
    online = 'gone';
    const web = { ...bibleSettings(before.settings).translations[0], bibleId: 'web' };
    useStore.getState().updateSettings({ bible: { translations: [web] } });
    await verseOnOpening();
    expect([isVerseShown(), notices()]).toEqual([false, []]);
    await showVerse();
    expect(notices()).toEqual([expect.stringMatching(/^No verse of the day: Could not reach the online Bible service/)]);
    // None was shown.
    expect(kept.has('lumen-verses-seen')).toBe(false);
    useStore.getState().updateSettings({ verseBible: 'asv' });
    session.clear();
    await verseOnOpening();
    expect(notices()).toHaveLength(2);
    // Two Bibles without a book in common.
    const [old, gospel] = [
      await bible('OT', { books: STANDARD_BOOKS.slice(0, 39) }),
      await bible('NT', { books: STANDARD_BOOKS.slice(39) }),
    ];
    useStore.setState({ bibles: [old, gospel], settings: { ...before.settings, verseBible: old.id, verseSecondBible: gospel.id } });
    await showVerse();
    expect(notices().at(-1)).toBe('No verse of the day: none of its verses are in the Bibles chosen for it.');
    expect(isVerseShown()).toBe(false);
  });
});
