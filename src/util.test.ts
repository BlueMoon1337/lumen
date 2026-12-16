import { describe, expect, it } from 'vitest';
import { byName, count, localDay } from './util';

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
