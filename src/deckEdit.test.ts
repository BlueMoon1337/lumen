import { describe, expect, it } from 'vitest';
import type { DeckElement, DeckGroup, DeckRun, DeckShape, DeckSlide } from './deck';
import {
  addElement,
  blankSlideLike,
  contains,
  deleteElement,
  duplicateElement,
  elementAt,
  formatText,
  growRows,
  hexOf,
  moveElement,
  newShape,
  newShapeText,
  newTextBox,
  placeElement,
  resizeBox,
  restackElement,
  rgba,
  slideWordsOf,
  textFormat,
  withWords,
} from './deckEdit';

const box = { rotation: 0, flipH: false, flipV: false };
const rect = (x: number, y: number, w: number, h: number, extra: Partial<DeckShape> = {}): DeckShape => ({
  kind: 'shape',
  x,
  y,
  w,
  h,
  ...box,
  geometry: { preset: 'rect', adjust: {} },
  fill: { kind: 'solid', color: 'rgba(0, 0, 0, 1)' },
  stroke: null,
  ...extra,
});
const withText = (x: number, y: number, words: string, extra: Partial<DeckShape> = {}): DeckShape => {
  const shape = newTextBox({ width: 1920, height: 1080, slide: slide([]) }, words);
  return { ...shape, x, y, ...extra };
};
const slide = (elements: DeckElement[]): DeckSlide => ({ background: null, elements, text: '', notes: '', hidden: false });

describe('the slide editor', () => {
  // The design's band across the top, then the slide's own title and a box.
  const design = rect(0, 0, 1920, 100, { template: true });
  const title = withText(100, 40, 'Welcome', { placeholder: 'title' });
  const square = rect(800, 500, 200, 200);
  const s = slide([design, title, square]);

  it('selects the topmost of the slide’s own shapes, never the design’s', () => {
    expect(elementAt(s, 900, 600)).toBe(2);
    expect(elementAt(s, 1800, 50)).toBeNull();
    // A shape turned 45° covers its corners' diagonals, not its unturned corners.
    const turned = { ...square, rotation: 45 };
    expect(contains(turned, 900, 600 - 135)).toBe(true);
    expect(contains(turned, 800 + 2, 500 + 2, 0)).toBe(false);
  });

  it('moves groups with their shapes', () => {
    const group: DeckElement = { kind: 'group', x: 0, y: 0, w: 100, h: 100, ...box, children: [rect(10, 10, 20, 20)] };
    const moved = moveElement(group, 5, 7);
    expect(moved).toMatchObject({ x: 5, y: 7 });
    expect(moved.kind === 'group' && moved.children[0]).toMatchObject({ x: 15, y: 17 });
    const placed = placeElement(group, { x: 0, y: 0, w: 200, h: 50, rotation: 0 });
    expect(placed.kind === 'group' && placed.children[0]).toMatchObject({ x: 20, y: 5, w: 40, h: 10 });
    // One lying on its side in it gets thicker as the group gets wider, about the same middle.
    const onSide: DeckElement = { ...group, children: [rect(10, 40, 80, 20, { rotation: 90 })] };
    const wide = placeElement(onSide, { x: 0, y: 0, w: 200, h: 100, rotation: 0 }) as DeckGroup;
    expect(wide.children[0]).toMatchObject({ x: 60, y: 30, w: 80, h: 40, rotation: 90 });
  });

  it('makes a table’s rows as tall as their words need', () => {
    // Two rows of two cells, and a tall one beside both.
    const cells = [rect(0, 100, 50, 40), rect(50, 100, 50, 40), rect(100, 100, 50, 80), rect(0, 140, 50, 40), rect(50, 140, 50, 40)];
    const table: DeckGroup = { kind: 'group', table: true, x: 0, y: 100, w: 150, h: 80, ...box, children: cells };
    const places = (needs: number[]) => {
      const t = growRows(table, (c) => needs[cells.indexOf(c)]);
      return [t.h, ...t.children.map((c) => `${c.y} ${c.h}`)];
    };
    expect(places([0, 0, 0, 0, 0])).toEqual([80, '100 40', '100 40', '100 80', '140 40', '140 40']);
    expect(places([0, 70, 0, 0, 0])).toEqual([110, '100 70', '100 70', '100 110', '170 40', '170 40']);
    // What one over both rows needs is made up by the last of them.
    expect(places([50, 0, 120, 0, 0])).toEqual([120, '100 50', '100 50', '100 120', '150 70', '150 70']);
  });

  it('gives a shape’s first words the slide’s font, in a color that shows on it', () => {
    const body = withText(100, 300, 'Words');
    body.text!.paragraphs[0].runs[0] = { ...body.text!.paragraphs[0].runs[0], font: 'Arvo', size: 40, color: 'rgba(200, 0, 0, 1)' };
    const look = (fill: DeckShape['fill']) => newShapeText({ slide: slide([body]) }, rect(0, 0, 100, 100, { fill })).paragraphs[0].empty;
    expect(look({ kind: 'solid', color: 'rgba(68, 114, 196, 1)' })).toMatchObject({
      font: 'Arvo',
      size: 40,
      color: 'rgba(255, 255, 255, 1)',
    });
    expect(look({ kind: 'solid', color: 'rgba(255, 230, 0, 1)' })?.color).toBe('rgba(0, 0, 0, 1)');
    expect(look(null)?.color).toBe('rgba(200, 0, 0, 1)');
    expect(look({ kind: 'solid', color: 'rgba(0, 0, 0, 0.2)' })?.color).toBe('rgba(200, 0, 0, 1)');
  });

  it('starts new text in white on a slide that’s seen through, and in black on white paper', () => {
    const red = withText(100, 300, 'Words');
    red.text!.paragraphs[0].runs[0] = { ...red.text!.paragraphs[0].runs[0], color: 'rgba(200, 0, 0, 1)' };
    const colors = (transparent: boolean | undefined, elements: DeckElement[]) => {
      const on = { width: 1920, height: 1080, transparent, slide: slide(elements) };
      const outline = rect(0, 0, 100, 100, { fill: null });
      return [newTextBox(on).text!.paragraphs[0].runs[0].color, newShapeText(on, outline).paragraphs[0].empty?.color];
    };
    const [white, black, own] = ['rgba(255, 255, 255, 1)', 'rgba(0, 0, 0, 1)', 'rgba(200, 0, 0, 1)'];
    expect(colors(true, [])).toEqual([white, white]);
    expect(colors(undefined, [])).toEqual([black, black]);
    // The slide's other words have a color already.
    expect(colors(true, [red])).toEqual([own, own]);
    expect(colors(undefined, [red])).toEqual([own, own]);
  });

  it('resizes from a handle, keeping the opposite side where it is', () => {
    const b = { x: 100, y: 100, w: 200, h: 100, rotation: 0 };
    expect(resizeBox(b, { sx: 1, sy: 1 }, 50, 20)).toEqual({ x: 100, y: 100, w: 250, h: 120, rotation: 0 });
    expect(resizeBox(b, { sx: -1, sy: 0 }, 50, 20)).toEqual({ x: 150, y: 100, w: 150, h: 100, rotation: 0 });
    // Shift keeps the shape.
    expect(resizeBox(b, { sx: 1, sy: 1 }, 200, 0, true)).toMatchObject({ w: 400, h: 200 });
    // Turned upside down, dragging the bottom-right handle down grows it upward on the slide.
    const r = resizeBox({ ...b, rotation: 180 }, { sx: 1, sy: 1 }, 0, -40);
    expect(r.h).toBeCloseTo(140);
    expect(r.y).toBeCloseTo(60);
    // Never smaller than a few pixels.
    expect(resizeBox(b, { sx: 1, sy: 0 }, -500, 0).w).toBeGreaterThan(0);
    // A straight line (no height) stays straight when its end is dragged.
    expect(resizeBox({ ...b, h: 0 }, { sx: 1, sy: 0 }, 50, 0).h).toBe(0);
  });

  it('adds, duplicates, deletes and restacks, keeping the design at the back', () => {
    const added = addElement(s, newShape('ellipse', 1920, 1080));
    expect(added.index).toBe(3);
    const dup = duplicateElement(added.slide, 2);
    expect(dup.slide.elements[3]).toMatchObject({ x: 830, y: 530 });
    expect(deleteElement(s, 2).elements).toHaveLength(2);
    const back = restackElement(s, 2, -Infinity);
    expect(back.index).toBe(1);
    expect(back.slide.elements[0]).toBe(design);
    expect(restackElement(s, 1, Infinity).index).toBe(2);
  });

  it('changes a text box’s look, settling PowerPoint’s shrink-to-fit', () => {
    const shrunk = { ...title, text: { ...title.text!, fontScale: 0.5 } };
    expect(textFormat(shrunk.text).size).toBe(24);
    const bigger = formatText(shrunk.text, { size: 36, bold: true, align: 'right', color: 'rgba(255, 0, 0, 1)' });
    expect(bigger.fontScale).toBe(1);
    expect(textFormat(bigger)).toMatchObject({ size: 36, bold: true, align: 'right', color: 'rgba(255, 0, 0, 1)' });
    // What goes with the size of its words (shown at half of what the file says) changes with them.
    const [p] = shrunk.text.paragraphs;
    const spaced = { ...p, spaceBefore: 20, spaceAfter: 10, runs: [{ ...p.runs[0], spacing: 4 }] };
    const empty = { ...p, lineSpacing: { px: 30 }, runs: [], empty: { ...p.runs[0] } };
    const [first, second] = formatText({ ...shrunk.text, paragraphs: [spaced, empty] }, { size: 36 }).paragraphs;
    expect(first).toMatchObject({ spaceBefore: 15, spaceAfter: 7.5, runs: [{ size: 36, spacing: 3 }] });
    expect(second).toMatchObject({ lineSpacing: { px: 45 }, emptySize: 36, empty: { size: 36 } });
  });

  it('keeps a slide’s design for a new blank slide', () => {
    const blank = blankSlideLike({ ...s, background: { kind: 'solid', color: 'red' } });
    expect(blank.elements).toEqual([design]);
    expect(blank.background).toEqual({ kind: 'solid', color: 'red' });
  });

  it('reads a slide’s words from the top down, without the slide number', () => {
    const body = withText(100, 300, 'First line');
    const number = withText(1800, 1000, '7', { placeholder: 'sldNum' });
    expect(slideWordsOf(slide([design, body, number, title]))).toBe('Welcome\n\nFirst line');
  });

  it('converts colours for colour pickers', () => {
    expect(hexOf('rgba(255, 128, 0, 0.5)')).toEqual({ hex: '#ff8000', alpha: 0.5 });
    expect(hexOf('rgb(1, 2, 3)')).toEqual({ hex: '#010203', alpha: 1 });
    expect(rgba('#ff8000', 0.5)).toBe('rgba(255, 128, 0, 0.5)');
  });

  describe('words reflowed into a laid-out slide', () => {
    // A ProPresenter slide kept as its boxes: the English in white, one word bold, and the
    // Spanish under it in yellow, its two lines split by a line break.
    const run = (text: string, extra: Partial<DeckRun> = {}): DeckRun => ({
      ...withText(0, 0, 'x').text!.paragraphs[0].runs[0],
      text,
      ...extra,
    });
    const lines = (...runs: DeckRun[][]) => runs.map((r) => ({ ...withText(0, 0, 'x').text!.paragraphs[0], runs: r }));
    const english = withText(100, 200, 'x');
    english.text!.paragraphs = lines([run('Holy, '), run('holy', { bold: true }), run(' is the Lord')], [run('God almighty')]);
    const spanish = withText(100, 700, 'x');
    const yellow = { color: 'rgba(255, 220, 0, 1)' };
    spanish.text!.paragraphs = lines([run('Santo, santo', yellow), run('', { ...yellow, br: true }), run('es el Señor', yellow)]);
    const s = slide([design, spanish, english]);
    const runsOf = (sl: DeckSlide, i: number) =>
      (sl.elements[i] as DeckShape).text!.paragraphs.map((p) => p.runs.map((r) => (r.br ? '⏎' : r.text)));
    const words = slideWordsOf(s);

    it('reads the same words Reflow shows', () => {
      expect(words).toBe('Holy, holy is the Lord\nGod almighty\n\nSanto, santo\nes el Señor');
      expect(withWords(s, words.replace('\n\n', '\n'))).toEqual({ ...s, text: words });
    });

    it('keeps the formatting of what’s left of a changed line', () => {
      const next = withWords(s, 'Holy, HOLY is the LORD\nGod almighty\nSanto, santo, santo\nes el Señor')!;
      expect(runsOf(next, 2)).toEqual([['Holy, ', 'HOLY', ' is the LORD'], ['God almighty']]);
      expect((next.elements[2] as DeckShape).text!.paragraphs[0].runs.map((r) => r.bold)).toEqual([false, true, false]);
      // Typed on at the end of a word, it's formatted as that word.
      expect(runsOf(withWords(s, 'Holy, holy! is the Lord\nGod almighty\nSanto, santo\nes el Señor')!, 2)[0]).toEqual([
        'Holy, ',
        'holy!',
        ' is the Lord',
      ]);
      expect(runsOf(next, 1)).toEqual([['Santo, santo, santo', '⏎', 'es el Señor']]);
      expect((next.elements[1] as DeckShape).text!.paragraphs[0].runs[0].color).toBe(yellow.color);
      expect(next.text).toBe('Holy, HOLY is the LORD\nGod almighty\n\nSanto, santo, santo\nes el Señor');
      // The slide it was made from is left as it was.
      expect(runsOf(s, 2)[0]).toEqual(['Holy, ', 'holy', ' is the Lord']);
    });

    it('puts a line typed in after the one before it, formatted as it is, and takes out one taken out', () => {
      const added = withWords(s, 'Holy, holy is the Lord\nGod almighty\nWho was and is\nSanto, santo\nes el Señor\nTodopoderoso')!;
      expect(runsOf(added, 2)).toEqual([['Holy, ', 'holy', ' is the Lord'], ['God almighty'], ['Who was and is']]);
      expect(runsOf(added, 1)).toEqual([['Santo, santo', '⏎', 'es el Señor'], ['Todopoderoso']]);
      expect((added.elements[1] as DeckShape).text!.paragraphs[1].runs[0].color).toBe(yellow.color);
      const first = withWords(s, 'Sing\nHoly, holy is the Lord\nGod almighty\nSanto, santo\nes el Señor')!;
      expect(runsOf(first, 2)[0]).toEqual(['Sing']);

      const taken = withWords(s, 'Holy, holy is the Lord\nes el Señor')!;
      expect(runsOf(taken, 2)).toEqual([['Holy, ', 'holy', ' is the Lord']]);
      expect(runsOf(taken, 1)).toEqual([['es el Señor']]);
      // A box with none of its words left is kept, empty, where it was.
      const none = withWords(s, 'Santo, santo\nes el Señor')!;
      expect(runsOf(none, 2)).toEqual([[]]);
      expect((none.elements[2] as DeckShape).text!.paragraphs[0].empty).toEqual({ ...run(''), text: undefined });
      expect(none.text).toBe('Santo, santo\nes el Señor');
    });

    it('numbers a list’s lines again', () => {
      const list = withText(0, 0, 'x');
      const auto = { type: 'arabicPeriod', start: 1 };
      list.text!.paragraphs = lines([run('Welcome')], [run('Prayer')]).map((p, i) => ({
        ...p,
        bullet: { text: `${i + 1}.`, scale: 1, auto },
      }));
      const next = withWords(slide([list]), 'Welcome\nSong\nPrayer')!.elements[0] as DeckShape;
      expect(next.text!.paragraphs.map((p) => `${p.bullet!.text} ${p.runs[0].text}`)).toEqual(['1. Welcome', '2. Song', '3. Prayer']);
    });

    it('can’t put words on a slide with no text box', () => {
      expect(withWords(slide([design]), 'Welcome')).toBeNull();
      expect(withWords(slide([design]), '')).toEqual(slide([design]));
    });
  });
});
