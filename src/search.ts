import { bookLabel, lastJoined, type BibleMeta, type BibleText } from './bible';
import { rangeLabel } from './bibleSlides';
import { slideWords } from './slideshows';
import type { Presentation } from './types';
import { byName, foldLetters, foldText, PUNCTUATION } from './util';

export interface SearchResult {
  id: string;
  title: string;
  /** What matched, when it wasn't the title: the song's CCLI number or author, or a line of its words. */
  line?: string;
}

interface Words {
  title: string;
  lines: string[];
  /** All the lines as a search sees them, and again in one line. */
  folded: string;
  joined: string;
}

/** Each song's words, ready to search until it changes: every letter typed goes through them all. */
const kept = new WeakMap<Presentation, Words>();
function wordsOf(p: Presentation): Words {
  let words = kept.get(p);
  if (!words) {
    const all = p.groups.flatMap((g) => g.slides.flatMap((s) => slideWords(s).split('\n')));
    const seen = foldText(all.join('\n')).split('\n');
    // Without the empty ones, which a phrase may run on across.
    const lines = all.filter((_, i) => seen[i]);
    const folded = seen.filter(Boolean).join('\n');
    kept.set(p, (words = { title: foldText(p.title), lines, folded, joined: folded.replace(/\n/g, ' ') }));
  }
  return words;
}

/** The line that has the words, or where they start: a phrase may run on to the next line. */
function lineWith({ lines, folded, joined }: Words, q: string): string | undefined {
  const at = joined.indexOf(q);
  return at < 0 ? undefined : lines[folded.slice(0, at).split('\n').length - 1];
}

/** The toolbar's Search: titles first, then songs found by their CCLI number, author or words. */
export function searchPresentations(presentations: Record<string, Presentation>, query: string, limit = 40): SearchResult[] {
  const q = foldText(query);
  if (!q) return [];
  const out: SearchResult[] = [];
  for (const p of Object.values(presentations)) {
    if (p.hidden) continue;
    const words = wordsOf(p);
    if (words.title.includes(q)) {
      out.push({ id: p.id, title: p.title });
      continue;
    }
    const details = [p.ccli && `CCLI ${p.ccli}`, p.author].filter((d): d is string => !!d?.trim());
    const line = details.find((d) => foldText(d).includes(q)) ?? lineWith(words, q);
    if (line) out.push({ id: p.id, title: p.title, line });
  }
  return out.sort((a, b) => Number(!!a.line) - Number(!!b.line) || byName(a.title, b.title)).slice(0, limit);
}

/** A Bible's words for matching: "Beth-lehem" is "bethlehem" there, and "10,000" "10000". */
const foldVerse = (text: string) => foldLetters(text).replace(/-|(\d)[.,\s](?=\d{3}(?!\d))/g, '$1');

/** Letters of the scripts written without spaces between the words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Whether enough is typed to look for in a Bible: two letters ("fe"), or one that's a word by itself ("神"). */
export function enoughToSearch(query: string): boolean {
  const letters = foldText(query).replace(/ /g, '');
  return letters.length > 1 || UNSPACED.test(letters);
}

export interface BibleMatch {
  reference: string;
  text: string;
}

/** What Bible mode's search found. */
export interface BibleMatches {
  /** How many verses. */
  count: number;
  /** The first so many of them, the best first. */
  first(n: number): BibleMatch[];
}

/**
 * Bible mode's search: the verses that have every word typed. First those that have them as they were typed,
 * then those with the words anywhere, then those with words that begin so ("salva", "salvación"), and last
 * those with them inside another word ("amor", "enamorado"); in the Bible's order among each.
 */
export function searchBible(meta: BibleMeta, text: BibleText, query: string): BibleMatches {
  const words = foldVerse(query)
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
  const phrase = words.join(' ');
  // One or two letters are inside nearly every verse ("fe" in "ofender"): a word has to begin with them.
  const short = words.filter((w) => w.length < 3 && !UNSPACED.test(w));
  type Found = { book: BibleMeta['books'][number]; c: number; v: number; verse: string };
  const ranks: Found[][] = [[], [], [], [], []];
  if (words.length)
    for (const book of meta.books)
      for (const [c, verses] of (text.books[book.code] ?? []).entries())
        for (const [v, verse] of verses.entries()) {
          if (!verse) continue;
          const seen = foldVerse(verse);
          if (!words.every((w) => seen.includes(w))) continue;
          const spaced = ` ${seen.replace(PUNCTUATION, ' ')} `;
          const begins = (w: string) => spaced.includes(` ${w}`);
          const whole = (w: string) => spaced.includes(` ${w} `);
          if (!short.every(begins)) continue;
          const rank = whole(phrase) ? 0 : begins(phrase) ? 1 : words.every(whole) ? 2 : words.every(begins) ? 3 : 4;
          ranks[rank].push({ book, c, v, verse });
        }
  const all = ranks.flat();
  return {
    count: all.length,
    first: (n) =>
      all.slice(0, n).map(({ book, c, v, verse }) => {
        const end = lastJoined(text, book.code, c + 1, v + 1);
        return {
          reference: rangeLabel([{ book_name: bookLabel(book), chapter: c + 1, verse: v + 1, end, text: verse }]),
          text: verse,
        };
      }),
  };
}
