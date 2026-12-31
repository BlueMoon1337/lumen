/**
 * Words typed on a slide go in the library when the typing ends (in Reflow, when it pauses), so a
 * live slide doesn't change letter by letter. Until then they're kept here, beside the library, and
 * put on their slide when Lumen opens again: quitting doesn't wait for a field to be left, nor does
 * a crash or a power cut.
 */
import type { DeckShape, DeckText } from './deck';
import { newShapeText, updateElement } from './deckEdit';
import { loadEditable, reflowWords, saveEditable, slidesDone } from './deckSlides';
import { presentationToText } from './lyrics';
import { TYPING, useStore } from './store';

/** What's being typed, where, and the words there before it (as the library has them). */
export type Typing = { presentation: string; before: string } & (
  | { field: 'slide'; slide: string; text: string }
  | { field: 'shape'; slide: string; shape: number; text: DeckText }
  | { field: 'reflow'; text: string }
);

let ended: ReturnType<typeof setTimeout> | undefined;
const forget = () => localStorage.removeItem(TYPING);

/** Keeps the words typed so far. */
export function keepTyping(typing: Typing) {
  clearTimeout(ended);
  try {
    localStorage.setItem(TYPING, JSON.stringify(typing));
  } catch {
    // No room for them (a library too big to keep): they go in the library when the typing ends, as ever.
  }
}

/** The typing ended. Its words went in the library, which is written a moment later; or, `dropped` with Escape, nowhere. */
export function endTyping(dropped = false) {
  clearTimeout(ended);
  if (dropped) forget();
  else ended = setTimeout(forget, 1500);
}

/** The editor whose words go in the library when the typing ends, and what puts those typed so far there. */
let open: { field: Element | null; save: () => void } | null = null;

/** Says how an open editor's words are put in the library before the typing ends (see saveTyping). Returns what to call when it closes. */
export function savesTyping(field: Element | null, save: () => void): () => void {
  const editor = (open = { field, save });
  return () => {
    if (open === editor) open = null;
  };
}

/**
 * Puts what's being typed in the library, for an export to have it. The window's own menus take the
 * focus from a field, which saves what's in it; the Mac's menu bar doesn't.
 */
export async function saveTyping(): Promise<void> {
  const at = document.activeElement as HTMLElement | null;
  open?.save();
  if (at && at !== open?.field && at.matches('input, textarea')) at.blur();
  await slidesDone();
}

/** Puts words that were being typed when Lumen closed where they were typed, if nothing else was put there since. */
export async function resumeTyping(): Promise<void> {
  const kept = localStorage.getItem(TYPING);
  if (kept === null) return;
  forget();
  const typing = JSON.parse(kept) as Typing;
  const s = useStore.getState();
  const p = s.presentations[typing.presentation];
  if (!p) return;
  if (typing.field === 'reflow') {
    if (presentationToText(p) === typing.before) reflowWords(p.id, typing.text);
    return;
  }
  const slide = p.groups.flatMap((g) => g.slides).find((sl) => sl.id === typing.slide);
  if (!slide) return;
  if (typing.field === 'slide') {
    if (slide.text === typing.before) s.updateSlide(p.id, slide.id, { text: typing.text });
    return;
  }
  const editable = await loadEditable(p, slide);
  const shape = editable.slide.elements[typing.shape];
  // A shape without words had empty ones to type in.
  if (shape?.kind !== 'shape' || JSON.stringify(shape.text ?? newShapeText(editable, shape)) !== typing.before) return;
  const typed = updateElement(editable.slide, typing.shape, (e) => ({ ...(e as DeckShape), text: typing.text }));
  await saveEditable(p.id, slide.id, { ...editable, slide: typed });
}
