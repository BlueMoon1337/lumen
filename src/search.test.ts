import { describe, expect, it } from 'vitest';
import { KJV, loadBibleText, RV1909 } from './bible';
import { enoughToSearch, searchBible, searchPresentations, type BibleMatches } from './search';
import { useStore } from './store';

const s = () => useStore.getState();

describe('Search', () => {
  it('finds a song by its CCLI number or author, after title matches', () => {
    const hymn = s().createPresentation(
      { title: 'Example Hymn Of Light', ccli: '7000001', author: 'Ann Example, Ben Sample' },
      '[Verse 1]\nLanterns glow',
    );
    const other = s().createPresentation({ title: 'Song 7000001' }, '[Verse 1]\nEvening falls');
    const all = s().presentations;
    expect(searchPresentations(all, '7000001')).toEqual([
      { id: other, title: 'Song 7000001' },
      { id: hymn, title: 'Example Hymn Of Light', line: 'CCLI 7000001' },
    ]);
    expect(searchPresentations(all, 'ben sample')).toEqual([{ id: hymn, title: 'Example Hymn Of Light', line: 'Ann Example, Ben Sample' }]);
    expect(searchPresentations(all, 'lanterns')).toEqual([{ id: hymn, title: 'Example Hymn Of Light', line: 'Lanterns glow' }]);
    expect(searchPresentations(all, '  ')).toEqual([]);
  });

  it('finds words as they are now, a phrase that runs on to the next line too', () => {
    const id = s().createPresentation({ title: 'Faroles' }, '[Verse 1]\nBrilla la canción\n<b>del</b> puerto\n\nSegunda línea');
    const find = (q: string) => searchPresentations(s().presentations, q);
    expect(find('cancion')).toEqual([{ id, title: 'Faroles', line: 'Brilla la canción' }]);
    expect(find('la canción del puerto')).toEqual([{ id, title: 'Faroles', line: 'Brilla la canción' }]);
    expect(find('del puerto')).toEqual([{ id, title: 'Faroles', line: 'del puerto' }]);
    expect(find('segunda l')).toEqual([{ id, title: 'Faroles', line: 'Segunda línea' }]);
    s().updateSlide(id, s().presentations[id].groups[0].slides[0].id, { text: 'Otra cosa' });
    expect(find('cancion')).toEqual([]);
    expect(find('otra cosa segunda')).toEqual([{ id, title: 'Faroles', line: 'Otra cosa' }]);
    s().updatePresentation(id, { title: 'Luces' });
    expect(find('luces')).toEqual([{ id, title: 'Luces' }]);
  });

  it('finds them without the exact punctuation', () => {
    const made = [
      ['10,000 Lanterns (Light the Way)', 'Light, light, light\nThe harbor’s glow'],
      ['10.000 Faroles', 'Luz, luz, luz:\nseñor, mi puerto\n\n¡Brilla, faro!'],
      ['Te Esperaré – En Vivo', '¿Quién como el faro?\n“Nadie”… nadie'],
      ['O’ Quiet Harbor', 'Harbor–Light, shine on'],
      ['Salmo 23:1-3', 'El puerto (mi puerto)'],
    ].map(([title, text]) => s().createPresentation({ title }, text));
    const library = Object.fromEntries(made.map((id) => [id, s().presentations[id]]));
    const find = (q: string) => searchPresentations(library, q).map((r) => r.line ?? r.title);
    const numbers = ['10,000 Lanterns (Light the Way)', '10.000 Faroles'];
    for (const q of ['10000', '10,000', '10.000', '10 000', '10,0', '10,00']) expect(find(q), q).toEqual(numbers.slice().sort());
    expect(find('10000 lanterns light the way')).toEqual(numbers.slice(0, 1));
    expect(find('luz luz luz')).toEqual(['Luz, luz, luz:']);
    expect(find('luz senor mi puerto brilla')).toEqual(['Luz, luz, luz:']);
    expect(find('¿señor mi puerto?')).toEqual(['señor, mi puerto']);
    expect(find('te esperare en vivo')).toEqual(['Te Esperaré – En Vivo']);
    expect(find('quien como el faro nadie nadie')).toEqual(['¿Quién como el faro?']);
    for (const q of ["o' quiet", 'O’Quiet', 'o quiet']) expect(find(q).length, q).toBe(q === 'O’Quiet' ? 0 : 1);
    for (const q of ["harbor's glow", 'harbor’s glow', 'harbors glow']) expect(find(q), q).toEqual(['The harbor’s glow']);
    expect(find('harbor light')).toEqual(['Harbor–Light, shine on']);
    for (const q of ['salmo 23:1', 'salmo 23.1', 'Salmo 23 1', 'salmo 23']) expect(find(q), q).toEqual(['Salmo 23:1-3']);
    // Nothing but punctuation is nothing to look for.
    expect(find('… ¿?')).toEqual([]);
  });
});

describe('The Bible’s search', async () => {
  const [kjv, rv] = await Promise.all([KJV, RV1909].map((b) => loadBibleText(b.id)));
  const references = (found: BibleMatches, n = 60) => found.first(n).map((r) => r.reference);
  const kjvHas = (q: string, n?: number) => references(searchBible(KJV, kjv!, q), n);
  const rvHas = (q: string, n?: number) => references(searchBible(RV1909, rv!, q), n);

  it('finds the verses that have every word, whatever their accents, apostrophes and marks', () => {
    expect(kjvHas("The earth is the LORD's, fulness; dwell")).toEqual(['Psalms 24:1']);
    expect(kjvHas('earth lord’s fulness dwell therein')).toEqual(['Psalms 24:1']);
    expect(rvHas('amó, mundo: unigénito')).toEqual(rvHas('amo mundo unigenito'));
    expect(rvHas('amo mundo unigenito')).toContain('Juan 3:16');
    expect(rvHas('pastor, nada me faltará')).toEqual(['Salmos 23:1']);
  });

  it('finds names with a hyphen with or without it', () => {
    for (const q of ['Beth-lehem Ephrata', 'bethlehem ephrata', 'beth lehem ephrata']) expect(rvHas(q), q).toContain('Miqueas 5:2');
    expect(kjvHas('beersheba', 500)).toEqual(kjvHas('beer-sheba', 500));
    // One word, not two: "Bethuel" has both "beth" and "el".
    expect(kjvHas('Beth-el', 1)).toEqual(['Genesis 12:8']);
  });

  it('says how many there are, and gives as many as asked', () => {
    const the = searchBible(KJV, kjv!, 'the');
    expect(the.count).toBeGreaterThan(20000);
    expect(the.first(60)).toHaveLength(60);
    expect(the.first(the.count)).toHaveLength(the.count);
    expect(new Set(references(the, the.count)).size).toBe(the.count);
    expect(searchBible(KJV, kjv!, '…').count).toBe(0);
  });

  it('puts the words as typed first, then the words anywhere, then longer words', () => {
    // “Dios es amor” is in 1 Juan; verses in Génesis have the three words apart.
    expect(rvHas('Dios es amor').slice(0, 2)).toEqual(['1 Juan 4:8', '1 Juan 4:16']);
    expect(kjvHas('god is love').slice(0, 2)).toEqual(['1 John 4:8', '1 John 4:16']);
    const text = {
      books: {
        GEN: [
          [
            'Un enamorado',
            'De mucho amoroso canto',
            'Amor, y canto de paz',
            'El canto de amor',
            'Nada',
            'El canto de  amor.',
            'canto de amores',
          ],
        ],
      },
    };
    const in1 = (q: string) =>
      references(searchBible({ ...RV1909, id: 'x', books: RV1909.books.slice(0, 1) }, text, q)).map((r) => r.slice(-1));
    expect(in1('canto de amor')).toEqual(['4', '6', '7', '3', '2']);
    expect(in1('amor')).toEqual(['3', '4', '6', '2', '7', '1']);
  });

  it('finds words of two letters, at the start of a word', () => {
    expect(rvHas('fe', 3000)).toContain('Hebreos 11:1');
    for (const { text } of searchBible(RV1909, rv!, 'fe').first(3000)) expect(text).toMatch(/(^|[^\p{L}])f[eé]/iu);
    expect(['fe', 'Fé', 'yo soy', '神', '12'].map(enoughToSearch)).toEqual([true, true, true, true, true]);
    expect(['', 'f', ' y ', '…'].map(enoughToSearch)).toEqual([false, false, false, false]);
  });

  it('finds the words of a Bible written without spaces', () => {
    const text = { books: { GEN: [['起初，神創造天地。', '地是空虛混沌']] } };
    expect(searchBible({ ...RV1909, id: 'x', books: RV1909.books.slice(0, 1) }, text, '神').count).toBe(1);
    expect(searchBible({ ...RV1909, id: 'x', books: RV1909.books.slice(0, 1) }, text, '天地').count).toBe(1);
  });

  it('finds a number however it’s written', () => {
    const bible = { ...RV1909, id: 'x', books: RV1909.books.slice(0, 1) };
    const text = { books: { GEN: [['Había 12,000 faroles', 'Y 12 000 barcos', 'Y 12 remos']] } };
    for (const q of ['12000', '12,000', '12.000']) expect(searchBible(bible, text, q).count, q).toBe(2);
    expect(searchBible(bible, text, '12 remos').count).toBe(1);
  });
});
