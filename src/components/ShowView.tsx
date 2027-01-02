import { moveSlides } from '../slideOps';
import { memo, useEffect, useMemo, useRef, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { splitVerseColors, verseTag, verseTagColor } from '../bibleSlides';
import { newSlideAfter } from '../deckSlides';
import { getSequence } from '../lyrics';
import { notify } from '../notices';
import { isBroughtUp, placeOf, playlistOnView, shownSelection, useStore } from '../store';
import { count } from '../util';
import { inkFor, resolveTheme, slideTheme } from '../theme';
import type { ColorLabel, Group, Playlist, Presentation, Slide, Theme } from '../types';
import { isSlideshow, slideWords } from '../slideshows';
import { SlidePreview } from './Canvas';
import { openContextMenu, openPopupBelow } from './ContextMenu';
import { pickingHere, showPlace, useListPlace } from './listPlace';
import { clickSlide, highlightAt, highlightKept, keepHighlight, ownSlides, selectForMenu, selectToWorkOn } from './slideSelection';
import { slideMenu } from './menus';
import { TargetTransitionPicker, TransitionButton, TransitionGlyph } from './TransitionPicker';
import { importMediaFiles } from './MediaBin';
import { DRAG_MEDIA, gridColumns, Icon, IconButton, setDragPreview, useDropMark, useGapDrop, useMarqueeSelect } from './ui';

const IS_MAC = typeof navigator !== 'undefined' && navigator.platform.includes('Mac');

/** A slide label's tag on a thumbnail or row. */
export function LabelTag({
  label,
  text,
}: {
  label: ColorLabel;
  /** Shown instead of the name (a Bible slide's verse number). */ text?: string;
}) {
  return (
    <span className="slide-label-tag" style={{ background: label.color, color: inkFor(label.color) }} title={`Label: ${label.name}`}>
      {text ?? label.name}
    </span>
  );
}

/** A Bible slide's verse number, bold, in its verse's color: in Bible mode, and in Show mode once it's saved. */
export function VerseNumber({ number, color }: { number: string; color: string }) {
  return (
    <span className="slide-label-tag bible-verse-number" style={{ background: color, color: inkFor(color) }} title={`Verse ${number}`}>
      <span>{number}</span>
    </span>
  );
}

/** A slide's label tag, or a saved Bible passage's verse number in its color, as Bible mode shows it. */
function SlideTag({ label, verse, color }: { label: ColorLabel; verse: string | null; color: string | undefined }) {
  if (verse !== null && color) return <VerseNumber number={verse} color={color} />;
  return <LabelTag label={label} text={verse ?? undefined} />;
}

/** Marks a slide with its own transition; click it to change the transition. */
export function TransitionBadge({ presentationId, slide }: { presentationId: string; slide: Slide }) {
  if (!slide.transition) return null;
  return (
    <button
      type="button"
      className="slide-transition-badge"
      title="This slide has its own transition. Click to change it."
      onClick={(e) => {
        e.stopPropagation();
        openPopupBelow(e.currentTarget, <TargetTransitionPicker target={{ presentationId, scope: { slideId: slide.id } }} />);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <TransitionGlyph kind={slide.transition.kind} size={14} />
    </button>
  );
}

const dragged = (e: DragEvent) => e.dataTransfer.types.includes(DRAG_MEDIA) || e.dataTransfer.types.includes('Files');

/** Drag payload type for slides being moved within their presentation: `{ presentationId, ids }` as JSON. */
const DRAG_SLIDES = 'application/x-lumen-slides';
/** The presentation slides are being dragged from (drag data can't be read until the drop). */
let draggingFrom: string | null = null;

/**
 * A slide's drag and drop. Drag it (with the other selected slides, if it's one of them) onto
 * another slide of the same presentation to move it there: before or after it, by which half
 * (left or right in the grid, top or bottom in a list). An image or video dropped on it, from the
 * media bin or as a file, becomes its media cue: showing the slide then starts it on the Media
 * layer, as in ProPresenter.
 */
export function useMediaDrop(presentationId: string, slideId: string, axis: 'x' | 'y' = 'x') {
  const [over, setOver] = useDropMark(false);
  const [moveAt, setMoveAt] = useDropMark<'before' | 'after' | null>(null);
  const set = (media: string) => useStore.getState().updateSlide(presentationId, slideId, { media });
  const side = (e: DragEvent): 'before' | 'after' => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return (axis === 'x' ? e.clientX < r.left + r.width / 2 : e.clientY < r.top + r.height / 2) ? 'before' : 'after';
  };
  const slidesDragged = (e: DragEvent) => e.dataTransfer.types.includes(DRAG_SLIDES) && draggingFrom === presentationId;
  return {
    over,
    moveAt,
    draggable: true,
    onDragStart: (e: DragEvent) => {
      const s = useStore.getState();
      const ids = s.selectedPresentationId === presentationId && s.selectedSlideIds.includes(slideId) ? s.selectedSlideIds : [slideId];
      draggingFrom = presentationId;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(DRAG_SLIDES, JSON.stringify({ presentationId, ids }));
      setDragPreview(e, e.currentTarget as HTMLElement, ids.length);
    },
    onDragEnd: () => {
      draggingFrom = null;
    },
    onDragOver: (e: DragEvent) => {
      if (slidesDragged(e)) {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        setMoveAt(side(e));
        return;
      }
      if (!dragged(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setOver(true);
    },
    onDragLeave: () => {
      setOver(false);
      setMoveAt(null);
    },
    onDrop: (e: DragEvent) => {
      if (slidesDragged(e)) {
        e.preventDefault();
        e.stopPropagation();
        setMoveAt(null);
        draggingFrom = null;
        try {
          const data = JSON.parse(e.dataTransfer.getData(DRAG_SLIDES)) as { presentationId: string; ids: string[] };
          const p = useStore.getState().presentations[presentationId];
          if (p && data.presentationId === presentationId)
            useStore.getState().updatePresentation(presentationId, moveSlides(p, data.ids, slideId, side(e) === 'after'));
        } catch {
          // Not slides from here.
        }
        return;
      }
      if (!dragged(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setOver(false);
      const id = e.dataTransfer.getData(DRAG_MEDIA);
      if (id) return set(id);
      // For this slide, not the media bin's open tab (Countdowns, Logo…): only a file's name puts it in one.
      const tabs = { background: false, countdown: false, outro: false, logo: false };
      void importMediaFiles(Array.from(e.dataTransfer.files), null, tabs).then((added) => {
        const first = added.find((m) => m.kind !== 'audio');
        if (first) set(first.id);
      });
    },
  };
}

/**
 * Slides dragged into the open space of the grid or list (between slides, or after the last one)
 * go to the nearest gap, as in ProPresenter: the slide beside it shows the line on that side.
 */
function useSlideGapDrop(presentationId: string) {
  return useGapDrop({
    items: '[data-slide-id]',
    idOf: (el) => el.dataset.slideId!,
    takes: (e) => e.dataTransfer.types.includes(DRAG_SLIDES) && draggingFrom === presentationId,
    onDrop: (e, at) => {
      draggingFrom = null;
      try {
        const data = JSON.parse(e.dataTransfer.getData(DRAG_SLIDES)) as { presentationId: string; ids: string[] };
        const p = useStore.getState().presentations[presentationId];
        if (!p || data.presentationId !== presentationId) return;
        // Next to one of the slides moving: beside the nearest slide that isn't, on the same side.
        const order = p.groups.flatMap((g) => g.slides.map((sl) => sl.id));
        let target = at.id;
        if (data.ids.includes(target)) {
          const i = order.indexOf(target);
          const rest = at.after ? order.slice(0, i).reverse() : order.slice(i + 1);
          target = rest.find((id) => !data.ids.includes(id)) ?? '';
        }
        if (target) useStore.getState().updatePresentation(presentationId, moveSlides(p, data.ids, target, at.after));
      } catch {
        // Not slides from here.
      }
    },
  });
}

/** Marks a slide with a media cue; click it to see which, or take it off. */
export function MediaBadge({ presentationId, slide }: { presentationId: string; slide: Slide }) {
  const item = useStore((s) => (slide.media ? s.media.find((m) => m.id === slide.media) : undefined));
  if (!slide.media || !item) return null;
  return (
    <button
      type="button"
      className="slide-media-badge"
      title={`Plays “${item.name}” on the Media layer when this slide is shown`}
      onClick={(e) => {
        e.stopPropagation();
        openContextMenu(e, [
          { header: item.name },
          { label: 'Show Now', action: () => useStore.getState().setLiveMedia(item.id) },
          { label: 'Remove from Slide', action: () => useStore.getState().updateSlide(presentationId, slide.id, { media: undefined }) },
        ]);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <Icon name={item.kind === 'video' ? 'film' : 'image'} size={13} />
    </button>
  );
}

/** Adds a slide (in a PowerPoint or Keynote presentation, a blank one in its design) and opens it in the editor. */
export function addSlideAndEdit(presentationId: string, afterSlideId: string | null) {
  void newSlideAfter(presentationId, afterSlideId).then(
    (id) => id && useStore.getState().openEditor(id),
    (e: unknown) => notify(`Couldn’t add a slide: ${e instanceof Error ? e.message : String(e)}`, 'error'),
  );
}

/** Opens a slide's right-click menu (Show mode). */
function slideContextMenu(
  e: ReactMouseEvent,
  presentationId: string,
  group: Group,
  slide: Slide,
  index: number,
  playlistItemId: string | null,
) {
  const p = useStore.getState().presentations[presentationId];
  if (!p) return;
  selectForMenu(presentationId, slide.id, { index, item: playlistItemId });
  // Panels from the menu (Label ▸ Edit…) open under the slide.
  const anchor = e.currentTarget as Element;
  openContextMenu(e, slideMenu(p, slide, group, { index, playlistItemId, anchor }));
}

/** Show mode's slides: the selected presentation's, or with View ▸ Continuous Playlist, every presentation in the playlist. */
export function ShowView() {
  const root = useRef<HTMLDivElement>(null);
  const view = useStore((s) => s.settings.slideView);
  const gridSize = useStore((s) => s.settings.gridSize);
  const entries = useStore((s) => playlistOnView(s)?.items);
  useListPlace(
    root,
    useStore(useShallow(showPlace)),
    useMemo(() => ({ view, gridSize, entries }), [view, gridSize, entries]),
  );
  return (
    <div ref={root} className="show-view">
      <ShowSlides />
    </div>
  );
}

const ShowSlides = memo(function ShowSlides() {
  const p = useStore((s) => (s.selectedPresentationId ? s.presentations[s.selectedPresentationId] : undefined));
  const view = useStore((s) => s.settings.slideView);
  const gridSize = useStore((s) => s.settings.gridSize);
  const playlist = useStore(playlistOnView);
  const s = useStore.getState();
  // What the footer's + and transition are for: the selected presentation, if it's on view here.
  const shown = useStore(shownSelection);
  const target = p && shown === p.id ? p : undefined;

  return (
    <>
      {playlist ? (
        <ContinuousPlaylist playlist={playlist} />
      ) : (
        <>
          {p ? (
            <PresentationBar presentation={p} />
          ) : (
            <div className="pres-bar">
              <span className="pres-title muted">No presentation selected</span>
            </div>
          )}
          {p ? (
            <Slides presentation={p} />
          ) : (
            <div className="show-empty">
              <p>Select a presentation from the Library or a Playlist.</p>
              <p className="muted">
                <kbd>→</kbd> <kbd>Space</kbd> next slide · <kbd>←</kbd> previous · <kbd>F1</kbd> clear all
              </p>
            </div>
          )}
        </>
      )}
      <div className="pane-footer">
        <IconButton icon="plus" title="Add slide" disabled={!target} onClick={() => target && addSlideAndEdit(target.id, null)} />
        {target && <TransitionButton target={{ presentationId: target.id, scope: 'presentation' }} className="footer-transition" />}
        <span className="pane-footer-spacer" />
        <IconButton icon="grid" title="Grid View" active={view === 'grid'} onClick={() => s.updateSettings({ slideView: 'grid' })} />
        <IconButton icon="text" title="Easy View" active={view === 'easy'} onClick={() => s.updateSettings({ slideView: 'easy' })} />
        <IconButton icon="list" title="Table View" active={view === 'list'} onClick={() => s.updateSettings({ slideView: 'list' })} />
        <input
          type="range"
          className="pink-range"
          min={140}
          max={420}
          value={gridSize}
          disabled={view === 'list'}
          onChange={(e) => s.updateSettings({ gridSize: Number(e.target.value) })}
          aria-label="Slide size"
          title="Slide size"
        />
      </div>
    </>
  );
});

const PresentationBar = memo(function PresentationBar({
  presentation: p,
  playlistItemId,
}: {
  presentation: Presentation;
  playlistItemId?: string;
}) {
  const themeName = useStore((s) => resolveTheme(s, p).name);
  const selected = useStore((s) => playlistItemId !== undefined && s.selectedPlaylistItemId === playlistItemId);
  const s = useStore.getState();
  // In a continuous playlist, the bar picks its presentation (for Edit, the Text and Theme panels…).
  const pick = () => {
    if (playlistItemId === undefined) return;
    pickingHere(playlistItemId);
    s.select(p.id, playlistItemId);
  };
  return (
    <div className={`pres-bar ${playlistItemId !== undefined ? 'cp-bar' : ''} ${selected ? 'selected' : ''}`} onClick={pick}>
      <Icon name={p.destination === 'announcements' ? 'megaphone' : p.category === 'scripture' ? 'bible' : 'slides'} size={16} />
      <span className="pres-title">{p.title}</span>
      {p.destination === 'announcements' && (
        <span className="pres-chip pres-words" title="Its slides show on the Announcements layer, over the slides">
          <Icon name="megaphone" size={13} /> <span>Announcements</span>
        </span>
      )}
      {p.autoAdvance && (
        <span
          className="pres-chip"
          title={`Moves to the next slide every ${count(p.autoAdvance.seconds, 'second')}${p.autoAdvance.loop ? ', and starts again after the last' : ''}`}
        >
          <Icon name={p.autoAdvance.loop ? 'repeat' : 'clock'} size={13} /> {p.autoAdvance.seconds}s
        </span>
      )}
      <span className="pres-theme pres-words" title="Theme">
        <Icon name="theme" size={13} /> <span>{themeName}</span>
      </span>
      {isSlideshow(p) ? (
        <span className="pres-chip" title={`Imported from ${p.source?.fileName}`}>
          <Icon name="slides" size={13} /> {p.source?.kind === 'keynote' ? 'Keynote' : 'PowerPoint'}
        </span>
      ) : (
        <IconButton icon="reflow" title="Reflow (edit as text)" onClick={() => (pick(), s.setUI({ mode: 'reflow' }))} />
      )}
      <IconButton icon="edit" title="Edit slides" onClick={() => (pick(), s.openEditor())} />
    </div>
  );
});

/** A presentation's slides in the chosen Slide View. In a continuous playlist they're one section of a longer list. */
const Slides = memo(function Slides({ presentation: p, playlistItemId }: { presentation: Presentation; playlistItemId?: string }) {
  const view = useStore((s) => s.settings.slideView);
  return view === 'list' ? (
    <SlideList presentation={p} playlistItemId={playlistItemId} />
  ) : (
    <SlideGrid presentation={p} playlistItemId={playlistItemId} easy={view === 'easy'} />
  );
});

/**
 * View ▸ Continuous Playlist: the playlist's presentations one after another, each under its own
 * bar, with the playlist's headers between them. Picking an item in the sidebar scrolls to it
 * (src/components/listPlace.ts).
 */
function ContinuousPlaylist({ playlist }: { playlist: Playlist }) {
  const presentations = useStore((s) => s.presentations);
  const items = playlist.items.filter(
    (it) => it.type === 'header' || (presentations[it.presentationId] && !presentations[it.presentationId].hidden),
  );
  return (
    <div className="continuous-playlist">
      {items.map((it) =>
        it.type === 'header' ? (
          <div key={it.id} className="cp-header">
            {it.label}
          </div>
        ) : (
          <section key={it.id} className="cp-item" data-item={it.id}>
            <PresentationBar presentation={presentations[it.presentationId]} playlistItemId={it.id} />
            <Slides presentation={presentations[it.presentationId]} playlistItemId={it.id} />
          </section>
        ),
      )}
      {items.length === 0 && (
        <div className="show-empty">
          <p>This playlist is empty. Drag presentations onto it from the Library.</p>
        </div>
      )}
    </div>
  );
}

/** The playlist item a section's slides go live from: its own in a continuous playlist, else the selected one. */
const useItemId = (own: string | undefined) => useStore((s) => own ?? s.selectedPlaylistItemId);

/**
 * Selecting slides by dragging a box over them from the space around them, as in ProPresenter.
 * ⌘ or ⇧ adds to the slides already selected; a click on empty space selects none.
 */
function useMarquee(presentationId: string, playlistItemId: string | null, continuous: boolean) {
  return useMarqueeSelect({
    items: '[data-slide-id]',
    idOf: (el) => el.dataset.slideId!,
    selected: () => ownSlides(useStore.getState().presentations[presentationId], useStore.getState().selectedSlideIds),
    select: selectToWorkOn,
    onStart: () => {
      const s = useStore.getState();
      if (s.selectedPresentationId === presentationId) return;
      if (continuous) pickingHere(playlistItemId);
      s.select(presentationId, continuous ? playlistItemId : s.selectedPlaylistItemId);
      s.setUI({ selectedSlideIds: [] });
    },
    scroller: (el) => (el.scrollHeight > el.clientHeight ? el : el.closest<HTMLElement>('.continuous-playlist')),
  });
}

/** Clicking a slide: shows it, and in a continuous playlist selects its presentation too. */
function clickToShow(
  e: ReactMouseEvent,
  presentationId: string,
  slideId: string,
  index: number,
  playlistItemId: string | null,
  continuous: boolean,
) {
  const s = useStore.getState();
  if (continuous && (s.selectedPresentationId !== presentationId || s.selectedPlaylistItemId !== playlistItemId)) {
    const here = s.selectedPresentationId === presentationId;
    pickingHere(playlistItemId);
    s.select(presentationId, playlistItemId);
    // A ⌘-click in another presentation selects that slide, not with the one it was at.
    if (!here) s.setUI({ selectedSlideIds: [] });
  }
  if (clickSlide(e, presentationId, slideId, { index, item: playlistItemId }))
    useStore.getState().goLive(presentationId, index, playlistItemId);
}

function useSlides(p: Presentation, playlistItemId?: string) {
  const base = useStore((s) => resolveTheme(s, p));
  const seq = useMemo(() => getSequence(p), [p]);
  // A playlist can have the same song in it twice: only the item it was shown from is live (and the arrows go on from it).
  const ref = useStore((s) => placeOf(s, p.id, playlistItemId)?.ref);
  const index = ref?.index ?? -1;
  const live = useStore((s) => !!placeOf(s, p.id, playlistItemId)?.live);
  const liveIndex = live ? index : -1;
  const liveId = seq[liveIndex]?.slide.id;
  const shown = useRef({ id: p.id, ref, liveId });
  useEffect(() => {
    const now = { id: p.id, ref, liveId };
    // Another presentation opened here: it starts with the slide that's on screen now.
    const { ref: wasRef, liveId: wasId } = shown.current.id === p.id ? shown.current : now;
    shown.current = now;
    const s = useStore.getState();
    // Not in Edit mode, where it's the slide being edited.
    if (!liveId || s.selectedPresentationId !== p.id || s.mode === 'edit') return;
    if (s.selectedSlideIds.length > 1) return;
    // The highlight goes with the operator to the next slide. As the slides move on by themselves (Auto-Advance), it
    // goes along from the one on screen, but stays on one chosen to work on, for Delete, Copy and Edit.
    const [id] = s.selectedSlideIds;
    const moved = ref !== wasRef && isBroughtUp(ref);
    if (moved || (id ? id === wasId && !highlightKept() : ref === wasRef || !seq.some((e) => e.slide.id === wasId))) {
      if (id !== liveId) s.setUI({ selectedSlideIds: [liveId] });
      highlightAt(p.id, liveId, { index: liveIndex, item: playlistItemId });
    } else if (id === liveId) keepHighlight(); // The slides came by the one it's on: they leave it there.
  }, [ref, liveId, p.id]);
  // `lastIndex`: the slide that was on screen until a clear, which the arrow keys go on from.
  return { base, seq, liveIndex, lastIndex: live ? -1 : index };
}

function SlideGrid({ presentation: p, playlistItemId: own, easy }: { presentation: Presentation; playlistItemId?: string; easy: boolean }) {
  const gridSize = useStore((s) => s.settings.gridSize);
  const playlistItemId = useItemId(own);
  const { base, seq, liveIndex, lastIndex } = useSlides(p, playlistItemId ?? undefined);
  const marquee = useMarquee(p.id, playlistItemId, !!own);
  const { lineAt, handlers: gapDrop } = useSlideGapDrop(p.id);

  if (seq.length === 0) return <NoSlides presentationId={p.id} playlistItemId={playlistItemId} />;

  return (
    <div
      ref={marquee.ref}
      className={`slide-grid ${easy ? 'easy' : ''} ${own ? 'inline' : ''}`}
      style={{ gridTemplateColumns: gridColumns(gridSize) }}
      onPointerDown={marquee.onPointerDown}
      {...gapDrop}
    >
      {marquee.marquee}
      {seq.map((entry, i) => (
        <SlideThumb
          key={`${entry.group.id}:${entry.slide.id}:${i}`}
          group={entry.group}
          slide={entry.slide}
          first={entry.indexInGroup === 0}
          index={i}
          theme={slideTheme(base, p, entry.slide)}
          live={i === liveIndex}
          last={i === lastIndex}
          presentationId={p.id}
          playlistItemId={playlistItemId}
          continuous={!!own}
          easy={easy}
          gapLine={lineAt(entry.slide.id)}
        />
      ))}
    </div>
  );
}

function NoSlides({ presentationId, playlistItemId }: { presentationId: string; playlistItemId: string | null }) {
  return (
    <div className="show-empty">
      <p>This presentation has no slides yet.</p>
      <button
        className="btn"
        onClick={() => {
          // In a continuous playlist this may not be the selected presentation yet.
          const s = useStore.getState();
          if (s.selectedPresentationId !== presentationId) s.select(presentationId, playlistItemId);
          s.setUI({ mode: 'reflow' });
        }}
      >
        Type lyrics in Reflow
      </button>
    </div>
  );
}

const SlideThumb = memo(function SlideThumb({
  group,
  slide,
  first,
  index,
  theme,
  live,
  last,
  presentationId,
  playlistItemId,
  continuous,
  easy,
  gapLine,
}: {
  group: Group;
  slide: Slide;
  /** Its group's first slide, which has the group's name on it. */
  first: boolean;
  index: number;
  theme: Theme;
  live: boolean;
  /** On screen until the slide was cleared: the arrow keys go on from it. */
  last: boolean;
  presentationId: string;
  playlistItemId: string | null;
  continuous: boolean;
  /** Easy View: just the words, large, white on black. */
  easy: boolean;
  /** Slides dragged into the open space beside this one would land on this side of it. */
  gapLine?: 'before' | 'after' | null;
}) {
  // A saved Bible passage's slides show their verse numbers, in their colors, as in Bible mode.
  const verse = useStore((s) => verseTag(s.presentations[presentationId], group.name, slide));
  const verseColor = useStore((s) => verseTagColor(s.presentations[presentationId], group, slide, splitVerseColors(s.settings)));
  const { over, moveAt: dropAt, ...drop } = useMediaDrop(presentationId, slide.id);
  const moveAt = dropAt ?? gapLine ?? null;
  const selected = useStore((s) => s.selectedSlideIds.includes(slide.id));
  return (
    <div
      role="button"
      tabIndex={-1}
      data-slide-id={slide.id}
      data-last={last || undefined}
      className={`slide-thumb ${live ? 'live' : ''} ${selected ? 'selected' : ''} ${over ? 'drop-media' : ''} ${moveAt ? `move-${moveAt}` : ''}`}
      {...drop}
      onClick={(e) => clickToShow(e, presentationId, slide.id, index, playlistItemId, continuous)}
      onDoubleClick={() => useStore.getState().openEditor(slide.id)}
      onContextMenu={(e) => slideContextMenu(e, presentationId, group, slide, index, playlistItemId)}
      title={`Click to show · ${IS_MAC ? '⌘-click or ⇧-click' : 'Ctrl-click or Shift-click'} to select more · Drag to reorder · Double-click to edit · Right-click for more`}
    >
      <div className="slide-thumb-canvas">
        {easy ? (
          <div className="easy-text">{slideWords(slide) || slide.caption}</div>
        ) : (
          <SlidePreview
            text={slide.text}
            caption={slide.caption}
            theme={theme}
            background={slide.background}
            media={slide.media}
            picture={slide.source?.picture}
          />
        )}
        <MediaBadge presentationId={presentationId} slide={slide} />
        <TransitionBadge presentationId={presentationId} slide={slide} />
      </div>
      <div className="slide-thumb-label" style={{ background: group.color, color: inkFor(group.color) }}>
        <span className="slide-number">{index + 1}</span>
        <span className="slide-group">{first ? group.name : ''}</span>
        {slide.label && <SlideTag label={slide.label} verse={verse} color={verseColor} />}
      </div>
    </div>
  );
});

function SlideList({ presentation: p, playlistItemId: own }: { presentation: Presentation; playlistItemId?: string }) {
  const playlistItemId = useItemId(own);
  const { base, seq, liveIndex, lastIndex } = useSlides(p, playlistItemId ?? undefined);
  const marquee = useMarquee(p.id, playlistItemId, !!own);
  const { lineAt, handlers: gapDrop } = useSlideGapDrop(p.id);

  if (seq.length === 0) return <NoSlides presentationId={p.id} playlistItemId={playlistItemId} />;
  return (
    <div ref={marquee.ref} className={`slide-list ${own ? 'inline' : ''}`} onPointerDown={marquee.onPointerDown} {...gapDrop}>
      {marquee.marquee}
      {seq.map((entry, i) => (
        <SlideRow
          key={`${entry.group.id}:${entry.slide.id}:${i}`}
          presentationId={p.id}
          group={entry.group}
          slide={entry.slide}
          first={entry.indexInGroup === 0}
          index={i}
          theme={slideTheme(base, p, entry.slide)}
          live={i === liveIndex}
          last={i === lastIndex}
          playlistItemId={playlistItemId}
          continuous={!!own}
          gapLine={lineAt(entry.slide.id)}
        />
      ))}
    </div>
  );
}

const SlideRow = memo(function SlideRow({
  presentationId,
  group,
  slide,
  first,
  index,
  theme,
  live,
  last,
  playlistItemId,
  continuous,
  gapLine,
}: {
  presentationId: string;
  group: Group;
  slide: Slide;
  /** Its group's first slide, which has the group's name on it. */
  first: boolean;
  index: number;
  theme: Theme;
  live: boolean;
  /** On screen until the slide was cleared: the arrow keys go on from it. */
  last: boolean;
  playlistItemId: string | null;
  continuous: boolean;
  /** Slides dragged into the open space beside this one would land on this side of it. */
  gapLine?: 'before' | 'after' | null;
}) {
  const verse = useStore((s) => verseTag(s.presentations[presentationId], group.name, slide));
  const verseColor = useStore((s) => verseTagColor(s.presentations[presentationId], group, slide, splitVerseColors(s.settings)));
  const { over, moveAt: dropAt, ...drop } = useMediaDrop(presentationId, slide.id, 'y');
  const moveAt = dropAt ?? gapLine ?? null;
  const selected = useStore((s) => s.selectedSlideIds.includes(slide.id));
  return (
    <div
      role="button"
      tabIndex={-1}
      data-slide-id={slide.id}
      data-last={last || undefined}
      className={`slide-row ${live ? 'live' : ''} ${selected ? 'selected' : ''} ${over ? 'drop-media' : ''} ${moveAt ? `move-${moveAt}` : ''}`}
      {...drop}
      onClick={(e) => clickToShow(e, presentationId, slide.id, index, playlistItemId, continuous)}
      onDoubleClick={() => useStore.getState().openEditor(slide.id)}
      onContextMenu={(e) => slideContextMenu(e, presentationId, group, slide, index, playlistItemId)}
    >
      <span className="slide-row-label" style={{ background: group.color, color: inkFor(group.color) }}>
        <span className="slide-number">{index + 1}.</span>
        {first ? group.name : ''}
      </span>
      <span className="slide-row-thumb">
        <SlidePreview
          text={slide.text}
          caption={slide.caption}
          theme={theme}
          background={slide.background}
          media={slide.media}
          picture={slide.source?.picture}
        />
      </span>
      <span className="slide-row-text">
        {slideWords(slide) || <span className="muted">(blank)</span>}
        <span className="slide-row-tags">
          {slide.label && <SlideTag label={slide.label} verse={verse} color={verseColor} />}
          <MediaBadge presentationId={presentationId} slide={slide} />
          <TransitionBadge presentationId={presentationId} slide={slide} />
        </span>
      </span>
    </div>
  );
});
