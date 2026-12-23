import { describe, expect, it } from 'vitest';
import { linePieces } from './lineBreaks';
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
