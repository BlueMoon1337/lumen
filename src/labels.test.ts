import { beforeEach, describe, expect, it } from 'vitest';
import { BIBLE_LIVE_ID } from './bibleSlides';
import { DEFAULT_LABELS, presentationLabels, recolorGroups, sameLabel } from './labels';
import { getSequence, presetForGroup } from './lyrics';
import { groupColorChanges, useStore } from './store';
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

describe('Apply Colors to Presentations', () => {
  const presets: ColorLabel[] = [
    { name: 'Verse', color: '#111111' },
    { name: 'Verse 2', color: '#222222' },
    { name: 'Chorus', color: '#333333' },
    { name: 'PreChorus', color: '#444444' },
    { name: 'Ending', color: '#555555' },
  ];

  it('finds the saved group a group is, by name or by section in another language', () => {
    const color = (name: string) => presetForGroup(name, presets)?.color ?? null;
    expect(color('Verse 2')).toBe('#222222');
    expect(color('verse2')).toBe('#222222');
    expect(color('Pre-Chorus')).toBe('#444444');
    expect(color('Pre-Coro')).toBe('#444444');
    expect(color('Coro')).toBe('#333333');
    expect(color('Estribillo 3')).toBe('#333333');
    expect(color('Verso 2')).toBe('#222222');
    // A number without a saved group of its own: its section's.
    expect(color('Verse 7')).toBe('#111111');
    expect(color('Final')).toBe('#555555');
    // More than a section's name and a number, or not a section at all: none.
    expect(color('Chorus [Final]')).toBeNull();
    expect(color('Introduction to the Offering')).toBeNull();
    expect(color('Tagline')).toBeNull();
    expect(color('John 3:16')).toBeNull();
    expect(color('Bridge')).toBeNull();
  });

  it('recolors only the groups that are saved groups in other colors', () => {
    const p = (title: string, groups: [string, string][]): Presentation =>
      ({
        id: title,
        title,
        category: 'song',
        groups: groups.map(([name, color], i) => ({ id: `${title}-${i}`, name, color, slides: [] })),
        arrangement: [],
        updatedAt: 0,
      }) as unknown as Presentation;
    const already = p('Already', [['Chorus', '#333333']]);
    const mixed = p('Mixed', [
      ['Verse 1', '#3375c6'],
      ['Coro', '#BB2750'],
      ['Chorus [Final]', '#bb2750'],
      ['Announcement', '#64748b'],
    ]);
    const { changed, groups } = recolorGroups([already, mixed], presets);
    expect(groups).toBe(2);
    expect(changed.map((c) => c.id)).toEqual(['Mixed']);
    expect(changed[0].groups.map((g) => g.color)).toEqual(['#111111', '#333333', '#bb2750', '#64748b']);
    // The same color in other letters is no change.
    expect(recolorGroups([p('Case', [['Chorus', '#333333'.toUpperCase()]])], presets).changed).toEqual([]);
    // The others are the same objects, and the originals aren't touched.
    expect(changed[0].groups[2]).toBe(mixed.groups[2]);
    expect(mixed.groups[0].color).toBe('#3375c6');
  });

  it('applies the saved colors to the library as one step, leaving Bible mode alone', () => {
    useStore.setState({ presentations: {} });
    const bible = s().createPresentation({ title: 'Passage' }, '[Chorus]\nx');
    useStore.setState((st) => ({ presentations: { [BIBLE_LIVE_ID]: { ...st.presentations[bible], id: BIBLE_LIVE_ID } } }));
    const a = s().createPresentation({ title: 'A' }, '[Verse 1]\na\n\n[Coro]\nb\n\n[Coro]');
    const b = s().createPresentation({ title: 'B' }, '[Chorus]\nc');
    s().updateSettings({ groupPresets: presets.concat({ name: 'Verse 1', color: '#0000ff' }) });
    const colors = (id: string) => s().presentations[id].groups.map((g) => `${g.name} ${g.color}`);
    expect(groupColorChanges(s()).groups).toBe(3);
    s().applyGroupColors();
    expect(colors(a)).toEqual(['Verse 1 #0000ff', 'Coro #333333']);
    expect(colors(b)).toEqual(['Chorus #333333']);
    expect(colors(BIBLE_LIVE_ID)).not.toContain('Chorus #333333');
    expect(s().presentations[a].arrangement).toHaveLength(3);
    expect(groupColorChanges(s()).changed).toEqual([]);
    // Once: a color changed later isn't followed until it's applied again.
    s().updateSettings({ groupPresets: [{ name: 'Chorus', color: '#999999' }] });
    expect(colors(b)).toEqual(['Chorus #333333']);
  });
});
