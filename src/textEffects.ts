/**
 * The Text tab's settings, worked out the same way for the screens (src/components/Canvas.tsx)
 * and for pictures drawn on a canvas: captures and Export ▸ Slide Images (src/slideImages.ts).
 */
import type { Capitalization, LinkedSource, ListStyle, TextEffects, Theme } from './types';

export const capitalizationOf = (t: Pick<Theme, 'uppercase' | 'capitalization'>): Capitalization =>
  t.capitalization ?? (t.uppercase ? 'upper' : 'none');

let splitter: Intl.Segmenter | undefined;
/**
 * Where the words of a text start, as the web view splits them for Title Case on the screens:
 * "well-known" is two words, and so are "Santo…santo" and "Dios—mi"; "don't" is one.
 */
function wordStarts(text: string): Set<number> {
  if (typeof Intl.Segmenter !== 'function') return new Set([...text.matchAll(/(?:^|\s)(?=\S)/g)].map((m) => m.index + m[0].length));
  splitter ??= new Intl.Segmenter(undefined, { granularity: 'word' });
  return new Set([...splitter.segment(text)].map((s) => s.index));
}

/** Words cased as Capitalization says, across runs (Title Case as CSS capitalize does it: each word's first letter). */
export function caseRuns<R extends { text: string }>(runs: R[], cap: Capitalization): R[] {
  if (cap === 'upper') return runs.map((r) => ({ ...r, text: r.text.toUpperCase() }));
  if (cap === 'lower') return runs.map((r) => ({ ...r, text: r.text.toLowerCase() }));
  if (cap !== 'title') return runs;
  const starts = wordStarts(runs.map((r) => r.text).join(''));
  let at = 0;
  return runs.map((r) => {
    let out = '';
    for (const ch of r.text) {
      out += starts.has(at) ? ch.toUpperCase() : ch;
      at += ch.length;
    }
    return { ...r, text: out };
  });
}

export const LIST_STYLES: { id: ListStyle; label: string }[] = [
  { id: 'bullet', label: '•  Bullet' },
  { id: 'dash', label: '–  Dash' },
  { id: 'arrow', label: '→  Arrow' },
  { id: 'square', label: '▪  Square' },
  { id: 'number', label: '1.  Numbers' },
  { id: 'letter', label: 'a.  Letters' },
  { id: 'upperLetter', label: 'A.  Capital Letters' },
  { id: 'roman', label: 'I.  Roman Numerals' },
];

function roman(n: number): string {
  const parts: [number, string][] = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let out = '';
  for (const [value, digits] of parts) for (; n >= value; n -= value) out += digits;
  return out;
}

function letters(n: number): string {
  let out = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(97 + ((n - 1) % 26)) + out;
  return out;
}

/** What goes before the `n`th line (from 1) of a list. */
export function listMarker(style: ListStyle, n: number): string {
  switch (style) {
    case 'bullet':
      return '•';
    case 'dash':
      return '–';
    case 'arrow':
      return '→';
    case 'square':
      return '▪';
    case 'number':
      return `${n}.`;
    case 'letter':
      return `${letters(n)}.`;
    case 'upperLetter':
      return `${letters(n).toUpperCase()}.`;
    case 'roman':
      return `${roman(n)}.`;
  }
}

/** The words as the box shows them: line returns taken out or replaced (Line Transform), then made a list (List). */
export function shapeText(text: string, t: TextEffects): string {
  let out = text;
  if (t.lineTransform === 'remove' || t.lineTransform === 'replace') {
    const lines = out
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    out = lines.join(t.lineTransform === 'remove' ? ' ' : (t.lineDelimiter ?? ' • '));
  }
  if (t.list) {
    let n = 0;
    out = out
      .split('\n')
      .map((l) => (l.trim() ? `${listMarker(t.listStyle ?? 'bullet', ++n)} ${l}` : l))
      .join('\n');
  }
  return out;
}

/** "#rrggbb" (or "#rgb") at an opacity, as rgba(). */
export function withOpacity(hex: string, opacity: number): string {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h.padEnd(6, '0');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) || 0);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, opacity))})`;
}

export const SHADOW_DEFAULTS = { color: '#000000', opacity: 0.75, angle: 270, offset: 4, blur: 12 };

/** The shadow, in px on the canvas: how far it falls (x right, y down), its blur and color; null without one. */
export function shadowOf(t: TextEffects & Pick<Theme, 'shadow'>): { x: number; y: number; blur: number; color: string } | null {
  if (!t.shadow) return null;
  const angle = ((t.shadowAngle ?? SHADOW_DEFAULTS.angle) * Math.PI) / 180;
  const offset = t.shadowOffset ?? SHADOW_DEFAULTS.offset;
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    x: round(Math.cos(angle) * offset),
    y: round(-Math.sin(angle) * offset),
    blur: t.shadowBlur ?? SHADOW_DEFAULTS.blur,
    color: withOpacity(t.shadowColor ?? SHADOW_DEFAULTS.color, t.shadowOpacity ?? SHADOW_DEFAULTS.opacity),
  };
}

export function textShadowCss(t: TextEffects & Pick<Theme, 'shadow'>): string {
  const s = shadowOf(t);
  return s ? `${s.x}px ${s.y}px ${s.blur}px ${s.color}` : 'none';
}

/** Each Text tab setting as it is when nothing sets it. */
export const EFFECT_DEFAULTS: Required<TextEffects> = {
  underline: false,
  strike: false,
  capitalization: 'none',
  letterSpacing: 0,
  scaling: 'down',
  lineTransform: 'none',
  lineDelimiter: ' • ',
  shadowColor: SHADOW_DEFAULTS.color,
  shadowOpacity: SHADOW_DEFAULTS.opacity,
  shadowAngle: SHADOW_DEFAULTS.angle,
  shadowOffset: SHADOW_DEFAULTS.offset,
  shadowBlur: SHADOW_DEFAULTS.blur,
  linesOnly: false,
  linesColor: '#000000',
  linesOpacity: 0.6,
  scrolling: false,
  scrollDirection: 'left',
  scrollSpeed: 5,
  scrollRepeat: true,
  list: false,
  listStyle: 'bullet',
  linked: false,
  linkedTo: 'clock',
};

/** A theme's Text tab settings as they look, with the defaults for those it leaves unset. */
export function effectsOf(t: Theme): Required<TextEffects> {
  const set = Object.fromEntries(Object.entries(t).filter(([k, v]) => k in EFFECT_DEFAULTS && v !== undefined));
  return { ...EFFECT_DEFAULTS, ...set, capitalization: capitalizationOf(t) };
}

/** Lines Only's fill behind each line; null when it's off. */
export const linesFill = (t: TextEffects): string | null =>
  t.linesOnly ? withOpacity(t.linesColor ?? '#000000', t.linesOpacity ?? 0.6) : null;

/** Lines Only's room beside the words, in em. */
export const LINES_PADDING_EM = 0.25;

/** Scrolling speed (1 to 10) in px a second on the canvas. */
export const scrollPxPerSecond = (t: TextEffects) => Math.max(1, Math.min(10, t.scrollSpeed ?? 5)) * 40;

export const LINKED_SOURCES: { id: LinkedSource; label: string }[] = [
  { id: 'clock', label: 'Clock' },
  { id: 'countdown', label: 'Countdown Timer' },
  { id: 'video', label: 'Video Countdown' },
  { id: 'title', label: 'Presentation Title' },
  { id: 'group', label: 'Group Name' },
  { id: 'next', label: 'Next Slide' },
];

/**
 * Linked Text: what the box shows instead of its words. The clock and countdowns are tokens the
 * screens fill in as they tick (resolveTokens in Canvas.tsx).
 */
export function linkedText(source: LinkedSource | undefined, about: { title: string; group: string; next: string }): string {
  switch (source ?? 'clock') {
    case 'clock':
      return '{clock}';
    case 'countdown':
      return '{countdown}';
    case 'video':
      return '{video}';
    case 'title':
      return about.title;
    case 'group':
      return about.group;
    case 'next':
      return about.next;
  }
}

/** Whether a linked box's words tick (a clock or a countdown). */
export const ticks = (t: TextEffects, text: string) => !!t.linked && /\{(clock|countdown|video)\}/i.test(text);
