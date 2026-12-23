/** The automatic numbers of a PowerPoint text box's lists ("3.", "c)", "iv."): worked out again whenever its lines change. */
import type { DeckParagraph } from './deck';

const letters = (n: number) => {
  let s = '';
  for (n = Math.max(1, n); n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

const ROMAN: [number, string][] = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

const roman = (n: number) => {
  let s = '';
  for (const [v, r] of ROMAN) while (n >= v) ((s += r), (n -= v));
  return s;
};

/** A number in one of PowerPoint's styles: "3.", "c)", "(iv)"… */
function numberText(type: string, n: number): string {
  const number = type.startsWith('alpha') ? letters(n) : type.startsWith('roman') ? roman(n) : String(n);
  const text = /Lc/.test(type) ? number.toLowerCase() : number;
  if (type.startsWith('circle') && n <= 20) return String.fromCodePoint(0x245f + n);
  if (type.endsWith('ParenBoth')) return `(${text})`;
  if (type.endsWith('ParenR')) return `${text})`;
  if (type.endsWith('Plain')) return text;
  return `${text}.`;
}

export const hasText = (p: Pick<DeckParagraph, 'runs'>) => p.runs.some((r) => r.text.trim());

/** A text box's paragraphs, numbered from the top. One without words isn't counted. */
export function numbered(paragraphs: DeckParagraph[]): DeckParagraph[] {
  /** The list at each level: how it's written, and the number it's at. */
  const lists = new Map<number, { style: string; n: number }>();
  return paragraphs.map((p) => {
    if (!hasText(p)) return p;
    const { level = 0, bullet } = p;
    // A deeper level starts again; a shallower one goes on.
    for (const k of [...lists.keys()]) if (k > level) lists.delete(k);
    if (!bullet?.auto) {
      lists.delete(level);
      return p;
    }
    const { type, start } = bullet.auto;
    const style = `${type} ${start}`;
    const last = lists.get(level);
    // Numbered another way, or from another number, it's a list of its own.
    const n = last?.style === style ? last.n + 1 : start;
    lists.set(level, { style, n });
    return { ...p, bullet: { ...bullet, text: numberText(type, n) } };
  });
}
