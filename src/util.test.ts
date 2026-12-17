import { describe, expect, it } from 'vitest';
import { byName, count, localDay, typesCharacter, windowsSafeName } from './util';

describe('names and counts', () => {
  it('lists names as a person would: numbers by value, letter case aside', () => {
    expect(['Psalm 100', 'psalm 23', 'John 10:10', 'John 3:16', 'Amazing Grace'].sort(byName)).toEqual([
      'Amazing Grace',
      'John 3:16',
      'John 10:10',
      'psalm 23',
      'Psalm 100',
    ]);
  });
  it('counts one or several', () => {
    expect([count(1, 'slide'), count(0, 'slide'), count(3, 'slide')]).toEqual(['1 slide', '0 slides', '3 slides']);
  });
});

describe('dates', () => {
  it('names the day as it is here, not in London', () => {
    // Late in the evening here: London may already be on the next day.
    expect(localDay(new Date(2026, 11, 16, 23, 30))).toBe('2026-12-16');
    expect(localDay(new Date(2026, 0, 5, 0, 15))).toBe('2026-01-05');
  });
});

describe('AltGr', () => {
  const press = (key: string, mods: { meta?: boolean } = {}) =>
    typesCharacter({ key, ctrlKey: !mods.meta, altKey: true, metaKey: !!mods.meta });

  it('is typing when Ctrl+Alt makes a character other than a plain letter or digit', () => {
    expect(press('|')).toBe(true);
    expect(press('@')).toBe(true);
    expect(press('€')).toBe(true);
    expect(press('ł')).toBe(true);
    expect(press('Dead')).toBe(true);
  });

  it('is a shortcut when the key is a plain letter or digit, or with ⌘ on a Mac', () => {
    expect(press('c')).toBe(false);
    expect(press('V')).toBe(false);
    expect(press('1')).toBe(false);
    expect(press('¡', { meta: true })).toBe(false);
    expect(typesCharacter({ key: '|', ctrlKey: true, altKey: false, metaKey: false })).toBe(false);
  });
});

describe('file names Windows can save', () => {
  it('adds "_" to the names Windows keeps for devices, with or without an extension', () => {
    expect(windowsSafeName('CON')).toBe('CON_');
    expect(windowsSafeName('nul.mp4')).toBe('nul_.mp4');
    expect(windowsSafeName('Com1.lumen')).toBe('Com1_.lumen');
    expect(windowsSafeName('LPT9')).toBe('LPT9_');
  });

  it('drops dots and spaces at the end, and leaves other names alone', () => {
    expect(windowsSafeName('Worship. ')).toBe('Worship');
    expect(windowsSafeName('Con Todo')).toBe('Con Todo');
    expect(windowsSafeName('Console.mp4')).toBe('Console.mp4');
    expect(windowsSafeName('Auxilio')).toBe('Auxilio');
    expect(windowsSafeName('...')).toBe('');
  });
});
