export function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function formatDuration(ms: number): string {
  const negative = ms < 0;
  const total = Math.ceil(Math.abs(ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const body = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  return negative ? `-${body}` : body;
}

/** The day as it is here ("2026-12-16"): toISOString gives it in London, a day ahead in an American evening. */
export function localDay(at = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** A few letters that differ when a text does. */
export function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(36);
}

export function formatClock(date = new Date()): string {
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** Parses "5", "5:30" or "1:05:30" into milliseconds. */
export function parseDuration(text: string): number | null {
  if (!text.trim()) return null;
  const parts = text
    .trim()
    .split(':')
    .map((p) => Number(p));
  if (!parts.length || parts.some((p) => !Number.isFinite(p) || p < 0)) return null;
  const seconds = parts.reduce((acc, p) => acc * 60 + p, 0) * (parts.length === 1 ? 60 : 1);
  return seconds * 1000;
}

/** Next epoch ms at which the wall clock reads "HH:MM". */
export function nextOccurrence(hhmm: string, now = Date.now()): number {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(now);
  d.setHours(h || 0, m || 0, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** Made once: localeCompare with these options makes one for each comparison, which took 50 times as long. */
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
/** Names in the order a person would list them: "Psalm 23" before "Psalm 100", letter case aside. */
export const byName = (a: string, b: string) => names.compare(a, b);

/** "1 slide", "3 slides". */
export const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Letters for matching a search: lowercase, and without accents, apostrophes (there are several: "’" and "'")
 * or the characters nobody sees that pasted words may have in them.
 */
export const foldLetters = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f'’‘ʼʻ´`′\xad\u200b-\u200d\u2060\ufeff]/g, '')
    .toLowerCase();

/** Everything that's no letter or digit, where songs are written (asking \p{L} about each letter takes three times as long). */
export const PUNCTUATION =
  /[\0-\x09\x0b-\x2f\x3a-\x60\x7b-\xbf\xd7\xf7\u060c\u061b\u061f\u2000-\u209f\u3000-\u303f\uff01-\uff0f\uff1a-\uff20]+/g;
/**
 * Text for matching a search: its words, in lowercase and without accents or punctuation, so "cancion" finds
 * "Canción", "santo santo" finds "Santo, santo" and "10000" finds "10,000". Each line stays a line.
 */
export const foldText = (text: string) =>
  foldLetters(text)
    .replace(PUNCTUATION, ' ')
    .replace(/(\d) (?=\d)/g, '$1')
    .replace(/^ | $/gm, '');

/**
 * Whether a key press with Ctrl and Alt is AltGr typing a character. On Windows AltGr is Ctrl+Alt,
 * and on many keyboards it types "|", "@", "€", "ł" or "ç" (AltGr+1 on a Spanish keyboard is
 * "|"), so a Ctrl+Alt shortcut leaves those alone. A plain letter or digit is the shortcut:
 * Ctrl+Alt+C reports "c" where AltGr+C types nothing. (A Mac's ⌥ types characters too, but
 * Lumen's ⌥ shortcuts go with ⌘, not Ctrl.)
 */
export function typesCharacter(e: { key?: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean }): boolean {
  if (!e.ctrlKey || !e.altKey || e.metaKey) return false;
  const key = e.key ?? '';
  return key === 'Dead' || ([...key].length === 1 && !/[a-z0-9]/i.test(key));
}

/**
 * The key pressed, for a shortcut, named as `code` names keys ("KeyZ"): by the letter it types, as
 * the menus' own shortcuts go, not by its place. A German keyboard has Z where `code` says KeyY and
 * a French one Q where it says KeyA, so going by place, ⌘Z was Redo and ⌘Q was Select All there.
 * It does go by place when the key types no Latin letter: a Russian keyboard, or ⌥C's "ç".
 */
export function shortcutKey(e: { key?: string; code: string; altKey?: boolean }): string {
  const key = e.key ?? '';
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  // Punctuation where that letter is on an American keyboard (Dvorak's "," at KeyW) isn't the letter.
  if (!e.altKey && e.code.startsWith('Key') && /^[!-~]$/.test(key)) return '';
  return e.code;
}

/**
 * Whether a key press belongs to an input method, while Japanese, Chinese or Korean is typed: the
 * Return that accepts a word, the Escape that drops it. (The Mac's web view ends the word first,
 * and only the key code, 229, still says so.)
 */
export const isComposing = (e: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>): boolean => e.isComposing || e.keyCode === 229;

export function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

/**
 * Text with each accented letter one character, as Lumen keeps it. Names of files on a Mac, and words
 * from some PDFs, have the accent as a character of its own after the letter (and Korean and Japanese
 * ones in pieces): they look the same, but "Canción" isn't then the "Canción" there already is, nor
 * [Introducción] an intro. Only those are changed, not the old forms of Chinese characters too.
 */
export const composed = (text: string) =>
  /[\u0300-\u036f\u1100-\u11ff\u3099\u309a]/.test(text)
    ? text.replace(/[^\s\u0300-\u036f\u3099\u309a][\u0300-\u036f\u3099\u309a]+|[\u1100-\u11ff]+/g, (s) => s.normalize('NFC'))
    : text;

/** A file's name without its extension: a title for what's in it. */
export const fileTitle = (name: string) => composed(name.replace(/\.[^.]+$/, ''));

/**
 * Text without the characters that show nothing which web pages leave in it. One alone keeps an
 * empty line open (a zero-width space, or a Braille or Korean blank): a song's empty lines weren't
 * empty then, so it was all one slide. Zero-width spaces in and around words go too ("Chorus" with
 * one after it is a chorus), but not in Thai, Lao, Burmese and Khmer, where they say where a line may break.
 */
const visible = (text: string) =>
  /[\p{DI}\u2800]/u.test(text)
    ? text
        .replace(/^[^\S\n]*[\p{DI}\u2800](?:[^\S\n]|[\p{DI}\u2800])*$/gmu, '')
        .replace(/[\u200b\ufeff]+/g, (s, at: number, all: string) =>
          /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff]/.test(all.charAt(at - 1)) ? s : '',
        )
    : text;

/**
 * Text as Lumen keeps it (see composed, visible), with every line break a newline: Windows's, and the
 * soft returns of Mac apps (ProPresenter's and Pages' are U+2028) and of PowerPoint and Word (a vertical
 * tab). A browser draws nothing for those, so the lines would run together ("Lanterns lowharbor lights").
 */
export const newlines = (text: string) => visible(composed(text.replace(/\r\n?|[\v\f\u2028\u2029]/g, '\n')));

/** Digits raised above the line, as verse numbers are ("¹²"), and a dash between two of them. */
export const raisedDigits = (text: string) => text.replace(/\d/g, (d) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(d)]).replace(/[-–]/g, '⁻');

/**
 * What's on a slide in the order it's read: from the top down, and from the left where things are
 * level (their tops no more than `near` apart).
 */
export function readingOrder<T extends { x: number; y: number }>(items: T[], near: number): T[] {
  let top = -Infinity;
  return [...items]
    .sort((a, b) => a.y - b.y)
    .map((item) => {
      if (item.y - top > near) top = item.y;
      return { item, row: top };
    })
    .sort((a, b) => a.row - b.row || a.item.x - b.item.x)
    .map(({ item }) => item);
}

/** A number as it's typed in a field: its decimals after a point or, as on a Spanish keyboard, a comma. */
export const typedNumber = (text: string) => parseFloat(text.replace(',', '.'));

/**
 * A text file's words, whatever Windows saved it as: UTF-8, UTF-16 (Notepad's "Unicode", by its
 * byte-order mark), or, when it isn't UTF-8, Western ("ANSI", Windows-1252).
 */
export async function readTextFile(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/**
 * A name Windows can save under. It keeps CON, PRN, AUX, NUL, COM1 to COM9 and LPT1 to LPT9 for
 * devices, even with an extension ("nul.mp4"), so those get a "_" ("CON_.lumen"); and it drops
 * a dot or space at the end, so a folder named "Worship." would be "Worship". Mac files are named
 * the same way, so a library copied to a Windows PC still opens.
 */
export function windowsSafeName(name: string): string {
  return name.replace(/[. ]+$/, '').replace(/^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?=\.|$)/i, '$1_');
}

/** The start of some text that fits in so many bytes of UTF-8, in whole characters. */
export function fitBytes(text: string, bytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= bytes) return text;
  let out = '';
  let left = bytes;
  for (const ch of text) {
    left -= encoder.encode(ch).length;
    if (left < 0) break;
    out += ch;
  }
  return out;
}

/**
 * How long a file's name is let be, without its extension. A disk takes 255 bytes in all (a Chinese
 * letter is 3 of them), and " 12" or ".lumen-part" may go on the end.
 */
export const NAME_BYTES = 200;

/** The name a media file is saved under: its own, as far as the disk allows. */
export function diskFileName(name: string): string {
  const clean = name
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/^[.\s]+/, '')
    .trimEnd();
  const ext = /\.[a-z0-9]{1,8}$/i.exec(clean)?.[0] ?? '';
  const stem = clean.slice(0, clean.length - ext.length);
  const fit = fitBytes(stem, NAME_BYTES);
  return windowsSafeName(fit === stem ? clean : fit.trimEnd() + ext) || 'Untitled';
}

/** Follows the pointer from here until it's let go of, or taken away (a touch the system made a gesture of). */
export function followPointer(onMove: (e: PointerEvent) => void, onEnd: () => void) {
  const end = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    onEnd();
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

/** A collapsed range at the text position under a point on screen, if there's text there. */
export function caretRangeAt(x: number, y: number): Range | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (doc.caretRangeFromPoint) return doc.caretRangeFromPoint(x, y);
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (!pos) return null;
  const range = document.createRange();
  range.setStart(pos.offsetNode, pos.offset);
  range.collapse(true);
  return range;
}
