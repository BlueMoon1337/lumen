/**
 * The slides selected in Show mode and in Edit mode's list: ⌘-click and ⇧-click, which slides and which
 * presentation the commands for them work on, and where ⇧-click selects from.
 */
import { getSequence } from '../lyrics';
import { placeOf, playlistOnView, shownSelection, useStore, type AppState } from '../store';
import type { Presentation } from '../types';

const st = () => useStore.getState();

/** Where a slide is in Show: its place in the order there, which a repeated group's slides have several of, and the playlist entry. */
export interface SlidePlace {
  index?: number;
  item?: string | null;
}

/** The slide last clicked, or that the highlight went along to since: ⇧-click selects from there. */
let anchor: (SlidePlace & { presentationId: string; slideId: string }) | null = null;

/** The selection that stays where it is as the slides advance by themselves, also when they come by there. */
let kept: string[] | null = null;
export const keepHighlight = () => void (kept = st().selectedSlideIds);
export const highlightKept = () => kept === st().selectedSlideIds;

/** Selects slides to work on them, not by showing them (⌘-click, ⇧-click, a box, a right-click): the highlight stays there. */
export function selectToWorkOn(ids: string[]) {
  st().setUI({ selectedSlideIds: ids });
  keepHighlight();
}

/** The highlight went along to the slide that came on screen: ⇧-click selects from that one now. */
export function highlightAt(presentationId: string, slideId: string, place: SlidePlace) {
  anchor = { ...place, presentationId, slideId };
  kept = null;
}

/** A presentation's slides in the order they're listed: as Show plays them (some again, some left out), or as they're kept (Edit, Reflow). */
export const listed = (p: Presentation, inShow: boolean) =>
  (inShow ? getSequence(p).map((e) => e.slide) : p.groups.flatMap((g) => g.slides)).map((sl) => sl.id);

/** A slide's place in Show: where it was clicked, or its first. -1 if the arrangement leaves it out. */
export function placeInShow(p: Presentation, slideId: string): number {
  const order = listed(p, true);
  const at = anchor?.presentationId === p.id && anchor.slideId === slideId ? anchor.index : undefined;
  return at !== undefined && order[at] === slideId ? at : order.indexOf(slideId);
}

/** Where the slides a ⇧-click selects start: the one last clicked, else the first selected, else the one on screen. */
function rangeStart(s: AppState, p: Presentation, order: string[], to: number, item: string | null): number {
  const inShow = s.mode === 'show';
  const chosen = s.selectedPresentationId === p.id ? selectedSlides(s, p) : [];
  if (anchor?.presentationId === p.id && chosen.includes(anchor.slideId))
    return inShow ? placeInShow(p, anchor.slideId) : order.indexOf(anchor.slideId);
  if (chosen.length) return order.indexOf(chosen[0]);
  const live = inShow ? placeOf(s, p.id, item)?.ref.index : undefined;
  return live !== undefined && live < order.length ? live : to;
}

/**
 * A click on a slide: ⌘-click (Ctrl-click) adds it to the selection or takes it out, ⇧-click
 * selects the slides from the last one clicked; a plain click selects just it and returns true,
 * so the slide can go live (Show mode) or open on the canvas (Edit mode).
 */
export function clickSlide(
  e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean },
  presentationId: string,
  slideId: string,
  place: SlidePlace = {},
): boolean {
  const s = st();
  const p = s.presentations[presentationId];
  if (!p) return false;
  if (e.metaKey || e.ctrlKey) {
    // Not with slides of another presentation, right-clicked in the playlist.
    const current = s.selectedPresentationId === presentationId ? ownSlides(p, s.selectedSlideIds) : [];
    anchor = { ...place, presentationId, slideId };
    selectToWorkOn(current.includes(slideId) ? current.filter((id) => id !== slideId) : [...current, slideId]);
    return false;
  }
  if (e.shiftKey) {
    const order = listed(p, s.mode === 'show');
    const to = place.index !== undefined && order[place.index] === slideId ? place.index : order.indexOf(slideId);
    const from = rangeStart(s, p, order, to, place.item ?? null);
    anchor = { ...place, presentationId, slideId: order[from], index: from };
    selectToWorkOn([...new Set(order.slice(Math.min(from, to), Math.max(from, to) + 1))]);
    return false;
  }
  anchor = { ...place, presentationId, slideId };
  s.setUI({ selectedSlideIds: [slideId] });
  return true;
}

/** Right-clicking a slide that isn't selected selects it, so the menu is about it. */
export function selectForMenu(presentationId: string, slideId: string, place: SlidePlace = {}) {
  const s = st();
  const chosen = s.selectedSlideIds.includes(slideId);
  if (chosen && s.selectedSlideIds.length > 1) return;
  anchor = { ...place, presentationId, slideId };
  selectToWorkOn([slideId]);
}

/** Those of some slides that are a presentation's own. */
export function ownSlides(p: Presentation | undefined, ids: string[]): string[] {
  const own = new Set(p?.groups.flatMap((g) => g.slides.map((sl) => sl.id)));
  return ids.filter((id) => own.has(id));
}

/**
 * The selected slides of a presentation, in order; in Edit mode, at least the slide being edited. In Show,
 * those that can be seen there: one chosen in Edit can be in a group the arrangement leaves out.
 */
export function selectedSlides(s: AppState, p: Presentation): string[] {
  const chosen = new Set(s.selectedSlideIds);
  const ids = [...new Set(listed(p, s.mode === 'show'))].filter((id) => chosen.has(id));
  if (!ids.length && s.mode === 'edit' && s.editSlideId && p.groups.some((g) => g.slides.some((sl) => sl.id === s.editSlideId)))
    return [s.editSlideId];
  return ids;
}

/** A presentation with its highlighted slides, and the playlist entry it's open from. */
export interface Highlighted {
  presentation: Presentation;
  item: string | null;
  ids: string[];
}

/**
 * The presentation that commands for slides work on: the selected one, or in a playlist listed whole, the
 * one a slide was right-clicked in (the arrow keys still go on in the selected one).
 */
export function highlighted(s: AppState): Highlighted | null {
  // One picked in the library before isn't on view with a playlist listed.
  const id = s.mode === 'show' ? shownSelection(s) : s.selectedPresentationId;
  const own = id ? s.presentations[id] : undefined;
  const ids = own ? selectedSlides(s, own) : [];
  if (!ids.length && s.selectedSlideIds.length && s.mode === 'show') {
    const others = (playlistOnView(s)?.items ?? []).flatMap((it) => {
      const p = it.type === 'presentation' ? s.presentations[it.presentationId] : undefined;
      return p ? [{ presentation: p, item: it.id, ids: selectedSlides(s, p) }] : [];
    });
    const other = others.find((o) => o.ids.length && o.item === anchor?.item) ?? others.find((o) => o.ids.length);
    if (other) return other;
  }
  return own ? { presentation: own, item: s.selectedPlaylistItemId, ids } : null;
}

/** Opens a slide in Edit mode, from where its presentation is open. */
export function editSlide(slideId: string, { presentation, item }: Pick<Highlighted, 'presentation' | 'item'>) {
  const s = st();
  if (s.selectedPresentationId !== presentation.id) s.select(presentation.id, item);
  s.openEditor(slideId);
}

/**
 * Edit mode from Show (or Reflow): the first slide selected there opens on the canvas, as in
 * ProPresenter, so the slides Edit's commands work on are the one being edited, not Show's.
 */
export function enterEditMode() {
  const s = st();
  if (s.mode === 'edit') return;
  const at = highlighted(s);
  if (at?.ids.length) editSlide(at.ids[0], at);
  else s.setUI({ mode: 'edit', selectedSlideIds: [] });
}
