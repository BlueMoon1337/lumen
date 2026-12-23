/**
 * Where a line of text may break, for what lays text out itself (slide images, the capture and
 * imported slideshows), so its lines are the ones a browser makes on the screens: at spaces, after
 * a hyphen or dash in a word, and between Chinese, Japanese and Korean characters.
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
  !isSpace(pieces[i].text) && (i === 0 || isSpace(pieces[i - 1].text) || mayBreak(pieces[i - 1].text, pieces[i].text));

/** Where what begins at piece `i` ends: the piece after it. */
export function wordEnd(pieces: { text: string }[], i: number): number {
  let end = i + 1;
  while (end < pieces.length && !isSpace(pieces[end].text) && !startsWord(pieces, end)) end++;
  return end;
}
