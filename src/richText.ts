/**
 * Bold, italic and underlined words in a slide's text, kept in the text itself as <b>, <i> and <u>
 * tags ("Amazing <b>grace</b>"), so they move with the words when the text is edited, reflowed or
 * copied. Anything that shows the words as plain text (the stage display's, search) takes the
 * tags out with plainText.
 */
import type { KeyboardEvent } from 'react';

export interface Run {
  text: string;
  b: boolean;
  i: boolean;
  u: boolean;
}

export type Mark = 'b' | 'i' | 'u';
const TAG = /<(\/?)([biu])>/gi;

/** The text in runs of the same formatting. Tags left open run to the end; stray closing ones are ignored. */
export function parseRich(text: string): Run[] {
  const runs: Run[] = [];
  const open = { b: 0, i: 0, u: 0 };
  const push = (part: string) => {
    if (!part) return;
    const run = { text: part, b: open.b > 0, i: open.i > 0, u: open.u > 0 };
    const last = runs[runs.length - 1];
    if (last && last.b === run.b && last.i === run.i && last.u === run.u) last.text += part;
    else runs.push(run);
  };
  let at = 0;
  for (const m of text.matchAll(TAG)) {
    push(text.slice(at, m.index));
    const mark = m[2].toLowerCase() as Mark;
    open[mark] = m[1] ? Math.max(0, open[mark] - 1) : open[mark] + 1;
    at = m.index + m[0].length;
  }
  push(text.slice(at));
  return runs;
}

/** The words without their formatting. */
export const plainText = (text: string) => (text.includes('<') ? text.replace(TAG, '') : text);

/** The same runs, neighbours with the same formatting joined and empty ones left out. */
export function joinRuns(runs: Run[]): Run[] {
  const joined: Run[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const last = joined[joined.length - 1];
    if (last && last.b === r.b && last.i === r.i && last.u === r.u) last.text += r.text;
    else joined.push({ ...r });
  }
  return joined;
}

/** Runs back into tagged text: neighbours with the same formatting join, and a run's tags close before the next opens. */
export function toTagged(runs: Run[]): string {
  return joinRuns(runs)
    .map((r) => {
      // Formatting stops at a line's end, so a line break isn't underlined or kept inside the tags.
      const open = `${r.b ? '<b>' : ''}${r.i ? '<i>' : ''}${r.u ? '<u>' : ''}`;
      const close = `${r.u ? '</u>' : ''}${r.i ? '</i>' : ''}${r.b ? '</b>' : ''}`;
      if (!open) return r.text;
      return r.text
        .split('\n')
        .map((line) => (line ? `${open}${line}${close}` : ''))
        .join('\n');
    })
    .join('');
}

/** Tagged text with its formatting tidied: tags left open are closed, empty ones dropped. */
export const normalizeRich = (text: string) => (text.includes('<') ? toTagged(parseRich(text)) : text);

/** The weight CSS gives "bolder" text (a <b> in it): bold over normal, heavier over bold. */
export function bolder(weight: number): number {
  if (weight < 350) return 400;
  if (weight < 550) return 700;
  return Math.max(weight, 900);
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** For a text editor (contenteditable): the runs as <b>, <i> and <u> elements, lines ending in <br>. */
export function richToHtml(text: string): string {
  return parseRich(text)
    .map((r) => {
      const body = escapeHtml(r.text).replace(/\n/g, '<br>');
      return `${r.b ? '<b>' : ''}${r.i ? '<i>' : ''}${r.u ? '<u>' : ''}${body}${r.u ? '</u>' : ''}${r.i ? '</i>' : ''}${r.b ? '</b>' : ''}`;
    })
    .join('');
}

const BLOCKS = new Set(['DIV', 'P', 'LI']);

/** The text's own weight and slant, which a word's isn't "bold" or "italic" for matching. */
export interface BaseStyle {
  weight: number;
  italic: boolean;
}

const PLAIN: BaseStyle = { weight: 400, italic: false };
const NONE = { b: false, i: false, u: false };

/** A text editor's contents as runs, as they read: lines from <br> and blocks, formatting from b/i/u and inline styles. */
function domRuns(root: Node, base: BaseStyle = PLAIN): Run[] {
  const runs: Run[] = [];
  let ended = true;
  const add = (text: string, f: Omit<Run, 'text'>) => {
    if (!text) return;
    runs.push({ text, ...f });
    ended = text.endsWith('\n');
  };
  const walk = (node: Node, f: Omit<Run, 'text'>) => {
    if (node.nodeType === 3) return add(node.textContent ?? '', f);
    if (node.nodeType !== 1 && node.nodeType !== 11) return;
    const el = node as HTMLElement;
    if (el.tagName === 'BR') return add('\n', NONE);
    // A new line starts each block (as Enter makes in some editors), unless one just ended.
    if (el.tagName && BLOCKS.has(el.tagName) && !ended) add('\n', NONE);
    const next = { ...f };
    if (el.tagName === 'B' || el.tagName === 'STRONG') next.b = true;
    if (el.tagName === 'I' || el.tagName === 'EM') next.i = true;
    if (el.tagName === 'U') next.u = true;
    const weight = el.style?.fontWeight;
    if (weight) next.b = weight === 'bolder' || (weight === 'bold' ? 700 : Number(weight)) > base.weight;
    const style = el.style?.fontStyle;
    if (style) next.i = !base.italic && (style === 'italic' || style === 'oblique');
    const decoration = el.style?.textDecorationLine || el.style?.textDecoration;
    if (decoration?.includes('underline')) next.u = true;
    node.childNodes.forEach((child) => walk(child, next));
  };
  // The editor's own style is the whole text's (the Text tab's Underline, say), not its words': from its contents.
  if (root.nodeType === 1) root.childNodes.forEach((child) => walk(child, NONE));
  else walk(root, NONE);
  return runs;
}

/** A text editor's contents (contenteditable) as tagged text: what's bold, italic or underlined, and the lines. */
export function richFromDom(root: Node, base: BaseStyle = PLAIN): string {
  const runs = domRuns(root, base);
  // Trailing line breaks (the editor's last <br>) aren't part of the text.
  while (runs.length) {
    const last = runs[runs.length - 1];
    last.text = last.text.replace(/\n+$/, '');
    if (last.text) break;
    runs.pop();
  }
  return toTagged(runs);
}

const length = (runs: Run[]) => runs.reduce((n, r) => n + r.text.length, 0);

/** Where a point in the editor falls in its text, counted in characters as domRuns reads them. */
function offsetOf(root: Node, node: Node, offset: number, base: BaseStyle): number {
  const range = document.createRange();
  range.setStart(root, 0);
  range.setEnd(node, offset);
  return length(domRuns(range.cloneContents(), base));
}

/** The editor's selection as character offsets, or null when it isn't in the editor. */
function selectionIn(root: HTMLElement, base: BaseStyle): { start: number; end: number } | null {
  const sel = window.getSelection();
  if (!sel?.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!root.contains(r.startContainer) || !root.contains(r.endContainer)) return null;
  return { start: offsetOf(root, r.startContainer, r.startOffset, base), end: offsetOf(root, r.endContainer, r.endOffset, base) };
}

/**
 * The DOM point at a character offset in an editor, counted as domRuns reads it: text, <br>, and
 * the line a block starts (the browser puts pasted lines in <div>s).
 */
function pointAt(root: Node, offset: number): { node: Node; offset: number } {
  let left = offset;
  let ended = true;
  let found: { node: Node; offset: number } | null = null;
  const walk = (node: Node) => {
    const children = Array.from(node.childNodes);
    children.forEach((child, index) => {
      if (found) return;
      if (child.nodeType === 3) {
        const text = child.textContent ?? '';
        if (!text) return;
        if (left <= text.length) return void (found = { node: child, offset: left });
        left -= text.length;
        ended = text.endsWith('\n');
      } else if ((child as Element).tagName === 'BR') {
        if (left === 0) return void (found = { node, offset: index });
        left -= 1;
        ended = true;
      } else {
        if (BLOCKS.has((child as Element).tagName) && !ended) {
          if (left === 0) return void (found = { node, offset: index });
          left -= 1;
          ended = true;
        }
        walk(child);
      }
    });
  };
  walk(root);
  return found ?? { node: root, offset: root.childNodes.length };
}

/** The runs with a mark set (or cleared) over characters start to end. */
export function markRange(runs: Run[], start: number, end: number, mark: Mark, on: boolean): Run[] {
  const out: Run[] = [];
  let at = 0;
  for (const r of runs) {
    const from = at;
    const to = at + r.text.length;
    at = to;
    const a = Math.max(from, start);
    const b = Math.min(to, end);
    if (a >= b) {
      out.push(r);
      continue;
    }
    if (a > from) out.push({ ...r, text: r.text.slice(0, a - from) });
    out.push({ ...r, text: r.text.slice(a - from, b - from), [mark]: on });
    if (b < to) out.push({ ...r, text: r.text.slice(b - from) });
  }
  return out;
}

/** Whether every character from start to end (line breaks aside) has the mark. */
export function allMarked(runs: Run[], start: number, end: number, mark: Mark): boolean {
  let at = 0;
  let any = false;
  for (const r of runs) {
    const a = Math.max(at, start);
    const b = Math.min(at + r.text.length, end);
    if (a < b && r.text.slice(a - at, b - at).replace(/\n/g, '')) {
      if (!r[mark]) return false;
      any = true;
    }
    at += r.text.length;
  }
  return any;
}

/** The word around a caret (letters, digits, apostrophes), as offsets; empty between words. */
function wordAt(text: string, at: number): { start: number; end: number } {
  const word = /[\p{L}\p{N}'’]/u;
  let start = at;
  let end = at;
  while (start > 0 && word.test(text[start - 1])) start--;
  while (end < text.length && word.test(text[end])) end++;
  return { start, end };
}

/** What the editor's selection is (or, with nothing selected, the word at the caret): bold, italic, underlined. */
export function formatAtSelection(root: HTMLElement, base: BaseStyle): Record<Mark, boolean> | null {
  const sel = selectionIn(root, base);
  if (!sel) return null;
  const runs = domRuns(root, base);
  let { start, end } = sel;
  if (start === end) {
    ({ start, end } = wordAt(runs.map((r) => r.text).join(''), start));
    // Between words: what's just before the caret.
    if (start === end && start > 0) start -= 1;
  }
  return { b: allMarked(runs, start, end, 'b'), i: allMarked(runs, start, end, 'i'), u: allMarked(runs, start, end, 'u') };
}

/**
 * Bold, italic or underline on the selected words in an editor (on the word at the caret when
 * nothing is selected), or off if they all have it already; the selection stays. Made here rather
 * than with the browser's own commands, which can only take bold off text that's bold already
 * (a bold theme's). Returns whether anything changed.
 */
export function toggleMark(root: HTMLElement, mark: Mark, base: BaseStyle): boolean {
  const sel = selectionIn(root, base);
  if (!sel) return false;
  const runs = domRuns(root, base);
  let { start, end } = sel;
  const collapsed = start === end;
  if (collapsed) ({ start, end } = wordAt(runs.map((r) => r.text).join(''), start));
  if (start === end) return false;
  const next = markRange(runs, start, end, mark, !allMarked(runs, start, end, mark));
  const text = toTagged(next);
  // A line break at the very end needs another to show as a line.
  root.innerHTML = richToHtml(text) + (text.endsWith('\n') ? '<br>' : '');
  const range = document.createRange();
  const a = pointAt(root, collapsed ? sel.start : start);
  const b = pointAt(root, collapsed ? sel.start : end);
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  return true;
}

type Snapshot = { html: string; sel: { start: number; end: number } | null; beside?: BesideStep };

/** A change made beside the words while they're being edited (the size they're shown at): how to take it back, and make it again. */
export interface BesideStep {
  label: string;
  back: () => void;
  again: () => void;
}

/**
 * A slide text editor's own Undo and Redo, for its typing and its formatting: ⌘Z and Edit ▸ Undo
 * take back what was typed while the words are being edited, rather than the presentation's last
 * change (a Text Style, say). The browser's own can't take back formatting, which rebuilds the
 * editor's contents, and isn't the same in every browser. The text boxes of PowerPoint slides have
 * it too: the browser's own knows nothing of the sizes Lumen gives their words.
 */
interface EditorHistory {
  undo: Snapshot[];
  redo: Snapshot[];
  /** The last change recorded, to make a run of typing one step. */
  last: { kind: string; at: number } | null;
  /** Null where the browser formats the words (a PowerPoint slide's text box). */
  base: BaseStyle | null;
}

const histories = new WeakMap<HTMLElement, EditorHistory>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((fn) => fn());

/** Calls back whenever an editor's Undo or Redo changes (for the Edit menu's names). */
export function onEditorHistory(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const TYPING_STEP_MS = 1500;

/** What kind of change it is, for a quick run of one kind to be a step. A letter whose accent has a key of its own is typing too. */
const kindOf = (type: string) =>
  /^(insert(Text|CompositionText|FromComposition)|deleteCompositionText)$/.test(type) ? 'typing' : type.startsWith('delete') ? type : null;

function onBeforeInput(e: InputEvent) {
  const root = e.currentTarget as HTMLElement;
  const type = e.inputType;
  // The browser's own Undo (from its menus) is replaced by this one.
  if (type === 'historyUndo' || type === 'historyRedo') {
    e.preventDefault();
    editorStep(root, type === 'historyUndo' ? 'undo' : 'redo', 'browser');
    return;
  }
  if (quiet === root) return;
  if (type.startsWith('format')) markedAt = performance.now();
  const h = histories.get(root);
  // Words dragged to another place left the one they were in just before: one step.
  if (type === 'insertFromDrop' && h?.last?.kind === 'deleteByDrag') h.last = null;
  else record(root, kindOf(type));
}

/** Starts a slide text editor's own Undo and Redo: typing, deleting and pasting each become steps. */
export function trackEditor(root: HTMLElement, base: BaseStyle | null) {
  histories.set(root, { undo: [], redo: [], last: null, base });
  root.addEventListener('beforeinput', onBeforeInput);
  changed();
}

const snapshot = (root: HTMLElement, h: EditorHistory): Snapshot => ({ html: root.innerHTML, sel: selectionIn(root, h.base ?? PLAIN) });

/** Remembers the editor as it is, before a change. `kind` joins a quick run of the same kind into one step; null never joins. */
function record(root: HTMLElement, kind: string | null) {
  const h = histories.get(root);
  if (!h) return;
  const now = performance.now();
  const joins = kind && h.last?.kind === kind && now - h.last.at < TYPING_STEP_MS;
  h.last = kind ? { kind, at: now } : null;
  h.redo = [];
  if (!joins) h.undo.push(snapshot(root, h));
  changed();
}

function restore(root: HTMLElement, step: Snapshot) {
  root.innerHTML = step.html;
  if (step.sel) {
    const a = pointAt(root, step.sel.start);
    const b = pointAt(root, step.sel.end);
    const range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  }
  // As if typed: Quick Edit puts the words on the slide as they change.
  root.dispatchEvent(new Event('input', { bubbles: true }));
}

/** A change about to be made to an editor by Lumen itself, as a step of its Undo; a quick run of one `kind` (a size's arrow held down), as one. */
export const recordStep = (root: HTMLElement, kind: string | null = null) => record(root, kind);

/** A change made beside the words, as a step of their editor's Undo: ⌘Z takes it back there and then, in its turn with the typing. */
export function recordBeside(root: HTMLElement, beside: BesideStep) {
  record(root, null);
  const step = histories.get(root)?.undo.at(-1);
  if (step) step.beside = beside;
  changed();
}

/** The editor a change in several parts is being made to, as one step (oneStep). */
let quiet: HTMLElement | null = null;

/**
 * A change Lumen makes to an editor itself, as one step of its Undo: with the browser's commands,
 * which some browsers tell of as typing too and some don't, and in several parts for words dragged
 * from one place to another. No step when nothing changes (Bold for what's typed next).
 */
export function oneStep(root: HTMLElement, change: () => void) {
  const h = histories.get(root);
  const before = h && snapshot(root, h);
  quiet = root;
  try {
    change();
  } finally {
    quiet = null;
  }
  if (!h || !before || before.html === root.innerHTML) return;
  h.undo.push(before);
  h.redo = [];
  h.last = null;
  changed();
}

/** When B, I or U was last applied (see boldFromMenu). */
let markedAt = -Infinity;

/** toggleMark, as one step of the editor's Undo. */
export function applyMark(root: HTMLElement, mark: Mark, base: BaseStyle): boolean {
  markedAt = performance.now();
  let done = false;
  oneStep(root, () => (done = toggleMark(root, mark, base)));
  if (done) root.dispatchEvent(new Event('input', { bubbles: true }));
  return done;
}

/**
 * Ctrl+B where the View menu's Bibles takes the key first (Linux; on Windows the words may get it
 * too): bolds the slide's words being edited, once. False when no slide's words are being edited.
 */
export function boldFromMenu(): boolean {
  const root = focusedEditor();
  const h = root && histories.get(root);
  if (!root || !h) return false;
  if (performance.now() - markedAt < 400) return true;
  if (h.base) applyMark(root, 'b', h.base);
  else oneStep(root, () => document.execCommand('bold'));
  return true;
}

/** The slide text editor being typed in, if any. */
export function focusedEditor(): HTMLElement | null {
  const el = document.activeElement;
  return el instanceof HTMLElement && histories.has(el) ? el : null;
}

/** What the focused editor's Undo and Redo would do: null when there's nothing to take back (or no editor). */
export function editorHistoryState(): { undo: string | null; redo: string | null } | null {
  const el = focusedEditor();
  const h = el && histories.get(el);
  const name = (steps: Snapshot[]) => (steps.length ? (steps.at(-1)!.beside?.label ?? 'Typing') : null);
  return h ? { undo: name(h.undo), redo: name(h.redo) } : null;
}

type StepSource = 'key' | 'menu' | 'browser';
let lastStep: { at: number; command: string; source: StepSource | '' } = { at: 0, command: '', source: '' };

/**
 * Undo or Redo in a slide text editor. One press can arrive twice, as the key and as the desktop
 * menu's item (or the browser's own Undo): straight after, from another of them, it isn't done
 * again. Pressed again (or held), from the same one, it is.
 */
export function editorStep(root: HTMLElement, command: 'undo' | 'redo', source: StepSource = 'menu'): boolean {
  const h = histories.get(root);
  if (!h) return false;
  const now = performance.now();
  const again = lastStep.command === command && lastStep.source !== source && now - lastStep.at < 300;
  lastStep = { at: now, command, source };
  if (again) return true;
  const from = command === 'undo' ? h.undo : h.redo;
  const to = command === 'undo' ? h.redo : h.undo;
  const step = from.pop();
  if (step) {
    to.push({ ...snapshot(root, h), beside: step.beside });
    h.last = null;
    if (!step.beside) restore(root, step);
    else if (command === 'undo') step.beside.back();
    else step.beside.again();
  }
  changed();
  return true;
}

/** ⌘Z, ⇧⌘Z and Ctrl+Y in a slide text editor: its own Undo and Redo. Whether the key was one of them. */
export function undoKeyDown(e: KeyboardEvent<HTMLElement>): boolean {
  const key = e.key.toLowerCase();
  if (!(e.metaKey || e.ctrlKey) || e.altKey || !(key === 'z' || (key === 'y' && !e.shiftKey))) return false;
  e.preventDefault();
  editorStep(e.currentTarget, key === 'z' && !e.shiftKey ? 'undo' : 'redo', 'key');
  return true;
}
