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

/** Names in the order a person would list them: "Psalm 23" before "Psalm 100", letter case aside. */
export const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** "1 slide", "3 slides". */
export const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Text for matching a search: lowercase and without accents, so "cancion" finds "Canción". */
export const foldText = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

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

export function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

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
