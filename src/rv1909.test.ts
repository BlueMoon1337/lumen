import { describe, expect, it } from 'vitest';
import {
  anotherBible,
  bibleLanguage,
  biblesByLanguage,
  bookLabel,
  findBook,
  formatRange,
  loadBibleText,
  lookupLocal,
  lookupRange,
  offlineBibles,
  parseReference,
  readPlainText,
  referenceIn,
  RV1909,
  STANDARD_BOOKS,
  type BibleMeta,
  type PassageRange,
} from './bible';

const { books: text } = (await loadBibleText(RV1909.id))!;
const verses = Object.entries(text).flatMap(([code, chapters]) =>
  chapters.flatMap((chapter, c) => chapter.map((words, v) => ({ at: `${code} ${c + 1}:${v + 1}`, words }))),
);
const read = async (reference: string) => (await lookupLocal(RV1909, reference)).verses.map((v) => v.text).join(' ');

describe('The Reina-Valera 1909', () => {
  it('has every verse of the 66 books, under the usual numbers', () => {
    expect(Object.keys(text)).toEqual(STANDARD_BOOKS.map((b) => b.code));
    expect(RV1909.books.map((b) => [b.code, b.verses])).toEqual(STANDARD_BOOKS.map((b) => [b.code, b.verses]));
    expect(Object.entries(text).map(([code, chapters]) => [code, chapters.map((c) => c.length)])).toEqual(
      STANDARD_BOOKS.map((b) => [b.code, b.verses]),
    );
    expect(verses).toHaveLength(31102);
  });

  it('is written cleanly', () => {
    const odd = (rx: RegExp) => verses.filter((v) => rx.test(v.words)).map((v) => v.at);
    // No other characters, no missing or stray spaces, no marks twice; no verse that's empty or cut in two.
    expect(odd(/[^ A-Za-zÁÉÍÎÑÓÚáâéêíîñóôúûü¿?¡!(),.:;-]/)).toEqual([]);
    expect(odd(/^ | $| {2}| [,.;:?!)]|[¿¡(] |[,.;:?!)](?=[\p{L}¿¡])|[,.;:]{2}/u)).toEqual([]);
    expect(odd(/^.{0,7}$/)).toEqual([]);
    // Chapters open in ordinary letters: "En el principio", "Y Jehová dijo á Noé", "¿Por qué", "A ti clamaré".
    expect(
      Object.entries(text).flatMap(([code, chapters]) =>
        chapters.flatMap((c, i) => (/^(Aleluya\. )?[¡¿]*(\p{Lu} )?\p{Lu}{2}/u.test(c[0]) ? [`${code} ${i + 1}`] : [])),
      ),
    ).toEqual([]);
    // What the print has in capitals is as it was.
    expect(text.EXO[2][13]).toContain('YO SOY EL QUE SOY');
    expect(text.REV[18][15]).toContain('REY DE REYES Y SEÑOR DE SEÑORES');
  });

  it('leaves out the Psalms’ titles and the notes after Paul’s letters, as imported Bibles do', async () => {
    expect(await read('Salmo 23:1')).toBe('Jehová es mi pastor; nada me faltará.');
    expect(await read('Salmo 28:1')).toMatch(/^A ti clamaré, oh Jehová/);
    expect(await read('Salmo 119:9')).toMatch(/^¿Con qué limpiará el joven su camino\?/);
    expect(await read('Salmo 150:1')).toMatch(/^Aleluya\. Alabad á Dios en su santuario/);
    expect(text.PSA.filter(([first]) => /Salmo de David|Músico principal|Cántico gradual|Masquil/.test(first))).toEqual([]);
    for (const code of ['ROM', '1CO', '2CO', 'GAL', 'EPH', 'PHP', 'COL', '1TH', '2TH', '1TI', '2TI', 'TIT', 'PHM', 'HEB'])
      expect(text[code].at(-1)!.at(-1)).toMatch(/ Amén\.$/);
  });

  it('has the numbers of today’s Bibles where the print has its own', async () => {
    expect(await read('Números 12:16')).toMatch(/^Y después movió el pueblo de Haseroth/);
    expect(await read('Job 38:39')).toMatch(/^¿Cazarás tú la presa para el león\?/);
    expect(await read('Job 39:30')).toBe('Sus pollos chupan la sangre: y donde hubiere cadáveres, allí está.');
    expect(await read('Job 40:6')).toBe('Entonces respondió Jehová á Job desde la oscuridad, y dijo:');
    expect(await read('Oseas 11:12')).toMatch(/^Cercóme Ephraim con mentira/);
    expect(await read('Jonás 1:17')).toMatch(/^Mas Jehová había prevenido un gran pez/);
    expect(await read('Jonás 2:10')).toBe('Y mandó Jehová al pez, y vomitó á Jonás en tierra.');
    expect(await read('2 Corintios 13:14')).toMatch(/^La gracia del Señor Jesucristo.*Amén\.$/);
  });

  it('is looked up by its books’ names in Spanish or English, or for short', async () => {
    const john = await lookupLocal(RV1909, 'Jn 3:16');
    expect(john).toMatchObject({ reference: 'Juan 3:16', translation_id: 'RV1909' });
    expect(john.verses[0].text).toBe(
      'Porque de tal manera amó Dios al mundo, que ha dado á su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.',
    );
    const named = (reference: string) => formatRange(parseReference(reference, RV1909.books) as PassageRange);
    expect(['John 3:16', 'Salmo 23', '1 Co 13:4-7', 'Primera de Juan 4:8', 'Cnt 2:4', 'Song of Songs 2:4', 'Judas 24'].map(named)).toEqual([
      'Juan 3:16',
      'Salmos 23',
      '1 Corintios 13:4-7',
      '1 Juan 4:8',
      'Cantares 2:4',
      'Cantares 2:4',
      'Judas 1:24',
    ]);
    // Each book answers to its own names, and no other's.
    for (const book of RV1909.books)
      for (const name of [book.name, book.short, book.abbr, bookLabel(book)])
        expect([name, findBook(name, RV1909.books)?.code]).toEqual([name, book.code]);
    expect(referenceIn('Juan 3:16', RV1909.books, STANDARD_BOOKS)).toBe('John 3:16');
  });

  it('gives the same passage as an English Bible beside it', async () => {
    const range = parseReference('Hosea 11:12-12:1', STANDARD_BOOKS) as PassageRange;
    const beside = await lookupRange(RV1909, range);
    expect(beside.reference).toBe('Oseas 11:12-12:1');
    expect(beside.verses.map((v) => [v.chapter, v.verse])).toEqual([
      [11, 12],
      [12, 1],
    ]);
  });

  const imported = (id: string, language: string): BibleMeta => ({ ...RV1909, id, language });

  it('is listed after the Bibles imported, with the Spanish ones', () => {
    expect(bibleLanguage(RV1909)).toBe('Spanish');
    const all = offlineBibles([imported('mine', 'spa'), imported('nlt', 'eng')]);
    expect(biblesByLanguage(all).map(([language, list]) => [language, list.map((b) => b.id)])).toEqual([
      ['English', ['nlt']],
      ['Spanish', ['mine', 'rv1909']],
    ]);
  });

  it('is the one put beside an English Bible, unless another is imported', () => {
    const [nlt, kjv, rvr] = [imported('nlt', 'eng'), imported('kjv-own', 'eng'), imported('rvr', 'spa')];
    expect(anotherBible(['web'], [])).toBe('rv1909');
    expect(anotherBible(['nlt'], [nlt])).toBe('rv1909');
    expect(anotherBible(['nlt'], [nlt, kjv])).toBe('kjv-own');
    expect(anotherBible(['nlt', 'kjv-own'], [nlt, kjv])).toBe('rv1909');
    // Beside Spanish, an English one.
    expect(anotherBible(['rv1909'], [])).toBe('web');
    expect(anotherBible(['rvr'], [rvr])).toBe('web');
    expect(anotherBible(['rvr'], [nlt, rvr])).toBe('nlt');
    expect(anotherBible(['web', 'rv1909'], [])).toBe('kjv');
  });

  it('reads the same however its lines end', () => {
    const lines = 'GEN\n\nUno.\nDos.\n\nTres.\n\n\nEXO\n\nCuatro.\n';
    const books = { GEN: [['Uno.', 'Dos.'], ['Tres.']], EXO: [['Cuatro.']] };
    expect(readPlainText(lines)).toEqual({ books });
    expect(readPlainText(lines.replace(/\n/g, '\r\n'))).toEqual({ books });
  });
});
