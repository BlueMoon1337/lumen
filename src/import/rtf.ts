import { newlines } from '../util';
import { CHARSETS, decoderFor } from './charsets';

/** Destinations whose contents are never visible text. */
const SKIP_DESTINATIONS = new Set([
  'fonttbl',
  'colortbl',
  'expandedcolortbl',
  'stylesheet',
  'info',
  'pict',
  'listtable',
  'listoverridetable',
  'generator',
  'filetbl',
  'themedata',
  'colorschememapping',
  'latentstyles',
  'datastore',
  'xmlnstbl',
  'header',
  'footer',
  'fldinst',
  'object',
]);

const SYMBOLS: Record<string, string> = {
  par: '\n',
  line: '\n',
  sect: '\n',
  tab: ' ',
  // A table's cells and rows.
  cell: ' ',
  row: '\n',
  emdash: '—',
  endash: '–',
  lquote: '‘',
  rquote: '’',
  ldblquote: '“',
  rdblquote: '”',
  bullet: '•',
};

/** A Windows code page (\ansicpg, \cpg) as an encoding's name. */
function codePage(n: number): string | undefined {
  if (n >= 1250 && n <= 1258) return `windows-${n}`;
  return ({ 874: 'windows-874', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 10000: 'macintosh' } as Record<number, string>)[
    n
  ];
}

/**
 * What \'xx bytes are in: the font's character set (Windows writes Russian, Greek, Polish… as
 * bytes in a font marked Cyrillic, Greek, Central European…), else the document's code page.
 */
function byteEncodings(rtf: string): { fallback: string; fonts: Map<number, string>; deff?: number } {
  const ansi = rtf.match(/\\ansicpg(\d+)/);
  const fallback = (ansi && codePage(Number(ansi[1]))) || (/^\{\\rtf1\\mac\b/.test(rtf) ? 'macintosh' : 'windows-1252');
  const fonts = new Map<number, string>();
  for (const entry of groupText(rtf, 'fonttbl').split(';')) {
    const n = entry.match(/\\f(\d+)/);
    if (!n) continue;
    const cpg = entry.match(/\\cpg(\d+)/);
    const charset = entry.match(/\\fcharset(\d+)/);
    const encoding = (cpg && codePage(Number(cpg[1]))) || (charset && CHARSETS[Number(charset[1])]);
    if (encoding) fonts.set(Number(n[1]), encoding);
  }
  const deff = rtf.match(/\\deff(\d+)/);
  return { fallback, fonts, deff: deff ? Number(deff[1]) : undefined };
}

/**
 * \'xx bytes in a row, kept to be decoded together in their font's encoding (in Chinese, Japanese
 * and Korean two make one character). `flush` gives them out as text before anything else is.
 */
function byteRun(rtf: string, emit: (s: string) => void) {
  const { fallback, fonts, deff } = byteEncodings(rtf);
  let bytes: number[] = [];
  let encoding = fallback;
  const flush = () => {
    if (!bytes.length) return;
    const text = decoderFor(encoding).decode(new Uint8Array(bytes));
    bytes = [];
    emit(text);
  };
  return {
    flush,
    add(hex: string, font: number | undefined) {
      const byte = parseInt(hex, 16);
      const enc = fonts.get(font ?? deff ?? -1) ?? fallback;
      if (bytes.length && enc !== encoding) flush();
      encoding = enc;
      bytes.push(byte || 0x3f);
    },
  };
}

/** Whether the RTF at `i` is a \'xx byte. */
const isByte = (rtf: string, i: number) => rtf[i] === '\\' && rtf[i + 1] === "'";

/**
 * Each line without the spaces around it. The empty lines inside stay (two languages on one slide can have
 * one between them), not the ones before the first words or after the last.
 */
export const tidyLines = (text: string) =>
  newlines(text)
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();

/** Extracts the plain text from RTF, as written by macOS and ProPresenter: one line per paragraph (see tidyLines). */
export function rtfToText(rtf: string): string {
  let out = '';
  const stack: { skip: boolean; uc: number; font?: number }[] = [];
  let state: { skip: boolean; uc: number; font?: number } = { skip: false, uc: 1 };
  let pendingSkip = 0;
  let i = 0;

  const emit = (s: string) => {
    if (state.skip) return;
    if (pendingSkip > 0) {
      // Characters after \uN are an ASCII fallback for readers without Unicode.
      const take = Math.min(pendingSkip, s.length);
      pendingSkip -= take;
      s = s.slice(take);
    }
    out += s;
  };
  const bytes = byteRun(rtf, emit);

  while (i < rtf.length) {
    if (!isByte(rtf, i)) bytes.flush();
    const ch = rtf[i];
    if (ch === '{') {
      stack.push(state);
      state = { ...state };
      i++;
    } else if (ch === '}') {
      state = stack.pop() ?? { skip: false, uc: 1 };
      i++;
    } else if (ch === '\\') {
      const next = rtf[i + 1];
      if (next === undefined) break;
      if (/[a-zA-Z]/.test(next)) {
        let j = i + 1;
        while (j < rtf.length && /[a-zA-Z]/.test(rtf[j])) j++;
        const word = rtf.slice(i + 1, j);
        let k = j;
        if (rtf[k] === '-') k++;
        while (k < rtf.length && /\d/.test(rtf[k])) k++;
        const param = k > j ? Number(rtf.slice(j, k)) : null;
        if (rtf[k] === ' ') k++;
        i = k;
        if (SKIP_DESTINATIONS.has(word)) state.skip = true;
        else if (word === 'uc' && param != null) state.uc = param;
        else if (word === 'u' && param != null) {
          emit(String.fromCharCode(param < 0 ? param + 65536 : param));
          if (!state.skip) pendingSkip = state.uc;
        } else if (word === 'f' && param != null) state.font = param;
        else if (SYMBOLS[word]) emit(SYMBOLS[word]);
      } else if (next === "'") {
        const hex = rtf.slice(i + 2, i + 4);
        i += 4;
        // A byte after \uN is its stand-in for readers without Unicode.
        if (state.skip) continue;
        if (pendingSkip > 0) pendingSkip--;
        else bytes.add(hex, state.font);
      } else {
        // Control symbols.
        if (next === '\n' || next === '\r') emit('\n');
        else if (next === '\\' || next === '{' || next === '}') emit(next);
        else if (next === '~') emit(' ');
        else if (next === '_') emit('-');
        else if (next === '*') state.skip = true;
        i += 2;
      }
    } else {
      if (ch !== '\n' && ch !== '\r') emit(ch);
      i++;
    }
  }
  bytes.flush();

  return tidyLines(out).replace(/\u00a0/g, ' ');
}

/** A stretch of RTF text in one format. Unset values weren't given (the box's own apply). */
export interface RtfRun {
  text: string;
  /** The font's name as the font table gives it (a PostScript name, e.g. "Copperplate-Light"). */
  font?: string;
  /** In points (px on a 1920 × 1080 slide). */
  size?: number;
  /** Hex, e.g. "#ffff54". */
  color?: string;
  bold: boolean;
  italic: boolean;
  /** Raised or lowered, as a slide's are (src/deck.ts): 0.3 for a verse number above the line. */
  baseline?: number;
  /** The capitals its letters are shown in, whatever case they're typed in. */
  caps?: 'upper' | 'smallCaps' | 'title';
}

export interface RtfParagraph {
  align: 'left' | 'center' | 'right' | 'justify';
  runs: RtfRun[];
}

/** The text of a group that starts with `{\name`, e.g. the font table. */
function groupText(rtf: string, name: string): string {
  const start = rtf.indexOf(`{\\${name}`);
  if (start < 0) return '';
  let depth = 0;
  for (let i = start; i < rtf.length; i++) {
    if (rtf[i] === '\\') i++;
    else if (rtf[i] === '{') depth++;
    else if (rtf[i] === '}' && --depth === 0) return rtf.slice(start + name.length + 2, i);
  }
  return '';
}

function fontTable(rtf: string): Map<number, string> {
  const fonts = new Map<number, string>();
  for (const entry of groupText(rtf, 'fonttbl').split(';')) {
    const n = entry.match(/\\f(\d+)/);
    const name = entry
      .replace(/\\[a-z]+-?\d* ?/gi, '')
      .replace(/[{}]/g, '')
      .trim();
    if (n && name) fonts.set(Number(n[1]), name);
  }
  return fonts;
}

function colorTable(rtf: string): string[] {
  const hex = (...rgb: number[]) => `#${rgb.map((v) => Math.min(255, Math.round(v)).toString(16).padStart(2, '0')).join('')}`;
  // macOS writes each color twice: in the table every program reads, a little darker than it is
  // (for the screens of old Macs), and as it is, in hundred-thousandths, in a table of its own.
  const exact = groupText(rtf, '*\\expandedcolortbl').split(';');
  return groupText(rtf, 'colortbl')
    .split(';')
    .slice(0, -1)
    .map((entry, i) => {
      const [r, g, b] = ['red', 'green', 'blue'].map((name) => entry.match(new RegExp(`\\\\${name}(\\d+)`))?.[1]);
      if (r === undefined && g === undefined && b === undefined) return '';
      const c = [...(exact[i] ?? '').matchAll(/\\c(\d+)/g)].map((m) => Number(m[1]) / (100000 / 255));
      if (/\\cssrgb\b/.test(exact[i] ?? '') && c.length >= 3) return hex(c[0], c[1], c[2]);
      if (/\\csgray\b/.test(exact[i] ?? '') && c.length) return hex(c[0], c[0], c[0]);
      return hex(Number(r ?? 0), Number(g ?? 0), Number(b ?? 0));
    });
}

/**
 * RTF as paragraphs of formatted runs, as macOS and ProPresenter write it: each run's font,
 * size, color, bold, italic and raising, and each paragraph's alignment. Empty paragraphs are kept.
 */
export const rtfToParagraphs = (rtf: string): RtfParagraph[] => trimmed(rtfParagraphs(rtf));

/** Without what isn't shown: the spaces at the end of a paragraph, and the empty paragraphs at the end. */
export function trimmed(paragraphs: RtfParagraph[]): RtfParagraph[] {
  const out = paragraphs.map((p) => {
    const runs = p.runs.map((r, i) => (i === p.runs.length - 1 ? { ...r, text: r.text.replace(/\s+$/, '') } : r));
    return { ...p, runs: runs.filter((r) => r.text) };
  });
  while (out.length && !out.at(-1)!.runs.length) out.pop();
  return out;
}

/** The paragraphs with every character they have, for what counts them from the first. */
export function rtfParagraphs(rtf: string): RtfParagraph[] {
  const fonts = fontTable(rtf);
  const colors = colorTable(rtf);
  type Fmt = { font?: number; size?: number; color?: number; bold: boolean; italic: boolean; baseline?: number; caps?: RtfRun['caps'] };
  const paragraphs: RtfParagraph[] = [];
  let align: RtfParagraph['align'] = 'left';
  let runs: RtfRun[] = [];
  const stack: { skip: boolean; uc: number; fmt: Fmt }[] = [];
  let state = { skip: false, uc: 1, fmt: { bold: false, italic: false } as Fmt };
  let pendingSkip = 0;
  let i = 0;

  const emit = (s: string) => {
    if (state.skip || !s) return;
    if (pendingSkip > 0) {
      const take = Math.min(pendingSkip, s.length);
      pendingSkip -= take;
      s = s.slice(take);
      if (!s) return;
    }
    const f = state.fmt;
    const run: RtfRun = {
      text: s.replace(/ /g, ' '),
      font: f.font !== undefined ? fonts.get(f.font) : undefined,
      size: f.size,
      color: f.color !== undefined ? colors[f.color] || undefined : undefined,
      bold: f.bold,
      italic: f.italic,
      ...(f.baseline ? { baseline: f.baseline } : {}),
      ...(f.caps ? { caps: f.caps } : {}),
    };
    const last = runs.at(-1);
    if (
      last &&
      last.font === run.font &&
      last.size === run.size &&
      last.color === run.color &&
      last.bold === run.bold &&
      last.italic === run.italic &&
      last.baseline === run.baseline &&
      last.caps === run.caps
    )
      last.text += run.text;
    else runs.push(run);
  };
  const breakParagraph = () => {
    if (state.skip) return;
    paragraphs.push({ align, runs });
    runs = [];
  };
  const bytes = byteRun(rtf, emit);

  while (i < rtf.length) {
    if (!isByte(rtf, i)) bytes.flush();
    const ch = rtf[i];
    if (ch === '{') {
      stack.push(state);
      state = { ...state, fmt: { ...state.fmt } };
      i++;
    } else if (ch === '}') {
      state = stack.pop() ?? { skip: false, uc: 1, fmt: { bold: false, italic: false } };
      i++;
    } else if (ch === '\\') {
      const next = rtf[i + 1];
      if (next === undefined) break;
      if (/[a-zA-Z]/.test(next)) {
        let j = i + 1;
        while (j < rtf.length && /[a-zA-Z]/.test(rtf[j])) j++;
        const word = rtf.slice(i + 1, j);
        let k = j;
        if (rtf[k] === '-') k++;
        while (k < rtf.length && /\d/.test(rtf[k])) k++;
        const param = k > j ? Number(rtf.slice(j, k)) : null;
        if (rtf[k] === ' ') k++;
        i = k;
        if (SKIP_DESTINATIONS.has(word)) state.skip = true;
        else if (word === 'uc' && param != null) state.uc = param;
        else if (word === 'u' && param != null) {
          const ch = String.fromCharCode(param < 0 ? param + 65536 : param);
          // A soft return (⌥Return on a Mac) starts a line, as \line does.
          if (newlines(ch) === '\n') breakParagraph();
          else emit(ch);
          if (!state.skip) pendingSkip = state.uc;
        } else if (word === 'par' || word === 'line' || word === 'sect' || word === 'row') breakParagraph();
        else if (word === 'f' && param != null) state.fmt.font = param;
        else if (word === 'fs' && param != null) state.fmt.size = param / 2;
        else if (word === 'cf' && param != null) state.fmt.color = param;
        else if (word === 'b') state.fmt.bold = param !== 0;
        else if (word === 'i') state.fmt.italic = param !== 0;
        else if (word === 'super') state.fmt.baseline = param === 0 ? 0 : 0.3;
        else if (word === 'sub') state.fmt.baseline = param === 0 ? 0 : -0.25;
        else if (word === 'nosupersub') state.fmt.baseline = 0;
        else if (word === 'caps') state.fmt.caps = param === 0 ? undefined : 'upper';
        else if (word === 'scaps') state.fmt.caps = param === 0 ? undefined : 'smallCaps';
        else if (word === 'plain') state.fmt = { bold: false, italic: false };
        else if (word === 'pard') align = 'left';
        else if (word === 'ql') align = 'left';
        else if (word === 'qc') align = 'center';
        else if (word === 'qr') align = 'right';
        else if (word === 'qj') align = 'justify';
        else if (SYMBOLS[word]) emit(SYMBOLS[word]);
      } else if (next === "'") {
        const hex = rtf.slice(i + 2, i + 4);
        i += 4;
        if (state.skip) continue;
        if (pendingSkip > 0) pendingSkip--;
        else bytes.add(hex, state.fmt.font);
      } else {
        if (next === '\n' || next === '\r') breakParagraph();
        else if (next === '\\' || next === '{' || next === '}') emit(next);
        else if (next === '~') emit(' ');
        else if (next === '_') emit('-');
        else if (next === '*') state.skip = true;
        i += 2;
      }
    } else {
      if (ch !== '\n' && ch !== '\r') emit(ch);
      i++;
    }
  }
  bytes.flush();
  if (runs.length) paragraphs.push({ align, runs });
  return paragraphs;
}
