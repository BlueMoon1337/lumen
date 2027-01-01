import { KJV, type Passage, type Verse } from './bible';
import type { BibleSettings, BibleSlot, Group, Presentation, Settings, Slide, Theme } from './types';
import { raisedDigits, uid } from './util';

/** Bible mode's slides as they're being put together, kept out of the library. */
export const BIBLE_DRAFT_ID = 'bible-draft';
/** The copy that's on screen, so typing the next reference doesn't change what the audience sees. */
export const BIBLE_LIVE_ID = 'bible-live';

const GROUP_COLOR = '#52525b';

export function bibleSettings(settings: Settings, firstBibleId?: string): BibleSettings {
  return {
    reference: 'John 3:16',
    translations: [{ bibleId: settings.lastBible ?? firstBibleId ?? KJV.id, verse: 'text', reference: 'caption' }],
    showVerseNumbers: false,
    breakOnNewVerse: true,
    displayTranslation: false,
    references: 'verse',
    themeId: 'theme-bible',
    library: 'scripture',
    ...settings.bible,
  };
}

/** A verse's number before its words: "¹⁶ ", or "⁶⁻⁷ " for verses joined in one. */
const numbered = (v: Verse) => `${raisedDigits(v.end ? `${v.verse}-${v.end}` : String(v.verse))} `;
const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

/** "Genesis 25:30", "Genesis 25:30-31" or "Genesis 25:34-26:2"; also "Genesis 1:6-7" for verses joined in one, and "Genesis 25:30,34" for verses apart. */
export function rangeLabel(verses: Verse[]): string {
  const first = verses[0];
  if (!first) return '';
  const runs: Verse[][] = [];
  for (const v of verses) {
    if (v.apart || !runs.length) runs.push([v]);
    else runs[runs.length - 1].push(v);
  }
  const numbers = runs.map((run) => {
    const [from, last] = [run[0], run[run.length - 1]];
    const end = last.end ?? last.verse;
    return `${from.verse}${from.chapter !== last.chapter ? `-${last.chapter}:${end}` : end !== from.verse ? `-${end}` : ''}`;
  });
  return `${first.book_name} ${first.chapter}:${numbers.join(',')}`;
}

/** Each number a verse goes by, as "chapter:verse": "1:6" and "1:7" for "6-7". */
const numbersOf = (v: Verse) => Array.from({ length: (v.end ?? v.verse) - v.verse + 1 }, (_, i) => `${v.chapter}:${v.verse + i}`);

/** A slide's verses without the book, e.g. "7:1-2" from "2 Corinthians 7:1-2"; without the chapter too when the passage is all in one. */
export function verseNumbers(label: string, oneChapter: boolean): string {
  const verses = label.slice(label.lastIndexOf(' ') + 1);
  return oneChapter ? verses.replace(/^\d+:/, '') : verses;
}

/** A slide label that's a verse reference, as Bible mode names its slides: "Juan 3:16", "Juan 3:16,18", "Genesis 25:34-26:2". */
const VERSE_LABEL = /\s\d+:\d+(?:-\d+(?::\d+)?)?(?:,\d+(?:-\d+)?)*$/;

/**
 * A Bible passage's slide, saved in the library, tagged with its verse number as in Bible mode
 * ("12", or "5:12" when the presentation's verses are in more than one chapter) rather than the
 * whole reference its group already names. Null for any other slide (its own label shows).
 */
export function verseTag(p: Pick<Presentation, 'groups'> | undefined, groupName: string, slide: Pick<Slide, 'label'>): string | null {
  const name = slide.label?.name;
  // Bible mode names a verse's slides and their group alike.
  if (!p || !name || name !== groupName || !VERSE_LABEL.test(name)) return null;
  const { chapter } = passageOf(p.groups);
  return verseNumbers(name, chapter !== null && chapter === chapterOf(name));
}

/**
 * The color of a saved passage's verse number, as Bible mode colors it: the Split Verse Colors in
 * turn, verse by verse, the same on every slide of a verse. Undefined when the passage is a single
 * verse (Bible mode colors none then), or for a slide that isn't a verse's.
 */
export function verseTagColor(
  p: Pick<Presentation, 'groups'> | undefined,
  group: Pick<Group, 'id' | 'name'>,
  slide: Pick<Slide, 'label'>,
  colors: string[],
): string | undefined {
  if (!p || !colors.length || verseTag(p, group.name, slide) === null) return undefined;
  const passage = passageOf(p.groups);
  const i = passage.verses.get(group.id);
  return passage.several && i !== undefined ? colors[i % colors.length] : undefined;
}

/** "Juan 3" from "Juan 3:16" or "Juan 3:16-18"; null for a run into the next chapter ("1 Juan 1:10-2:1"). */
const chapterOf = (label: string) => {
  const chapter = label.slice(0, label.lastIndexOf(':'));
  return chapter.includes(':') ? null : chapter;
};
interface SavedPassage {
  /** The chapter all its verse groups are in ("Juan 3"), or null if they're in more than one. */
  chapter: string | null;
  /** Each verse group's place among them, by group id. */
  verses: Map<string, number>;
  /** More than one verse: several groups, or one of several verses ("Juan 3:16-18"). */
  several: boolean;
}
const passages = new WeakMap<Group[], SavedPassage>();
/** Worked out once per change of a presentation's groups: every thumbnail asks, at every change in the app. */
function passageOf(groups: Group[]): SavedPassage {
  let found = passages.get(groups);
  if (!found) {
    const verses = groups.filter((g) => VERSE_LABEL.test(g.name));
    const all = new Set(verses.map((g) => chapterOf(g.name)));
    found = {
      chapter: all.size === 1 ? [...all][0] : null,
      verses: new Map(verses.map((g, i) => [g.id, i])),
      several: verses.length > 1 || (verses.length === 1 && /[-,]/.test(verses[0].name.slice(verses[0].name.lastIndexOf(' ')))),
    };
    passages.set(groups, found);
  }
  return found;
}

const SAMPLE = 'Then he arose and went to Zarephath; y cuando llegó a la puerta de la ciudad, he aquí una mujer viuda';

/** The width of an average character in the template's font, measured where there's a page to measure on. */
function charWidth(theme: Theme, size: number): number {
  try {
    const ctx = document.createElement('canvas').getContext('2d');
    if (ctx) {
      ctx.font = `${theme.italic ? 'italic ' : ''}${theme.fontWeight} ${size}px ${theme.fontFamily}`;
      const text = theme.uppercase ? SAMPLE.toUpperCase() : SAMPLE;
      const w = ctx.measureText(text).width / text.length;
      if (w > 0) return w;
    }
  } catch {
    // No page (tests): estimate.
  }
  return size * (theme.uppercase ? 0.68 : 0.55);
}

/**
 * Roughly how many characters fit the template's main box near its font size (shrinking it a
 * little at most). A verse longer than this goes over several slides, as in ProPresenter, rather
 * than shrinking to fit; when not breaking on each verse, slides are filled up to it.
 */
export function slideCapacity(theme: Theme): number {
  const width = 1920 * (1 - (theme.inset.left + theme.inset.right) / 100);
  const height = 1080 * (1 - (theme.inset.top + theme.inset.bottom) / 100);
  const size = Math.max(36, theme.fontSize * 0.85);
  const perLine = Math.max(8, Math.floor(width / charWidth(theme, size)));
  const lines = Math.max(1, Math.floor(height / (size * theme.lineHeight)));
  return Math.max(40, Math.floor(perLine * lines * 0.85));
}

/**
 * Splits text into `parts` pieces of about the same length, each ending at the end of a sentence
 * or clause where there's one near, else at a space; never inside a word, so short text can
 * leave the last pieces empty.
 */
export function splitText(text: string, parts: number): string[] {
  if (parts <= 1) return [text];
  const out: string[] = [];
  const spaced = /\s/.test(text);
  let rest = text;
  for (let left = parts; left > 1; left--) {
    const target = rest.length / left;
    const near = (re: RegExp, window = target * 0.3) => {
      let best = -1;
      for (const m of rest.matchAll(re)) {
        const at = m.index + m[0].length;
        if (Math.abs(at - target) <= window && (best < 0 || Math.abs(at - target) < Math.abs(best - target))) best = at;
      }
      return best;
    };
    let cut = near(/[.;:!?»”"')]+\s/g);
    if (cut < 0) cut = near(/,\s/g);
    if (cut < 0) cut = near(/\s/g);
    if (cut < 0) cut = near(/\s/g, Infinity);
    // Writing without spaces (Chinese, Japanese…) splits between characters; a last word stays whole.
    if (cut < 0) cut = spaced ? rest.length : Math.round(target);
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  out.push(rest);
  return out;
}

/** A verse, or a part of one too long for a slide. */
interface Piece {
  verse: Verse;
  /** Which part, of how many. */
  part: number;
  parts: number;
}

function chunkVerses(verses: Verse[], breakOnNewVerse: boolean, capacity: number): Piece[][] {
  const pieces = verses.flatMap((verse): Piece[] => {
    const parts = Math.max(1, Math.ceil(clean(verse.text).length / capacity));
    return splitText(clean(verse.text), parts).map((_, part, all) => ({ verse, part, parts: all.length }));
  });
  if (breakOnNewVerse) return pieces.map((p) => [p]);
  const chunks: Piece[][] = [];
  let chunk: Piece[] = [];
  let length = 0;
  for (const p of pieces) {
    const n = clean(p.verse.text).length / p.parts + 1;
    if (chunk.length && length + n > capacity) {
      chunks.push(chunk);
      chunk = [];
      length = 0;
    }
    chunk.push(p);
    length += n;
  }
  if (chunk.length) chunks.push(chunk);
  return chunks;
}

export interface BibleSlide {
  /** The slide's verses, e.g. "Genesis 25:30"; shown under its thumbnail. */
  label: string;
  /** For the template's main (Verse) box. */
  text: string;
  /** For its caption (Reference) box. */
  caption?: string;
}

/**
 * Turns a passage (and the same verses in any further translations) into slides:
 * each translation's verse text and reference go to the box its row picked. One that isn't
 * there (null) is left out; the first that is says where a slide ends.
 */
export function buildBibleSlides(passages: (Passage | null)[], settings: BibleSettings, capacity: number): BibleSlide[] {
  const primary = passages.find((p) => p);
  if (!primary) return [];
  const chunks = chunkVerses(primary.verses, settings.breakOnNewVerse, capacity);
  const byVerse = passages.map((p) => new Map((p?.verses ?? []).flatMap((v) => numbersOf(v).map((n) => [n, v]))));

  return chunks.map((chunk, index) => {
    const boxes: Record<Exclude<BibleSlot, 'none'>, string[]> = { text: [], caption: [] };
    settings.translations.forEach((row, i) => {
      const passage = passages[i];
      if (!passage) return;
      // The same verses in this translation, split into the same number of parts. One may join verses
      // the other has apart: it's with each of them, though once on a slide.
      const verses: Verse[] = [];
      const body = chunk
        .map((p) => {
          const same = [...new Set(numbersOf(p.verse).flatMap((n) => byVerse[i].get(n) ?? []))].filter((v) => !verses.includes(v));
          if (!same.length) return '';
          verses.push(...same);
          const number = (v: Verse) => (settings.showVerseNumbers ? numbered(v) : '');
          const text = same.map((v, n) => `${n ? number(v) : ''}${clean(v.text)}`).join(' ');
          return `${p.part === 0 ? number(same[0]) : ''}${splitText(text, p.parts)[p.part] ?? ''}`;
        })
        .filter(Boolean)
        .join(' ');
      let reference = '';
      if (settings.references === 'verse') reference = rangeLabel(verses);
      else if (settings.references === 'passage-each') reference = passage.reference;
      else if (settings.references === 'passage-last' && index === chunks.length - 1) reference = passage.reference;
      if (reference && settings.displayTranslation) reference = `${reference} ${passage.translation_id}`;

      const own: Record<Exclude<BibleSlot, 'none'>, string[]> = { text: [], caption: [] };
      if (row.verse !== 'none' && body) own[row.verse].push(body);
      if (row.reference !== 'none' && reference) own[row.reference].push(reference);
      if (own.text.length) boxes.text.push(own.text.join('\n'));
      if (own.caption.length) boxes.caption.push(own.caption.join('\n'));
    });
    return {
      label: rangeLabel([...new Set(chunk.map((p) => p.verse))]),
      text: boxes.text.join('\n\n'),
      caption: boxes.caption.join('\n') || undefined,
    };
  });
}

/**
 * One group per verse (or run of verses), named after them, as in ProPresenter: a verse split
 * over several slides is one group of those slides. Every slide is labelled with its verses too,
 * so each thumbnail says which verse it is, not only the group's first.
 */
export function bibleGroups(slides: BibleSlide[], colors: string[] = SPLIT_COLORS): { groups: Group[]; arrangement: string[] } {
  const palette = colors.length ? colors : SPLIT_COLORS;
  const groups: Group[] = [];
  for (const s of slides) {
    const slide = { id: uid(), text: s.text, caption: s.caption, label: { name: s.label, color: GROUP_COLOR } };
    const last = groups[groups.length - 1];
    if (last && last.name === s.label) last.slides.push(slide);
    else groups.push({ id: uid(), name: s.label, color: GROUP_COLOR, slides: [slide] });
  }
  // A verse over several slides has its label in a color, so its parts read as one verse; the
  // next split verse takes the next color, so two in a row can be told apart.
  let next = 0;
  for (const g of groups) {
    if (g.slides.length < 2) continue;
    const color = palette[next++ % palette.length];
    for (const sl of g.slides) sl.label = { name: g.name, color };
  }
  return { groups, arrangement: groups.map((g) => g.id) };
}

/** Whether two passages' slides are the same but for their ids, which are new each time they're made. */
export function sameBibleSlides(...passages: Pick<Presentation, 'title' | 'themeId' | 'groups'>[]): boolean {
  const [a, b] = passages.map((p) => JSON.stringify([p.title, p.themeId, p.groups], (key, v: unknown) => (key === 'id' ? undefined : v)));
  return a === b;
}

/** Labels of verses split over several slides, in turn: blue, orange, green, purple, red, teal. */
export const SPLIT_COLORS = ['#2563eb', '#d97706', '#16a34a', '#9333ea', '#dc2626', '#0d9488'];

/** Settings ▸ Split Verse Colors for split verses, in their order. */
export const splitVerseColors = (settings: Settings): string[] =>
  settings.splitVerseColors?.length ? settings.splitVerseColors : SPLIT_COLORS;
