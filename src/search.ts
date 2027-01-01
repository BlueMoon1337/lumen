import { bookLabel, lastJoined, type BibleMeta, type BibleText } from './bible';
import { rangeLabel } from './bibleSlides';
import { slideWords } from './slideshows';
import type { Presentation } from './types';
import { byName, foldLetters, foldText } from './util';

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

/** Bible mode's search: the verses that have every word typed somewhere in them. */
export function searchBible(meta: BibleMeta, text: BibleText, query: string, limit = 60): { reference: string; text: string }[] {
  const words = foldVerse(query)
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
  const found: { reference: string; text: string }[] = [];
  if (!words.length) return found;
  for (const book of meta.books)
    for (const [c, verses] of (text.books[book.code] ?? []).entries())
      for (const [v, verse] of verses.entries()) {
        if (!verse) continue;
        const seen = foldVerse(verse);
        if (!words.every((w) => seen.includes(w))) continue;
        const end = lastJoined(text, book.code, c + 1, v + 1);
        found.push({
          reference: rangeLabel([{ book_name: bookLabel(book), chapter: c + 1, verse: v + 1, end, text: verse }]),
          text: verse,
        });
        if (found.length === limit) return found;
      }
  return found;
}
