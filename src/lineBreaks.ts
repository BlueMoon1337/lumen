/**
 * Where a line of text may break and the order its words are drawn in, for what lays text out itself
 * (slide images, the capture and imported slideshows), so its lines are the ones a browser makes on
 * the screens. They break at spaces, after a hyphen or dash in a word, and between Chinese, Japanese
 * and Korean characters; Hebrew and Arabic run from the right.
 */

const WIDE = '\\u3001-\\u303f\\uff01-\\uffee\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}';
const wideEnd = new RegExp(`[${WIDE}]$`, 'u');
const wideStart = new RegExp(`^[${WIDE}]`, 'u');
/** What never ends a line (an opening bracket or quote), and never starts one (closing punctuation). */
const opening = /[([{‘“「『（【〈《〔｛［]$/;
const closing = /^[)\]}’”」』）】〉》〕｝］、。，．,.!?！？:;：；…‥々ゝゞヽヾ・％%]/;
/** A hyphen in a word or a number (not a minus sign), or a dash. */
const dashed = /[\p{L}\p{N}][-\u2010]$|[\u2013\u2014]$/u;

/** Whether a line may break between two pieces of text with no space between them. */
export const mayBreak = (before: string, after: string): boolean =>
  (dashed.test(before) && /^[\p{L}\p{N}]/u.test(after)) ||
  // On both sides of a long dash.
  (/[\p{L}\p{N}]$/u.test(before) && after.startsWith('\u2014')) ||
  ((wideEnd.test(before) || wideStart.test(after)) && !opening.test(before) && !closing.test(after));

/** Whether a piece is the space between two words. A no-break space (before a French "!") isn't one. */
export const isSpace = (piece: string): boolean => /^[^\S\u00a0\u2007\u202f\ufeff]/.test(piece);

/** Text in the pieces a line may break between: words (or parts of one), and the spaces between them. */
export function linePieces(text: string): string[] {
  const pieces: string[] = [];
  let piece = '';
  for (const c of text) {
    const together = piece && isSpace(c) === isSpace(piece) && (isSpace(c) || !mayBreak(piece.slice(-4), c));
    if (piece && !together) pieces.push(piece);
    piece = together ? piece + c : c;
  }
  if (piece) pieces.push(piece);
  return pieces;
}

/**
 * Whether each piece begins what has to stay together on a line. One may not when a word is in
 * several formats, a piece of it in each ("Grace" with a red G).
 */
export const startsWord = (pieces: { text: string }[], i: number): boolean =>
  !isSpace(pieces[i].text) &&
  // After a soft hyphen too.
  (i === 0 || isSpace(pieces[i - 1].text) || pieces[i - 1].text.endsWith('\u00ad') || mayBreak(pieces[i - 1].text, pieces[i].text));

/** Where what begins at piece `i` ends: the piece after it. */
export function wordEnd(pieces: { text: string }[], i: number): number {
  let end = i + 1;
  while (end < pieces.length && !isSpace(pieces[end].text) && !startsWord(pieces, end)) end++;
  return end;
}

const RTL = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

/** Whether text reads from right to left (Hebrew, Arabic): its first letter says, or null if it has none. */
const readsLeft = (text: string): boolean | null => {
  const letter = /\p{L}/u.exec(text)?.[0];
  return letter ? RTL.test(letter) : null;
};

/** Whether a paragraph is laid out from the right, as the screens have it (unicode-bidi: plaintext). */
export const isRtl = (paragraph: string): boolean => readsLeft(paragraph) ?? false;

/**
 * A line's pieces in the order they stand from left to right. Those in Hebrew or Arabic run from
 * the right, and so does the whole line in a paragraph that does; what has no letters (spaces,
 * numbers) goes with the words on both its sides, or with the paragraph between two that differ.
 */
export function leftToRight<T extends { text: string }>(pieces: T[], rtl: boolean): T[] {
  const ways = pieces.map((p) => readsLeft(p.text));
  if (!rtl && !ways.includes(true)) return pieces;
  const groups: { rtl: boolean; pieces: T[] }[] = [];
  let before = rtl;
  pieces.forEach((p, i) => {
    const after = ways.slice(i).find((w) => w !== null) ?? rtl;
    const way = ways[i] ?? (before === after ? before : rtl);
    before = ways[i] ?? before;
    const last = groups[groups.length - 1];
    if (last?.rtl === way) last.pieces.push(p);
    else groups.push({ rtl: way, pieces: [p] });
  });
  const inOrder = groups.map((g) => (g.rtl ? g.pieces.reverse() : g.pieces));
  return (rtl ? inOrder.reverse() : inOrder).flat();
}
