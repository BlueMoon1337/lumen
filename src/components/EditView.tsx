import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { useShallow } from 'zustand/react/shallow';
import { groupPresets, LABEL_SWATCHES, labelPresets, presentationLabels } from '../labels';
import { getSequence, UNNAMED_GROUP } from '../lyrics';
import { linkedText } from '../textEffects';
import { canUngroup } from '../slideOps';
import { centered, centerOn, snapToCenter, SNAP_PX, type Rect } from '../snap';
import { caretRangeAt, followPointer, isTypingTarget, newlines } from '../util';
import { useStore } from '../store';
import {
  applyMark,
  formatAtSelection,
  oneStep,
  richFromDom,
  richToHtml,
  trackEditor,
  undoKeyDown,
  type BaseStyle,
  type Mark,
} from '../richText';
import { backdropOf, inkFor, resolveTheme, slideTheme } from '../theme';
import { endTyping, keepTyping, savesTyping } from '../typing';
import type { Category, ColorLabel, Group, MediaItem, Presentation, Slide, Theme, ThemeBackground } from '../types';
import {
  BackgroundFill,
  CANVAS_H,
  CANVAS_W,
  LinkedTimers,
  MediaStill,
  MediaThumb,
  slideBoxStyle,
  SlidePreview,
  SlideText,
  slideTextStyle,
} from './Canvas';
import { useVideoClock } from './MediaClock';
import { closePopup, NamePopup, openContextMenu, openPopupBelow } from './ContextMenu';
import { deleteSlide } from './deleting';
import { clickSlide, selectForMenu } from './slideSelection';
import { MenuSelect, type MenuEntry } from './MenuSelect';
import { ColorButton } from './ColorPicker';
import { DeckEditor } from './DeckEditor';
import { editGroupsAndLabels } from './Dialogs';
import { canvasMenu, groupMenu, newGroupColor, slideMenu } from './menus';
import { addSlideAndEdit, LabelTag, MediaBadge, TransitionBadge, useMediaDrop } from './ShowView';
import { LibraryOptions } from './Sidebar';
import { TextTab } from './TextTab';
import { TransitionButton } from './TransitionPicker';
import { Icon, IconButton, NumberField, Popover, shortcut, NameInput } from './ui';

export function findSlide(p: Presentation, id: string | null): { group: Group; slide: Slide } | null {
  for (const group of p.groups) {
    const slide = group.slides.find((s) => s.id === id);
    if (slide) return { group, slide };
  }
  return null;
}

export function useBaseTheme(p: Presentation) {
  const themes = useStore((s) => s.themes);
  const settings = useStore((s) => s.settings);
  return resolveTheme({ themes, settings }, p);
}

/** What's behind a slide in the editors: its media cue, or else its background (its own, the presentation's or the theme's). */
export function SlideBackdrop({ slide, theme }: { slide: Slide; theme: Theme }) {
  const fill = backdropOf(theme, slide);
  return fill?.kind === 'media' ? <MediaStill mediaId={fill.mediaId} /> : fill && <BackgroundFill bg={fill} />;
}

export function NoPresentation() {
  return (
    <div className="edit-empty">
      <p>Select a presentation in Show mode first.</p>
      <button className="btn" onClick={() => useStore.getState().setUI({ mode: 'show' })}>
        Back to Show
      </button>
    </div>
  );
}

export function EditView() {
  const p = useStore((s) => (s.selectedPresentationId ? s.presentations[s.selectedPresentationId] : undefined));
  const editSlideId = useStore((s) => s.editSlideId);
  const found = p ? findSlide(p, editSlideId) : null;
  const first = p?.groups[0]?.slides[0];
  // The size the canvas shows the slide's words at, for the Text tab's arrows.
  const shownAt = useRef(Infinity);

  // Land on the first slide when nothing (or a slide that no longer exists) is selected. A slide
  // that went from under the editor (an undone Duplicate or Add Slide) leaves it on the one
  // before, where the operator was, not back at the top.
  const was = useRef<{ presentationId: string; at: number } | null>(null);
  useEffect(() => {
    if (!p) return;
    const slides = p.groups.flatMap((g) => g.slides);
    const at = slides.findIndex((sl) => sl.id === editSlideId);
    if (at >= 0) {
      was.current = { presentationId: p.id, at };
      return;
    }
    const near =
      editSlideId && was.current?.presentationId === p.id ? slides[Math.min(Math.max(0, was.current.at - 1), slides.length - 1)] : first;
    if (near) useStore.getState().setUI({ editSlideId: near.id });
  });

  if (!p) return <NoPresentation />;
  // A PowerPoint or Keynote slide is edited as its shapes, pictures and text boxes.
  if (found?.slide.source)
    return (
      <>
        <EditOutline presentation={p} />
        <DeckEditor key={found.slide.id} presentation={p} slide={found.slide} group={found.group} />
      </>
    );
  return (
    <>
      <EditOutline presentation={p} showObjects />
      <main className="edit-center">
        <EditCanvas presentation={p} slide={found?.slide ?? null} shownAt={shownAt} />
      </main>
      <Inspector presentation={p} slide={found?.slide} group={found?.group} shownAt={shownAt} />
    </>
  );
}

// ---- Left: slide outline -------------------------------------------------

export function EditOutline({ presentation: p, showObjects }: { presentation: Presentation; showObjects?: boolean }) {
  const selectedId = useStore((s) => s.editSlideId);
  const chosen = useStore((s) => s.selectedSlideIds);
  const mode = useStore((s) => s.mode);
  const textSelected = useStore((s) => s.editTextSelected);
  const base = useBaseTheme(p);
  const s = useStore.getState();
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const selectedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedId]);

  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  let counter = 0;
  return (
    <aside className="outline">
      <div className="outline-header">
        <span className="list-label">{p.title}</span>
        <IconButton icon="plus" title="Add slide" onClick={() => addSlideAndEdit(p.id, selectedId)} />
      </div>
      {/* Edit's commands and the Delete key work on the selected slides (editCommands.ts). */}
      <div className="outline-list" tabIndex={-1}>
        {p.groups.map((g) => {
          const start = counter;
          counter += g.slides.length;
          const open = !collapsed.has(g.id);
          return (
            <section key={g.id} className="outline-group" style={{ '--group': g.color, '--ink': inkFor(g.color) } as CSSProperties}>
              <button
                className="outline-group-header"
                onClick={() => toggle(g.id)}
                onContextMenu={(e) => openContextMenu(e, groupMenu(p, g))}
                title="Right-click to rename, recolor and more"
              >
                <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
                <span className="list-label">{g.name}</span>
              </button>
              {open &&
                g.slides.map((sl, i) => (
                  <OutlineSlide
                    key={sl.id}
                    presentationId={p.id}
                    slide={sl}
                    theme={slideTheme(base, p, sl)}
                    number={start + i + 1}
                    ref={sl.id === selectedId ? selectedRef : undefined}
                    selected={mode === 'edit' && (sl.id === selectedId || chosen.includes(sl.id))}
                    editing={mode === 'edit' && sl.id === selectedId}
                  />
                ))}
            </section>
          );
        })}
        {p.groups.length === 0 && <p className="empty">No slides yet. Press + to add one.</p>}
      </div>
      {showObjects && (
        <div className="objects">
          <div className="objects-header">Objects</div>
          <div className={`object-row ${textSelected ? 'selected' : ''}`} onClick={() => s.setUI({ editTextSelected: true })}>
            <span className="object-glyph">T</span>
            TextElement
          </div>
        </div>
      )}
    </aside>
  );
}

/**
 * A slide in the outline; images and videos can be dropped on it as its media cue. Drawn again only
 * when it's another itself: in a long presentation, drawing them all at each step of a slide's text
 * size held the slide up.
 */
const OutlineSlide = memo(function OutlineSlide({
  presentationId,
  slide,
  theme,
  number,
  selected,
  editing,
  ref,
}: {
  presentationId: string;
  slide: Slide;
  theme: Theme;
  number: number;
  selected: boolean;
  editing: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  const { over, moveAt, ...drop } = useMediaDrop(presentationId, slide.id, 'y');
  return (
    <div
      ref={ref}
      className={`outline-slide ${selected ? 'selected' : ''} ${editing ? 'editing' : ''} ${over ? 'drop-media' : ''} ${moveAt ? `move-${moveAt}` : ''}`}
      {...drop}
      onClick={(e) =>
        clickSlide(e, presentationId, slide.id) &&
        useStore.getState().setUI({ mode: 'edit', editSlideId: slide.id, editTextSelected: false })
      }
      onContextMenu={(e) => {
        const s = useStore.getState();
        const p = s.presentations[presentationId];
        const group = p && findSlide(p, slide.id)?.group;
        if (!group) return;
        const inEdit = s.mode === 'edit';
        // Right-clicking a slide selects it, as in ProPresenter.
        const chosen = s.selectedSlideIds.includes(slide.id);
        selectForMenu(presentationId, slide.id);
        if (inEdit && !chosen) s.setUI({ editSlideId: slide.id, editTextSelected: false });
        openContextMenu(e, slideMenu(p, slide, group, { inEdit, anchor: e.currentTarget }));
      }}
    >
      <div className="outline-thumb">
        <SlidePreview
          text={slide.text}
          caption={slide.caption}
          theme={theme}
          background={slide.background}
          media={slide.media}
          picture={slide.source?.picture}
        />
        <MediaBadge presentationId={presentationId} slide={slide} />
        <TransitionBadge presentationId={presentationId} slide={slide} />
      </div>
      <span className="outline-num">
        {number}.{slide.label && <LabelTag label={slide.label} />}
      </span>
    </div>
  );
});

// ---- Center: canvas ------------------------------------------------------

export type Handle = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export const HANDLES: Exclude<Handle, 'move'>[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
export const RULER = 20;
export const TOOLBAR_SPACE = 64;
export const PAD = 36;
const MIN_SIZE = 3;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
// To 0.0001% (a fraction of a pixel): 0.01% is 0.19 px across, so a 1 px nudge rounded to it moved 0.96 px.
const round = (v: number) => Math.round(v * 10000) / 10000;

/** New insets (percent of the canvas) after dragging `handle` by dx/dy percent. */
export function adjustInset(i: Theme['inset'], handle: Handle, dx: number, dy: number): Theme['inset'] {
  let { top, right, bottom, left } = i;
  // Within the slide. A box already past an edge (put there with Position) moves and resizes freely, but no further out.
  if (handle === 'move') {
    const mx = clamp(dx, Math.min(0, -left), Math.max(0, right));
    const my = clamp(dy, Math.min(0, -top), Math.max(0, bottom));
    return { top: round(top + my), bottom: round(bottom - my), left: round(left + mx), right: round(right - mx) };
  }
  if (handle.includes('n')) top = clamp(top + dy, Math.min(0, top), 100 - bottom - MIN_SIZE);
  if (handle.includes('s')) bottom = clamp(bottom - dy, Math.min(0, bottom), 100 - top - MIN_SIZE);
  if (handle.includes('w')) left = clamp(left + dx, Math.min(0, left), 100 - right - MIN_SIZE);
  if (handle.includes('e')) right = clamp(right - dx, Math.min(0, right), 100 - left - MIN_SIZE);
  return { top: round(top), right: round(right), bottom: round(bottom), left: round(left) };
}

/** A text box's insets as a box on a 100 × 100 slide, and back. */
const insetRect = (i: Theme['inset']): Rect => ({ x: i.left, y: i.top, w: 100 - i.left - i.right, h: 100 - i.top - i.bottom });
const rectInset = (r: Rect): Theme['inset'] => ({
  left: round(r.x),
  top: round(r.y),
  right: round(100 - r.x - r.w),
  bottom: round(100 - r.y - r.h),
});

/** The text box in the middle of the slide (across, down or both), the same size. */
export const centerInset = (i: Theme['inset'], axis: 'both' | 'x' | 'y' = 'both') => rectInset(centerOn(insetRect(i), 100, 100, axis));

/** The slide's middle lines while a box being dragged is on them. */
export function CenterGuides({
  box,
  slideW = 100,
  slideH = 100,
  left,
  top,
  width,
  height,
}: {
  box: Rect;
  slideW?: number;
  slideH?: number;
  left: number;
  top: number;
  width: number;
  height: number;
}) {
  const on = centered(box, slideW, slideH);
  return (
    <>
      {on.x && <div className="center-guide across" style={{ left: left + width / 2, top, height }} />}
      {on.y && <div className="center-guide down" style={{ left, top: top + height / 2, width }} />}
    </>
  );
}

/** A ruler's marks, from its start to its end: where they are, what they say, and whether they say it. */
export function rulerTicks(origin: number, length: number, scale: number, minor: number, major: number) {
  const out: { pos: number; v: number; label: boolean }[] = [];
  // A ruler that starts at 0 starts at 0, not at the -0 that rounding up gives, which is written "-0".
  const from = Math.ceil((RULER - origin) / scale / minor) * minor || 0;
  const to = (length - origin) / scale;
  for (let v = from; v <= to; v += minor) out.push({ pos: origin + v * scale, v, label: v % major === 0 });
  return out;
}

export function Rulers({ left, top, scale, width, height }: { left: number; top: number; scale: number; width: number; height: number }) {
  const minor = 50 * scale >= 6 ? 50 : 100;
  const major = 500 * scale >= 60 ? 500 : 1000;
  const ticks = (origin: number, length: number) => rulerTicks(origin, length, scale, minor, major);
  return (
    <>
      <svg className="ruler ruler-top" width={width} height={RULER}>
        {ticks(left, width).map((t) => (
          <g key={t.v}>
            <line x1={t.pos} x2={t.pos} y1={t.label ? 4 : RULER - 5} y2={RULER} />
            {t.label && (
              <text x={t.pos + 3} y={11}>
                {t.v.toLocaleString()}
              </text>
            )}
          </g>
        ))}
      </svg>
      <svg className="ruler ruler-left" width={RULER} height={height}>
        {ticks(top, height).map((t) => (
          <g key={t.v}>
            <line y1={t.pos} y2={t.pos} x1={t.label ? 4 : RULER - 5} x2={RULER} />
            {t.label && (
              <text transform={`translate(11 ${t.pos + 3}) rotate(-90)`} textAnchor="end">
                {t.v.toLocaleString()}
              </text>
            )}
          </g>
        ))}
      </svg>
      <div className="ruler-corner" />
    </>
  );
}

/** The slide text's own weight and slant: a word is bold or italic over them. */
const baseOf = (theme: Theme): BaseStyle => ({ weight: theme.fontWeight, italic: theme.italic });

/** Italic or Underline can't be put on words in text that's all italic or underlined already (the Text tab's, for the whole text). */
const markAllowed = (theme: Theme, mark: Mark) => (mark !== 'i' || !theme.italic) && (mark !== 'u' || !theme.underline);

/** ⌘B, ⌘I, ⌘U and ⌘Z for formatting, and Enter, in a slide text editor. */
function richEditKeyDown(e: React.KeyboardEvent<HTMLElement>, theme: Theme) {
  // The words' own Undo and Redo, not the presentation's (src/richText.ts).
  if (undoKeyDown(e)) return;
  const mod = e.metaKey || e.ctrlKey;
  const mark = ({ b: 'b', i: 'i', u: 'u' } as const)[e.key.toLowerCase()];
  if (mark && mod && !e.altKey && !e.shiftKey) {
    e.preventDefault();
    if (markAllowed(theme, mark)) applyMark(e.currentTarget, mark, baseOf(theme));
  } else if (e.key === 'Enter' && !mod && !e.altKey) {
    // A line break (<br>), not a new block, so the lines come back as they were typed.
    e.preventDefault();
    oneStep(e.currentTarget, () => document.execCommand('insertLineBreak'));
  }
}

/** The slide text editor words are being dragged out of: dropped back into it, they move rather than copy. */
let dragSource: HTMLElement | null = null;
const dragWords = {
  onDragStart: (e: React.DragEvent<HTMLElement>) => void (dragSource = e.currentTarget),
  onDragEnd: () => void (dragSource = null),
};

/** Pasted or dropped text comes in as words only: their formatting is set here, with B, I and U. */
function pastePlain(e: React.ClipboardEvent<HTMLElement> | React.DragEvent<HTMLElement>) {
  const data = 'clipboardData' in e ? e.clipboardData : e.dataTransfer;
  const text = data?.getData('text/plain');
  e.preventDefault();
  if (!text) return;
  const root = e.currentTarget;
  const sel = window.getSelection();
  const at = 'dataTransfer' in e ? caretRangeAt(e.clientX, e.clientY) : null;
  // Dragged within the editor, the words leave where they were (the drop point moves along with the rest).
  const from = 'dataTransfer' in e && dragSource === root && sel?.rangeCount ? sel.getRangeAt(0) : null;
  if (from && at && from.isPointInRange(at.startContainer, at.startOffset)) return;
  oneStep(root, () => {
    if (from && !from.collapsed) document.execCommand('delete');
    if (at && sel) {
      sel.removeAllRanges();
      sel.addRange(at);
    }
    document.execCommand('insertText', false, newlines(text));
  });
}

/** The slide text editor the selection is in. */
const activeEditor = () => {
  const node = window.getSelection()?.anchorNode;
  const el = node && (node.nodeType === 1 ? (node as Element) : node.parentElement);
  return el?.closest<HTMLElement>('.text-editing') ?? null;
};

/** Bold, Italic and Underline for the words selected in a slide's text editor, lit as the selection is. */
export function FormatButtons({ theme }: { theme: Theme }) {
  const [on, setOn] = useState<Record<Mark, boolean>>({ b: false, i: false, u: false });
  const base = baseOf(theme);
  const update = () => {
    const editor = activeEditor();
    setOn((editor && formatAtSelection(editor, base)) || { b: false, i: false, u: false });
  };
  useEffect(() => {
    update();
    document.addEventListener('selectionchange', update);
    return () => document.removeEventListener('selectionchange', update);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base.weight, base.italic]);
  const buttons: { mark: Mark; glyph: string; label: string; key: string }[] = [
    { mark: 'b', glyph: 'B', label: 'Bold', key: 'B' },
    { mark: 'i', glyph: 'I', label: 'Italic', key: 'I' },
    { mark: 'u', glyph: 'U', label: 'Underline', key: 'U' },
  ];
  return (
    <>
      {buttons.map(({ mark, glyph, label, key }) => {
        const allowed = markAllowed(theme, mark);
        return (
          <button
            key={mark}
            type="button"
            className={`format-button format-${mark} ${allowed && on[mark] ? 'active' : ''}`}
            disabled={!allowed}
            title={
              allowed
                ? `${label} the selected words (${shortcut(key)})`
                : `The text is all ${mark === 'i' ? 'italic' : 'underlined'} already (Text tab)`
            }
            aria-label={label}
            aria-pressed={allowed && on[mark]}
            // Keeps the words selected in the editor (a click would otherwise take the focus).
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const editor = activeEditor();
              if (editor) applyMark(editor, mark, base);
              update();
            }}
          >
            <span className="ft-glyph">{glyph}</span>
          </button>
        );
      })}
    </>
  );
}

/** Editing directly on the slide, styled exactly like the rendered text, with bold, italic and underlined words. */
function TextEditor({
  theme,
  fontSize,
  initial,
  caretAt,
  onTyping,
  onSave,
  onDone,
}: {
  theme: Theme;
  fontSize: number;
  initial: string;
  /** Where it was double-clicked: the caret goes there. Without it (Enter, the T button), all the text is selected. */
  caretAt: { x: number; y: number } | null;
  /** The words so far, as they're typed. */
  onTyping: (text: string) => void;
  /** The words so far, when Lumen goes to the background while they're being typed. */
  onSave: (text: string) => void;
  onDone: (text: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const cancelled = useRef(false);
  // The words before editing, for Escape: `initial` follows the slide, and the words are saved as they go meanwhile.
  const before = useRef(initial);
  // Taken away without a blur (a menu command opening another slide, or Show), the words typed are
  // kept: on the slide editing started on (`onSave` as it was then), unless they're already there.
  const finished = useRef(false);
  const touched = useRef(false);
  const saved = useRef(initial);
  const keep = useRef(onSave);
  useEffect(() => {
    const el = ref.current;
    return () => {
      if (!el || finished.current || cancelled.current || !touched.current) return;
      const text = richFromDom(el, baseOf(theme));
      if (text !== saved.current) keep.current(text);
      endTyping();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() =>
    savesTyping(ref.current, () => {
      if (!ref.current || cancelled.current || !touched.current) return;
      saved.current = richFromDom(ref.current, baseOf(theme));
      onSave(saved.current);
    }),
  );
  const spellcheck = useStore((s) => s.settings.spellcheck !== false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.innerHTML = richToHtml(initial);
    trackEditor(el, baseOf(theme));
    el.focus();
    let range = caretAt ? caretRangeAt(caretAt.x, caretAt.y) : null;
    if (range && !el.contains(range.startContainer)) range = null;
    if (!range) {
      range = document.createRange();
      range.selectNodeContents(el);
      if (caretAt) range.collapse(false);
    }
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Once, when editing starts: a change to the slide meanwhile mustn't wipe what's typed.
  return (
    <div className="slide-box" style={slideBoxStyle(theme)}>
      <div
        ref={ref}
        className="slide-content text-editing"
        contentEditable
        suppressContentEditableWarning
        spellCheck={spellcheck}
        style={slideTextStyle(theme, fontSize)}
        onBlur={(e) => {
          const text = cancelled.current || !ref.current ? before.current : richFromDom(ref.current, baseOf(theme));
          // Switching to another app keeps the editing (and the caret) for coming back, and so does a menu (More's
          // Edit ▸ Paste works on these words) or a window (Settings), which give the focus back; the words are kept meanwhile.
          const over = e.relatedTarget instanceof Element && !!e.relatedTarget.closest('.context-menu, .dialog-backdrop');
          if (!cancelled.current && (over || !document.hasFocus())) {
            saved.current = text;
            onSave(text);
          } else {
            finished.current = true;
            onDone(text);
            endTyping(cancelled.current);
          }
        }}
        onInput={(e) => {
          touched.current = true;
          onTyping(richFromDom(e.currentTarget, baseOf(theme)));
        }}
        onPaste={pastePlain}
        onDrop={pastePlain}
        {...dragWords}
        onKeyDown={(e) => {
          e.stopPropagation();
          richEditKeyDown(e, theme);
          if (e.key === 'Escape') {
            cancelled.current = true;
            ref.current?.blur();
          }
        }}
      />
    </div>
  );
}

const QUICK_W = 720;

/**
 * Quick Edit, as in ProPresenter: the slide, larger, with its text to type in place, without
 * leaving Show. The words go on the slide as they're typed (one step for Undo), shrinking to
 * fit as the slide's do. Escape or a click elsewhere closes it.
 */
export function QuickEdit({ presentationId, slideId }: { presentationId: string; slideId: string }) {
  const p = useStore((s) => s.presentations[presentationId]);
  const slide = p ? findSlide(p, slideId)?.slide : undefined;
  const base = useBaseTheme(p!);
  const editorRef = useRef<HTMLDivElement>(null);
  // The size the slide's words are shown at (the slide is drawn underneath, hidden), for those being typed.
  const [size, setSize] = useState<number | null>(null);
  const theme = p && slide ? slideTheme(base, p, slide) : null;
  const scale = QUICK_W / CANVAS_W;

  // Start with the slide's words, the caret at the end (after the menu it opens from has given the focus back).
  useEffect(() => {
    const el = editorRef.current;
    if (!el || !slide) return;
    el.innerHTML = richToHtml(slide.text);
    if (theme) trackEditor(el, baseOf(theme));
    const t = window.setTimeout(() => {
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    }, 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!p || !slide || !theme) return null;
  return (
    <div
      className="quick-edit"
      onKeyDown={(e) => e.key === 'Escape' && e.currentTarget.closest<HTMLElement>('.floating-popup') && closePopup()}
    >
      <div className="quick-edit-slide" style={{ width: QUICK_W, height: (CANVAS_H * QUICK_W) / CANVAS_W }}>
        <div className="edit-slide-inner" style={{ width: CANVAS_W, height: CANVAS_H, transform: `scale(${scale})` }}>
          <div className="fill checker" />
          <SlideBackdrop slide={slide} theme={theme} />
          <div className="fill" style={{ visibility: 'hidden' }}>
            <SlideText text={slide.text} caption={slide.caption} theme={theme} onSize={setSize} />
          </div>
          <div className="slide-box" style={slideBoxStyle(theme)}>
            <div
              ref={editorRef}
              className="slide-content text-editing"
              contentEditable
              suppressContentEditableWarning
              spellCheck={useStore.getState().settings.spellcheck !== false}
              style={slideTextStyle(theme, size ?? theme.fontSize)}
              onInput={(e) =>
                useStore.getState().updateSlide(presentationId, slideId, { text: richFromDom(e.currentTarget, baseOf(theme)) })
              }
              onPaste={pastePlain}
              onDrop={pastePlain}
              {...dragWords}
              onKeyDown={(e) => {
                e.stopPropagation();
                richEditKeyDown(e, theme);
              }}
            />
          </div>
        </div>
      </div>
      <div className="quick-edit-bar">
        <div className="format-buttons">
          <FormatButtons theme={theme} />
        </div>
        <span className="muted small-print">Typing changes the slide (also on screen, if it’s live).</span>
        <button className="btn" onClick={closePopup}>
          Done
        </button>
      </div>
    </div>
  );
}

function MediaChoice({ item, onPick }: { item: MediaItem; onPick: () => void }) {
  return (
    <button className="media-choice" onClick={onPick} title={item.name}>
      <MediaThumb mediaId={item.id} />
      <span>{item.name}</span>
    </button>
  );
}

function BackgroundPicker({
  kind,
  presentationId,
  slide,
  onDone,
}: {
  kind: 'image' | 'video' | 'color';
  presentationId: string;
  slide: Slide;
  onDone: () => void;
}) {
  const media = useStore(useShallow((s) => s.media.filter((m) => m.kind === kind)));
  const s = useStore.getState();
  const set = (background: ThemeBackground | undefined) => {
    s.updateSlide(presentationId, slide.id, { background });
    if (kind !== 'color') onDone();
  };
  return (
    <div className="bg-picker">
      <div className="pop-title">{kind === 'color' ? 'Slide background color' : `Slide background ${kind}`}</div>
      {kind === 'color' ? (
        <label className="pop-row">
          <input
            type="color"
            value={slide.background?.type === 'color' ? slide.background.color : '#202124'}
            onChange={(e) => set({ type: 'color', color: e.target.value, color2: e.target.value })}
          />
          <span className="muted">Pick a color for this slide</span>
        </label>
      ) : media.length ? (
        <div className="media-choices">
          {media.map((m) => (
            <MediaChoice key={m.id} item={m} onPick={() => set({ type: 'media', mediaId: m.id, color: '#000000', color2: '#000000' })} />
          ))}
        </div>
      ) : (
        <p className="pop-empty">Import {kind === 'image' ? 'images' : 'videos'} in the Media bin (Show mode) first.</p>
      )}
      <div className="pop-foot">
        <button className="btn small" disabled={!slide.background} onClick={() => set(undefined)}>
          Use theme background
        </button>
      </div>
    </div>
  );
}

function EditCanvas({
  presentation: p,
  slide,
  shownAt,
}: {
  presentation: Presentation;
  slide: Slide | null;
  /** Set to the size the slide's words are shown at. */
  shownAt: RefObject<number>;
}) {
  const group = slide ? findSlide(p, slide.id)?.group : undefined;
  const areaRef = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ w: 0, h: 0 });
  const [editing, setEditing] = useState(false);
  /** The words typed so far, while they're being edited: the slide underneath, hidden, has them too, to fit them to their box. */
  const [typed, setTyped] = useState<string | null>(null);
  /** The size the slide's words are shown at, which those being typed have too: it follows the Text tab, and the typing. */
  const [size, setSize] = useState<number | null>(null);
  const onSize = useCallback(
    (px: number) => {
      setSize(px);
      shownAt.current = px;
    },
    [shownAt],
  );
  const [draft, setDraft] = useState<Theme['inset'] | null>(null);
  const [picker, setPicker] = useState<'image' | 'video' | 'color' | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const selected = useStore((s) => s.editTextSelected);
  const base = useBaseTheme(p);
  const s = useStore.getState();
  const theme = slideTheme(base, p, slide ?? undefined);
  const shown = draft ? { ...theme, inset: draft } : theme;

  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const update = () => setArea({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    setEditing(false);
    setDraft(null);
    setPicker(null);
  }, [slide?.id]);

  // The text box selected without a click on it (a new slide, the Objects list): the keys go to it,
  // so Enter edits it rather than pressing the button that added the slide again.
  useEffect(() => {
    const active = document.activeElement;
    if (!selected || !slide || (active && active !== document.body && (isTypingTarget(active) || areaRef.current?.contains(active))))
      return;
    areaRef.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, slide?.id]);

  const innerW = area.w - RULER;
  const innerH = area.h - RULER;
  const scale = Math.max(0.05, Math.min((innerW - PAD * 2) / CANVAS_W, (innerH - TOOLBAR_SPACE - PAD) / CANVAS_H));
  const cw = CANVAS_W * scale;
  const ch = CANVAS_H * scale;
  const left = RULER + (innerW - cw) / 2;
  const top = RULER + TOOLBAR_SPACE + Math.max(0, (innerH - TOOLBAR_SPACE - PAD - ch) / 2);
  const inset = shown.inset;
  const box = {
    left: left + (inset.left / 100) * cw,
    top: top + (inset.top / 100) * ch,
    width: ((100 - inset.left - inset.right) / 100) * cw,
    height: ((100 - inset.top - inset.bottom) / 100) * ch,
  };

  const commitInset = (next: Theme['inset']) => slide && s.updateSlide(p.id, slide.id, { style: { ...slide.style, inset: next } });
  const center = () => commitInset(centerInset(theme.inset));

  // Where a double-click started the editing, for the caret.
  const [caretAt, setCaretAt] = useState<{ x: number; y: number } | null>(null);
  const startEditing = (at?: { x: number; y: number }) => {
    if (!slide) return;
    setCaretAt(at ?? null);
    setTyped(null);
    s.setUI({ editTextSelected: true });
    setEditing(true);
  };

  const startDrag = (e: ReactPointerEvent, handle: Handle) => {
    if (!slide || editing || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    areaRef.current?.focus();
    s.setUI({ editTextSelected: true });
    const start = { x: e.clientX, y: e.clientY, inset: { ...theme.inset } };
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - start.x) + Math.abs(ev.clientY - start.y) < 3) return;
      moved = true;
      const next = adjustInset(start.inset, handle, ((ev.clientX - start.x) / cw) * 100, ((ev.clientY - start.y) / ch) * 100);
      // Moving, it snaps to the middle of the slide (⌘ or Ctrl to move freely).
      const free = handle !== 'move' || ev.metaKey || ev.ctrlKey;
      setDraft(free ? next : rectInset(snapToCenter(insetRect(next), 100, 100, { x: (SNAP_PX / cw) * 100, y: (SNAP_PX / ch) * 100 })));
    };
    followPointer(onMove, () => {
      if (moved && draftRef.current) commitInset(draftRef.current);
      setDraft(null);
    });
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!slide || editing || !selected) return;
    const step = e.shiftKey ? 10 : 1;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = moves[e.key];
    if (move) {
      e.preventDefault();
      commitInset(adjustInset(theme.inset, 'move', (move[0] / CANVAS_W) * 100, (move[1] / CANVAS_H) * 100));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      startEditing();
    } else if (e.key === 'Escape') {
      s.setUI({ editTextSelected: false });
    }
  };

  // Linked Text: the box shows what it's linked to, ticking with the Timers tab and the live video.
  const timer = useStore((st) => st.timer);
  const videoClock = useVideoClock();
  const linkedWords = (sl: Slide) => {
    const seq = getSequence(p);
    const at = seq.findIndex((e) => e.slide.id === sl.id);
    return linkedText(shown.linkedTo, { title: p.title, group: seq[at]?.group.name ?? '', next: seq[at + 1]?.slide.text ?? '' });
  };

  return (
    <div
      ref={areaRef}
      className="edit-area"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={(e) => {
        if (!(e.target as HTMLElement).closest('.element-frame, .float-toolbar')) s.setUI({ editTextSelected: false });
      }}
    >
      {area.w > 0 && <Rulers left={left} top={top} scale={scale} width={area.w} height={area.h} />}
      <div className="float-toolbar" style={{ left: RULER + innerW / 2 }}>
        {editing && theme ? (
          <FormatButtons theme={theme} />
        ) : (
          <button title="Edit text (Enter)" disabled={!slide} onClick={() => startEditing()}>
            <span className="ft-glyph">T</span>
          </button>
        )}
        <button title="Center the text box on the slide" disabled={!slide} onClick={center}>
          <Icon name="center" size={18} />
        </button>
        {(['image', 'video', 'color'] as const).map((kind) => (
          <div key={kind} className="popover-anchor">
            <button
              title={kind === 'color' ? 'Slide background color' : `Slide background ${kind}`}
              disabled={!slide}
              className={picker === kind ? 'active' : ''}
              onClick={() => setPicker(picker === kind ? null : kind)}
            >
              <Icon name={kind === 'color' ? 'fill' : kind} size={18} />
            </button>
            {slide && (
              <Popover open={picker === kind} onClose={() => setPicker(null)} align="center" className="picker-pop">
                <BackgroundPicker kind={kind} presentationId={p.id} slide={slide} onDone={() => setPicker(null)} />
              </Popover>
            )}
          </div>
        ))}
      </div>
      {slide ? (
        <>
          <div className="edit-slide" style={{ left, top, width: cw, height: ch }}>
            <div className="edit-slide-inner" style={{ width: CANVAS_W, height: CANVAS_H, transform: `scale(${scale})` }}>
              <div className="fill" style={{ background: '#202124' }} />
              <SlideBackdrop slide={slide} theme={theme} />
              <div className="fill" style={{ visibility: editing ? 'hidden' : 'visible' }}>
                <LinkedTimers.Provider value={{ timer, videoClock }}>
                  <SlideText
                    text={editing ? (typed ?? slide.text) : shown.linked ? linkedWords(slide) : slide.text}
                    caption={slide.caption}
                    theme={shown}
                    onSize={onSize}
                  />
                </LinkedTimers.Provider>
              </div>
              {editing && (
                <TextEditor
                  theme={theme}
                  fontSize={size ?? theme.fontSize}
                  initial={slide.text}
                  caretAt={caretAt}
                  onTyping={(text) => {
                    setTyped(text);
                    keepTyping({ field: 'slide', presentation: p.id, slide: slide.id, before: slide.text, text });
                  }}
                  onSave={(text) => text !== slide.text && s.updateSlide(p.id, slide.id, { text })}
                  onDone={(text) => {
                    setEditing(false);
                    if (text !== slide.text) s.updateSlide(p.id, slide.id, { text });
                  }}
                />
              )}
            </div>
          </div>
          {!editing && (
            <div
              className={`element-frame ${selected ? 'selected' : ''}`}
              style={box}
              onPointerDown={(e) => startDrag(e, 'move')}
              onDoubleClick={(e) => startEditing({ x: e.clientX, y: e.clientY })}
              onContextMenu={(e) => {
                s.setUI({ editTextSelected: true });
                if (group)
                  openContextMenu(
                    e,
                    canvasMenu(p, slide, group, () => startEditing(), center),
                  );
              }}
              title="Drag to move · Double-click to edit text · Right-click for more"
            >
              {!slide.text && <span className="element-placeholder">Double-click to add text</span>}
              {selected && HANDLES.map((h) => <span key={h} className={`handle ${h}`} onPointerDown={(e) => startDrag(e, h)} />)}
            </div>
          )}
          {draft && <CenterGuides box={insetRect(draft)} left={left} top={top} width={cw} height={ch} />}
          {draft && (
            <div className="drag-readout" style={{ left: box.left, top: box.top + box.height + 6 }}>
              {Math.round((inset.left / 100) * CANVAS_W)}, {Math.round((inset.top / 100) * CANVAS_H)} ·{' '}
              {Math.round((box.width / cw) * CANVAS_W)} × {Math.round((box.height / ch) * CANVAS_H)}
            </div>
          )}
        </>
      ) : (
        <div className="edit-slide empty" style={{ left, top, width: cw, height: ch }}>
          <span>No slide selected</span>
        </div>
      )}
    </div>
  );
}

// ---- Right: inspector ----------------------------------------------------

type InspectorTab = 'presentation' | 'slide' | 'text';
const TAB_LABELS: Record<InspectorTab, string> = { presentation: 'Presentation', slide: 'Slide', text: 'Text' };

export function Inspector({
  presentation: p,
  slide,
  group,
  tabs = ['presentation', 'slide', 'text'],
  footer,
  shownAt,
}: {
  presentation: Presentation;
  slide?: Slide;
  group?: Group;
  tabs?: InspectorTab[];
  footer?: ReactNode;
  /** For the Text tab (src/components/TextTab.tsx). */
  shownAt?: RefObject<number>;
}) {
  const textSelected = useStore((s) => s.editTextSelected);
  const [tab, setTab] = useState<InspectorTab>(tabs[0]);
  const hasTextTab = tabs.includes('text');

  // Selecting the text element on the canvas brings up its formatting, as in ProPresenter.
  useEffect(() => {
    if (textSelected && hasTextTab) setTab('text');
  }, [textSelected, hasTextTab]);

  return (
    <aside className="inspector">
      <div className="inspector-tabs">
        {tabs.map((t) => (
          <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
            {TAB_LABELS[t]}
          </button>
        ))}
      </div>
      <div className="inspector-body">
        {tab === 'presentation' && <PresentationTab presentation={p} />}
        {tab === 'slide' &&
          (slide && group ? <SlideTab presentation={p} slide={slide} group={group} /> : <p className="insp-empty">Select a slide.</p>)}
        {tab === 'text' &&
          (slide ? <TextTab presentation={p} slide={slide} shownAt={shownAt} /> : <p className="insp-empty">Select a slide.</p>)}
        {footer}
      </div>
    </aside>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="insp-row">
      <span className="insp-label">{label}</span>
      <span className="insp-control">{children}</span>
    </label>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="switch" title={label}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      <span />
    </label>
  );
}

export function PresentationTab({ presentation: p }: { presentation: Presentation }) {
  const themes = useStore((s) => s.themes);
  const s = useStore.getState();
  const update = (patch: Partial<Presentation>) => s.updatePresentation(p.id, patch);
  const text = (key: 'title' | 'artist' | 'author' | 'album' | 'publisher' | 'year' | 'ccli' | 'copyright', label: string) => (
    <Field label={label}>
      {/* A title left blank goes back to what it was. */}
      {key === 'title' ? (
        <NameInput value={p.title} onChange={(title) => update({ title })} />
      ) : (
        <input value={p[key] ?? ''} onChange={(e) => update({ [key]: e.target.value })} />
      )}
    </Field>
  );
  return (
    <>
      <section className="insp-section">
        <Field label="Theme">
          <select value={p.themeId ?? ''} onChange={(e) => update({ themeId: e.target.value || undefined })}>
            <option value="">Default</option>
            {themes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <button className="btn small" onClick={() => s.setUI({ editingThemeId: resolveTheme(s, p).id })}>
            Edit
          </button>
        </Field>
        <Field label="Library">
          <select value={p.category} onChange={(e) => update({ category: e.target.value as Category })}>
            <LibraryOptions />
          </select>
        </Field>
        <Field label="Background">
          <span className="pair">
            <select
              value={!p.background ? 'theme' : p.background.type === 'none' ? 'none' : 'own'}
              onChange={(e) =>
                update({
                  background:
                    e.target.value === 'theme'
                      ? undefined
                      : e.target.value === 'none'
                        ? { type: 'none', color: '#000000', color2: '#000000' }
                        : { type: 'color', color: '#000000', color2: '#000000' },
                })
              }
              aria-label="Presentation background"
            >
              <option value="none">None (transparent)</option>
              <option value="own">Color</option>
              <option value="theme">Theme’s</option>
            </select>
            {p.background && p.background.type !== 'none' && (
              <input
                type="color"
                value={p.background.color}
                onChange={(e) => update({ background: { type: 'color', color: e.target.value, color2: e.target.value } })}
                aria-label="Background color"
              />
            )}
          </span>
        </Field>
        <Field label="Size">
          <input value="1920 × 1080" disabled />
        </Field>
      </section>
      <section className="insp-section">
        <div className="insp-heading">Plays On</div>
        <Field label="Layer">
          <select value={p.destination ?? ''} onChange={(e) => update({ destination: e.target.value ? 'announcements' : undefined })}>
            <option value="">Slides</option>
            <option value="announcements">Announcements</option>
          </select>
        </Field>
        <p className="small-print muted">
          {p.destination
            ? 'Its slides show on the Announcements layer, over whatever slides are up, with their own backgrounds.'
            : 'Its slides show on the slide layer.'}
        </p>
        {/* Not a <label> (Field): a click on its words mustn't turn auto-advance on or off. */}
        <div className="insp-row">
          <span className="insp-label">Advance</span>
          <span className="insp-control">
            <span className="pair">
              <label className="check-row inline">
                <input
                  type="checkbox"
                  checked={!!p.autoAdvance}
                  onChange={(e) => update({ autoAdvance: e.target.checked ? { seconds: 8, loop: true } : undefined })}
                />
                Every
              </label>
              <NumberField
                className="num-small"
                min={1}
                max={600}
                disabled={!p.autoAdvance}
                value={p.autoAdvance?.seconds ?? 8}
                onChange={(seconds) => p.autoAdvance && update({ autoAdvance: { ...p.autoAdvance, seconds } })}
                aria-label="Seconds per slide"
              />
              <span className="muted">s</span>
              <label className="check-row inline">
                <input
                  type="checkbox"
                  disabled={!p.autoAdvance}
                  checked={!!p.autoAdvance?.loop}
                  onChange={(e) => p.autoAdvance && update({ autoAdvance: { ...p.autoAdvance, loop: e.target.checked } })}
                />
                Loop
              </label>
            </span>
          </span>
        </div>
      </section>
      <section className="insp-section">
        <div className="insp-heading">Transition</div>
        <TransitionButton target={{ presentationId: p.id, scope: 'presentation' }} className="insp-wide" />
        <p className="small-print muted">For every slide that doesn't have its own. Right-click a slide to give it one.</p>
      </section>
      <section className="insp-section">
        <div className="insp-heading">
          Copyright
          <span className="insp-heading-aside">
            Show On Screen
            <Switch checked={!!p.showCopyright} onChange={(v) => update({ showCopyright: v })} label="Show copyright on screen" />
          </span>
        </div>
        {text('title', 'Title')}
        {text('artist', 'Artist')}
        {text('author', 'Author')}
        {text('album', 'Album')}
        {text('publisher', 'Publisher')}
        {text('year', 'Year')}
        {text('ccli', 'CCLI #')}
        {text('copyright', 'Copyright')}
        <p className="small-print muted">Shown at the bottom of the first and last slides. Set your CCLI license number in Settings.</p>
      </section>
    </>
  );
}

const labelKey = (l?: { name: string; color: string }) => (l ? `${l.name}\u0000${l.color}` : '');

function ColorSwatches({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return (
    <span className="swatches">
      {LABEL_SWATCHES.map((c) => (
        <button
          key={c.color}
          className={`swatch ${value === c.color ? 'on' : ''}`}
          style={{ background: c.color }}
          onClick={() => onChange(c.color)}
          title={c.name}
          aria-label={c.name}
        />
      ))}
      <ColorButton value={value} onChange={onChange} label="Any color…" />
    </span>
  );
}

/** The slide's group (choosing one starts that group at this slide) and the group's name and color. */
function GroupSection({ presentation: p, slide, group }: { presentation: Presentation; slide: Slide; group: Group }) {
  const presets = useStore((s) => groupPresets(s.settings));
  const s = useStore.getState();
  const first = group.slides[0]?.id === slide.id;
  const known = presets.some((g) => g.name === group.name);
  const entries: MenuEntry[] = [
    { type: 'item', value: '\u0000ungroup', label: 'Ungroup', disabled: !canUngroup(p, slide.id), checked: false },
    { type: 'separator' },
    ...(known
      ? []
      : [{ type: 'item' as const, value: '', label: group.name || UNNAMED_GROUP, swatch: group.color }, { type: 'separator' as const }]),
    ...presets.map((g) => ({ type: 'item' as const, value: g.name, label: g.name, swatch: g.color })),
    { type: 'separator' },
    { type: 'item', value: '\u0000new', label: 'New Group…' },
    { type: 'item', value: '\u0000edit', label: 'Edit Groups…' },
  ];
  const pick = (v: string) => {
    if (v === '\u0000ungroup') return s.ungroup(p.id, slide.id);
    if (v === '\u0000edit') return s.setUI({ dialog: 'labels' });
    if (v === '\u0000new') {
      const anchor = document.activeElement;
      if (anchor)
        openPopupBelow(
          anchor,
          <NamePopup
            title="New Group"
            initial={{ name: '', color: newGroupColor('') }}
            action="Create"
            suggestColor={newGroupColor}
            onSave={(g) => s.assignGroup(p.id, slide.id, g)}
          />,
        );
      return;
    }
    const preset = presets.find((g) => g.name === v);
    if (preset) s.assignGroup(p.id, slide.id, preset);
  };
  return (
    <section className="insp-section">
      <div className="insp-heading">Group</div>
      <Field label="Slide's group">
        <MenuSelect label="Slide's group" value={known ? group.name : ''} entries={entries} onChange={pick} />
      </Field>
      {!first && (
        <p className="small-print muted">
          Choosing a group starts it at this slide; the slides after it in “{group.name || UNNAMED_GROUP}” move with it.
        </p>
      )}
      <Field label="Name">
        <input value={group.name} onChange={(e) => s.updateGroup(p.id, group.id, { name: e.target.value })} />
      </Field>
      <Field label="Color">
        <ColorSwatches value={group.color} onChange={(color) => s.updateGroup(p.id, group.id, { color })} />
      </Field>
    </section>
  );
}

/** The slide's media cue: an image or video that starts on the Media layer when the slide is shown. */
function MediaCueSection({ presentation: p, slide }: { presentation: Presentation; slide: Slide }) {
  const media = useStore(useShallow((s) => s.media.filter((m) => m.kind !== 'audio')));
  const s = useStore.getState();
  const entries: MenuEntry[] = [
    { type: 'item', value: '', label: 'None' },
    { type: 'separator' },
    ...media.map((m) => ({ type: 'item' as const, value: m.id, label: m.name, detail: m.kind === 'video' ? 'Video' : 'Image' })),
  ];
  return (
    <section className="insp-section">
      <div className="insp-heading">Media</div>
      <Field label="Plays">
        <MenuSelect
          label="Slide media"
          value={slide.media ?? ''}
          entries={entries}
          onChange={(v) => s.updateSlide(p.id, slide.id, { media: v || undefined })}
        />
      </Field>
      <p className="small-print muted">
        {slide.media
          ? 'Starts on the Media layer when this slide is shown, and keeps playing until other media or a clear.'
          : 'Drag an image or video from the media bin onto a slide to play it when the slide is shown.'}
      </p>
    </section>
  );
}

/** A colored label on the slide's thumbnail, from the presets or made up. */
function LabelSection({ presentation: p, slide }: { presentation: Presentation; slide: Slide }) {
  const presets = useStore((s) => labelPresets(s.settings));
  const s = useStore.getState();
  const set = (label: Slide['label']) => s.setSlideLabel(p.id, slide.id, label);
  // Then the presentation's other labels (this slide's own among them).
  const own = presentationLabels(p, presets);
  const item = (l: ColorLabel) => ({ type: 'item' as const, value: labelKey(l), label: l.name, swatch: l.color });
  const entries: MenuEntry[] = [
    { type: 'item', value: '', label: 'None' },
    { type: 'separator' },
    ...presets.map(item),
    ...(own.length ? [{ type: 'separator' as const }, ...own.map(item)] : []),
    { type: 'separator' },
    { type: 'item', value: '\u0000edit', label: 'Edit Labels…' },
  ];
  return (
    <section className="insp-section">
      <div className="insp-heading">Label</div>
      <Field label="Label">
        <MenuSelect
          label="Slide label"
          value={labelKey(slide.label)}
          entries={entries}
          onChange={(v) => {
            if (v === '\u0000edit') editGroupsAndLabels('labels');
            else set([...presets, ...own].find((l) => labelKey(l) === v) ?? (v ? slide.label : undefined));
          }}
        />
      </Field>
      {slide.label && (
        <>
          <Field label="Text">
            <input value={slide.label.name} onChange={(e) => set({ ...slide.label!, name: e.target.value })} />
          </Field>
          <Field label="Color">
            <ColorSwatches value={slide.label.color} onChange={(color) => set({ ...slide.label!, color })} />
          </Field>
        </>
      )}
    </section>
  );
}

export function SlideTab({ presentation: p, slide, group }: { presentation: Presentation; slide: Slide; group: Group }) {
  const media = useStore(useShallow((s) => s.media.filter((m) => m.kind !== 'audio')));
  const base = useBaseTheme(p);
  const s = useStore.getState();
  const updateSlide = (patch: Partial<Slide>) => s.updateSlide(p.id, slide.id, patch);
  const bg = slide.background;
  const setBg = (patch: Partial<ThemeBackground>) => bg && updateSlide({ background: { ...bg, ...patch } });

  return (
    <>
      <GroupSection presentation={p} slide={slide} group={group} />
      <LabelSection presentation={p} slide={slide} />
      <MediaCueSection presentation={p} slide={slide} />
      <section className="insp-section">
        <div className="insp-heading">Transition</div>
        <TransitionButton target={{ presentationId: p.id, scope: { slideId: slide.id } }} className="insp-wide" />
        <p className="small-print muted">How this slide comes on screen.</p>
      </section>
      {!slide.source && (
        <section className="insp-section">
          <div className="insp-heading">
            Background
            <span className="insp-heading-aside">
              Override theme
              <Switch
                checked={!!bg}
                onChange={(on) =>
                  updateSlide({
                    background: on
                      ? (p.background ?? base.background).type === 'none'
                        ? { type: 'color', color: '#202124', color2: '#202124' }
                        : { ...(p.background ?? base.background) }
                      : undefined,
                  })
                }
                label="Override the theme background"
              />
            </span>
          </div>
          {bg ? (
            <>
              <Field label="Type">
                <select value={bg.type} onChange={(e) => setBg({ type: e.target.value as ThemeBackground['type'] })}>
                  <option value="none">None (transparent)</option>
                  <option value="color">Color</option>
                  <option value="gradient">Gradient</option>
                  <option value="media">Image / video</option>
                </select>
              </Field>
              {(bg.type === 'color' || bg.type === 'gradient') && (
                <Field label="Colors">
                  <span className="pair">
                    <input type="color" value={bg.color} onChange={(e) => setBg({ color: e.target.value })} />
                    {bg.type === 'gradient' && <input type="color" value={bg.color2} onChange={(e) => setBg({ color2: e.target.value })} />}
                  </span>
                </Field>
              )}
              {bg.type === 'media' && (
                <Field label="Media">
                  <select value={bg.mediaId ?? ''} onChange={(e) => setBg({ mediaId: e.target.value || undefined })}>
                    <option value="">Choose…</option>
                    {media.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
            </>
          ) : (
            <p className="small-print muted">This slide uses the theme background.</p>
          )}
        </section>
      )}
      <section className="insp-section">
        {!slide.source && (
          <>
            <div className="insp-heading">Caption</div>
            <input
              className="insp-wide"
              value={slide.caption ?? ''}
              placeholder="e.g. John 3:16"
              onChange={(e) => updateSlide({ caption: e.target.value || undefined })}
            />
          </>
        )}
        <div className="insp-heading">Stage notes</div>
        <textarea
          className="insp-wide"
          rows={3}
          value={slide.notes ?? ''}
          placeholder="Shown on the stage display only"
          onChange={(e) => updateSlide({ notes: e.target.value || undefined })}
        />
      </section>
      <div className="button-row">
        <button className="btn" onClick={() => s.openEditor(s.duplicateSlide(p.id, slide.id))}>
          Duplicate Slide
        </button>
        <button className="btn danger" onClick={() => deleteSlide(p.id, slide.id)}>
          Delete Slide
        </button>
      </div>
    </>
  );
}

/** Center: puts the box in the middle of the slide, across, down or both. */
export function CenterButtons({ onCenter }: { onCenter: (axis: 'both' | 'x' | 'y') => void }) {
  return (
    <div className="seg center-buttons">
      <button onClick={() => onCenter('both')} title="Center on the slide">
        <Icon name="center" size={14} /> Center
      </button>
      <button onClick={() => onCenter('x')} title="Center across (left to right)">
        Horizontally
      </button>
      <button onClick={() => onCenter('y')} title="Center down (top to bottom)">
        Vertically
      </button>
    </div>
  );
}
