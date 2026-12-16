import { colorForGroup, groupKey, presetForGroup, PROPRESENTER_GROUPS } from './lyrics';
import type { ColorLabel, Presentation, Settings } from './types';

/** The groups offered when assigning slides: ProPresenter's, with its colors. Colors match imported and typed lyrics. */
export const DEFAULT_GROUPS: ColorLabel[] = PROPRESENTER_GROUPS.map((g) => ({ ...g }));

/** Lumen's group list before it matched ProPresenter's, to recognise saved settings that are just that. */
export const OLD_DEFAULT_GROUPS = [
  'Verse 1',
  'Verse 2',
  'Verse 3',
  'Verse 4',
  'Pre-Chorus',
  'Chorus',
  'Bridge',
  'Tag',
  'Vamp',
  'Intro',
  'Interlude',
  'Outro',
  'Ending',
];

/**
 * Saved groups after ProPresenter's list came in: Lumen's old list becomes the new one; a list
 * someone changed keeps their changes and gains the groups it doesn't have.
 */
export function upgradeGroupPresets(saved: ColorLabel[] | undefined): ColorLabel[] | undefined {
  if (!saved) return undefined;
  if (saved.length === OLD_DEFAULT_GROUPS.length && saved.every((g, i) => g.name === OLD_DEFAULT_GROUPS[i])) return undefined;
  const key = (n: string) => n.toLowerCase().replace(/[\s-]+/g, '');
  const have = new Set(saved.map((g) => key(g.name)));
  return [...saved, ...DEFAULT_GROUPS.filter((g) => !have.has(key(g.name)))];
}

/** Slide labels: cues for the operator, shown on the thumbnails. */
export const DEFAULT_LABELS: ColorLabel[] = [
  { name: 'Welcome', color: '#22a35a' },
  { name: 'Announcements', color: '#e07b28' },
  { name: 'Prayer', color: '#7c5cd6' },
  { name: 'Scripture', color: '#2f7fd8' },
  { name: 'Sermon', color: '#c43c4e' },
  { name: 'Offering', color: '#c9a227' },
  { name: 'Communion', color: '#8e2a4f' },
  { name: 'Key Change', color: '#14b8a6' },
  { name: 'Instrumental', color: '#6b7280' },
  { name: 'Last Time', color: '#db4fa0' },
];

export const groupPresets = (settings: Pick<Settings, 'groupPresets'>) => settings.groupPresets ?? DEFAULT_GROUPS;
export const labelPresets = (settings: Pick<Settings, 'labelPresets'>) => settings.labelPresets ?? DEFAULT_LABELS;

/**
 * Groups & Labels ▸ Apply Globally: each of the presentations' groups that's a saved group (see
 * presetForGroup) takes its color, and its name as the list writes it when that's the same name
 * written another way ("PreChorus" becomes "Pre-Chorus", "chorus" "Chorus"; Coro stays Coro). A
 * group keeps its name when another in its presentation has the new one, so the two stay apart.
 * The presentations that change, changed; how many of their groups change, how many of those are
 * renamed, and the first rename, to show.
 */
export function applyPresets(
  presentations: Presentation[],
  presets: ColorLabel[],
): { changed: Presentation[]; groups: number; renamed: number; example?: { from: string; to: string } } {
  const changed: Presentation[] = [];
  let groups = 0;
  let renamed = 0;
  let example: { from: string; to: string } | undefined;
  const lower = (name: string) => name.trim().toLowerCase();
  for (const p of presentations) {
    // How many of its groups have each name, as they're renamed.
    const names = new Map<string, number>();
    const count = (name: string, by: number) => names.set(lower(name), (names.get(lower(name)) ?? 0) + by);
    for (const g of p.groups) count(g.name, 1);
    let any = false;
    const next = p.groups.map((g) => {
      const preset = presetForGroup(g.name, presets);
      if (!preset) return g;
      const color = preset.color.toLowerCase() === g.color.toLowerCase() ? g.color : preset.color;
      const written = preset.name.trim();
      const others = (names.get(lower(written)) ?? 0) - (lower(g.name) === lower(written) ? 1 : 0);
      const rename = !!written && written !== g.name && groupKey(written) === groupKey(g.name.trim()) && others === 0;
      if (color === g.color && !rename) return g;
      if (rename) {
        count(g.name, -1);
        count(written, 1);
        renamed++;
        example ??= { from: g.name.trim(), to: written };
      }
      any = true;
      groups++;
      return { ...g, color, name: rename ? written : g.name };
    });
    if (any) changed.push({ ...p, groups: next });
  }
  return { changed, groups, renamed, example };
}

/**
 * An imported group's color. A saved group given a color of its own here (one that isn't
 * ProPresenter's for its name, or one added) is the operator's: the group takes it. Otherwise it
 * keeps the file's color (ProPresenter's files have theirs), or is colored as a typed group is.
 */
export function importedGroupColor(name: string, fileColor: string | undefined, presets: ColorLabel[]): string {
  const preset = presetForGroup(name, presets, false);
  const own = preset && preset.color.toLowerCase() !== colorForGroup(preset.name).toLowerCase();
  return (own ? preset.color : fileColor) ?? colorForGroup(name, presets);
}

/** The same label: the same name and color. */
export const sameLabel = (a: ColorLabel | undefined, b: ColorLabel | undefined) => !!a && !!b && a.name === b.name && a.color === b.color;

/**
 * The labels a presentation's slides have besides the saved ones, once each, in slide order: the
 * Label menus offer them, so a label made up for one slide is a click away on the others.
 */
export function presentationLabels(p: Pick<Presentation, 'groups'> | undefined, saved: ColorLabel[]): ColorLabel[] {
  const found: ColorLabel[] = [];
  for (const g of p?.groups ?? [])
    for (const sl of g.slides) {
      const l = sl.label;
      if (l && !saved.some((x) => sameLabel(x, l)) && !found.some((x) => sameLabel(x, l))) found.push({ name: l.name, color: l.color });
    }
  return found;
}

/** Colors offered for groups and labels. */
export const LABEL_SWATCHES: ColorLabel[] = [
  { name: 'Blue', color: '#3b82f6' },
  { name: 'Red', color: '#d9485f' },
  { name: 'Gold', color: '#d4a72c' },
  { name: 'Purple', color: '#9b5de5' },
  { name: 'Teal', color: '#14b8a6' },
  { name: 'Green', color: '#22a35a' },
  { name: 'Orange', color: '#e07b28' },
  { name: 'Pink', color: '#db4fa0' },
  { name: 'Gray', color: '#6b7280' },
  { name: 'Black', color: '#1a1a1a' },
  { name: 'White', color: '#e5e5e5' },
];
