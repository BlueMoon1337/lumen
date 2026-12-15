import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_LABELS, presentationLabels, sameLabel } from './labels';
import { getSequence } from './lyrics';
import { useStore } from './store';
import type { ColorLabel, Presentation } from './types';

const s = () => useStore.getState();
beforeEach(() => s().clearAll());

describe('Slide labels', () => {
  it('go on several slides at once, and come off again', () => {
    const id = s().createPresentation({ title: 'Song' }, 'a\n\nb\n\nc');
    const ids = getSequence(s().presentations[id]).map((e) => e.slide.id);
    s().setSlideLabels(id, [ids[0], ids[2]], { name: 'Random', color: '#d9485f' });
    const labels = () => getSequence(s().presentations[id]).map((e) => e.slide.label?.name ?? null);
    expect(labels()).toEqual(['Random', null, 'Random']);
    s().setSlideLabels(id, [ids[0], ids[2]], undefined);
    expect(labels()).toEqual([null, null, null]);
  });
});

const slides = (...labels: (ColorLabel | undefined)[]) =>
  ({
    groups: [{ slides: labels.slice(0, 2).map((label) => ({ label })) }, { slides: labels.slice(2).map((label) => ({ label })) }],
  }) as unknown as Pick<Presentation, 'groups'>;

describe('the labels a presentation has', () => {
  const lanterns = { name: 'Lanterns', color: '#3b82f6' };
  const candles = { name: 'Candles', color: '#d9485f' };
  const saved = DEFAULT_LABELS[0];

  it('are its slides’ own labels, once each, in slide order, without the saved ones', () => {
    const p = slides(lanterns, undefined, saved, candles, { ...lanterns });
    expect(presentationLabels(p, DEFAULT_LABELS)).toEqual([lanterns, candles]);
  });

  it('count the same name in another color as another label', () => {
    const red = { ...lanterns, color: '#d9485f' };
    expect(presentationLabels(slides(lanterns, red), [])).toEqual([lanterns, red]);
    expect(sameLabel(lanterns, red)).toBe(false);
    expect(sameLabel(lanterns, { ...lanterns })).toBe(true);
  });

  it('are none for a presentation without labels, or none at all', () => {
    expect(presentationLabels(slides(undefined, saved), DEFAULT_LABELS)).toEqual([]);
    expect(presentationLabels(undefined, DEFAULT_LABELS)).toEqual([]);
  });
});
