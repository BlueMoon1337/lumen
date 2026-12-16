import { beforeEach, describe, expect, it } from 'vitest';
import { BIBLE_LIVE_ID } from './bibleSlides';
import { createFromImport } from './commands';
import type { ImportedPresentation } from './import/propresenter';
import { DEFAULT_GROUPS, DEFAULT_LABELS, groupPresets, importedGroupColor, presentationLabels, applyPresets, sameLabel } from './labels';
import { colorForGroup, getSequence, presentationToText, presetForGroup } from './lyrics';
import { groupPresetChanges, useStore } from './store';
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

describe('Apply Globally', () => {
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
    const { changed, groups } = applyPresets([already, mixed], presets);
    expect(groups).toBe(2);
    expect(changed.map((c) => c.id)).toEqual(['Mixed']);
    expect(changed[0].groups.map((g) => g.color)).toEqual(['#111111', '#333333', '#bb2750', '#64748b']);
    // The same color in other letters is no change.
    expect(applyPresets([p('Case', [['Chorus', '#333333'.toUpperCase()]])], presets).changed).toEqual([]);
    // The others are the same objects, and the originals aren't touched.
    expect(changed[0].groups[2]).toBe(mixed.groups[2]);
    expect(mixed.groups[0].color).toBe('#3375c6');
  });

  it('gives groups the list’s spelling of their names, keeping other languages and two groups apart', () => {
    const list: ColorLabel[] = [
      { name: 'Pre-Chorus', color: '#444444' },
      { name: 'Chorus', color: '#333333' },
      { name: 'Verse 1', color: '#111111' },
    ];
    const p = (title: string, names: string[], color = '#999999'): Presentation =>
      ({
        id: title,
        title,
        category: 'song',
        groups: names.map((name, i) => ({ id: `${title}-${i}`, name, color, slides: [] })),
        arrangement: [],
        updatedAt: 0,
      }) as unknown as Presentation;
    const names = (ps: Presentation[]) => ps.map((x) => x.groups.map((g) => `${g.name} ${g.color}`));
    const { changed, groups, renamed } = applyPresets(
      [
        p('Song', ['PreChorus', 'chorus', 'Verse1', 'Coro', 'Pre-Coro']),
        // Already as the list has it: only the color.
        p('Right', ['Pre-Chorus']),
        // Two groups that would have one name: the second keeps its own.
        p('Both', ['PreChorus', 'Pre-Chorus']),
        p('Twins', ['PreChorus', 'prechorus']),
      ],
      list,
    );
    expect(names(changed)).toEqual([
      ['Pre-Chorus #444444', 'Chorus #333333', 'Verse 1 #111111', 'Coro #333333', 'Pre-Coro #444444'],
      ['Pre-Chorus #444444'],
      ['PreChorus #444444', 'Pre-Chorus #444444'],
      ['Pre-Chorus #444444', 'prechorus #444444'],
    ]);
    expect({ groups, renamed }).toEqual({ groups: 10, renamed: 4 });
    // The confirmation shows a real rename, whichever way the list spells it.
    expect(applyPresets([p('Song', ['Verse 1', 'chorus', 'PreChorus'])], list).example).toEqual({ from: 'chorus', to: 'Chorus' });
    expect(applyPresets([p('Song', ['Pre-Chorus'])], DEFAULT_GROUPS).example).toEqual({ from: 'Pre-Chorus', to: 'PreChorus' });
    expect(applyPresets([p('Song', ['Chorus'])], DEFAULT_GROUPS).example).toBeUndefined();
    // In the right color, only the name changes.
    const spelled = applyPresets([p('Spelled', ['PreChorus'], '#444444')], list);
    expect({ names: names(spelled.changed), groups: spelled.groups, renamed: spelled.renamed }).toEqual({
      names: [['Pre-Chorus #444444']],
      groups: 1,
      renamed: 1,
    });
  });

  it('keeps a group spelled as one of two spellings in the list as that one', () => {
    const GREEN = '#00ff00';
    const both = [...DEFAULT_GROUPS, { name: 'Pre-Chorus', color: GREEN }];
    const prechorus = DEFAULT_GROUPS.find((g) => g.name === 'PreChorus')!.color;
    expect(presetForGroup('Pre-Chorus', both)?.color).toBe(GREEN);
    expect(presetForGroup('pre-chorus', both)?.color).toBe(GREEN);
    expect(presetForGroup('PreChorus', both)?.color).toBe(prechorus);
    // Another spelling of it takes the first.
    expect(presetForGroup('Pre Chorus', both)?.color).toBe(prechorus);
    expect(colorForGroup('Pre-Chorus', both)).toBe(GREEN);
    expect(importedGroupColor('Pre-Chorus', '#123456', both)).toBe(GREEN);
    const song = {
      id: 'Song',
      title: 'Song',
      category: 'song',
      groups: [
        { id: 'a', name: 'Pre-Chorus', color: GREEN, slides: [] },
        { id: 'b', name: 'PreChorus', color: prechorus, slides: [] },
      ],
      arrangement: [],
      updatedAt: 0,
    } as unknown as Presentation;
    expect(applyPresets([song], both)).toEqual({ changed: [], groups: 0, renamed: 0 });
  });

  it('renames groups in the library as one step, keeping their slides and order', () => {
    useStore.setState({ presentations: {} });
    s().updateSettings({ groupPresets: DEFAULT_GROUPS.map((g) => (g.name === 'PreChorus' ? { ...g, name: 'Pre-Chorus' } : g)) });
    const id = s().createPresentation({ title: 'Song' }, '[Verse 1]\na\n\n[PreChorus]\nb\n\n[Chorus]\nc\n\n[PreChorus]\n\n[Chorus]');
    const before = s().presentations[id];
    s().applyGroupsGlobally();
    const after = s().presentations[id];
    expect(after.groups.map((g) => g.name)).toEqual(['Verse 1', 'Pre-Chorus', 'Chorus']);
    expect(after.arrangement).toEqual(before.arrangement);
    expect(after.groups.map((g) => g.slides)).toEqual(before.groups.map((g) => g.slides));
    expect(presentationToText(after)).toContain('[Pre-Chorus]\nb');
    expect(groupPresetChanges(s()).changed).toEqual([]);
  });

  it('applies the saved colors to the library as one step, leaving Bible mode alone', () => {
    useStore.setState({ presentations: {} });
    const bible = s().createPresentation({ title: 'Passage' }, '[Chorus]\nx');
    useStore.setState((st) => ({ presentations: { [BIBLE_LIVE_ID]: { ...st.presentations[bible], id: BIBLE_LIVE_ID } } }));
    const a = s().createPresentation({ title: 'A' }, '[Verse 1]\na\n\n[Coro]\nb\n\n[Coro]');
    const b = s().createPresentation({ title: 'B' }, '[Chorus]\nc');
    s().updateSettings({ groupPresets: presets.concat({ name: 'Verse 1', color: '#0000ff' }) });
    const colors = (id: string) => s().presentations[id].groups.map((g) => `${g.name} ${g.color}`);
    expect(groupPresetChanges(s()).groups).toBe(3);
    s().applyGroupsGlobally();
    expect(colors(a)).toEqual(['Verse 1 #0000ff', 'Coro #333333']);
    expect(colors(b)).toEqual(['Chorus #333333']);
    expect(colors(BIBLE_LIVE_ID)).not.toContain('Chorus #333333');
    expect(s().presentations[a].arrangement).toHaveLength(3);
    expect(groupPresetChanges(s()).changed).toEqual([]);
    // Once: a color changed later isn't followed until it's applied again.
    s().updateSettings({ groupPresets: [{ name: 'Chorus', color: '#999999' }] });
    expect(colors(b)).toEqual(['Chorus #333333']);
  });
});

describe('Saved group colors on typed and imported groups', () => {
  const GREEN = '#22a35a';
  const mine = () => DEFAULT_GROUPS.map((g) => (g.name === 'Chorus' ? { ...g, color: GREEN } : g));
  const colors = (id: string) => s().presentations[id].groups.map((g) => `${g.name} ${g.color}`);
  beforeEach(() => s().updateSettings({ groupPresets: undefined }));

  it('colors a group by the saved list, as typed names are read', () => {
    const list = mine();
    expect(colorForGroup('Chorus', list)).toBe(GREEN);
    expect(colorForGroup('Coro', list)).toBe(GREEN);
    // As typed, a name starting with a section's is that section.
    expect(colorForGroup('Chorus [Final]', list)).toBe(GREEN);
    expect(colorForGroup('Chorus 2', list)).toBe('#8c1a3c');
    // Not in the list: ProPresenter's, as before.
    expect(colorForGroup('Chorus', [])).toBe('#bb2750');
    expect(colorForGroup('Altar Call', [{ name: 'Altar Call', color: '#123456' }])).toBe('#123456');
    expect(colorForGroup('Altar Call', [])).toBe('#64748b');
    // Without a list, unchanged.
    expect(colorForGroup('Coro')).toBe('#bb2750');
  });

  it('gives typed groups the saved colors, in a new presentation and in Reflow', () => {
    s().updateSettings({ groupPresets: mine() });
    const id = s().createPresentation({ title: 'Typed' }, '[Verse 1]\na\n\n[Coro]\nb');
    expect(colors(id)).toEqual(['Verse 1 #3375c6', `Coro ${GREEN}`]);
    // Reflow: a new group, and one renamed from a color it had by its name.
    s().setPresentationText(id, '[Chorus]\na\n\n[Coro]\nb\n\n[Chorus 2]\nc');
    expect(colors(id)).toEqual([`Chorus ${GREEN}`, `Coro ${GREEN}`, 'Chorus 2 #8c1a3c']);
  });

  it('renames a group made before its color was changed into the new name’s saved color', () => {
    const id = s().createPresentation({ title: 'Older' }, '[Chorus]\na');
    expect(colors(id)).toEqual(['Chorus #bb2750']);
    s().updateSettings({ groupPresets: mine().map((g) => (g.name === 'Bridge' ? { ...g, color: '#0000ff' } : g)) });
    s().setPresentationText(id, '[Bridge]\na');
    expect(colors(id)).toEqual(['Bridge #0000ff']);
    // A color of its own stays through a rename.
    s().updatePresentation(id, { groups: s().presentations[id].groups.map((g) => ({ ...g, color: '#abcdef' })) });
    s().setPresentationText(id, '[Coro]\na');
    expect(colors(id)).toEqual(['Coro #abcdef']);
  });

  it('starts a presentation’s first group, for pasted slides, in the saved Verse 1 color', () => {
    s().updateSettings({ groupPresets: mine().map((g) => (g.name === 'Verse 1' ? { ...g, color: '#0000ff' } : g)) });
    const from = s().createPresentation({ title: 'From' }, 'a');
    const to = s().createPresentation({ title: 'To' });
    s().copySlides(from, [s().presentations[from].groups[0].slides[0].id]);
    s().pasteSlides(to, null);
    expect(colors(to)).toEqual(['Verse 1 #0000ff']);
  });

  it('gives imported groups the colors changed in the list, and keeps a file’s others', async () => {
    s().updateSettings({ groupPresets: mine() });
    const slide = { text: 'x' };
    const id = await createFromImport(
      {
        title: 'Imported',
        groups: [
          { name: 'Chorus', color: '#ff0000', slides: [slide] },
          { name: 'Verse 1', color: '#ff0000', slides: [slide] },
          { name: 'Coro 1', slides: [slide] },
          { name: 'Bridge', slides: [slide] },
        ],
        arrangement: [0, 1, 2, 3],
      } as ImportedPresentation,
      'song',
    );
    expect(colors(id)).toEqual([`Chorus ${GREEN}`, 'Verse 1 #ff0000', 'Coro 1 #bb2750', 'Bridge #6c12c4']);
    // Nothing changed in the list: the file's colors, as before.
    s().updateSettings({ groupPresets: undefined });
    expect(importedGroupColor('Chorus', '#ff0000', groupPresets(s().settings))).toBe('#ff0000');
  });
});
