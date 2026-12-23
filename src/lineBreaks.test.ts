import { describe, expect, it } from 'vitest';
import { isRtl, leftToRight, linePieces } from './lineBreaks';
import { parseRich } from './richText';
import { wrapLines, wrapRuns } from './slideImages';

/** Every character as wide as the next. */
const measure = (text: string) => [...text].length;
const lines = (rich: string, width: number) =>
  wrapRuns(parseRich(rich), width, (r) => measure(r.text)).map((line) => line.map((r) => r.text).join(''));

describe('where lines break', () => {
  it('at spaces, and after a hyphen or dash in a word', () => {
    expect(linePieces('Amazing  grace')).toEqual(['Amazing', '  ', 'grace']);
    expect(linePieces('heart-felt Al–le—lu')).toEqual(['heart-', 'felt', ' ', 'Al–', 'le', '—', 'lu']);
    expect(linePieces('John 3:16-17 -1 - 2010–2024')).toEqual(['John', ' ', '3:16-', '17', ' ', '-1', ' ', '-', ' ', '2010–', '2024']);
    // A no-break space holds its words together.
    expect(linePieces('Seigneur\u00a0! Oui')).toEqual(['Seigneur\u00a0!', ' ', 'Oui']);
    expect(linePieces('')).toEqual([]);
  });

  it('between Chinese, Japanese and Korean characters, but not before closing punctuation or after an opening quote', () => {
    expect(linePieces('神爱世人，甚至')).toEqual(['神', '爱', '世', '人，', '甚', '至']);
    expect(linePieces('说「你好」。Amen')).toEqual(['说', '「你', '好」。', 'Amen']);
    expect(wrapLines('神爱世人甚至将他的独生子赐给他们', 6, measure)).toEqual(['神爱世人甚至', '将他的独生子', '赐给他们']);
  });

  it('never inside a word in two formats', () => {
    expect(lines('How sweet the <b>G</b>race', 15)).toEqual(['How sweet the', 'Grace']);
    expect(lines('How sweet <b>Jehová</b>, Tú', 16)).toEqual(['How sweet', 'Jehová, Tú']);
    // One too long for a line stays whole, as on the screens.
    expect(lines('A <b>Halle</b>lujah B', 6)).toEqual(['A', 'Hallelujah', 'B']);
  });
});

describe('the order words are drawn in', () => {
  const order = (text: string, rtl = isRtl(text)) =>
    leftToRight(
      linePieces(text).map((t) => ({ text: t })),
      rtl,
    ).map((p) => p.text);

  it('is as they read, from the left', () => {
    expect(order('Amazing grace, how sweet')).toEqual(['Amazing', ' ', 'grace,', ' ', 'how', ' ', 'sweet']);
    expect([isRtl('Amazing'), isRtl('123 – !'), isRtl('')]).toEqual([false, false, false]);
  });

  it('is from the right in Hebrew and Arabic, with other words in it still from the left', () => {
    expect([isRtl('שלום'), isRtl('1. مرحبا'), isRtl('Shalom שלום')]).toEqual([true, true, false]);
    expect(order('שלום עולם 2024')).toEqual(['2024', ' ', 'עולם', ' ', 'שלום']);
    expect(order('אור Amazing Grace טוב')).toEqual(['טוב', ' ', 'Amazing', ' ', 'Grace', ' ', 'אור']);
    expect(order('Sing שלום עולם now')).toEqual(['Sing', ' ', 'עולם', ' ', 'שלום', ' ', 'now']);
    // The rest of a paragraph that began in Hebrew.
    expect(order('Amazing Grace', true)).toEqual(['Amazing', ' ', 'Grace']);
  });

  it('is each paragraph’s own, and says where a paragraph ends', () => {
    const about: { end: boolean; rtl: boolean }[] = [];
    const wrapped = wrapRuns(parseRich('שלום עולם Hello\nHello שלום'), 9, (r) => measure(r.text), about);
    expect(wrapped.map((line) => line.map((r) => r.text).join(''))).toEqual(['שלום עולם', 'Hello', 'Hello', 'שלום']);
    expect(about).toEqual([
      { end: false, rtl: true },
      { end: true, rtl: true },
      { end: false, rtl: false },
      { end: true, rtl: false },
    ]);
  });
});
