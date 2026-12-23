import { describe, expect, it } from 'vitest';
import type { DeckShape } from './deck';
import { geometryIn, textFrame } from './deckShapes';
import presets from './presetShapes.json';

const preset = (name: string, adjust: Record<string, number> = {}) => ({ preset: name, adjust });
const shape = (extra: Partial<DeckShape>): DeckShape => ({
  ...{ kind: 'shape', x: 0, y: 0, w: 200, h: 100, rotation: 0, flipH: false, flipV: false, fill: null, stroke: null },
  ...{ geometry: preset('rect') },
  ...extra,
});

describe('PowerPoint’s built-in shapes', () => {
  it('all have an outline and an area for text, also in a box with no width or height', () => {
    expect(Object.keys(presets)).toHaveLength(187);
    for (const name of Object.keys(presets))
      for (const [w, h] of [
        [300, 200],
        [80, 400],
        [200, 0],
        [0, 0],
      ]) {
        const { paths, area } = geometryIn(preset(name), w, h);
        expect(paths.length, name).toBeGreaterThan(0);
        const numbers = [
          ...Object.values(area),
          ...paths.flatMap((p) => [p.w, p.h, ...p.commands.flatMap((c) => Object.values(c).slice(1))]),
        ];
        expect(numbers.every(Number.isFinite), name).toBe(true);
        for (const { commands } of paths) expect(commands[0].op, name).toBe('M');
      }
  });

  it('follow their adjustments', () => {
    const corner = (adj?: number) => geometryIn(preset('roundRect', adj === undefined ? {} : { adj }), 200, 100).paths[0].commands[1];
    // A sixth of the shorter side, unless it says otherwise.
    expect(corner()).toMatchObject({ op: 'A', wR: expect.closeTo(16.667), hR: expect.closeTo(16.667) });
    expect(corner(50000)).toMatchObject({ wR: 50, hR: 50 });
    // The words keep out of the rounded corners.
    const { area } = geometryIn(preset('roundRect', { adj: 50000 }), 200, 100);
    expect(area.l).toBeCloseTo(50 * 0.29289);
    expect(area.r).toBeCloseTo(200 - 50 * 0.29289);
  });

  it('are a rectangle when Lumen has never heard of them', () => {
    for (const name of ['somethingNew', 'constructor', '__proto__'])
      expect(geometryIn(preset(name), 10, 20)).toEqual(geometryIn(preset('rect'), 10, 20));
  });
});

describe('the box a shape’s words are set in', () => {
  it('is turned and flipped with the shape, its words never mirrored', () => {
    const area = { l: 0, t: 0, r: 0.5, b: 1 };
    const geometry = { paths: [], area };
    expect(textFrame(shape({ geometry }))).toEqual({ x: 0, y: 0, w: 100, h: 100, rotation: 0 });
    expect(textFrame(shape({ geometry, flipH: true }))).toEqual({ x: 100, y: 0, w: 100, h: 100, rotation: 0 });
    // Flipped top to bottom, PowerPoint turns its words upside down.
    expect(textFrame(shape({ geometry, flipV: true }))).toMatchObject({ x: expect.closeTo(0), w: 100, h: 100, rotation: 180 });
    const turned = textFrame(shape({ geometry, rotation: 90 }));
    expect(turned).toMatchObject({ x: expect.closeTo(50), y: expect.closeTo(-50), w: 100, h: 100, rotation: 90 });
  });

  it('is as long as the shape is tall for words on their side', () => {
    const text = {
      paragraphs: [],
      insets: { l: 0, t: 0, r: 0, b: 0 },
      anchor: 'top',
      wrap: true,
      fontScale: 1,
      lineReduction: 0,
      turn: 90,
    } as DeckShape['text'];
    expect(textFrame(shape({ text }))).toEqual({ x: 50, y: -50, w: 100, h: 200, rotation: 90 });
  });
});
