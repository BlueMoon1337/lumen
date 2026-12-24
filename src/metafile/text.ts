/**
 * Sets the text of a metafile: in the font it names, or what's likely there instead of it, with
 * each letter where the file says, whatever the width of that font's letters.
 */
import { CHARSETS, decoderFor } from '../import/charsets';
import { fontStack } from '../import/pptxText';
import { isSymbolFont, plainSymbols } from '../import/symbols';

export interface Font {
  /** The size of its letters, below zero; above, the height of a line of them. 0 is up to Lumen. */
  height: number;
  /** How wide its letters are on average, or 0 for as they are. */
  width: number;
  /** Which way its lines run, counterclockwise from across, in tenths of a degree. */
  turn: number;
  weight: number;
  italic: boolean;
  underline: boolean;
  strikeout: boolean;
  charset: number;
  /** What kind of font it is, for when it isn't there: see familyOf. */
  family: number;
  name: string;
}

/** Fonts of old Windows and Macs that web views don't have. */
const LIKE: [RegExp, string][] = [
  [/^(tms rmn|ms serif|roman|new york|times|cg times.*|timesnewroman.*)$/i, 'Times New Roman'],
  [/^(helv|ms sans serif|ms shell dlg.*|system|small fonts|geneva|chicago|univers.*|cg omega|swiss.*|modern)$/i, 'Arial'],
  [/^(fixedsys|terminal|courier|letter gothic.*|lucida console)$/i, 'Courier New'],
];
const SYMBOLS = 2;

/** A font's name without the @ of ones for writing downwards. */
const plainName = (name: string) => name.replace(/^@/, '').trim();

/** A font's name as CSS, with others for when it isn't there. */
export function familyOf({ name, family }: Pick<Font, 'name' | 'family'>): string {
  const plain = plainName(name);
  const like = LIKE.find(([re]) => re.test(plain))?.[1];
  // Symbols are drawn as ordinary characters, which any font has or gets from another.
  const stack = fontStack(isSymbolFont(plain) ? 'Times New Roman' : (like ?? (plain || 'Arial')));
  // The file says what kind of font one that Lumen has never heard of is.
  if (/"Helvetica Neue", Arial, sans-serif$/.test(stack) && !like) {
    if (family >> 4 === 1) return stack.replace(/"Helvetica Neue", .*/, 'Georgia, "Times New Roman", serif');
    if (family >> 4 === 3) return stack.replace(/"Helvetica Neue", .*/, 'Menlo, "Courier New", monospace');
  }
  return stack;
}

/** One letter with any accents on it, as a reader sees it. */
const lettersOf = (text: string): string[] => text.match(/[^][\p{M}\u200d\ufe0f]*/gu) ?? [];

/** Letters that change with the ones next to them, so they're drawn all at once. */
const JOINED = /[\u0590-\u08ff\u0900-\u109f\u1780-\u17ff\ufb1d-\ufdff\ufe70-\ufefe]/;

/** Whether a font has symbols instead of letters. */
export const hasSymbols = ({ name, charset }: Pick<Font, 'name' | 'charset'>) => charset === SYMBOLS || isSymbolFont(plainName(name));

/** Text as it can be drawn: symbols as the ordinary characters that look like them, and nothing for what has no look. */
export function readable(text: string, font: Pick<Font, 'name' | 'charset'>): string {
  // eslint-disable-next-line no-control-regex
  return (hasSymbols(font) ? plainSymbols(text, undefined, plainName(font.name)) : text).replace(/[\x00-\x1f\x7f-\x9f]/g, '');
}

/** Text as bytes, a letter at a time: how many bytes each took says which widths are its. */
export function lettersIn(bytes: Uint8Array, charset: number): { text: string; units: number }[] {
  const decoder = decoderFor(CHARSETS[charset] ?? 'windows-1252');
  const pairs = charset === 128 || charset === 129 || charset === 134 || charset === 136;
  const out: { text: string; units: number }[] = [];
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i];
    // In Chinese, Japanese and Korean two bytes make a character (Japanese has some of one, too).
    const two = pairs && b > 0x80 && !(charset === 128 && b >= 0xa0 && b < 0xe0) && i + 1 < bytes.length;
    const units = two ? 2 : 1;
    out.push({ text: charset === SYMBOLS ? String.fromCharCode(b) : decoder.decode(bytes.subarray(i, i + units)), units });
    i += units;
  }
  return out;
}

/** Text as characters, a letter at a time. */
export const lettersAs = (text: string) => lettersOf(text).map((letter) => ({ text: letter, units: letter.length }));

/** Text given as the numbers of its shapes in the font. In most fonts, plain letters come in the usual order. */
export const shapes = (n: number) => (n >= 3 && n <= 97 ? String.fromCharCode(n + 29) : '');

type Measure = Pick<CanvasRenderingContext2D, 'font' | 'measureText'>;
let measuring: Measure | null | undefined;
/** A canvas to measure text on; none in a test. */
const ruler = (): Measure | null =>
  (measuring ??= typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d'));

/** What a font's letters measure, at a size of 1. */
export interface Metrics {
  /** The font at a size, for a canvas. */
  at: (size: number) => string;
  ascent: number;
  descent: number;
  /** The average width of its letters, as Windows works it out. */
  average: number;
  width: (text: string) => number;
}

/** Fonts are measured big, where rounding doesn't count. */
const MEASURED = 100;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Measures fonts, each once. */
export function fontMeasurer(): (font: Font) => Metrics {
  const known = new Map<string, Metrics>();
  return (font) => {
    const weight = Math.min(900, Math.max(100, Math.round((font.weight || 400) / 100) * 100));
    const family = familyOf(font);
    const at = (size: number) => `${font.italic ? 'italic ' : ''}${weight} ${size}px ${family}`;
    const key = at(MEASURED);
    let metrics = known.get(key);
    if (!metrics) {
      const ctx = ruler();
      const widths = new Map<string, number>();
      const width = (text: string) => {
        let w = widths.get(text);
        if (w === undefined) {
          if (ctx && ctx.font !== key) ctx.font = key;
          w = ctx ? ctx.measureText(text).width / MEASURED : text.length / 2;
          widths.set(text, w);
        }
        return w;
      };
      if (ctx) ctx.font = key;
      const m = ctx?.measureText('x');
      metrics = {
        at,
        ascent: (m?.fontBoundingBoxAscent ?? 90) / MEASURED,
        descent: (m?.fontBoundingBoxDescent ?? 22) / MEASURED,
        average: width(ALPHABET) / ALPHABET.length,
        width,
      };
      known.set(key, metrics);
    }
    return metrics;
  };
}

/** A piece of a line of text: where it starts, and how wide its letters are drawn (1 for as they are). */
export interface Piece {
  text: string;
  x: number;
  wide: number;
  /** How far up from the line it goes. */
  up: number;
  /** How much bigger it's drawn than the text around it. */
  big?: number;
}

export interface Set {
  pieces: Piece[];
  /** How far it goes, along and up. */
  width: number;
  up: number;
}

/** Letters this much further apart than their font has them are meant to be. */
const SPREAD = 1.12;
/** Dots, boxes and the like, which are bigger in a font of symbols than among an ordinary one's letters. */
const SHAPE = /^[\u25a0-\u27bf\u2b00-\u2bff]\ufe0f?$/;

/**
 * Where the pieces of a line of text go. `steps` are the widths the file gives its letters, in the
 * font it had. The one here can be another, wider or narrower, and widths in whole dots of a screen
 * are uneven when they're enlarged: so a word starts where the file says and takes the width it
 * gives, with its letters spaced as in the font that's here. `size` and `wide` are the font's.
 */
export function setLine(
  letters: { text: string; units: number }[],
  steps: { across: number; up: number }[] | null,
  { width: measure }: Pick<Metrics, 'width'>,
  size: number,
  wide: number,
): Set {
  const all = letters.map((l) => l.text).join('');
  const natural = (text: string) => measure(text) * size * wide;
  if (!steps) return { pieces: all.trim() ? [{ text: all, x: 0, wide, up: 0 }] : [], width: natural(all), up: 0 };
  let [x, up] = [0, 0];
  const at: { text: string; x: number; up: number; step: number }[] = [];
  let unit = 0;
  for (const { text, units } of letters) {
    let [step, rise] = [0, 0];
    for (let i = 0; i < units; i++, unit++) {
      step += steps[unit]?.across ?? 0;
      rise += steps[unit]?.up ?? 0;
    }
    at.push({ text, x, up, step });
    x += step;
    up += rise;
  }
  if (JOINED.test(all)) {
    const n = natural(all);
    return { pieces: [{ text: all, x: 0, wide: n && x > 0 ? (wide * x) / n : wide, up: 0 }], width: x, up };
  }
  const seen = at.filter((l) => l.text.trim());
  const given = seen.reduce((sum, l) => sum + l.step, 0);
  const needed = seen.reduce((sum, l) => sum + natural(l.text), 0);
  // How much narrower the font has to be to fit; it's never made wider letter by letter.
  const fit = given > 0 && needed > 0 ? Math.max(0.3, Math.min(1, given / needed)) : 1;
  const pieces: Piece[] = [];
  for (let i = 0; i < at.length;) {
    if (!at[i].text.trim()) {
      i++;
      continue;
    }
    let end = i + 1;
    while (end < at.length && at[end].text.trim() && at[end].up === at[i].up) end++;
    const word = at.slice(i, end);
    const text = word.map((l) => l.text).join('');
    // Its last letter tells: the width given for that itself can be anything.
    const last = word[word.length - 1];
    const ratio = word.length > 1 ? (last.x - word[0].x) / (natural(text) - natural(last.text)) : 0;
    if (ratio > 0.3 && ratio < SPREAD) pieces.push({ text, x: word[0].x, wide: wide * ratio, up: word[0].up });
    else
      for (const l of word) {
        const big = SHAPE.test(l.text) ? l.step / natural(l.text) : 1;
        pieces.push({ text: l.text, x: l.x, wide: wide * fit, up: l.up, ...(big > 1.1 && big < 2.5 ? { big } : {}) });
      }
    i = end;
  }
  return { pieces, width: x, up };
}
