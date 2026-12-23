import { slideWords } from './slideshows';
import type { Presentation } from './types';
import { byName, foldText } from './util';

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
    const lines = p.groups.flatMap((g) => g.slides.flatMap((s) => slideWords(s).split('\n')));
    const folded = foldText(lines.join('\n'));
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
  const q = foldText(query.trim());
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
