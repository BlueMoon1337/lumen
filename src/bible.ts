import { idbRequest } from './idb';
import { VERSE_COUNTS } from './versification';
import { count } from './util';

/** Books in canonical order with English names and common abbreviations, and Spanish ones SPANISH doesn't have and that aren't how its names start ("Flp"). */
const ENGLISH =
  `GEN Genesis,Gen,Ge,Gn|EXO Exodus,Exod,Ex|LEV Leviticus,Lev,Lv|NUM Numbers,Num,Nm,Nb|DEU Deuteronomy,Deut,Dt|JOS Joshua,Josh,Jsh|JDG Judges,Judg,Jdg,Jdgs,Jgs,Jg,Jc|RUT Ruth,Ru,Rt,Rth|1SA 1 Samuel,1 Sam,1 Sm|2SA 2 Samuel,2 Sam,2 Sm|1KI 1 Kings,1 Kgs|2KI 2 Kings,2 Kgs|1CH 1 Chronicles,1 Chr|2CH 2 Chronicles,2 Chr|EZR Ezra|NEH Nehemiah,Neh|EST Esther,Esth|JOB Job,Jb|PSA Psalms,Psalm,Ps,Psa,Pss,Psm,Pslm,Slm|PRO Proverbs,Prov,Pr,Prv|ECC Ecclesiastes,Eccl,Ecc,Qohelet|SNG Song of Songs,Song of Solomon,Song,SoS,Canticles,Cántico de los Cánticos,SS,Sg,Ct|ISA Isaiah,Isa|JER Jeremiah,Jer,Jr|LAM Lamentations,Lam,Lm|EZK Ezekiel,Ezek,Ez,Ezq|DAN Daniel,Dan,Dn|HOS Hosea,Hos|JOL Joel,Jl|AMO Amos|OBA Obadiah,Obad|JON Jonah,Jnh|MIC Micah,Mic|NAM Nahum,Nah|HAB Habakkuk,Hab|ZEP Zephaniah,Zeph,Zp|HAG Haggai,Hag,Ageo,Hg|ZEC Zechariah,Zech,Zc|MAL Malachi,Mal,Ml|MAT Matthew,Matt,Mt|MRK Mark,Mk,Mrk,Mr,Mc|LUK Luke,Lk,Lc|JHN John,Jn,Jhn|ACT Acts,Hch|ROM Romans,Rom,Rm|1CO 1 Corinthians,1 Cor|2CO 2 Corinthians,2 Cor|GAL Galatians,Gal,Gl|EPH Ephesians,Eph|PHP Philippians,Phil,Php,Flp,Pp,Fp|COL Colossians,Col,Cl|1TH 1 Thessalonians,1 Thess,1 Ts|2TH 2 Thessalonians,2 Thess,2 Ts|1TI 1 Timothy,1 Tim,1 Tm|2TI 2 Timothy,2 Tim,2 Tm|TIT Titus,Tt|PHM Philemon,Phlm,Flm,Pm,Film|HEB Hebrews,Heb,Hb|JAS James,Jas,Stg,Jm,Sgo|1PE 1 Peter,1 Pet,1 Pt,1 Pd|2PE 2 Peter,2 Pet,2 Pt,2 Pd|1JN 1 John,1 Jhn|2JN 2 John,2 Jhn|3JN 3 John,3 Jhn|JUD Jude,Jd,Jds|REV Revelation,Revelations,Rev,Rv,Apc`
    .split('|')
    .map((entry) => {
      const code = entry.slice(0, 3);
      return [code, entry.slice(4).split(',')] as const;
    });

export const BOOK_CODES = ENGLISH.map(([code]) => code);
const englishNames = new Map(ENGLISH);
export const englishBookName = (code: string) => englishNames.get(code)?.[0];

export interface BibleBookMeta {
  code: string;
  name: string;
  short: string;
  abbr: string;
  /** Number of verses in each chapter. */
  verses: number[];
}

/** Kept in the library; the verse text itself lives in IndexedDB. */
export interface BibleMeta {
  id: string;
  name: string;
  abbreviation: string;
  language?: string;
  /** License or copyright text from the imported file. */
  license?: string;
  books: BibleBookMeta[];
}

export interface BibleText {
  books: Record<string, string[][]>;
  /**
   * The verses each book's translators joined in one, as "6-7": the last of them by the first
   * ({ GEN: { '1:6': 7 } }). The words are with the first. A Bible imported before Lumen 1.0.59
   * doesn't say: see lastJoined.
   */
  joined?: Record<string, Record<string, number>>;
}

export interface Verse {
  book_name: string;
  chapter: number;
  verse: number;
  /** In verses picked apart ("16,18"), one that doesn't go on from the verse before it: the 18. */
  apart?: true;
  /** The last verse of several joined in one: 7 for "6-7". */
  end?: number;
  text: string;
}

export interface Passage {
  reference: string;
  verses: Verse[];
  translation_id: string;
  /** What was found, when it may be more than was asked for: a verse joined with others brings them along. */
  range?: PassageRange;
}

// ---- Storage ---------------------------------------------------------------

const cache = new Map<string, Promise<BibleText | undefined>>();

export const putBibleText = (id: string, text: BibleText) => {
  cache.set(id, Promise.resolve(text));
  return idbRequest('bibles', 'readwrite', (s) => s.put(text, id));
};

export const deleteBibleText = (id: string) => {
  cache.delete(id);
  return idbRequest('bibles', 'readwrite', (s) => s.delete(id));
};

export function loadBibleText(id: string): Promise<BibleText | undefined> {
  let p = cache.get(id);
  if (!p) {
    const ours = BUILT_IN.find((b) => b.id === id);
    p = ours ? loadBuiltIn(ours) : idbRequest<BibleText | undefined>('bibles', 'readonly', (s) => s.get(id));
    cache.set(id, p);
    p.catch(() => cache.delete(id));
  }
  return p;
}

// ---- References --------------------------------------------------------------

/**
 * A book's number written as a word or ordinal at the start of its name: "First John", "1st John",
 * "Primera de Juan", "1ra Juan", "2do Reyes", "Segunda Corintios"… (after accents are taken off).
 */
const ORDINAL =
  /^(?:([123])\.?(?:st|nd|rd|era|ero|ra|ro|nda|ndo|da|do|er|a|o|º|ª|°)\.?|(first|primera|primero|primer|primeira|primeiro)|(second|segunda|segundo)|(third|tercera|tercero|tercer|terceira|terceiro))\s+(?:(?:de|of)\s+)?/;
const ordinalNumber = (m: RegExpMatchArray) => m[1] ?? (m[2] ? '1' : m[3] ? '2' : '3');

/** Without accents or capitals, and with a book's number as a digit: "primera de juan" is "1 juan". */
const folded = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    .replace(ORDINAL, (...m) => `${ordinalNumber(m as unknown as RegExpMatchArray)} `)
    .replace(/^(iii|ii|i)\s+/, (m) => `${m.trim().length} `);

/** Letters of any alphabet: a Russian or Korean Bible is looked up by its own books' names too. */
const norm = (s: string) => folded(s).replace(/[^\p{L}\p{M}\p{N}]|[ºª]/gu, '');

/** "SALMOS" → "Salmos", "1 SAMUEL" → "1 Samuel"; mixed-case names are left alone. */
export function displayName(name: string): string {
  if (name !== name.toUpperCase()) return name;
  return name.toLocaleLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toLocaleUpperCase());
}

export const bookLabel = (b: BibleBookMeta) => displayName(b.short || b.name);

/**
 * Each name plus the endings of it that start at a word, so "San Juan" and
 * "El Santo Evangelio según San Juan" also answer to "Juan". A leading book
 * number is never dropped, so "1 Juan" does not answer to "Juan".
 */
function nameForms(names: string[]): string[] {
  const out = new Set<string>();
  for (const name of names) {
    const words = name.trim().split(/\s+/);
    const start = /^\d+$/.test(words[0]) || ORDINAL.test(`${words[0].toLowerCase()} `) ? 1 : words.length;
    out.add(norm(name));
    for (let i = 1; i < start; i++) out.add(norm(words.slice(i).join(' ')));
  }
  out.delete('');
  return [...out];
}

/** What a book answers to: as its Bible names it, and as it's known in any. */
interface Forms {
  own: string[];
  known: string[];
}
const formsCache = new WeakMap<BibleBookMeta, Forms>();
function formsOf(b: BibleBookMeta): Forms {
  let forms = formsCache.get(b);
  if (!forms) {
    const of = (names: string[]) => nameForms(names.filter(Boolean));
    const spanish = SPANISH[BOOK_CODES.indexOf(b.code)]?.split(',') ?? [];
    forms = { own: of([b.name, b.short, b.abbr]), known: of([b.code, ...(englishNames.get(b.code) ?? []), ...spanish]) };
    formsCache.set(b, forms);
  }
  return forms;
}

/** Words before a book's name that only say what it is: "Evangelio según San Juan", "Libro de Job", "Carta a los Romanos", "Gospel of John". */
const TITLE =
  /^(?:(?:s|sn|st)\.\s*|(?:el|la|los|las|the|a|al|to|de|del|of|segun|according|libro|book|evangelio|gospel|carta|epistola|letter|epistle|universal|general|profeta|prophet|apostol|apostle|pablo|paul|santo|santa|holy|san|saint|sn|st|s)\s+)+/;

/** Matches "Juan", "Jn", "John", "1 Co", "I Juan", "Salmo", "S. Juan", "Evangelio de Juan"… against a Bible's books. */
export function findBook(query: string, books: BibleBookMeta[]): BibleBookMeta | undefined {
  // The Bible's own names go first: in a Spanish one "Jud" is Judas, not Judges.
  const first = (is: (form: string) => boolean) =>
    books.find((b) => formsOf(b).own.some(is)) ?? books.find((b) => formsOf(b).known.some(is));
  const named = (q: string) => (q ? first((f) => f === q) : undefined);
  const find = (q: string) => named(q) ?? (q.length >= 2 ? first((f) => f.startsWith(q)) : undefined);
  const [, number, name] = folded(query).match(/^([123]?)\s*([\s\S]*)$/)!;
  const bare = name.replace(TITLE, '');
  // Or the name is how it starts: "Hechos de los Apóstoles", "Apocalipsis de San Juan".
  return find(norm(query)) ?? find(norm(number + bare)) ?? named(norm(number + bare.split(/\s+(?:de|del|of|to)\s/)[0]));
}

export interface PassageRange {
  book: BibleBookMeta;
  chapter: number;
  verse: number;
  endChapter: number;
  endVerse: number;
  /** True when the reference named whole chapters. */
  wholeChapters: boolean;
  /** Only these of the chapter's verses, when they aren't one range: the first and last of each run ("16,18-20"). */
  only?: [number, number][];
}

/** A chapter's verses, as the runs they were asked for in: put in order, and one range where they meet ("8, 9"). */
function verseRuns(runs: [number, number][]): Pick<PassageRange, 'verse' | 'endVerse' | 'only'> {
  const only: [number, number][] = [];
  for (const [from, to] of [...runs].sort((a, b) => a[0] - b[0])) {
    const last = only[only.length - 1];
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else only.push([from, to]);
  }
  return { verse: only[0][0], endVerse: only[only.length - 1][1], only: only.length > 1 ? only : undefined };
}

/** Marks where a passage's verses don't go on from the one before, for the name of a slide that has both. */
function markApart(verses: Verse[], { only }: PassageRange): Verse[] {
  if (!only) return verses;
  const run = (v: Verse) => only.findIndex(([, to]) => v.verse <= to);
  return verses.map((v, i) => (i && run(v) !== run(verses[i - 1]) ? { ...v, apart: true } : v));
}

// Book, chapter and verse ("John 3:16", "Jn 3.16", "John 3 16", and "John 3;16", a colon without Shift), and
// where the range ends ("-18", "-4:2"). A verse's part ("16a", "18b") reads as the whole verse.
const REF = /^(.*?[\p{L}\p{M}.])\s*(\d+)(?:(?:\s*[:;.,]\s*|\s+)(\d+)[a-c]?)?\s*(?:[-–—]\s*(\d+)[a-c]?\s*(?:[:.]\s*(\d+)[a-c]?)?)?\s*$/u;
/** The same with more of the chapter's verses after it, apart from the first: "John 3:16,18-20", "Juan 3:16 y 18". */
const APART =
  /^(.*?[\p{L}\p{M}.]\s*\d+(?:\s*[:;.,]\s*|\s+)\d+[a-c]?(?:\s*[-–—]\s*\d+[a-c]?)?)((?:\s*(?:[,;&]|\by\b|\band\b)\s*\d+[a-c]?(?:\s*[-–—]\s*\d+[a-c]?)?)+)\s*$/iu;

export const MAX_VERSES = 300;

/**
 * A reference written out ("Juan capítulo 3, versículos 16 al 18", "John 3v16"), with verses listed
 * ("Efesios 2:8, 9" is 2:8-9), in the wide digits of a Chinese or Japanese keyboard, or copied from a
 * page (in quotes or parentheses, with the period after it, another dash, or a character that shows
 * nothing), as REF has it.
 */
const asWritten = (input: string) =>
  input
    .replace(/\p{DI}/gu, '')
    .replace(/[\uff01-\uff5e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\u2010-\u2015\u2212\ufe58\ufe63]/g, '-')
    .replace(/[\u2236\ua789]/g, ':')
    .replace(/^[\s"'“”‘’«»([{]+|[\s"'“”‘’«»)\]}.,;:!?-]+$/g, '')
    .replace(/(\p{L}\.?),?\s+(?:cap(?:[ií]tulos?)?|chap(?:ters?)?|ch)\.?\s*(?=\d)/iu, '$1 ')
    .replace(/(\d),?\s*(?:vers[ií]culos?|verses?|vers|ver|vv|vs|v)\.?\s*(?=\d)/iu, '$1:')
    .replace(/(\d)\s+(?:al?|hasta|to|through)\s+(?:la\s+|el\s+)?(?=\d)/iu, '$1-')
    // "16ss" and "16ff": and those after it, to the chapter's end.
    .replace(/(\d)\s*(?:y\s+)?(?:ss|ff)$/iu, '$1-999')
    .replace(/(\d+)(\s*[-–—]\s*\d+)?\s*(?:,|\by\b|\band\b|&)\s*(\d+)\s*$/iu, (all, from: string, to: string | undefined, next: string) => {
      const last = Number(to?.replace(/\D/g, '') ?? from);
      return Number(next) === last + 1 ? `${from}-${next}` : all;
    });

export function parseReference(input: string, books: BibleBookMeta[]): PassageRange | { error: string } {
  const range = readReference(input, books);
  if (!('error' in range)) return range;
  const tidy = asWritten(input);
  const other = readReference(tidy, books);
  if (!('error' in other)) return other;
  // Copied with a Bible's name after it, or the verse itself: "Juan 3:16 RVR1960", "John 3:16 (NIV)". Another passage isn't either.
  const [, reference, more] = tidy.match(/^(.*\d[a-c]?)[\s"'”’»),([-]+(\p{L}.*)$/u) ?? [];
  const another = more && (/\d\s*[:.]\s*\d/.test(more) || !('error' in readReference(more.replace(/^(?:y|and)\s+/i, ''), books)));
  return reference && !another ? parseReference(reference, books) : range;
}

/** A book as a Bible calls it, for an example of a reference in its language. */
const called = (code: string, books: BibleBookMeta[]) =>
  bookLabel(books.find((b) => b.code === code) ?? STANDARD_BOOKS.find((b) => b.code === code)!);

function readReference(input: string, books: BibleBookMeta[]): PassageRange | { error: string } {
  const list = input.match(APART);
  if (list) {
    const first = readReference(list[1], books);
    if ('error' in first) return first;
    const runs: [number, number][] = [[first.verse, first.endVerse]];
    const last = first.book.verses[first.chapter - 1];
    for (const [, from, to = from] of list[2].matchAll(/(\d+)[a-c]?(?:\s*[-–—]\s*(\d+))?/giu))
      runs.push([Number(from), Math.min(Number(to), last)]);
    if (runs.some(([from]) => from < 1 || from > last))
      return { error: `${bookLabel(first.book)} ${first.chapter} has ${count(last, 'verse')}.` };
    if (runs.some(([from, to]) => to < from)) return { error: 'The end of the range comes before the start.' };
    return { ...first, ...verseRuns(runs) };
  }
  const m = input.trim().match(REF);
  if (!m) return { error: `Type a reference like “${called('JHN', books)} 3:16-18” or “${called('PSA', books)} 23”.` };
  const [, bookPart, number, afterColon, x, y] = m;
  const book = findBook(bookPart, books);
  if (!book) return { error: `No book matches “${bookPart.trim()}”.` };
  // A book of one chapter is cited by verse: "Jude 24-25" is Jude 1:24-25 ("Jude 1" alone is the whole book).
  const byVerse = book.verses.length === 1 && !afterColon && !y && !(number === '1' && !x);
  const [c, v] = byVerse ? ['1', number] : [number, afterColon];
  const chapter = Number(c);
  const last = (ch: number) => book.verses[ch - 1] ?? 0;
  if (!last(chapter)) return { error: `${bookLabel(book)} has ${count(book.verses.length, 'chapter')}.` };

  let verse = 1;
  let endChapter = chapter;
  let endVerse = last(chapter);
  let wholeChapters = !v;
  if (v) {
    verse = Number(v);
    endVerse = verse;
    if (y) {
      endChapter = Number(x);
      endVerse = Number(y);
    } else if (x) endVerse = Number(x);
  } else if (x) {
    endChapter = Number(x);
    endVerse = y ? Number(y) : last(endChapter);
    wholeChapters = !y;
  }
  if (!last(endChapter)) return { error: `${bookLabel(book)} has ${count(book.verses.length, 'chapter')}.` };
  if (verse < 1 || verse > last(chapter)) return { error: `${bookLabel(book)} ${chapter} has ${count(last(chapter), 'verse')}.` };
  endVerse = Math.min(endVerse, last(endChapter));
  if (endChapter < chapter || (endChapter === chapter && endVerse < verse))
    return { error: 'The end of the range comes before the start.' };
  return { book, chapter, verse, endChapter, endVerse, wholeChapters };
}

export function formatRange(r: PassageRange): string {
  const name = bookLabel(r.book);
  if (r.wholeChapters) return r.endChapter === r.chapter ? `${name} ${r.chapter}` : `${name} ${r.chapter}-${r.endChapter}`;
  if (r.endChapter !== r.chapter) return `${name} ${r.chapter}:${r.verse}-${r.endChapter}:${r.endVerse}`;
  const runs = (r.only ?? [[r.verse, r.endVerse]]).map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`));
  return `${name} ${r.chapter}:${runs.join(',')}`;
}

/** A reference as another translation names its book ("Juan 3:16" → "John 3:16"); one typed some other way ("Jn 3:16") stays, as it reads that too. */
export function referenceIn(reference: string, from: BibleBookMeta[], to: BibleBookMeta[]): string {
  const range = parseReference(reference, from);
  if ('error' in range) return reference;
  const book = to.find((b) => b.code === range.book.code);
  const typed = reference.trim().match(/^(.*?[\p{L}\p{M}.])\s*\d/u)?.[1] ?? '';
  return book && norm(typed) === norm(bookLabel(range.book)) ? formatRange({ ...range, book }) : reference;
}

/** Looks a reference up in a Bible that's on this computer. */
export async function lookupLocal(meta: BibleMeta, input: string): Promise<Passage> {
  const range = parseReference(input, meta.books);
  if ('error' in range) throw new Error(range.error);
  return lookupRange(meta, range);
}

/** Verses that newer translations leave out, as the oldest manuscripts do. */
export const LEFT_OUT = new Set(
  'MAT 17:21|MAT 18:11|MAT 21:44|MAT 23:14|MRK 7:16|MRK 9:44|MRK 9:46|MRK 11:26|MRK 15:28|LUK 17:36|LUK 23:17|JHN 5:4|ACT 8:37|ACT 15:34|ACT 24:7|ACT 28:29|ROM 16:24'.split(
    '|',
  ),
);

/** The last verse whose words are with this one's: 7 for the 6 of a Bible that has "6-7", else the verse itself. */
export function lastJoined(text: BibleText, code: string, chapter: number, verse: number): number {
  if (text.joined) return text.joined[code]?.[`${chapter}:${verse}`] ?? verse;
  // One imported before Lumen kept them: the verses after it with no words, but for those left out.
  const verses = text.books[code]?.[chapter - 1] ?? [];
  let last = verse;
  while (last < verses.length && !verses[last] && !LEFT_OUT.has(`${code} ${chapter}:${last + 1}`)) last++;
  return last;
}

/** Looks a passage up in one by book code, chapter and verse, so another translation's range works too. */
export async function lookupRange(meta: BibleMeta, range: PassageRange): Promise<Passage> {
  const book = meta.books.find((b) => b.code === range.book.code);
  if (!book) throw new Error(`${meta.abbreviation} doesn't include ${bookLabel(range.book)}.`);
  const text = await loadBibleText(meta.id);
  const chapters = text?.books[book.code];
  if (!chapters) throw new Error(`The text of ${meta.abbreviation} is missing on this computer. Import the .rvbible file again.`);
  const verses: Verse[] = [];
  const name = bookLabel(book);
  /** A verse whose words are with an earlier one's ("7" of "6-7") starts there. */
  const start = (c: number, v: number) => {
    let first = v;
    while (first > 1 && !chapters[c - 1]?.[first - 1]) first--;
    return chapters[c - 1]?.[first - 1] && lastJoined(text, book.code, c, first) >= v ? first : v;
  };
  const found: PassageRange = { ...range, book };
  const runs: [number, number][] = [];
  for (let c = range.chapter; c <= range.endChapter; c++) {
    const all: [number, number] = [
      c === range.chapter ? range.verse : 1,
      c === range.endChapter ? range.endVerse : (chapters[c - 1]?.length ?? 0),
    ];
    for (const [first, last] of range.only ?? [all]) {
      const from = start(c, first);
      let to = last;
      for (let v = from; v <= last; v++) {
        const t = chapters[c - 1]?.[v - 1];
        if (!t) continue;
        const end = lastJoined(text, book.code, c, v);
        to = Math.max(to, end);
        // Joined with one of the verses picked before it, it's there already.
        const before = verses[verses.length - 1];
        if (before?.chapter === c && before.verse >= v) continue;
        verses.push({ book_name: name, chapter: c, verse: v, ...(end > v ? { end } : {}), text: t });
        if (verses.length > MAX_VERSES) throw new Error(`That passage is over ${MAX_VERSES} verses. Pick a shorter range.`);
      }
      runs.push([from, to]);
    }
  }
  if (range.only) Object.assign(found, verseRuns(runs));
  else [found.verse, found.endVerse] = [runs[0][0], runs[runs.length - 1][1]];
  if (!verses.length) throw new Error(`${meta.abbreviation} doesn’t have ${formatRange(found)}. Some Bibles leave it out.`);
  return { reference: formatRange(found), verses: markApart(verses, found), translation_id: meta.abbreviation, range: found };
}

// ---- Online translations and standard versification -----------------------------------

/** Public-domain translations from the free bible-api.com service, besides the one that comes with Lumen (KJV). */
export const ONLINE_BIBLES = [
  { id: 'web', name: 'World English Bible', abbreviation: 'WEB' },
  { id: 'asv', name: 'American Standard Version (1901)', abbreviation: 'ASV' },
  { id: 'bbe', name: 'Bible in Basic English', abbreviation: 'BBE' },
  { id: 'ylt', name: "Young's Literal Translation", abbreviation: 'YLT' },
  { id: 'darby', name: 'Darby Translation', abbreviation: 'DARBY' },
];

/** The language the online Bibles are in. */
export const ONLINE_LANGUAGE = 'English';

const LANGUAGE_NAMES: Record<string, string> = { en: 'English', eng: 'English', es: 'Spanish', spa: 'Spanish' };
/** Codes for no one language: undetermined, several, none, not coded. */
const NO_LANGUAGE = new Set(['und', 'mul', 'zxx', 'mis']);

/**
 * The language a Bible is in, by name ("English", "Spanish"), to group it under: from its file's
 * language code, else from how it names John's Gospel (Spanish Bibles call it "Juan"), else
 * "Other Languages".
 */
export function bibleLanguage(b: Pick<BibleMeta, 'language' | 'books'>): string {
  // The language, not the region: "en-US" and "es-419" are English and Spanish, as "en" and "es" are.
  const code = b.language?.trim().toLowerCase().split(/[-_]/)[0];
  if (code && !NO_LANGUAGE.has(code)) {
    if (LANGUAGE_NAMES[code]) return LANGUAGE_NAMES[code];
    try {
      const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
      if (name && name.toLowerCase() !== code) return name;
    } catch {
      // Not a code the browser knows: go by the book names.
    }
  }
  const john = b.books.find((x) => x.code === 'JHN');
  const names = john ? [john.name, john.short].join(' ').toLowerCase() : '';
  if (/\bjuan\b/.test(names)) return 'Spanish';
  if (/\bjohn\b/.test(names)) return 'English';
  return 'Other Languages';
}

/** Bibles grouped by language: English, then Spanish, then the rest by name, "Other Languages" last. */
export function biblesByLanguage<T extends Pick<BibleMeta, 'language' | 'books'>>(bibles: T[]): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const b of bibles) {
    const language = bibleLanguage(b);
    groups.set(language, [...(groups.get(language) ?? []), b]);
  }
  const rank = (l: string) => (l === 'English' ? 0 : l === 'Spanish' ? 1 : l === 'Other Languages' ? 3 : 2);
  return [...groups].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}

/** The 66 books with English names and standard verse counts, for translations that don't bring their own. */
export const STANDARD_BOOKS: BibleBookMeta[] = VERSE_COUNTS.split('|').map((counts, i) => {
  const code = BOOK_CODES[i];
  const [name, abbr = ''] = englishNames.get(code) ?? [code];
  return { code, name, short: name, abbr, verses: counts.split(',').map(Number) };
});

// ---- The Bibles that come with Lumen --------------------------------------------------

/**
 * The King James Version, in the public domain: an English Bible with nothing to import, and no need of
 * the internet, so it's the one read until another is chosen. Its text (src/bibles/kjv.txt) is the usual
 * one of 1769, every word, capital and mark of it as most of six copies have them, so a slip in one of
 * them isn't here. As in Bibles that are imported, the Psalms' titles aren't in it, nor are the Hebrew
 * letters in Psalm 119 and the notes the print has after Paul's letters.
 *
 * It has the id of the online one it took the place of, so whoever used that reads this.
 */
export const KJV: BibleMeta = {
  id: 'kjv',
  name: 'King James Version',
  abbreviation: 'KJV',
  language: 'en',
  license:
    'The King James Version is in the public domain (printing it in the United Kingdom takes the Crown’s permission). It comes with Lumen, and works without the internet.',
  books: STANDARD_BOOKS,
};

/** The books in Spanish: each one's name, its usual abbreviation, and a shorter name if it has one. */
const SPANISH =
  `Génesis,Gn|Éxodo,Ex|Levítico,Lv|Números,Nm|Deuteronomio,Dt|Josué,Jos|Jueces,Jue|Rut,Rt|1 Samuel,1 S|2 Samuel,2 S|1 Reyes,1 R|2 Reyes,2 R|1 Crónicas,1 Cr|2 Crónicas,2 Cr|Esdras,Esd|Nehemías,Neh|Ester,Est|Job,Job|Salmos,Sal|Proverbios,Pr|Eclesiastés,Ec|Cantar de los Cantares,Cnt,Cantares|Isaías,Is|Jeremías,Jer|Lamentaciones,Lm|Ezequiel,Ez|Daniel,Dn|Oseas,Os|Joel,Jl|Amós,Am|Abdías,Abd|Jonás,Jon|Miqueas,Mi|Nahúm,Nah|Habacuc,Hab|Sofonías,Sof|Hageo,Hag|Zacarías,Zac|Malaquías,Mal|Mateo,Mt|Marcos,Mr|Lucas,Lc|Juan,Jn|Hechos,Hch|Romanos,Ro|1 Corintios,1 Co|2 Corintios,2 Co|Gálatas,Gá|Efesios,Ef|Filipenses,Fil|Colosenses,Col|1 Tesalonicenses,1 Ts|2 Tesalonicenses,2 Ts|1 Timoteo,1 Ti|2 Timoteo,2 Ti|Tito,Tit|Filemón,Flm|Hebreos,He|Santiago,Stg|1 Pedro,1 P|2 Pedro,2 P|1 Juan,1 Jn|2 Juan,2 Jn|3 Juan,3 Jn|Judas,Jud|Apocalipsis,Ap`.split(
    '|',
  );

/**
 * The Reina-Valera of 1909, in the public domain: a Spanish Bible with nothing to import, and no need
 * of the internet. Its text (src/bibles/rv1909.txt) is the one eBible.org and CrossWire share, read
 * against a copy typed separately. As in Bibles that are imported, the Psalms' titles aren't in it, nor
 * are the notes the print has after Paul's letters; chapters open in ordinary letters ("EN el
 * principio"); and its verses have the numbers today's Bibles give them, where the print has its own
 * (its Job 39:1 is 38:39 now).
 */
export const RV1909: BibleMeta = {
  id: 'rv1909',
  name: 'Reina-Valera 1909',
  abbreviation: 'RV1909',
  language: 'es',
  license: 'The Reina-Valera 1909 is in the public domain. It comes with Lumen, and works without the internet.',
  books: SPANISH.map((entry, i) => {
    const [name, abbr, short = name] = entry.split(',');
    return { ...STANDARD_BOOKS[i], name, short, abbr };
  }),
};

/** They're listed after the ones imported. */
export const BUILT_IN = [KJV, RV1909];

/** The Bibles that are on this computer: those imported, then the ones that come with Lumen. */
export const offlineBibles = (imported: BibleMeta[]) => [...imported, ...BUILT_IN];

/**
 * The one to put beside those shown (Bible mode's +): another that's imported, else one in another
 * language, as that's mostly what it's for: the Spanish one, or beside Spanish one of the English ones.
 */
export function anotherBible(shown: string[], imported: BibleMeta[]): string {
  const spanish = offlineBibles(imported).some((b) => shown.includes(b.id) && bibleLanguage(b) === 'Spanish');
  const others = spanish ? [KJV, ...ONLINE_BIBLES, RV1909] : [RV1909, KJV, ...ONLINE_BIBLES];
  return [...imported, ...others].find((b) => !shown.includes(b.id))!.id;
}

/** Reads a Bible kept as plain text: two blank lines before each book's code, one before a chapter, and a verse on every line. */
export function readPlainText(text: string): BibleText {
  // Git on Windows may end the lines its own way.
  const books = text.replace(/\r/g, '').trimEnd().split('\n\n\n');
  return {
    books: Object.fromEntries(
      books.map((book) => {
        const [code, ...chapters] = book.split('\n\n');
        return [code, chapters.map((c) => c.split('\n'))];
      }),
    ),
  };
}

/** The text of each is a file of its own, read the first time it's needed. */
async function loadBuiltIn(bible: BibleMeta): Promise<BibleText> {
  try {
    const { default: text } = await (bible === KJV ? import('./bibles/kjv.txt?raw') : import('./bibles/rv1909.txt?raw'));
    return readPlainText(text);
  } catch {
    throw new Error(`The ${bible.name} couldn’t be opened. Restart Lumen to try again.`);
  }
}

/** How long an online Bible has to answer, in ms. Connected to a network with no internet, the computer would wait for a minute or more. */
const PATIENCE = 8000;

/** Looks a passage up online (bible-api.com), by its English reference, waiting `patience` ms at most. */
export async function lookupOnline(id: string, range: PassageRange, patience = PATIENCE): Promise<Passage> {
  const english = STANDARD_BOOKS.find((b) => b.code === range.book.code) ?? range.book;
  const reference = formatRange({ ...range, book: english });
  // The same limit as an imported Bible, before asking the service for a whole book.
  let count = 0;
  for (let c = range.chapter; c <= range.endChapter; c++) {
    const last = english.verses[c - 1] ?? 0;
    count += Math.max(0, (c === range.endChapter ? Math.min(range.endVerse, last) : last) - (c === range.chapter ? range.verse : 1) + 1);
  }
  if (count > MAX_VERSES) throw new Error(`That passage is over ${MAX_VERSES} verses. Pick a shorter range.`);
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => {
    timer = setTimeout(() => {
      no(new Error('The online Bible service took too long to answer. Check the internet connection, or use a Bible on this computer.'));
      stop.abort();
    }, patience);
  });
  const ask = async () => {
    let res: Response;
    try {
      res = await fetch(`https://bible-api.com/${encodeURIComponent(reference)}?translation=${id}`, { signal: stop.signal });
    } catch {
      throw new Error('Could not reach the online Bible service. Check the internet connection, or use a Bible on this computer.');
    }
    if (!res.ok) throw new Error(res.status === 404 ? `${reference} wasn't found online.` : `The online lookup failed (${res.status}).`);
    return (await res.json()) as { reference: string; verses: Verse[] };
  };
  const data = await Promise.race([ask(), late]).finally(() => clearTimeout(timer));
  if (!data.verses?.length) throw new Error('No verses came back for that reference.');
  return {
    reference,
    verses: markApart(
      data.verses.map((v) => ({ ...v, book_name: english.name })),
      range,
    ),
    translation_id: ONLINE_BIBLES.find((b) => b.id === id)?.abbreviation ?? id.toUpperCase(),
  };
}
