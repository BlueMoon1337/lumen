/**
 * Edits to a presentation's slides and groups that the right-click menus, the inspector and
 * the keyboard share. Each returns the changed fields, ready for updatePresentation.
 */
import { getSequence } from './lyrics';
import type { ColorLabel, Group, Presentation, Slide, SlideTransition, TextStyle, Theme } from './types';
import { uid } from './util';
import { effectsOf } from './textEffects';

/** A slide, several slides, a group, or every slide of the presentation. */
export type SlideScope = { slideId: string } | { slideIds: string[] } | { groupId: string } | 'presentation';

/** Whether a slide is in a scope that names slides. */
const named = (scope: SlideScope, id: string) =>
  scope !== 'presentation' && (('slideId' in scope && scope.slideId === id) || ('slideIds' in scope && scope.slideIds.includes(id)));

const mapSlides = (p: Presentation, scope: SlideScope, fn: (sl: Slide) => Slide): Group[] =>
  p.groups.map((g) => {
    if (scope === 'presentation' || ('groupId' in scope && scope.groupId === g.id)) return { ...g, slides: g.slides.map(fn) };
    if (g.slides.some((sl) => named(scope, sl.id))) return { ...g, slides: g.slides.map((sl) => (named(scope, sl.id) ? fn(sl) : sl)) };
    return g;
  });

/**
 * Puts a slide in a group, as ProPresenter does: the slide starts a new group that also takes
 * the slides after it in its old group. A group's first slide just renames and recolors its group.
 */
export function assignGroup(p: Presentation, slideId: string, preset: ColorLabel): Pick<Presentation, 'groups' | 'arrangement'> {
  const gi = p.groups.findIndex((g) => g.slides.some((sl) => sl.id === slideId));
  if (gi < 0) return { groups: p.groups, arrangement: p.arrangement };
  const old = p.groups[gi];
  const at = old.slides.findIndex((sl) => sl.id === slideId);
  if (at === 0) {
    const groups = p.groups.map((g, i) => (i === gi ? { ...g, name: preset.name, color: preset.color } : g));
    return { groups, arrangement: p.arrangement };
  }
  const split: Group = { id: uid(), name: preset.name, color: preset.color, slides: old.slides.slice(at) };
  const groups = [...p.groups.slice(0, gi), { ...old, slides: old.slides.slice(0, at) }, split, ...p.groups.slice(gi + 1)];
  // Wherever the old group plays, the new one now follows it.
  const arrangement = p.arrangement.flatMap((id) => (id === old.id ? [id, split.id] : [id]));
  return { groups, arrangement };
}

/** A presentation's groups and slides with ids of their own, for a copy of them. */
export function cloneGroups(p: Pick<Presentation, 'groups' | 'arrangement'>): Pick<Presentation, 'groups' | 'arrangement'> {
  const ids = new Map<string, string>();
  const groups = p.groups.map((g) => {
    const id = uid();
    ids.set(g.id, id);
    return { ...g, id, slides: g.slides.map((sl) => ({ ...structuredClone(sl), id: uid() })) };
  });
  return { groups, arrangement: p.arrangement.map((id) => ids.get(id)).filter((id): id is string => !!id) };
}

/** The look of slides in no group: no name, grey. */
export const NO_GROUP: ColorLabel = { name: '', color: '#5f6368' };

const isUngrouped = (g: Pick<Group, 'name'>) => g.name === NO_GROUP.name;

/**
 * Whether Ungroup does anything for a slide: a group's first slide can join the group before
 * (the first group goes grey), and a slide inside a named group can go grey with the slides after it.
 */
export function canUngroup(p: Presentation, slideId: string): boolean {
  const gi = p.groups.findIndex((g) => g.slides.some((sl) => sl.id === slideId));
  if (gi < 0) return false;
  const g = p.groups[gi];
  if (g.slides[0].id === slideId) return gi > 0 || !isUngrouped(g);
  return !isUngrouped(g);
}

/**
 * Ungroup, as in ProPresenter. On a group's first slide, the group joins the group of the slide
 * before it (the first group, with none before it, goes grey). On a slide already in the group
 * of the slide before it, that slide and the ones after it in the group go grey: no group.
 */
export function ungroup(p: Presentation, slideId: string): Pick<Presentation, 'groups' | 'arrangement'> {
  const same = { groups: p.groups, arrangement: p.arrangement };
  const gi = p.groups.findIndex((g) => g.slides.some((sl) => sl.id === slideId));
  if (gi < 0 || !canUngroup(p, slideId)) return same;
  const old = p.groups[gi];
  const at = old.slides.findIndex((sl) => sl.id === slideId);
  if (at === 0 && gi === 0) {
    const groups = p.groups.map((g, i) => (i === 0 ? { ...g, ...NO_GROUP } : g));
    return { groups, arrangement: p.arrangement };
  }
  if (at === 0) {
    const before = p.groups[gi - 1];
    const groups = p.groups
      .map((g, i) => (i === gi - 1 ? { ...before, slides: [...before.slides, ...old.slides] } : g))
      .filter((g) => g.id !== old.id);
    // Its slides play wherever the group before it does now; the group itself is gone from the arrangement.
    return { groups, arrangement: p.arrangement.filter((id) => id !== old.id) };
  }
  // The slide and the rest of its group after it go grey together, as a group with no name.
  return assignGroup(p, slideId, NO_GROUP);
}

/** Removes a group, its slides and its places in the arrangement. */
export function deleteGroup(p: Presentation, groupId: string): Pick<Presentation, 'groups' | 'arrangement'> {
  return { groups: p.groups.filter((g) => g.id !== groupId), arrangement: p.arrangement.filter((id) => id !== groupId) };
}

/** A copy of a group with new ids, placed after it (and after it in the arrangement). */
export function duplicateGroup(p: Presentation, groupId: string): Pick<Presentation, 'groups' | 'arrangement'> {
  const gi = p.groups.findIndex((g) => g.id === groupId);
  if (gi < 0) return { groups: p.groups, arrangement: p.arrangement };
  const g = p.groups[gi];
  const copy: Group = { ...structuredClone(g), id: uid(), slides: g.slides.map((sl) => ({ ...structuredClone(sl), id: uid() })) };
  const groups = [...p.groups.slice(0, gi + 1), copy, ...p.groups.slice(gi + 1)];
  const arrangement = p.arrangement.length ? p.arrangement.flatMap((id) => (id === groupId ? [id, copy.id] : [id])) : [];
  return { groups, arrangement };
}

/**
 * The slide that one added after `afterSlideId` follows: that one, or with none (or one that's gone)
 * the last in the order shown, which an arrangement can end with any group.
 */
export function slideBefore(p: Presentation, afterSlideId: string | null | undefined): Slide | undefined {
  return p.groups.flatMap((g) => g.slides).find((sl) => sl.id === afterSlideId) ?? getSequence(p).at(-1)?.slide;
}

/** Slides put in after `afterSlideId`, or at the end (in a Verse 1 of `verseColor` when there's no group). */
export function putSlides(
  p: Presentation,
  afterSlideId: string | null | undefined,
  slides: Slide[],
  verseColor = '#3375c6',
): Pick<Presentation, 'groups' | 'arrangement'> {
  const before = slideBefore(p, afterSlideId);
  const to = p.groups.find((g) => g.slides.some((sl) => sl.id === before?.id)) ?? p.groups.at(-1);
  if (!to) {
    const group: Group = { id: uid(), name: 'Verse 1', color: verseColor, slides };
    return { groups: [group], arrangement: [group.id] };
  }
  // At the end of a song that closes with a group it has sung before, they'd come up after each of those:
  // they go in a group of their own, which comes last.
  if (before?.id !== afterSlideId && p.arrangement.filter((id) => id === to.id).length > 1) {
    const own: Group = { id: uid(), ...NO_GROUP, slides };
    return { groups: [...p.groups, own], arrangement: [...p.arrangement, own.id] };
  }
  const groups = p.groups.map((g) => {
    if (g !== to) return g;
    const at = g.slides.findIndex((sl) => sl.id === before?.id);
    const next = [...g.slides];
    next.splice(at >= 0 ? at + 1 : next.length, 0, ...slides);
    return { ...g, slides: next };
  });
  return { groups, arrangement: p.arrangement };
}

/** As `putSlides`, with copies of the slides (new ids). */
export const insertSlides = (p: Presentation, afterSlideId: string | null, slides: Slide[], verseColor?: string) =>
  putSlides(
    p,
    afterSlideId,
    slides.map((sl) => ({ ...structuredClone(sl), id: uid() })),
    verseColor,
  );

/**
 * The slides `ids` moved, in their order in the presentation, to before or after `targetId` (into
 * its group). A group left with no slides goes, from the arrangement too. Nothing changes if the
 * target is one of the slides moving.
 */
export function moveSlides(p: Presentation, ids: string[], targetId: string, after: boolean): Pick<Presentation, 'groups' | 'arrangement'> {
  const unchanged = { groups: p.groups, arrangement: p.arrangement };
  if (ids.includes(targetId)) return unchanged;
  const moving = p.groups.flatMap((g) => g.slides).filter((sl) => ids.includes(sl.id));
  if (!moving.length || !p.groups.some((g) => g.slides.some((sl) => sl.id === targetId))) return unchanged;
  const groups = p.groups
    .map((g) => {
      const kept = g.slides.filter((sl) => !ids.includes(sl.id));
      const at = kept.findIndex((sl) => sl.id === targetId);
      if (at < 0) return { ...g, slides: kept };
      return { ...g, slides: [...kept.slice(0, at + (after ? 1 : 0)), ...moving, ...kept.slice(at + (after ? 1 : 0))] };
    })
    .filter((g) => g.slides.length);
  const left = new Set(groups.map((g) => g.id));
  return { groups, arrangement: p.arrangement.filter((id) => left.has(id)) };
}

const TEXT_KEYS = [
  'fontFamily',
  'fontSize',
  'fontWeight',
  'italic',
  'uppercase',
  'color',
  'textAlign',
  'verticalAlign',
  'lineHeight',
  'shadow',
  'outline',
  'outlineColor',
] as const;

/**
 * The text formatting of a slide as it looks (not where its box sits, nor what Linked Text links
 * it to): what Copy Text Style copies. The Text tab's settings a theme hasn't got are copied as
 * they look, so pasting gives the same look over any theme.
 */
export function textStyleOf(theme: Theme): TextStyle {
  const { linked: _linked, linkedTo: _linkedTo, ...effects } = effectsOf(theme);
  return { ...(Object.fromEntries(TEXT_KEYS.map((k) => [k, theme[k]])) as TextStyle), ...effects };
}

const without = (style: TextStyle | undefined, keys: string[]): TextStyle | undefined => {
  if (!style) return undefined;
  const rest = Object.fromEntries(Object.entries(style).filter(([k]) => !keys.includes(k)));
  return Object.keys(rest).length ? rest : undefined;
};

/**
 * Pastes text formatting onto a slide, a group, or the whole presentation. For the whole
 * presentation it becomes the presentation's formatting, and slides stop overriding those settings.
 */
export function pasteTextStyle(p: Presentation, scope: SlideScope, style: TextStyle): Pick<Presentation, 'groups' | 'style'> {
  if (scope === 'presentation') {
    const keys = Object.keys(style);
    return { style: { ...p.style, ...style }, groups: mapSlides(p, scope, (sl) => ({ ...sl, style: without(sl.style, keys) })) };
  }
  return { style: p.style, groups: mapSlides(p, scope, (sl) => ({ ...sl, style: { ...sl.style, ...style } })) };
}

/** Takes the formatting a slide, group or presentation adds to the theme back off. */
export function clearTextStyle(p: Presentation, scope: SlideScope): Pick<Presentation, 'groups' | 'style'> {
  const groups = mapSlides(p, scope, (sl) => ({ ...sl, style: undefined }));
  return { groups, style: scope === 'presentation' ? undefined : p.style };
}

/** Sets (or, with undefined, clears) the transition of a slide, each slide of a group, or the presentation. */
export function setTransition(p: Presentation, scope: SlideScope, t: SlideTransition | undefined): Partial<Presentation> {
  if (scope === 'presentation') return { transition: t };
  return { groups: mapSlides(p, scope, (sl) => ({ ...sl, transition: t })) };
}

/** Takes every slide's own transition away, so they all use the presentation's. */
export function clearSlideTransitions(p: Presentation): Pick<Presentation, 'groups'> {
  return { groups: mapSlides(p, 'presentation', (sl) => (sl.transition ? { ...sl, transition: undefined } : sl)) };
}

/** Sets or clears a slide's label. */
export function setLabel(p: Presentation, slideId: string, label: ColorLabel | undefined): Pick<Presentation, 'groups'> {
  return { groups: mapSlides(p, { slideId }, (sl) => ({ ...sl, label })) };
}

/** The same label (or none) on several slides at once. */
export function setLabels(p: Presentation, slideIds: string[], label: ColorLabel | undefined): Pick<Presentation, 'groups'> {
  return { groups: mapSlides(p, { slideIds }, (sl) => ({ ...sl, label })) };
}

/** The slides of a group, the slides named, or every slide once (ignoring repeats in the arrangement). */
export function slidesIn(p: Presentation, scope: SlideScope): Slide[] {
  if (scope === 'presentation') return p.groups.flatMap((g) => g.slides);
  if ('groupId' in scope) return p.groups.find((g) => g.id === scope.groupId)?.slides ?? [];
  return p.groups.flatMap((g) => g.slides.filter((sl) => named(scope, sl.id)));
}

/** Slides without their own text formatting, so they take the presentation's: Paste and Match Style. */
export const matchStyle = (slides: Slide[]): Slide[] => slides.map(({ style: _style, ...sl }) => sl);
