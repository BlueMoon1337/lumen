import { LEFT_OUT } from '../bible';

/** Paragraph styles that hold headings, titles and introductions rather than verse text (qa: Psalm 119's "ALEPH"…). */
const SKIP_PARA =
  /^(h|toc\d*|toca\d*|mt\d*|mte\d*|ms\d*|mr|s\d*|sr|r|d|sp|qa|cl|cp|cd|rem|ide|imt\d*|is\d*|ip.*|iot|io\d*|ie|iex|lit|restore)$/;
const SKIP_ELEMENTS = new Set(['note', 'figure', 'sidebar', 'book', 'ref-note']);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXml(s: string): string {
  return s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    return ENTITIES[e] ?? m;
  });
}

export function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`));
  return m ? decodeXml(m[1]) : undefined;
}

export interface UsxBook {
  code: string;
  /** chapters[c - 1][v - 1] is the text of chapter c, verse v. */
  chapters: string[][];
  /** Verses joined in one ("6-7"): the last by the first, { '1:6': 7 }. */
  joined: Record<string, number>;
}

/**
 * Reads the verse text out of a USX (2 or 3) book. Headings, footnotes and
 * cross references are dropped; verses joined in one ("4-5", or a 5 with nothing in it)
 * are kept under the first one's number, the others empty.
 */
export function parseUsx(xml: string): UsxBook {
  let code = '';
  const chapters: string[][] = [];
  const joined: Record<string, number> = {};
  /** The verses with a mark of their own, and no note: a note would say why there are no words. */
  const marked = new Set<string>();
  let chapter = 0;
  let verse = 0;
  // One entry per open element: true when its contents should be skipped.
  const open: boolean[] = [];
  let skipping = 0;

  const append = (text: string) => {
    if (skipping || !chapter || !verse) return;
    const verses = (chapters[chapter - 1] ??= []);
    verses[verse - 1] = (verses[verse - 1] ?? '') + text;
  };

  const tokens = /<(\/?)([\w:-]+)([^>]*?)(\/?)>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|([^<]+)/g;
  for (let m: RegExpExecArray | null; (m = tokens.exec(xml));) {
    const [, closing, name, attrs, selfClosing, text] = m;
    if (text !== undefined) {
      append(decodeXml(text));
      continue;
    }
    if (!name) continue;
    if (closing) {
      if (open.pop()) skipping--;
      // Keep poetry lines apart when a verse spans paragraphs.
      if (name === 'para') append(' ');
      continue;
    }
    if (name === 'book') code = attr(attrs, 'code') ?? code;
    if (name === 'chapter') {
      const n = attr(attrs, 'number');
      if (n) {
        chapter = parseInt(n, 10) || chapter;
        verse = 0;
        chapters[chapter - 1] ??= [];
      }
    } else if (name === 'verse') {
      const n = attr(attrs, 'number');
      if (n) {
        verse = parseInt(n, 10) || verse;
        const last = Number(n.match(/^\d+\D+(\d+)/)?.[1] ?? 0);
        if (chapter && last > verse) {
          joined[`${chapter}:${verse}`] = last;
          // The chapter has as many verses as the last one's number.
          (chapters[chapter - 1] ??= [])[last - 1] ??= '';
        }
        marked.add(`${chapter}:${verse}`);
      } else if (attr(attrs, 'eid')) verse = 0;
    }
    if (name === 'note') marked.delete(`${chapter}:${verse}`);
    if (selfClosing) continue;
    const style = attr(attrs, 'style') ?? '';
    const skip = SKIP_ELEMENTS.has(name) || (name === 'para' && SKIP_PARA.test(style));
    open.push(skip);
    if (skip) skipping++;
  }

  const text = Array.from(chapters, (verses = []) => Array.from(verses, (v = '') => v.replace(/\s+/g, ' ').trim()));
  text.forEach((verses, c) => {
    let first = '';
    verses.forEach((words, v) => {
      const at = `${c + 1}:${v + 1}`;
      if (words) first = at;
      else if (first && marked.has(at) && !LEFT_OUT.has(`${code} ${at}`)) joined[first] = Math.max(joined[first] ?? 0, v + 1);
      else if (!((joined[first] ?? 0) > v)) first = '';
    });
  });
  return { code, chapters: text, joined };
}
