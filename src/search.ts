import { slideWords } from './slideshows';
import type { Presentation } from './types';
import { byName, foldText } from './util';

export interface SearchResult {
  id: string;
  title: string;
  /** What matched, when it wasn't the title: the song's CCLI number or author, or a line of its words. */
  line?: string;
}

/** The toolbar's Search: titles first, then songs found by their CCLI number, author or words. */
export function searchPresentations(presentations: Record<string, Presentation>, query: string, limit = 40): SearchResult[] {
  const q = foldText(query.trim());
  if (!q) return [];
  const out: SearchResult[] = [];
  for (const p of Object.values(presentations)) {
    if (p.hidden) continue;
    if (foldText(p.title).includes(q)) {
      out.push({ id: p.id, title: p.title });
      continue;
    }
    const details = [p.ccli && `CCLI ${p.ccli}`, p.author].filter((d): d is string => !!d?.trim());
    const line =
      details.find((d) => foldText(d).includes(q)) ??
      p.groups.flatMap((g) => g.slides.flatMap((s) => slideWords(s).split('\n'))).find((l) => foldText(l).includes(q));
    if (line) out.push({ id: p.id, title: p.title, line });
  }
  return out.sort((a, b) => Number(!!a.line) - Number(!!b.line) || byName(a.title, b.title)).slice(0, limit);
}
