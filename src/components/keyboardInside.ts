import { useEffect, type RefObject } from 'react';

/** What Tab stops at in a window, in order: of a set of radio buttons, only the chosen one. */
function tabStops(box: HTMLElement): HTMLElement[] {
  const all = box.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary, [contenteditable="true"], [tabindex]');
  const chosen = new Set([...box.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked')].map((r) => r.name));
  return [...all].filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(':disabled') &&
      el.getClientRects().length > 0 &&
      !(el instanceof HTMLInputElement && el.type === 'radio' && !el.checked && chosen.has(el.name)),
  );
}

/** Where the focus may go from a window with Tab: what's opened over it. */
const OVER = '.dialog-backdrop, .context-menu, .floating-popup, .popover';

/**
 * Keeps the keyboard in an open window. It has the focus as it opens (unless a field in it took it),
 * or what's typed would go on into the slide behind it, and Escape cancel that; and Tab goes round
 * in it, not on to what's behind.
 */
export function useKeyboardInside(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const inside = () => box.contains(document.activeElement);
    if (!inside()) box.focus({ preventScroll: true });

    let tabbed = { at: -Infinity, back: false };
    const round = () => {
      const stops = tabStops(box);
      (stops[tabbed.back ? stops.length - 1 : 0] ?? box).focus();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented) return;
      tabbed = { at: e.timeStamp, back: e.shiftKey };
      const stops = tabStops(box);
      const at = stops.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey ? at <= 0 : at === stops.length - 1) {
        e.preventDefault();
        round();
      } else setTimeout(bringBack);
    };
    // A Mac's web view passes over buttons, so Tab may leave from before the last of them (and the
    // focus come to the first field behind a moment later): then it's brought back in.
    const bringBack = () => {
      const now = document.activeElement;
      if (box.isConnected && !inside() && !now?.closest(OVER) && performance.now() - tabbed.at < 500) round();
    };
    box.addEventListener('keydown', onKey);
    document.addEventListener('focusin', bringBack);
    return () => {
      box.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', bringBack);
    };
  }, [ref]);
}
