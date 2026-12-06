import { describe, expect, it } from 'vitest';
import { DEFAULT_LOOK, sameLook } from './looks';
import type { Look, LookScreen } from './types';

const screen = (slide: boolean): LookScreen => ({ messages: true, logo: false, announcements: true, slide, media: true, videoInput: true });

describe('looks', () => {
  it('treats the same settings in another order, or with unset keys, as the same look', () => {
    const a: Look = { ...DEFAULT_LOOK, screens: { s1: screen(true) } };
    const { slide, ...rest } = screen(true);
    const b: Look = { ...DEFAULT_LOOK, screens: { s1: { mask: undefined, ...rest, slide } } };
    expect(sameLook(a, b, ['s1'])).toBe(true);
    expect(sameLook(a, { ...DEFAULT_LOOK, screens: { s1: screen(false) } }, ['s1'])).toBe(false);
  });

  it('treats a mask set back to None as no mask', () => {
    const a: Look = { ...DEFAULT_LOOK, screens: { s1: screen(true) } };
    expect(sameLook(a, { ...DEFAULT_LOOK, screens: { s1: { ...screen(true), mask: 'none' } } }, ['s1'])).toBe(true);
    expect(sameLook(a, { ...DEFAULT_LOOK, screens: { s1: { ...screen(true), mask: 'lowerThird' } } }, ['s1'])).toBe(false);
  });
});
