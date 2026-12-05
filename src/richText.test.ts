import { describe, expect, it } from 'vitest';
import { bolder, normalizeRich, parseRich, plainText, richToHtml, toTagged } from './richText';
import { wrapRuns } from './slideImages';
import { slideWords } from './slideshows';

describe('bold, italic and underlined words', () => {
  it('are runs of the text, by their tags', () => {
    expect(parseRich('Amazing <b>grace</b>, how <i>sweet</i> the <u>sound</u>')).toEqual([
      { text: 'Amazing ', b: false, i: false, u: false },
      { text: 'grace', b: true, i: false, u: false },
      { text: ', how ', b: false, i: false, u: false },
      { text: 'sweet', b: false, i: true, u: false },
      { text: ' the ', b: false, i: false, u: false },
      { text: 'sound', b: false, i: false, u: true },
    ]);
    expect(parseRich('<b><i>both</i></b>')).toEqual([{ text: 'both', b: true, i: true, u: false }]);
    // Left open, a tag runs to the end; a stray closing tag does nothing.
    expect(parseRich('a <B>b\nc')).toEqual([
      { text: 'a ', b: false, i: false, u: false },
      { text: 'b\nc', b: true, i: false, u: false },
    ]);
    expect(parseRich('x</u>y')).toEqual([{ text: 'xy', b: false, i: false, u: false }]);
    // Other angle brackets are words.
    expect(parseRich('1 < 2 <br>')).toEqual([{ text: '1 < 2 <br>', b: false, i: false, u: false }]);
  });

  it('come out of the text where it is shown plain', () => {
    expect(plainText('Amazing <b>grace</b>\n<i><u>how</u></i> sweet')).toBe('Amazing grace\nhow sweet');
    expect(slideWords({ text: 'He <b>is</b> risen' })).toBe('He is risen');
  });

  it('go back into tags, tidied, one line at a time', () => {
    const runs = parseRich('<b>one</b><b> two</b> three');
    expect(toTagged(runs)).toBe('<b>one two</b> three');
    expect(toTagged([{ text: 'a\nb', b: true, i: false, u: true }])).toBe('<b><u>a</u></b>\n<b><u>b</u></b>');
    expect(normalizeRich('<b>open')).toBe('<b>open</b>');
    expect(normalizeRich('plain <i></i>words')).toBe('plain words');
    expect(toTagged(parseRich(toTagged(parseRich('x <b>y <i>z</i></b>'))))).toBe('x <b>y </b><b><i>z</i></b>');
  });

  it('go into a text editor as elements, with the words escaped', () => {
    expect(richToHtml('a <b>&</b>\n<u>1 < 2</u>')).toBe('a <b>&amp;</b><br><u>1 &lt; 2</u>');
  });

  it('are made bolder as CSS does', () => {
    expect([bolder(300), bolder(400), bolder(600), bolder(900)]).toEqual([400, 700, 900, 900]);
  });

  it('wrap with the words, keeping each one’s formatting', () => {
    const measure = (r: { text: string; b: boolean }) => r.text.length * (r.b ? 12 : 10);
    const lines = wrapRuns(parseRich('Amazing <b>grace how</b> sweet'), 130, measure);
    expect(lines.map((l) => l.map((r) => `${r.b ? '*' : ''}${r.text}`).join('|'))).toEqual(['Amazing', '*grace|* |*how', 'sweet']);
    expect(wrapRuns(parseRich('one\n\n<u>two</u>'), 100, measure).map((l) => l.map((r) => r.text).join(''))).toEqual(['one', '', 'two']);
  });
});
