import { plainText } from './richText';
import type { Group, Presentation, SequenceEntry, Slide } from './types';
import { newlines, uid } from './util';

/** ProPresenter's groups and their colors, in its order: what Lumen offers, and how typed and imported groups are colored. */
export const PROPRESENTER_GROUPS: { name: string; color: string }[] = [
  { name: 'Verse', color: '#3375c6' },
  { name: 'Verse 1', color: '#3375c6' },
  { name: 'Verse 2', color: '#245894' },
  { name: 'Verse 3', color: '#163b63' },
  { name: 'Verse 4', color: '#2b66ae' },
  { name: 'Verse 5', color: '#1d497c' },
  { name: 'Verse 6', color: '#0f2c4a' },
  { name: 'Chorus', color: '#bb2750' },
  { name: 'Chorus 1', color: '#bb2750' },
  { name: 'Chorus 2', color: '#8c1a3c' },
  { name: 'Chorus 3', color: '#5d0e27' },
  { name: 'Chorus 4', color: '#a42145' },
  { name: 'Bridge', color: '#6c12c4' },
  { name: 'Bridge 1', color: '#6c12c4' },
  { name: 'Bridge 2', color: '#510b93' },
  { name: 'Bridge 3', color: '#350562' },
  { name: 'PreChorus', color: '#bc3988' },
  { name: 'Tag', color: '#bc3932' },
  { name: 'Intro', color: '#b1a740' },
  { name: 'Ending', color: '#978f37' },
  { name: 'Outro', color: '#7d762c' },
  { name: 'Interlude', color: '#57b059' },
  { name: 'Vamp', color: '#57b059' },
  { name: 'Turnaround', color: '#57b059' },
  { name: 'Blank', color: '#000000' },
];

/** "Pre-Chorus", "prechorus" and "PreChorus" alike. */
export const groupKey = (name: string) => name.toLowerCase().replace(/[\s-]+/g, '');
const BY_KEY = new Map(PROPRESENTER_GROUPS.map((g) => [groupKey(g.name), g.color]));

/**
 * Section names in Spanish (and Portuguese, German and French) are the groups above: [Coro] is a
 * chorus and [Verso 2] the second verse, colored as Chorus and Verse 2 are. Groups not in the list
 * take their family's color: Verse 7 is a verse, and so is Estrofa 7.
 */
const FAMILIES: [RegExp, string][] = [
  [/^pr[eé][- ]?(chorus|coro|estribillo|refr[aã]o|refrain)/i, 'PreChorus'],
  [/^(chorus|refrain|coro|estribillo|refr[aã]o)/i, 'Chorus'],
  [/^(verse|verso|estrofa|strophe|vers\b|couplet)/i, 'Verse'],
  [/^(bridge|puente|ponte|br[uü]cke|pont\b)/i, 'Bridge'],
  [/^(tag|etiqueta)/i, 'Tag'],
  [/^(intro|introducci[oó]n|introdu[cç][aã]o|entrada)/i, 'Intro'],
  [/^(ending|final|cierre|coda|schluss|fin\b)/i, 'Ending'],
  [/^(outro|salida)/i, 'Outro'],
  [/^(interlude|instrumental|interludio|intermedio|zwischenspiel)/i, 'Interlude'],
  [/^vamp/i, 'Vamp'],
  [/^turnaround/i, 'Turnaround'],
];

/** Section names as lyric sheets (SongSelect, song sites) write them on a line of their own. */
const SECTION_NAMES = [
  ...['verse', 'chorus', 'pre-chorus', 'prechorus', 'pre chorus', 'bridge', 'tag', 'intro', 'outro', 'ending', 'interlude'],
  ...['instrumental', 'refrain', 'vamp', 'turnaround', 'coda'],
  ...['verso', 'estrofa', 'coro', 'estribillo', 'pre-coro', 'precoro', 'pre coro', 'puente', 'final', 'interludio'],
  ...['pre-estribillo', 'preestribillo', 'pre estribillo', 'etiqueta', 'entrada', 'salida', 'cierre', 'intermedio'],
  ...['introducción', 'introduccion', 'refrão', 'refrao', 'ponte', 'pré-refrão', 'pre-refrão'],
  ...['strophe', 'vers', 'brücke', 'schluss', 'zwischenspiel', 'couplet', 'pont', 'pré-refrain', 'pre-refrain'],
];
/**
 * What lyric sheets write after a group's name, for the singers and band: "( 2x )", "x3", "[Final]",
 * "- 2 veces". Lumen leaves them off: the group is its name alone.
 */
const MARKS = String.raw`(?:\s*(?:\([^()]*\)|\[[^[\]]*\]|[x×]\s?\d+|\d+\s?[x×]|\d+\s+(?:veces|times)|[-–—:]))*\s*`;
const SECTION_LINE = new RegExp(`^\\(?\\s*((?:${SECTION_NAMES.join('|')})(?:\\s*\\d+)?)\\s*\\)?\\s*:?${MARKS}$`, 'iu');

/**
 * Lyrics as SongSelect and song sites write them, with each section's name ("Verse 1", "Coro",
 * "Strophe 2:") on a line of its own, as [Group] headers, so the names start groups rather than
 * showing on the slides. Only a name starting a block counts: words in a verse stay words.
 */
export function bracketHeadings(text: string): string {
  const lines = newlines(text).split('\n');
  return lines
    .map((line, i) => {
      const m = line.trim().match(SECTION_LINE);
      return m && (i === 0 || !lines[i - 1].trim()) ? `[${m[1].replace(/\s+/g, ' ')}]` : line;
    })
    .join('\n');
}

/**
 * A song's details, which aren't words for a slide: from SongSelect's footer ("CCLI Song # …", its
 * writers, ©), or from the lines above a song in a ProPresenter text file ("Author: John Newton").
 */
export interface SongDetails {
  ccli?: string;
  author?: string;
  artist?: string;
  copyright?: string;
  publisher?: string;
  album?: string;
  year?: string;
}

/** SongSelect's line with a song's number. Words written like it start with a backslash in Export ▸ Text…, so they stay words. */
export const CCLI_LINE = /^\s*CCLI\s+Song\s*#?\s*\d+/i;
/** What's said under it: ©, who has the rights, the terms, the church's license, the writers' names in a row. */
const CREDIT = /^\s*(?:©|\(c\)|copyright\b|CCLI\s+Licen[cs]e|For use solely)|\(admin\.? by\b|\ball rights reserved\b|\S\s+\|\s+\S/i;

/**
 * Where the credits under a CCLI line end: `from` is the line after it. SongSelect's go on to the end
 * of the text; under a number on a title slide, say, the song's words follow, and aren't credits.
 */
function creditsEnd(lines: string[], from: number): number {
  let end = from;
  for (let start = from; start < lines.length;) {
    let stop = start;
    while (lines[stop]?.trim()) stop++;
    let next = stop;
    while (next < lines.length && !lines[next].trim()) next++;
    const credits = lines.slice(start, stop).flatMap((l, i) => (CREDIT.test(l) ? [i] : []));
    const under = start === from;
    // Nothing more of the song in this block: the text ends here, or a section's name is next.
    const closed = next === lines.length || isSection(lines[next].trim());
    if (credits.length) {
      // The writers come before the ©. More lines than theirs are words.
      if (credits[0] > (under ? 3 : 1)) break;
      const last = start + credits[credits.length - 1] + 1;
      end = closed ? stop : last;
      if (last < stop) break;
    } else if (stop > start) {
      // The writers on their own.
      if (stop - start > 1 || !(CREDIT.test(lines[next] ?? '') || (under && closed))) break;
      if (closed) end = stop;
    }
    start = next;
  }
  return end;
}

/**
 * Lyrics copied or downloaded from SongSelect end with the song's CCLI number, writers and
 * copyright (and the church's license): those go in the song's details, and off the slides.
 */
export function songSelectFooter(text: string): { text: string; details: SongDetails } {
  const lines = newlines(text).split('\n');
  const at = lines.findIndex((l) => CCLI_LINE.test(l));
  if (at < 0) return { text, details: {} };
  const details: SongDetails = { ccli: lines[at].match(/\d+/)![0] };
  const end = creditsEnd(lines, at + 1);
  for (const raw of lines.slice(at + 1, end)) {
    const line = raw.trim();
    if (!line || /^CCLI\s+Licen[cs]e/i.test(line) || /^For use solely/i.test(line)) continue;
    // Kept as written, "©" and all: the copyright line on the slides shows it as it is.
    if (/^(©|\(c\)|copyright\b)/i.test(line)) details.copyright ??= line;
    else if (!details.copyright) details.author ??= line.split(/\s*\|\s*/).join(', ');
  }
  const before = lines.slice(0, at);
  const after = lines.slice(end);
  // Words that go on right under the credits start a slide.
  if (before[at - 1]?.trim() && after[0]?.trim()) before.push('');
  return { text: [...before, ...after].join('\n').replace(/^\n+/, '').trimEnd(), details };
}

/** A song's first line in ProPresenter's text files: "Title: Amazing Grace". A file can hold several songs, each starting with one. */
const TITLE_LINE = /^[ \t]*t[ií]t(?:le|ulo)[ \t]*:[ \t]*(\S.*)$/i;
/** The lines about the song under it, each "Author: John Newton" or the like, and where in its details they go (or nowhere). */
const ABOUT_LINE =
  /^[ \t]*(author|writers?|autor|artista?|copyright|publisher|editorial|ccli(?:[ \t]*(?:song)?[ \t]*(?:#|no\.?|number))?|key|tempo|time|album|year|hymnal|order|play[ \t]?order|themes?)[ \t]*:[ \t]*(.*)$/i;
const ABOUT: [RegExp, keyof SongDetails][] = [
  [/^(author|writer|autor)/i, 'author'],
  [/^artist/i, 'artist'],
  [/^copyright/i, 'copyright'],
  [/^(publisher|editorial)/i, 'publisher'],
  [/^album/i, 'album'],
  [/^year/i, 'year'],
  [/^ccli/i, 'ccli'],
];

/** The songs of a ProPresenter text file, each from its "Title: …" line on. Any other text is one song, as it is. */
export function songsIn(text: string): string[] {
  const lines = newlines(text).split('\n');
  const starts = lines.flatMap((l, i) => (TITLE_LINE.test(l) && (i === 0 || !lines[i - 1].trim()) ? [i] : []));
  if (starts.length < 2 || lines.slice(0, starts[0]).some((l) => l.trim())) return [text];
  return starts.map((from, i) =>
    lines
      .slice(from, starts[i + 1])
      .join('\n')
      .trimEnd(),
  );
}

/** A song that starts with "Title: …": its words, and what that line and those under it say about it. */
function titleLines(text: string): { text: string; title: string; details: SongDetails } | null {
  const lines = text.replace(/^\s*\n/, '').split('\n');
  const title = lines[0].match(TITLE_LINE)?.[1].trim();
  if (!title) return null;
  const details: SongDetails = {};
  let at = 1;
  for (let m; (m = lines[at]?.match(ABOUT_LINE)); at++) {
    const field = ABOUT.find(([name]) => name.test(m![1]))?.[1];
    const said = field === 'ccli' ? (m[2].match(/\d+/)?.[0] ?? '') : m[2].trim();
    // (A © alone says nothing.)
    if (field && /[\p{L}\d]/u.test(said)) details[field] ??= said;
  }
  return {
    text: lines
      .slice(at)
      .join('\n')
      .replace(/^\s*\n/, ''),
    title,
    details,
  };
}

/** Whether a line is a section's name, or a [Group] header. */
const isSection = (line: string) => HEADER.test(line) || SECTION_LINE.test(line) || NOT_IN_ARRANGEMENT_LINE.test(line);

/**
 * Lyrics from outside Lumen (a .txt file, the clipboard): SongSelect's footer as the song's
 * details and its first line as the title, and section names on lines of their own as headers.
 * With `titleFirst`, a line of its own before the first section's name is the title too, as
 * Export ▸ Text… and song sites write it. (Pasted in Reflow, it could be a slide.) A ProPresenter
 * text file says which its title is ("Title: …").
 */
export function readLyrics(text: string, titleFirst = false): { text: string; title?: string; details: SongDetails } {
  const said = titleLines(newlines(text));
  if (said) {
    const { text: words, details } = songSelectFooter(said.text);
    return { text: bracketHeadings(words), title: said.title, details: { ...details, ...said.details } };
  }
  const { text: words, details } = songSelectFooter(newlines(text));
  const head = /^\s*([^\n]+)\n[ \t]*\n/.exec(words);
  const first = head?.[1].trim() ?? '';
  const rest = head ? words.slice(head[0].length) : '';
  const named = titleFirst && !/^[~>\\]/.test(first) && first !== BLANK_SLIDE && isSection(rest.trimStart().split('\n', 1)[0].trim());
  // SongSelect's start with the song's title.
  const title = head && !isSection(first) && (details.ccli || named) ? first : undefined;
  return { text: bracketHeadings(title ? rest : words), title, details };
}

/**
 * The color a group of this name is given (typed, or imported without one): the color of the saved
 * group (Settings ▸ Groups & Labels) it is, when `presets` are given, else ProPresenter's for it.
 * As typed, a name starting with a section's is that section ("Chorus [Final]" is a chorus).
 */
export function colorForGroup(name: string, presets?: { name: string; color: string }[]): string {
  return (presets && presetForGroup(name, presets, false)?.color) ?? findGroup(name, (key) => BY_KEY.get(key), false) ?? '#64748b';
}

/**
 * The saved group (Settings ▸ Groups & Labels) a group of this name is, for its color: the one of
 * its name ("Pre-Chorus" is PreChorus), or else its family's, as `colorForGroup` finds it: Coro 2
 * is Chorus 2, and Verse 7 is Verse when there's no Verse 7. When `exact`, a name that's more than
 * a section's name and a number ("Chorus [Final]", "Introduction to the Offering") is none of them.
 * With two spellings of one group in the list (PreChorus and Pre-Chorus), the one spelled as the
 * group is its own; another spelling of it takes the first.
 */
export function presetForGroup<T extends { name: string }>(name: string, presets: T[], exact = true): T | undefined {
  const n = name.trim();
  const spelled = presets.find((p) => p.name.trim() === n) ?? presets.find((p) => p.name.trim().toLowerCase() === n.toLowerCase());
  return spelled ?? findGroup(name, (key) => presets.find((p) => groupKey(p.name.trim()) === key), exact);
}

/** What `find` has for a group of this name: for its name, or else for its family (FAMILIES), numbered as it is. */
function findGroup<T>(name: string, find: (key: string) => T | undefined, exact: boolean): T | undefined {
  const n = name.trim();
  const own = find(groupKey(n));
  if (own !== undefined) return own;
  const at = FAMILIES.findIndex(([re]) => re.test(n));
  if (at < 0) return undefined;
  const [re, family] = FAMILIES[at];
  if (exact && !/^\s*\d*$/.test(n.replace(re, ''))) return undefined;
  // Numbered as the English one is: Coro 2 is Chorus 2's color, Verso 3 Verse 3's.
  const number = n.match(/(\d+)$/)?.[1];
  return (number ? find(groupKey(`${family} ${number}`)) : undefined) ?? find(groupKey(family));
}

/**
 * A [Group] line: its name, and nothing after it but marks for the band ("[Coro] ( 2x )", "[Coro] [Final]").
 * The name can have brackets of its own: "[Chorus [Final]]" is the group "Chorus [Final]".
 */
export const HEADER = new RegExp(String.raw`^\[(.+?)\]${MARKS}$`, 'iu');

/** A slide with no words (a blank, or one showing only its media), so it isn't lost in the text. */
export const BLANK_SLIDE = '(blank)';

/**
 * The line Reflow writes above the groups a song's arrangement leaves out (a ProPresenter
 * arrangement can leave out a verse or a tag): they're kept, but not played. Moved above it, a
 * group plays where it's put; with the line gone, every group plays.
 */
export const NOT_IN_ARRANGEMENT = '--- Not in the arrangement ---';
// Its dashes as typed too: a Mac with Smart Dashes on makes "--" an em dash.
const NOT_IN_ARRANGEMENT_LINE = /^[-–—]+\s*not in the arrangement\s*[-–—]*$/i;

/** Words that would read back as markup (a header, caption, note or blank) start with a backslash. */
const needsEscape = (line: string) => {
  const t = line.trim();
  // A section's name alone ("Chorus") too: a text file read back would take it for a header.
  return HEADER.test(t) || SECTION_LINE.test(t) || NOT_IN_ARRANGEMENT_LINE.test(t) || /^[~>\\]/.test(t) || t === BLANK_SLIDE;
};

/** A header with no lines under it and no group of its name before it, and where it was in the arrangement. */
export interface UnplacedRepeat {
  name: string;
  at: number;
}

/** A first verse's header, in any of the languages of FAMILIES. */
const FIRST_VERSE = /^(verse|verso|estrofa|strophe|vers|couplet)\s*1?$/i;

/**
 * What the words above the first header are called: Verse 1, unless the text has its first verse under
 * a header of its own. They're the song's title and writers then, mostly. (Called Verse 1 too, they
 * were what a [Verse 1] further on, to repeat the verse, played.)
 */
function nameAbove(lines: string[]): string {
  const headers = lines.flatMap((l) => l.trim().match(HEADER)?.[1].trim().toLowerCase() ?? []);
  if (!headers.some((h) => FIRST_VERSE.test(h))) return 'Verse 1';
  return ['Title', 'Intro', 'Opening'].find((name) => !headers.includes(name.toLowerCase())) ?? 'Slide';
}

/**
 * Parses editor text into groups and an arrangement.
 *
 *   [Verse 1]          starts a group
 *   (blank line)       starts a new slide
 *   ~ John 3:16        caption shown under the slide text
 *   > Slow down here   note shown on the stage display only
 *   (blank)            a slide with no words
 *   \[Repeat 2x]       words that would otherwise be read as the above
 *   --- Not in the arrangement ---
 *                      groups under it are kept but not played
 *
 * Words before any header are the first verse, or, with a [Verse 1] further down, the title above it.
 * A header that repeats an earlier group name with no lines of its own
 * repeats that group in the arrangement. One naming a group the text doesn't have (a [Chorus] left
 * under the old name once the chorus is renamed) is left out, and put in `unplaced` if it's given.
 * Groups are colored as the saved groups `presets` are, when given (see colorForGroup).
 */
export function parseLyrics(
  text: string,
  unplaced?: UnplacedRepeat[],
  presets?: { name: string; color: string }[],
): { groups: Group[]; arrangement: string[] } {
  const groups: Group[] = [];
  const arrangement: string[] = [];
  const byName = new Map<string, Group>();

  let current: { name: string; slides: Slide[] } | null = null;
  let slide: Slide | null = null;
  let blank = false;
  // Under the "Not in the arrangement" line, groups are kept but not played.
  let listed = true;
  // The slide's lines of words, empty ones (a backslash alone) included.
  let words: string[] = [];

  const closeSlide = () => {
    if (slide) slide.text = words.join('\n');
    if (current && slide && (slide.text || slide.caption || slide.notes || blank)) current.slides.push(slide);
    slide = null;
    blank = false;
    words = [];
  };
  const closeGroup = () => {
    closeSlide();
    if (!current) return;
    const key = current.name.toLowerCase();
    const existing = byName.get(key);
    if (existing && current.slides.length === 0) {
      if (listed) arrangement.push(existing.id);
    } else if (current.slides.length > 0) {
      let name = current.name;
      if (existing) {
        let n = 2;
        while (byName.has(`${current.name} ${n}`.toLowerCase())) n++;
        name = `${current.name} ${n}`;
      }
      const group: Group = { id: uid(), name, color: colorForGroup(name, presets), slides: current.slides };
      groups.push(group);
      byName.set(name.toLowerCase(), group);
      if (listed) arrangement.push(group.id);
    } else if (listed) unplaced?.push({ name: current.name, at: arrangement.length });
    current = null;
  };

  const lines = newlines(text).split('\n');
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (NOT_IN_ARRANGEMENT_LINE.test(line.trim())) {
      closeGroup();
      listed = false;
      continue;
    }
    const header = line.trim().match(HEADER);
    if (header) {
      closeGroup();
      current = { name: header[1].trim(), slides: [] };
      continue;
    }
    if (!line.trim()) {
      closeSlide();
      continue;
    }
    if (!current) current = { name: groups.length || arrangement.length ? 'Slide' : nameAbove(lines), slides: [] };
    if (!slide) slide = { id: uid(), text: '' };
    const trimmed = line.trim();
    if (trimmed.startsWith('\\')) {
      words.push(trimmed.slice(1));
    } else if (trimmed === BLANK_SLIDE) {
      blank = true;
    } else if (trimmed.startsWith('~')) {
      slide.caption = trimmed.slice(1).trim();
    } else if (trimmed.startsWith('>')) {
      const note = trimmed.slice(1).trim();
      slide.notes = slide.notes ? `${slide.notes}\n${note}` : note;
    } else {
      words.push(trimmed);
    }
  }
  closeGroup();
  return { groups, arrangement };
}

/** A presentation with its words as Lumen keeps them now (see newlines): one from before it read soft returns and loose accents. */
export function withNewlines(p: Presentation): Presentation {
  let found = false;
  const said = <T extends string | undefined>(text: T): T => {
    const lines = text && newlines(text);
    found ||= lines !== text;
    return lines as T;
  };
  const title = said(p.title);
  const groups = p.groups.map((g) => ({
    ...g,
    name: said(g.name),
    slides: g.slides.map((sl) => ({
      ...sl,
      text: said(sl.text),
      ...(sl.caption ? { caption: said(sl.caption) } : {}),
      ...(sl.notes ? { notes: said(sl.notes) } : {}),
      ...(sl.source ? { source: { ...sl.source, text: said(sl.source.text) } } : {}),
    })),
  }));
  return found ? { ...p, title, groups, updatedAt: Date.now() } : p;
}

/**
 * Text with a new slide every `n` lines, for text with no blank lines between its slides
 * (lyrics copied from a web page, say). Blank lines and [Group] headers still start one.
 */
export function slidesEvery(text: string, n: number): string {
  const out: string[] = [];
  let lines = 0;
  for (const raw of newlines(text).split('\n')) {
    const line = raw.trim();
    if (!line || HEADER.test(line) || NOT_IN_ARRANGEMENT_LINE.test(line)) {
      if (out.length && out[out.length - 1] !== '') out.push('');
      if (line) out.push(line);
      lines = 0;
      continue;
    }
    if (lines === n) {
      out.push('');
      lines = 0;
    }
    out.push(line);
    lines++;
  }
  return out.join('\n');
}

/** A title for text: its first line that isn't a [Group] header, without closing punctuation. */
export function titleFromText(text: string): string {
  const line = newlines(text)
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !HEADER.test(l));
  const title = [...(line ?? '').replace(/[.,;:!?]+$/, '')];
  // By whole characters: half an emoji isn't one, and a file can't be named with it.
  return title.slice(0, 60).join('').trim();
}

/** What to call the song in some text: the title it gives, or its first words (not “Verse 1” above them). */
export function songTitle(text: string): string {
  const read = readLyrics(text, true);
  return read.title ?? titleFromText(read.text);
}

/** What a group with no name is called (Ungroup makes one, as in ProPresenter). */
export const UNNAMED_GROUP = 'No Group';

/**
 * The names groups are written under in text, by group id: their own, or with a number for a name
 * an earlier group already has ("Chorus 2"), as parseLyrics names a second group of the same name.
 * Written that way, each group (and each repeat of it) reads back as itself.
 */
export function textGroupNames(p: Pick<Presentation, 'groups' | 'arrangement'>): Map<string, string> {
  const order = p.arrangement.length ? p.arrangement : p.groups.map((g) => g.id);
  const names = new Map<string, string>();
  const used = new Set<string>();
  const name = (g: Group) => {
    if (names.has(g.id)) return;
    // A group with no name (Ungroup's) by what it's called elsewhere: "[]" would read back as words.
    const own = g.name.trim() || UNNAMED_GROUP;
    let written = own;
    if (used.has(written.toLowerCase())) {
      let n = 2;
      while (used.has(`${own} ${n}`.toLowerCase())) n++;
      written = `${own} ${n}`;
    }
    used.add(written.toLowerCase());
    names.set(g.id, written);
  };
  for (const id of order) {
    const group = p.groups.find((g) => g.id === id);
    if (group) name(group);
  }
  for (const group of p.groups) name(group);
  return names;
}

/** Groups renamed between two versions, by the names the text has them under: each old name (lowercase) and its new one, if none goes by the old one now. */
export function renamedGroups(
  before: Pick<Presentation, 'groups' | 'arrangement'>,
  after: Pick<Presentation, 'groups' | 'arrangement'>,
): Map<string, string> {
  const was = textGroupNames(before);
  const now = textGroupNames(after);
  const taken = new Set([...now.values()].map((n) => n.toLowerCase()));
  const out = new Map<string, string>();
  for (const [id, name] of now) {
    const old = was.get(id)?.toLowerCase();
    if (old && old !== name.toLowerCase() && !taken.has(old)) out.set(old, name);
  }
  return out;
}

/**
 * The text with the headers repeating a renamed group (a [Chorus] further down, the chorus now
 * [Coro]) under its new name, its marks kept, and where the positions `at` (the caret) are then.
 */
export function renameRepeats(text: string, renames: Map<string, string>, at: number[] = []): { text: string; at: number[] } {
  const lines = text.split('\n');
  const out = [...at];
  let start = 0;
  lines.forEach((line, i) => {
    const m = line.trim().match(HEADER);
    const name = m && renames.get(m[1].trim().toLowerCase());
    // Only a repeat: nothing under it before the next header (or the line above the groups left out).
    let next = i + 1;
    while (next < lines.length && !lines[next].trim()) next++;
    const ends = next === lines.length || HEADER.test(lines[next].trim()) || NOT_IN_ARRANGEMENT_LINE.test(lines[next].trim());
    if (m && name && ends) {
      const now = line.replace(`[${m[1]}]`, () => `[${name}]`);
      const end = start + line.length;
      out.forEach((p, k) => (out[k] = p >= end ? p + now.length - line.length : p > start ? Math.min(p, start + now.length) : p));
      lines[i] = now;
    }
    // Counted in the new text, as the positions already are.
    start += lines[i].length + 1;
  });
  return { text: lines.join('\n'), at: out };
}

/**
 * A laid-out slide's words (a ProPresenter slide kept as its boxes, or a PowerPoint slide) as
 * Reflow shows them: plain, a line each, without the empty lines between its boxes.
 */
export function laidOutWords(text: string): string {
  return plainText(text)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * The words a slide shows, as Reflow writes them: its text, or a laid-out slide's words (or the
 * new words it's being given, until its boxes have them).
 */
export const writtenWords = (s: Pick<Slide, 'text' | 'source'>): string =>
  s.source ? laidOutWords(s.text.trim() ? s.text : s.source.text) : s.text;

/** Inverse of parseLyrics, used to load a presentation into the text editor. */
export function presentationToText(p: Presentation): string {
  const seen = new Set<string>();
  const order = p.arrangement.length ? p.arrangement : p.groups.map((g) => g.id);
  const names = textGroupNames(p);
  const blocks: string[] = [];
  const emit = (group: Group) => {
    const header = `[${names.get(group.id) ?? group.name}]`;
    if (seen.has(group.id)) {
      blocks.push(header);
      return;
    }
    seen.add(group.id);
    const slides = group.slides.map((s) => {
      const words = writtenWords(s);
      // A slide with no words and nothing else written would vanish (and its media move to the next).
      if (!words.trim() && !s.caption && !s.notes) return BLANK_SLIDE;
      // An empty line in the words is a backslash alone: written empty, it would start a new slide.
      const lines = words.trim() ? words.split('\n').map((l) => (!l.trim() ? '\\' : needsEscape(l) ? `\\${l.trim()}` : l)) : [];
      if (s.caption) lines.push(`~ ${s.caption}`);
      if (s.notes) lines.push(...s.notes.split('\n').map((n) => `> ${n}`));
      return lines.join('\n');
    });
    blocks.push([header, slides.join('\n\n')].join('\n'));
  };
  for (const id of order) {
    const group = p.groups.find((g) => g.id === id);
    if (group) emit(group);
  }
  // Groups left out of the arrangement still round-trip, under a line that says they aren't played.
  const leftOut = p.groups.filter((g) => !seen.has(g.id));
  if (leftOut.length) blocks.push(NOT_IN_ARRANGEMENT);
  leftOut.forEach(emit);
  return blocks.join('\n\n');
}

export function getSequence(p: Presentation): SequenceEntry[] {
  const order = p.arrangement.length ? p.arrangement : p.groups.map((g) => g.id);
  const out: SequenceEntry[] = [];
  for (const id of order) {
    const group = p.groups.find((g) => g.id === id);
    if (!group) continue;
    group.slides.forEach((slide, indexInGroup) => out.push({ group, slide, indexInGroup }));
  }
  return out;
}
