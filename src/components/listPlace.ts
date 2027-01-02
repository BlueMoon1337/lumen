/**
 * Where a list of slides is scrolled to: Show's (one presentation's, or a whole playlist's with View ▸
 * Continuous Playlist) and Bible mode's. It's decided here only, so the list stays where it's being
 * worked in:
 * - Opened, it's at the slide on screen (or the one that was, until a clear), else at the top.
 * - A presentation picked in the sidebar, or reached with the keys, comes into view the same way. One
 *   picked in the list itself is in front of the operator already, and the list stays put.
 * - A slide the operator brings up comes into view. One that comes by itself (Auto-Advance) does only in
 *   the presentation that's picked, and only if the one before it was in view.
 * - With slides of another size, another view or a wider window, what was in view still is. (Windows' web
 *   engine sees to that by itself; the Mac's doesn't.)
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { isBroughtUp, placeOf, playlistOnView, useStore, type AppState } from '../store';
import type { LiveSlideRef } from '../types';

export interface Place {
  /** What's listed: a presentation, a playlist or a passage. Null while it isn't there yet. */
  list: string | null;
  /** In a playlist listed whole, the entry whose slide on screen is followed. */
  part: string | null;
  /** Whether that's the entry picked, rather than just the one on screen with none picked. */
  picked: boolean;
  /** Its slide on screen, or the one that was until a clear… */
  at: LiveSlideRef | null;
  /** …and where that is among its slides (-1 for none). */
  index: number;
  /** The list is there, but behind Edit or Reflow. */
  hidden?: boolean;
}

/** What Show lists, and the slide it follows there: the presentation's that the arrow keys go through. */
export function showPlace(s: AppState): Place {
  const hidden = s.mode === 'edit' || s.mode === 'reflow';
  const item = s.selectedPlaylistItemId;
  const selected = s.selectedPresentationId;
  const playlist = playlistOnView(s);
  if (!playlist) {
    const at = selected ? (placeOf(s, selected, item)?.ref ?? null) : null;
    return { list: selected && `${selected} ${item ?? ''}`, part: null, picked: !!selected, at, index: at?.index ?? -1, hidden };
  }
  const entries = playlist.items.filter((it) => it.type === 'presentation');
  const entry =
    entries.find((it) => it.id === item) ??
    entries.find((it) => it.presentationId === selected) ??
    entries.find((it) => it.id === s.live.slide?.playlistItemId);
  const at = entry ? (placeOf(s, entry.presentationId, entry.id)?.ref ?? null) : null;
  return { list: playlist.id, part: entry?.id ?? null, picked: !!entry && entry.id === item, at, index: at?.index ?? -1, hidden };
}

/**
 * What the list does as what it shows changes: `open` and `go` put it at the presentation (or its slide
 * on screen), at once or gliding there; `show` brings a slide into view; `follow` does if the one before
 * it was in view.
 */
export type Move = 'open' | 'go' | 'show' | 'follow' | null;

export function moveFor(
  before: Place | null,
  now: Place,
  /** `here`: picked by a click in the list itself. `seen`: the list has been to this live slide. */
  { here, seen, broughtUp }: { here: boolean; seen: boolean; broughtUp: boolean },
): Move {
  if (before?.list !== now.list) return 'open';
  if (before.part !== now.part && now.picked && !here) return 'go';
  if (!now.at || seen || now.index < 0) return null;
  if (broughtUp) return 'show';
  return before.part === now.part && before.index >= 0 && before.index !== now.index ? 'follow' : null;
}

/** What scrolls: a playlist's presentations one after another, or the slides of one. */
const LIST = '.continuous-playlist, .slide-grid, .slide-list';
const SLIDES = '.slide-thumb, .slide-row';
/** Left clear around a slide brought into view, so its ring shows too. */
const GAP = 4;

const listIn = (root: ParentNode | null) => root?.querySelector<HTMLElement>(LIST) ?? null;

/** An entry's part of the list, or the whole list with no entry given. */
const partOf = (list: HTMLElement, part: string | null) =>
  part === null ? list : list.querySelector<HTMLElement>(`[data-item="${CSS.escape(part)}"]`);

const slidesOf = (list: HTMLElement, part: string | null) => [...(partOf(list, part)?.querySelectorAll<HTMLElement>(SLIDES) ?? [])];

/** Where slides can be seen: a presentation's bar stays over the top of them in a playlist listed whole. */
function windowFor(list: HTMLElement, slide: HTMLElement) {
  const top = list.getBoundingClientRect().top + list.clientTop;
  const bar = slide.closest('.cp-item')?.querySelector('.cp-bar')?.getBoundingClientRect().height ?? 0;
  return { top: top + bar, bottom: top + list.clientHeight };
}

/** Whether most of a slide can be seen (or most of what there's room for). */
function inView(list: HTMLElement, slide: HTMLElement) {
  const { top, bottom } = windowFor(list, slide);
  const r = slide.getBoundingClientRect();
  return Math.min(r.bottom, bottom) - Math.max(r.top, top) > Math.min(r.height, bottom - top) / 2;
}

/** Scrolls as little as it takes to see all of a slide. */
function bringIntoView(list: HTMLElement, slide: HTMLElement | undefined, behavior: ScrollBehavior) {
  if (!slide) return;
  const { top, bottom } = windowFor(list, slide);
  const r = slide.getBoundingClientRect();
  const above = r.top - GAP - top;
  const below = r.bottom + GAP - bottom;
  // One that doesn't fit is shown from its top.
  const by = above < 0 ? above : below > 0 ? Math.min(below, above) : 0;
  if (Math.abs(by) >= 1) list.scrollTo({ top: list.scrollTop + by, behavior });
}

/** To a presentation's beginning, or as far as the middle of its slide on screen if that's further down than fits. */
function goTo(list: HTMLElement, { part, picked, index }: Place, behavior: ScrollBehavior) {
  const slide = slidesOf(list, part)[index];
  const zero = list.getBoundingClientRect().top + list.clientTop - list.scrollTop;
  const start = picked || slide ? (partOf(list, part)?.getBoundingClientRect().top ?? zero) - zero : 0;
  let top = part === null ? 0 : start;
  if (slide) {
    const r = slide.getBoundingClientRect();
    if (r.bottom + GAP - zero > top + list.clientHeight) top = r.top + r.height / 2 - zero - list.clientHeight / 2;
  }
  list.scrollTo({ top, behavior });
}

/** The entry just picked by a click in the list. */
let pickedHere: string | null = null;

/** Says an entry is about to be picked by a click in the list itself (on a slide, its bar, or beside them). */
export const pickingHere = (part: string | null) => void (pickedHere = part === useStore.getState().selectedPlaylistItemId ? null : part);

let again: (() => void) | null = null;

/** Goes (back) to the presentation that's picked: its row in the sidebar was clicked again. */
export const goToPicked = () => again?.();

let added: ((slideId: string) => void) | null = null;

/** Brings a slide that was just added in Show into view, once it's drawn. */
export const showAdded = (slideId: string) => void requestAnimationFrame(() => added?.(slideId));

/** `look`: a new value whenever the list is drawn another way (its view, its slides' size, a playlist's entries). */
export function useListPlace(root: RefObject<HTMLElement | null>, place: Place, look: unknown) {
  const now = useRef(place);
  now.current = place;
  const before = useRef<Place | null>(null);
  /** The live slides the list has been to. */
  const seen = useRef(new WeakSet<LiveSlideRef>());
  const wasHidden = useRef(false);
  /** What stays where it is as the list is drawn another way: the slide on screen if it's in view, else the first one that is. */
  const kept = useRef<{ part: string | null; index: number; top: number; onScreen: boolean } | null>(null);

  const note = () => {
    const list = listIn(root.current);
    // Nothing is anywhere while it's hidden.
    if (!list?.clientHeight) return;
    const top = list.getBoundingClientRect().top;
    const keep = (part: string | null, index: number, slide: HTMLElement, onScreen: boolean) =>
      (kept.current = { part, index, top: slide.getBoundingClientRect().top - top, onScreen });
    const { part, index } = now.current;
    const live = index < 0 ? undefined : slidesOf(list, part)[index];
    if (live && inView(list, live)) return keep(part, index, live, true);
    const parts = [...list.querySelectorAll<HTMLElement>('[data-item]')];
    // Past those scrolled by, without measuring each slide in them.
    const from = parts.findIndex((el) => el.getBoundingClientRect().bottom > top);
    for (const at of parts.length ? parts.slice(Math.max(from, 0)).map((el) => el.dataset.item!) : [null]) {
      const slides = slidesOf(list, at);
      const first = slides.findIndex((el) => el.getBoundingClientRect().bottom > windowFor(list, el).top + GAP);
      if (first >= 0) return keep(at, first, slides[first], false);
    }
    kept.current = null;
  };
  const keep = () => {
    const list = listIn(root.current);
    const was = kept.current;
    const slide = list?.clientHeight && was && slidesOf(list, was.part)[was.index];
    if (!list || !was || !slide) return;
    const by = slide.getBoundingClientRect().top - list.getBoundingClientRect().top - was.top;
    if (Math.abs(by) >= 1) list.scrollTop += by;
    // Larger now, or with less room, it may stick out.
    if (was.onScreen) bringIntoView(list, slide, 'auto');
    note();
  };

  // About to be drawn another way: where things are until then, and there they are again once it is.
  const drawn = useRef(look);
  if (drawn.current !== look) {
    drawn.current = look;
    note();
  }
  useLayoutEffect(keep, [look]);

  useLayoutEffect(() => {
    if (place.hidden) {
      wasHidden.current = true;
      return;
    }
    const list = listIn(root.current);
    // Gone (a presentation with no slides yet): one that comes after it is opened afresh.
    if (!list) before.current = null;
    if (!place.list || !list) return;
    const { at } = place;
    const move = moveFor(before.current, place, {
      here: pickedHere !== null && pickedHere === place.part,
      seen: !!at && seen.current.has(at),
      broughtUp: isBroughtUp(at),
    });
    const last = before.current?.index ?? -1;
    if (before.current?.part !== place.part) pickedHere = null;
    before.current = place;
    if (at) seen.current.add(at);
    // Behind Edit until now, it's there at once.
    const behavior: ScrollBehavior = wasHidden.current ? 'auto' : 'smooth';
    wasHidden.current = false;
    if (move === 'open' || move === 'go') goTo(list, place, move === 'open' ? 'auto' : behavior);
    else if (move) {
      const slides = slidesOf(list, place.part);
      if (move === 'show' || (slides[last] && inView(list, slides[last]))) bringIntoView(list, slides[place.index], behavior);
    }
    note();
  }, [place.list, place.part, place.picked, place.at, place.index, place.hidden]);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onScroll = (e: Event) => e.target === listIn(el) && note();
    // Scrolling doesn't bubble, but it can be caught on the way in, whichever list is there.
    el.addEventListener('scroll', onScroll, { capture: true, passive: true });
    let size = '';
    const resized = new ResizeObserver(() => {
      const is = `${el.clientWidth} ${el.clientHeight}`;
      if (size && size !== is) keep();
      size = is;
    });
    resized.observe(el);
    again = () => {
      const list = listIn(el);
      if (list && !now.current.hidden) goTo(list, now.current, 'smooth');
    };
    added = (slideId) => {
      const list = listIn(el);
      const slide = list?.querySelector<HTMLElement>(`[data-slide-id="${CSS.escape(slideId)}"]`);
      if (list && slide && !now.current.hidden) bringIntoView(list, slide, 'smooth');
    };
    return () => {
      el.removeEventListener('scroll', onScroll, { capture: true });
      resized.disconnect();
      again = added = null;
    };
  }, []);
}
