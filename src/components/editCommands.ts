/**
 * The Edit menu, as in ProPresenter: Cut, Copy ▸ (Copy, Copy Text Style), Paste ▸ (Paste,
 * Paste and Match Style, Paste Text Style), Duplicate, Delete, Select All, Deselect All,
 * Search, Spelling and Grammar ▸ and Transformations ▸ (Undo and Redo are in history.ts).
 *
 * What a command does depends on where the focus is: in a text field, it works on the text;
 * in the library or a playlist, on the presentation or entry selected there; elsewhere, on the
 * selected slides. The desktop app's Edit menu, the More menu and the keys all come here, and
 * the desktop menu shows which commands can run.
 */
import { useEffect } from 'react';
import { canPasteMedia, clipboardMedia } from '../clipboardMedia';
import { undoBatch } from '../history';
import { notify } from '../notices';
import { oneStep } from '../richText';
import { useLibrarySelection, useMediaSelection, usePlaylistSelection } from '../selection';
import { useStore, type AppState } from '../store';
import { isSlideshow, slideWords } from '../slideshows';
import { TAB_NAMES, type Presentation, type SpecialTab } from '../types';
import { newlines, shortcutKey, typesCharacter } from '../util';
import { isVerseShown } from '../verseOfDay';
import { isAsking, onAskChange } from './Ask';
import type { ContextEntries } from './ContextMenu';
import {
  cutSlides,
  deleteLibrary,
  deleteMediaItems,
  deletePlaylist,
  deletePresentations,
  deleteSlides,
  removePlaylistItems,
} from './deleting';
import { readClipboard } from './fileCommands';
import { openSearch } from './toolbarState';
import { shortcut } from './ui';

export type EditCommand =
  | 'cut'
  | 'copy'
  | 'copy-style'
  | 'paste'
  | 'paste-plain'
  | 'paste-style'
  | 'duplicate'
  | 'delete'
  | 'select-all'
  | 'deselect-all'
  | 'search'
  | 'upper'
  | 'lower'
  | 'capitalize'
  | 'spell-check';

const COMMANDS = new Set<string>([
  'cut',
  'copy',
  'copy-style',
  'paste',
  'paste-plain',
  'paste-style',
  'duplicate',
  'delete',
  'select-all',
  'deselect-all',
  'search',
  'upper',
  'lower',
  'capitalize',
  'spell-check',
]);
export const isEditCommand = (id: string): id is EditCommand => COMMANDS.has(id);

const st = () => useStore.getState();

// ---- Text fields ------------------------------------------------------------------------------

type TextElement = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

const TEXT_INPUTS = new Set(['text', 'search', 'url', 'email', 'tel', 'password', 'number']);

/** The element if it's somewhere to type: a text input, a text area, or editable text. */
export function textField(el: Element | null): TextElement | null {
  if (el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLInputElement) return TEXT_INPUTS.has(el.type) ? el : null;
  if (el instanceof HTMLElement && el.isContentEditable) return el;
  return null;
}

const isInput = (el: TextElement): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

const canEdit = (el: TextElement) => (isInput(el) ? !el.readOnly && !el.disabled : el.isContentEditable);

/** Where the selection is in a field, to put it back after a menu took the focus. */
type SavedSelection = { start: number; end: number } | Range | null;

function saveSelection(el: TextElement): SavedSelection {
  if (isInput(el)) {
    // Number inputs have no selection.
    if (el.selectionStart === null || el.selectionEnd === null) return null;
    return { start: el.selectionStart, end: el.selectionEnd };
  }
  const sel = window.getSelection();
  return sel && sel.rangeCount && el.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
}

function restoreSelection(el: TextElement, saved: SavedSelection) {
  if (document.activeElement !== el) el.focus();
  if (!saved) return;
  if (saved instanceof Range) {
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(saved);
  } else if (isInput(el)) el.setSelectionRange(saved.start, saved.end);
}

function selectedText(el: TextElement): string {
  if (isInput(el)) {
    if (el.selectionStart === null || el.selectionEnd === null) return '';
    return el.value.slice(el.selectionStart, el.selectionEnd);
  }
  return window.getSelection()?.toString() ?? '';
}

async function writeClipboard(text: string) {
  try {
    const bridge = window.lumenDesktop;
    if (bridge) await bridge.writeClipboardText(text);
    else await navigator.clipboard.writeText(text);
  } catch {
    notify('Lumen couldn’t put that on the clipboard.', 'error');
  }
}

/** A change made as typing would, so the field's own Undo takes it back: a slide text editor's is Lumen's (src/richText.ts). */
const execute = (el: TextElement, command: 'insertText' | 'delete', text?: string) => {
  const change = () => void document.execCommand(command, false, text);
  if (isInput(el)) change();
  else oneStep(el, change);
};

/** Types text in place of the selection. */
const insertText = (el: TextElement, text: string) => execute(el, 'insertText', text);

/** Pastes text into a field: its line breaks as newlines, or in one line where a field has only that. */
const pasteText = (el: TextElement, text: string) =>
  insertText(el, el instanceof HTMLInputElement ? newlines(text).replace(/\n/g, ' ') : newlines(text));

const deleteSelection = (el: TextElement) => execute(el, 'delete');

/** The word around the caret, when nothing is selected (as macOS's Transformations do). */
function selectWordAtCaret(el: TextElement) {
  if (!isInput(el) || el.selectionStart === null || el.selectionStart !== el.selectionEnd) return;
  const at = el.selectionStart;
  const before = el.value.slice(0, at).match(/[\p{L}\p{M}\p{N}'’]*$/u)?.[0].length ?? 0;
  const after = el.value.slice(at).match(/^[\p{L}\p{M}\p{N}'’]*/u)?.[0].length ?? 0;
  el.setSelectionRange(at - before, at + after);
}

export const TRANSFORMS: Record<'upper' | 'lower' | 'capitalize', (text: string) => string> = {
  upper: (t) => t.toLocaleUpperCase(),
  lower: (t) => t.toLocaleLowerCase(),
  capitalize: (t) =>
    t
      .toLocaleLowerCase()
      .replace(/(^|[^\p{L}\p{M}\p{N}'’])(\p{L})/gu, (_, gap: string, letter: string) => gap + letter.toLocaleUpperCase()),
};

async function runOnText(cmd: EditCommand, el: TextElement, saved: SavedSelection) {
  restoreSelection(el, saved);
  switch (cmd) {
    case 'copy':
    case 'cut': {
      const text = selectedText(el);
      if (!text) return;
      await writeClipboard(text);
      if (cmd === 'cut' && canEdit(el)) {
        restoreSelection(el, saved);
        deleteSelection(el);
      }
      return;
    }
    case 'paste':
    case 'paste-plain': {
      const text = await readClipboard();
      // Words copied on an iPhone take a while to come: the field can be gone by then.
      if (!text || !el.isConnected || !canEdit(el)) return;
      // Reading the clipboard can take the focus away for a moment.
      restoreSelection(el, saved);
      pasteText(el, text);
      return;
    }
    case 'delete':
      if (selectedText(el) && canEdit(el)) deleteSelection(el);
      return;
    case 'select-all':
      if (isInput(el)) el.select();
      else document.execCommand('selectAll');
      return;
    case 'deselect-all':
      if (isInput(el)) el.setSelectionRange(el.selectionEnd ?? 0, el.selectionEnd ?? 0);
      else window.getSelection()?.collapseToEnd();
      return;
    case 'upper':
    case 'lower':
    case 'capitalize': {
      if (!canEdit(el)) return;
      selectWordAtCaret(el);
      const text = selectedText(el);
      if (!text) return;
      const start = isInput(el) ? el.selectionStart : null;
      const changed = TRANSFORMS[cmd](text);
      insertText(el, changed);
      // Keep the changed words selected (upper case can be longer: ß becomes SS).
      if (isInput(el) && start !== null) el.setSelectionRange(start, start + changed.length);
      return;
    }
  }
}

// ---- Selecting slides -------------------------------------------------------------------------

let anchor: string | null = null;

/**
 * A click on a slide: ⌘-click (Ctrl-click) adds it to the selection or takes it out, ⇧-click
 * selects the slides from the last one clicked; a plain click selects just it and returns true,
 * so the slide can go live (Show mode) or open on the canvas (Edit mode).
 */
export function clickSlide(e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }, presentationId: string, slideId: string): boolean {
  const s = st();
  const p = s.presentations[presentationId];
  if (!p) return false;
  const order = p.groups.flatMap((g) => g.slides.map((sl) => sl.id));
  const current = s.selectedPresentationId === presentationId ? s.selectedSlideIds : [];
  if (e.metaKey || e.ctrlKey) {
    anchor = slideId;
    s.setUI({ selectedSlideIds: current.includes(slideId) ? current.filter((id) => id !== slideId) : [...current, slideId] });
    return false;
  }
  if (e.shiftKey && anchor && order.includes(anchor)) {
    const [from, to] = [order.indexOf(anchor), order.indexOf(slideId)].sort((a, b) => a - b);
    s.setUI({ selectedSlideIds: order.slice(from, to + 1) });
    return false;
  }
  anchor = slideId;
  s.setUI({ selectedSlideIds: [slideId] });
  return true;
}

/** Right-clicking a slide that isn't selected selects it, so the menu is about it. */
export function selectForMenu(slideId: string) {
  const s = st();
  if (!s.selectedSlideIds.includes(slideId)) {
    anchor = slideId;
    s.setUI({ selectedSlideIds: [slideId] });
  }
}

// ---- Where the focus is -----------------------------------------------------------------------

/** What Edit's commands work on, from where the focus is. */
export type EditContext =
  | { kind: 'text'; el: TextElement; saved: SavedSelection }
  | { kind: 'library'; presentationId: string }
  /** The open playlist: the entries to act on (the highlighted ones, else the one open), and those shown, in order. */
  | { kind: 'playlist'; ids: string[]; shown: string[] }
  | { kind: 'collections' }
  /** The media bin's grid: the items highlighted there, and those shown, in order. */
  | { kind: 'media'; ids: string[]; shown: string[] }
  | { kind: 'slides'; presentation: Presentation; ids: string[] }
  | { kind: 'canvas'; commands: CanvasCommands }
  | { kind: 'none' };

/** What Edit's commands do to the things selected on a slide editor's canvas (a PowerPoint slide's shapes). */
export interface CanvasCommands {
  enabled(): EditCommand[];
  run(cmd: EditCommand): void;
}

let canvas: CanvasCommands | null = null;

/** A slide editor says what Edit's commands do while the focus is on its canvas (null: nothing selected there). */
export function setCanvasCommands(commands: CanvasCommands | null) {
  canvas = commands;
}

/** The selected slides of a presentation, in order; in Edit mode, at least the slide being edited. */
export function selectedSlides(s: AppState, p: Presentation): string[] {
  const chosen = new Set(s.selectedSlideIds);
  const ids = p.groups.flatMap((g) => g.slides.map((sl) => sl.id)).filter((id) => chosen.has(id));
  if (!ids.length && s.mode === 'edit' && s.editSlideId && p.groups.some((g) => g.slides.some((sl) => sl.id === s.editSlideId)))
    return [s.editSlideId];
  return ids;
}

/**
 * Edit mode from Show (or Reflow): the first slide selected there opens on the canvas, as in
 * ProPresenter, so the slides Edit's commands work on are the one being edited, not Show's.
 */
export function enterEditMode() {
  const s = st();
  if (s.mode === 'edit') return;
  const p = s.selectedPresentationId ? s.presentations[s.selectedPresentationId] : undefined;
  const first = p && selectedSlides(s, p)[0];
  if (first) s.openEditor(first);
  else s.setUI({ mode: 'edit', selectedSlideIds: [] });
}

/** Whether an entry of the open playlist is a header. */
const isHeader = (s: ReturnType<typeof st>, id: string) =>
  !!s.playlists.find((pl) => pl.id === s.activePlaylistId)?.items.some((it) => it.id === id && it.type === 'header');

/** Whether a window or question is in front, which has the commands to itself. */
const isCovered = () => !!st().dialog || !!st().editingThemeId || isAsking() || isVerseShown();

export function editContext(active: Element | null = document.activeElement): EditContext {
  const el = textField(active);
  if (el) return { kind: 'text', el, saved: saveSelection(el) };
  const s = st();
  if (isCovered()) return { kind: 'none' };
  const scope = active instanceof Element ? active.closest('[data-edit-scope]')?.getAttribute('data-edit-scope') : null;
  if (scope === 'library')
    return s.selectedPresentationId && !s.selectedPlaylistItemId
      ? { kind: 'library', presentationId: s.selectedPresentationId }
      : { kind: 'none' };
  if (scope === 'playlist') {
    const shown = [...(active?.closest('[data-edit-scope]')?.querySelectorAll<HTMLElement>('[data-item-id]') ?? [])].map(
      (el) => el.dataset.itemId!,
    );
    const highlighted = usePlaylistSelection.getState().ids.filter((id) => shown.includes(id));
    // Several highlighted (⌘- or ⇧-clicked), or a header clicked: those; else the entry that's open.
    const open = s.selectedPlaylistItemId && shown.includes(s.selectedPlaylistItemId) ? [s.selectedPlaylistItemId] : [];
    const header = highlighted.length === 1 && !open.includes(highlighted[0]) && isHeader(s, highlighted[0]);
    return { kind: 'playlist', ids: highlighted.length > 1 || header ? highlighted : open, shown };
  }
  if (scope === 'collections') return { kind: 'collections' };
  // The media bin works on its own items, never on the slides behind it.
  if (scope === 'media') {
    const shown = [...(active?.closest('[data-edit-scope]')?.querySelectorAll<HTMLElement>('.media-tile') ?? [])].map(
      (el) => el.dataset.mediaId!,
    );
    return { kind: 'media', ids: useMediaSelection.getState().ids.filter((id) => shown.includes(id)), shown };
  }
  // The media bin's sidebar and the live panel (its audio, timers, messages…) have none.
  if (scope === 'media-sidebar' || scope === 'live') return { kind: 'none' };
  if (scope === 'canvas' && canvas && s.mode === 'edit') return { kind: 'canvas', commands: canvas };
  const p = s.selectedPresentationId ? s.presentations[s.selectedPresentationId] : undefined;
  if (!p || p.hidden || (s.mode !== 'show' && s.mode !== 'edit')) return { kind: 'none' };
  return { kind: 'slides', presentation: p, ids: selectedSlides(s, p) };
}

/** Puts the focus (and selection) back in the text field a context was taken in, for its own Undo. */
export function refocus(ctx: EditContext) {
  if (ctx.kind === 'text') restoreSelection(ctx.el, ctx.saved);
}

/** The commands that can run in a context. */
export function enabledCommands(ctx: EditContext): Set<EditCommand> {
  const on = new Set<EditCommand>(['spell-check']);
  const s = st();
  if (!isCovered()) on.add('search');
  switch (ctx.kind) {
    case 'text': {
      const selected = !!selectedText(ctx.el);
      const editable = canEdit(ctx.el);
      on.add('select-all');
      if (selected) on.add('copy').add('deselect-all');
      if (selected && editable) on.add('cut').add('delete');
      if (editable) on.add('paste').add('paste-plain').add('upper').add('lower').add('capitalize');
      break;
    }
    case 'library':
      on.add('duplicate').add('delete');
      break;
    case 'playlist':
      if (ctx.ids.length) on.add('delete');
      if (ctx.shown.length) on.add('select-all');
      break;
    case 'collections':
      if (s.sidebar === 'library' ? s.libraries.length > 1 : s.playlists.length > 1) on.add('delete');
      break;
    case 'slides': {
      const any = ctx.ids.length > 0;
      if (any) on.add('cut').add('copy').add('copy-style').add('duplicate').add('delete').add('deselect-all');
      if (s.slideClipboard?.length) on.add('paste').add('paste-plain');
      // A picture copied in another app goes on the selected slides (or, none selected, in the media bin).
      else if (canPasteMedia() && !isSlideshow(ctx.presentation)) on.add('paste');
      if (any && s.styleClipboard) on.add('paste-style');
      if (ctx.presentation.groups.some((g) => g.slides.length)) on.add('select-all');
      break;
    }
    case 'media':
      if (ctx.ids.length) on.add('delete').add('deselect-all');
      if (canPasteMedia()) on.add('paste');
      if (ctx.shown.length) on.add('select-all');
      break;
    case 'canvas':
      for (const cmd of ctx.commands.enabled()) on.add(cmd);
      break;
  }
  return on;
}

// ---- Running them -----------------------------------------------------------------------------

function runOnSlides(cmd: EditCommand, p: Presentation, ids: string[]) {
  const s = st();
  const editing = s.mode === 'edit';
  const last = ids[ids.length - 1] ?? null;
  switch (cmd) {
    case 'cut':
      copyWords(p, ids);
      return cutSlides(p.id, ids);
    case 'copy':
      copyWords(p, ids);
      return s.copySlides(p.id, ids);
    case 'copy-style':
      return ids[0] && s.copyTextStyle(p.id, ids[0]);
    case 'paste':
    case 'paste-plain':
      return void (async () => {
        // A picture copied in another app since: it goes on the slides.
        if (cmd === 'paste' && !isSlideshow(p) && (await pasteMedia({ presentationId: p.id, slideIds: ids }))) return;
        const first = st().pasteSlides(p.id, last, { matchStyle: cmd === 'paste-plain' });
        if (first && editing) st().setUI({ editSlideId: first, editTextSelected: false });
      })();
    case 'paste-style':
      return s.pasteTextStyle(p.id, { slideIds: ids });
    case 'duplicate': {
      const copies = s.duplicateSlides(p.id, ids);
      if (copies[0] && editing) s.setUI({ editSlideId: copies[0], editTextSelected: false });
      return;
    }
    case 'delete':
      // The slide's text box selected on the canvas: Delete empties the box (as deleting the text
      // element does in ProPresenter) rather than deleting the slide. In the slide list it's the slide.
      if (
        editing &&
        s.editTextSelected &&
        ids.length === 1 &&
        ids[0] === s.editSlideId &&
        !document.activeElement?.closest('.outline-list')
      )
        return s.updateSlide(p.id, ids[0], { text: '' });
      return deleteSlides(p.id, ids);
    case 'select-all':
      return s.setUI({ selectedSlideIds: p.groups.flatMap((g) => g.slides.map((sl) => sl.id)) });
    case 'deselect-all':
      // In Edit mode the slide on the canvas stays; its text box is let go.
      return s.setUI({ selectedSlideIds: [], editTextSelected: false });
  }
}

/**
 * Slides copied or cut: their words go on the clipboard too, for pasting elsewhere. And a picture
 * copied in another app before is off it, so Paste pastes these slides, not that.
 */
function copyWords(p: Presentation, ids: string[]) {
  if (!canPasteMedia()) return;
  const words = p.groups
    .flatMap((g) => g.slides)
    .filter((sl) => ids.includes(sl.id))
    .map((sl) => slideWords(sl).trim())
    .filter(Boolean)
    .join('\n\n');
  void writeClipboard(words || p.title);
}

const VISUAL = /^(image|video)\//;

/**
 * Pictures (or image and video files) copied in another app: onto the slides as their media, or
 * into the media bin (its open playlist or tab). False when the clipboard has none.
 */
async function pasteMedia(onto: { presentationId: string; slideIds: string[] } | null): Promise<boolean> {
  const copied = await clipboardMedia();
  const files = onto ? copied.filter((f) => VISUAL.test(f.type)) : copied;
  if (!files.length) return false;
  // Loaded here: the media bin's module uses these commands' menus.
  const { importMediaFiles } = await import('./MediaBin');
  if (!onto) {
    const s = st();
    const added = await importMediaFiles(files, s.mediaFilter === 'playlist' ? s.mediaPlaylistId : null);
    if (added.length) useMediaSelection.setState({ ids: added.map((m) => m.id), anchor: added[0].id });
    return true;
  }
  // For the slides, not the media bin's open tab (Countdowns, Logo…), as a file dropped on a slide.
  const added = await importMediaFiles(files, null, { background: false, countdown: false, outro: false, logo: false });
  const first = added.find((m) => m.kind !== 'audio');
  if (!first) return true;
  if (!onto.slideIds.length) {
    notify(`“${first.name}” is in the media bin. Select slides to paste it onto them.`, 'info', 4000);
    return true;
  }
  undoBatch('Slide Media', () => onto.slideIds.forEach((id) => st().updateSlide(onto.presentationId, id, { media: first.id })));
  return true;
}

/** Runs a command where `ctx` says. Use `runEditCommand` for the focus as it is now. */
export function runIn(cmd: EditCommand, ctx: EditContext) {
  if (cmd === 'search') return openSearch();
  if (cmd === 'spell-check') return st().updateSettings({ spellcheck: st().settings.spellcheck === false });
  if (!enabledCommands(ctx).has(cmd)) return;
  switch (ctx.kind) {
    case 'text':
      return void runOnText(cmd, ctx.el, ctx.saved);
    case 'library': {
      // Several highlighted (⌘- or ⇧-clicked): all of them, as their menu acts on all of them.
      const highlighted = useLibrarySelection.getState().ids;
      const ids = highlighted.length > 1 ? highlighted : [ctx.presentationId];
      if (cmd === 'duplicate')
        undoBatch(ids.length > 1 ? `Duplicate ${ids.length} Presentations` : 'Duplicate Presentation', () =>
          ids.forEach((id) => st().duplicatePresentation(id)),
        );
      if (cmd === 'delete') deletePresentations(ids);
      return;
    }
    case 'playlist':
      if (cmd === 'select-all') return usePlaylistSelection.setState({ ids: ctx.shown, anchor: ctx.shown[0] ?? null });
      if (cmd === 'delete') removePlaylistItems(ctx.ids);
      return;
    case 'collections':
      if (cmd === 'delete') {
        const s = st();
        if (s.sidebar === 'library') deleteLibrary(s.libraryCategory);
        else deletePlaylist(s.activePlaylistId);
      }
      return;
    case 'slides':
      return runOnSlides(cmd, ctx.presentation, ctx.ids);
    case 'media': {
      if (cmd === 'paste') return void pasteMedia(null);
      if (cmd === 'select-all') return useMediaSelection.setState({ ids: ctx.shown, anchor: ctx.shown[0] ?? null });
      if (cmd === 'deselect-all') return useMediaSelection.setState({ ids: [], anchor: null });
      // As the items' trash buttons do: out of a Backgrounds, Countdowns, Outro or Logo tab, or out of the bin.
      const s = st();
      const tab = s.mediaFilter;
      if (tab in TAB_NAMES) return s.setInTab(tab as SpecialTab, ctx.ids, false);
      return deleteMediaItems(ctx.ids);
    }
    case 'canvas':
      return ctx.commands.run(cmd);
  }
}

/**
 * The web view's own cut, copy and paste (a text field's Ctrl+C, on Windows), so the menu
 * command the same key may also send doesn't do it a second time.
 */
const nativeAt: Record<string, number> = {};
let keyAt: { cmd: EditCommand; time: number } | null = null;
const SAME_PRESS_MS = 400;

if (typeof document !== 'undefined')
  for (const type of ['cut', 'copy', 'paste']) document.addEventListener(type, () => (nativeAt[type] = Date.now()), true);

/** Runs a command from the desktop menu or a key, where the focus is now. */
export function runEditCommand(cmd: EditCommand, source: 'menu' | 'key') {
  const now = Date.now();
  if (source === 'menu') {
    if (now - (nativeAt[cmd] ?? 0) < SAME_PRESS_MS) return;
    if (keyAt?.cmd === cmd && now - keyAt.time < SAME_PRESS_MS) return;
  } else keyAt = { cmd, time: now };
  runIn(cmd, editContext());
}

// ---- Keys -------------------------------------------------------------------------------------

/** The command a key press is, with the modifier keys it needs (⌘ on a Mac, Ctrl elsewhere). */
function commandFor(e: KeyboardEvent): EditCommand | null {
  const mod = e.metaKey || e.ctrlKey;
  if (!mod) return !e.altKey && !e.shiftKey && (e.key === 'Delete' || e.key === 'Backspace') ? 'delete' : null;
  // AltGr+V types "@" on a Hungarian keyboard, AltGr+C "ć" on a Polish one.
  if (e.altKey && typesCharacter(e)) return null;
  const keys: Record<string, EditCommand> = e.altKey
    ? e.shiftKey
      ? { KeyV: 'paste-plain' }
      : { KeyC: 'copy-style', KeyV: 'paste-style' }
    : e.shiftKey
      ? { KeyA: 'deselect-all' }
      : { KeyX: 'cut', KeyC: 'copy', KeyV: 'paste', KeyD: 'duplicate', KeyA: 'select-all', KeyF: 'search' };
  return keys[shortcutKey(e)] ?? null;
}

/** The text style commands, whose Ctrl+Alt keys Windows' Edit menu leaves to the page (for AltGr). */
const STYLE_COMMANDS = new Set<EditCommand>(['copy-style', 'paste-style', 'paste-plain']);

/**
 * Edit's keys outside text fields (in them, the field and the Edit menu handle them, but for the
 * text style keys on Windows, which the menu leaves to the page). In the desktop app the menu's
 * keys come here first on macOS; on Linux the menu takes them.
 */
export function useEditKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const cmd = commandFor(e);
      if (!cmd || e.defaultPrevented) return;
      const inField = cmd !== 'search' && textField(e.target as Element);
      if (inField && !(STYLE_COMMANDS.has(cmd) && window.lumenDesktop?.platform === 'win32')) return;
      const ctx = editContext();
      if (!enabledCommands(ctx).has(cmd)) return;
      e.preventDefault();
      keyAt = { cmd, time: Date.now() };
      runIn(cmd, ctx);
    };
    // Pasted soft returns become lines (see newlines). Slides' text and Reflow see to their own.
    const onPaste = (e: ClipboardEvent) => {
      const el = textField(e.target as Element);
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (e.defaultPrevented || !el || !canEdit(el) || newlines(text) === text.replace(/\r\n?/g, '\n')) return;
      e.preventDefault();
      pasteText(el, text);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('paste', onPaste);
    };
  }, []);
}

// ---- The desktop menu -------------------------------------------------------------------------

/** Keeps the desktop Edit menu's items on or off as the focus and selection change. */
export function useEditMenuState() {
  useEffect(() => {
    const bridge = window.lumenDesktop;
    if (!bridge) return;
    let sent = '';
    let frame = 0;
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const enabled = [...enabledCommands(editContext())];
        const state = { enabled, spellCheck: st().settings.spellcheck !== false };
        const key = JSON.stringify(state);
        if (key === sent) return;
        sent = key;
        bridge.setEditState(state);
      });
    };
    sync();
    const stop = useStore.subscribe(sync);
    const stopAsk = onAskChange(sync);
    const stopMenu = bridge.onMenu((command) => isEditCommand(command) && runEditCommand(command, 'menu'));
    const events = ['selectionchange', 'focusin', 'focusout', 'input', 'mouseup', 'keyup'];
    for (const type of events) document.addEventListener(type, sync, true);
    return () => {
      cancelAnimationFrame(frame);
      stop();
      stopAsk();
      stopMenu();
      for (const type of events) document.removeEventListener(type, sync, true);
    };
  }, []);
}

// ---- The More menu ----------------------------------------------------------------------------

/** Edit's entries for the More menu, working on `ctx` (where the focus was when it opened). */
export function editEntries(ctx: EditContext): ContextEntries {
  const on = enabledCommands(ctx);
  const item = (label: string, cmd: EditCommand, key?: string) => ({
    label,
    shortcut: key,
    disabled: !on.has(cmd),
    action: () => runIn(cmd, ctx),
  });
  return [
    item('Cut', 'cut', shortcut('X')),
    {
      label: 'Copy',
      submenu: [item('Copy', 'copy', shortcut('C')), item('Copy Text Style', 'copy-style', shortcut('C', true))],
    },
    {
      label: 'Paste',
      submenu: [
        item('Paste', 'paste', shortcut('V')),
        item('Paste and Match Style', 'paste-plain', shortcut('V', true, true)),
        item('Paste Text Style', 'paste-style', shortcut('V', true)),
      ],
    },
    item('Duplicate', 'duplicate', shortcut('D')),
    item('Delete', 'delete', '⌫'),
    item('Select All', 'select-all', shortcut('A')),
    item('Deselect All', 'deselect-all', shortcut('A', false, true)),
    '-',
    item('Search', 'search', shortcut('F')),
    '-',
    {
      label: 'Spelling and Grammar',
      submenu: [
        { label: 'Check Spelling While Typing', checked: st().settings.spellcheck !== false, action: () => runIn('spell-check', ctx) },
      ],
    },
    {
      label: 'Transformations',
      submenu: [item('Make Upper Case', 'upper'), item('Make Lower Case', 'lower'), item('Capitalize', 'capitalize')],
    },
  ];
}
