import { create } from 'zustand';
import { lookupOnline, lookupRange, offlineBibles, ONLINE_BIBLES, parseReference, STANDARD_BOOKS } from './bible';
import type { BibleBookMeta, BibleMeta, Passage, PassageRange } from './bible';
import { bibleSettings } from './bibleSlides';
import { notify } from './notices';
import { useStore } from './store';
import type { Settings } from './types';

/**
 * The verse of the day: a well-known passage, picked at random each time Lumen opens, in a window
 * that stays until it's closed (components/VerseOfDay.tsx). It's read from the Bible chosen in
 * Settings, or from two at once, an English and a Spanish one, say. It never goes on the screens.
 */

/**
 * Passages people know and look up most, that read well by themselves: not every verse of the Bible
 * would greet someone well. They come from Bible Gateway's most-read verses, verses of the day and
 * topics, and from TheBibleChat's verses by theme.
 */
export const PASSAGES = `
Genesis 1:1; 1:27
Exodus 14:14; 15:2
Numbers 6:24-26
Deuteronomy 6:5; 31:6; 31:8
Joshua 1:8; 1:9; 24:15
2 Samuel 7:22
1 Chronicles 16:8; 16:11; 16:34; 29:11
2 Chronicles 7:14
Nehemiah 8:10
Job 19:25; 23:10
Psalms 1:1-3; 3:3; 4:8; 9:1-2; 9:9-10; 16:8; 16:11; 18:2; 18:30; 18:32; 19:1; 19:14; 23:1-3; 23:4; 23:5; 23:6; 25:4-5; 27:1; 27:4; 27:14
Psalms 28:7; 29:11; 30:5; 31:24; 32:8; 33:4-5; 33:20-22; 34:4; 34:17-18; 37:4; 37:5; 37:7; 37:23-24; 40:1; 42:11; 46:1; 46:10; 51:10
Psalms 51:12; 55:22; 56:3-4; 62:1-2; 62:8; 63:1; 63:3-4; 68:5; 68:19; 69:30; 73:26; 86:5; 90:2; 90:12; 91:1-2; 91:4; 91:9-10; 91:11-12
Psalms 91:14-16; 92:1-2; 94:19; 95:1-3; 96:1-2; 100:1-2; 100:4-5; 103:1-2; 103:11-12; 103:13; 107:1; 116:1-2; 118:6; 118:8; 118:24
Psalms 119:18; 119:105; 119:114; 119:130; 119:165; 121:1-2; 121:3-4; 121:5-6; 121:7-8; 125:1-2; 126:5; 130:5; 133:1; 136:26; 138:3
Psalms 138:8; 139:13-14; 139:23-24; 143:8; 143:10; 145:3; 145:8-9; 145:18; 147:3; 149:4; 150:6
Proverbs 2:6; 3:5-6; 4:23; 9:10; 10:12; 11:25; 12:25; 15:1; 16:3; 16:9; 16:24; 17:9; 17:17; 17:22; 18:10; 18:24; 19:17; 19:20; 19:21
Proverbs 21:21; 22:6; 27:17; 29:25; 30:5; 31:25
Ecclesiastes 3:1; 4:9-10
Isaiah 1:18; 9:6; 12:2; 25:1; 26:3; 26:4; 32:17; 40:8; 40:28-29; 40:31; 41:10; 41:13; 43:1; 43:2; 43:18-19; 46:4; 53:5; 54:10; 54:17
Isaiah 55:6; 55:8-9; 55:12; 58:11; 60:1
Jeremiah 17:7-8; 29:11; 29:12-13; 31:3; 32:17; 33:3
Lamentations 3:22-23; 3:24-25
Micah 6:8; 7:7
Nahum 1:7
Habakkuk 3:17-18; 3:19
Zephaniah 3:17
Matthew 5:4; 5:7; 5:9; 5:14-16; 5:44-45; 6:9-13; 6:19-21; 6:33; 6:34; 7:7-8; 10:29-31; 11:28-30; 18:20; 19:26; 21:22; 22:37-39; 24:35
Matthew 25:40; 28:19-20
Mark 10:45; 11:24
Luke 6:31; 6:38; 19:10
John 1:1-3; 1:12; 1:14; 3:16; 3:17; 4:24; 6:35; 8:12; 8:32; 10:10; 11:25-26; 13:34-35; 14:1; 14:2-3; 14:6; 14:15; 14:27; 15:5; 15:7
John 15:9; 15:11; 15:12-13; 16:33
Acts 1:8; 16:31; 20:35
Romans 1:16; 5:1; 5:3-5; 5:8; 8:1; 8:18; 8:25; 8:26; 8:28; 8:31-32; 8:37; 8:38-39; 10:9; 10:17; 11:33; 12:1; 12:2; 12:9-10; 12:12; 12:15
Romans 12:18; 13:8; 15:4; 15:5-6; 15:13
1 Corinthians 2:9; 6:19-20; 10:13; 13:4-7; 13:13; 15:57; 15:58; 16:13-14
2 Corinthians 1:3-4; 4:8-9; 4:16-18; 5:7; 5:17; 9:7; 9:8; 12:9; 12:10
Galatians 2:20; 3:28; 5:13-14; 5:22-23; 6:2; 6:9-10
Ephesians 2:4-5; 2:8-9; 2:10; 3:20-21; 4:2-3; 4:32; 5:1-2; 6:10-11
Philippians 1:6; 2:3-4; 3:13-14; 4:6-7; 4:8; 4:13; 4:19
Colossians 1:16-17; 2:6-7; 3:1-2; 3:12-14; 3:15; 3:16; 3:17; 3:23-24; 4:2; 4:6
1 Thessalonians 5:11; 5:16-18
2 Thessalonians 3:3; 3:5; 3:16
1 Timothy 4:12
2 Timothy 1:7; 3:16-17; 4:7
Titus 2:11
Hebrews 4:12; 4:16; 6:10; 10:23; 10:24-25; 10:35-36; 11:1; 11:6; 12:1-2; 13:1-2; 13:5-6; 13:15; 13:16
James 1:2-4; 1:5; 1:12; 1:17; 1:19-20; 1:22; 3:17; 3:18; 4:10; 5:16
1 Peter 1:3; 2:9; 4:8; 4:10; 5:6-7; 5:10
2 Peter 3:9
1 John 1:7; 1:9; 3:1; 3:16; 3:18; 4:7-8; 4:9-10; 4:11-12; 4:16; 4:18; 4:19; 5:14-15
3 John 1:2
Revelation 4:11; 21:4`
  .trim()
  .split('\n')
  .flatMap((line) => {
    const [, book, places] = line.match(/^(.+?) (\d+:.+)$/)!;
    return places.split('; ').map((place) => `${book} ${place}`);
  });

/** A passage as one of the Bibles has it, or why it couldn't be read from that one. */
export interface VersePart {
  /** The Bible's abbreviation: "RVR60". */
  bible: string;
  /** As that Bible names it: "Juan 3:16". */
  reference?: string;
  text?: string;
  problem?: string;
}

/** The verse being shown, one part for each Bible; null when there's none. */
export const useVerse = create<{ shown: VersePart[] | null }>(() => ({ shown: null }));
export const closeVerse = () => useVerse.setState({ shown: null });
export const isVerseShown = () => useVerse.getState().shown !== null;

/** The Bibles it's read from, one or two: those chosen in Settings, else the ones Bible mode is set to. */
export function verseBibles(settings: Settings, bibles: BibleMeta[]): string[] {
  const here = (id: string | undefined) => [...offlineBibles(bibles), ...ONLINE_BIBLES].some((b) => b.id === id);
  const [main, parallel] = bibleSettings(settings, bibles[0]?.id).translations.map((t) => t.bibleId);
  // A Bible removed since it was chosen gives way to Bible mode's, or any there is.
  const first = [settings.verseBible, main, bibles[0]?.id, 'web'].find(here)!;
  const second = settings.verseSecondBible ?? parallel;
  return here(second) && second !== first ? [first, second] : [first];
}

const standard = new Map(STANDARD_BOOKS.map((b) => [b.code, b]));
const rangeOf = (passage: string) => parseReference(passage, STANDARD_BOOKS) as PassageRange;

/**
 * Whether a Bible has a passage under the usual numbers, so two Bibles show the same one. Some number
 * a chapter's verses differently, or the Psalms as the Greek does (its 133 is the others' 134).
 */
function numberedAlike(bible: BibleMeta, { book, chapter }: PassageRange): boolean {
  const own = bible.books.find((b) => b.code === book.code);
  // (3 John only ends in one verse or two.)
  const alike = (b: BibleBookMeta, c: number) => b.code === '3JN' || b.verses[c - 1] === standard.get(b.code)!.verses[c - 1];
  return !!own && alike(own, chapter) && (book.code !== 'PSA' || alike(own, 119));
}

/** A passage as it's quoted: in one paragraph, with "…" where it starts or stops partway through a sentence. */
export function quoted(passage: Passage): string {
  return passage.verses
    .map((v) => v.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?=\P{L}*\p{Ll})/u, '…')
    .replace(/[\s,;:–—-]+$/, '…');
}

/** How long an online Bible has to answer, in ms: the window isn't to open long after Lumen has. */
const PATIENCE = 6000;

async function readFrom(id: string, range: PassageRange, bibles: BibleMeta[]): Promise<VersePart> {
  const own = offlineBibles(bibles).find((b) => b.id === id);
  try {
    const passage = await (own
      ? lookupRange(own, range)
      : Promise.race([
          lookupOnline(id, range),
          new Promise<never>((_, no) => setTimeout(() => no(new Error('The online Bible service took too long to answer.')), PATIENCE)),
        ]));
    // A Bible that runs verses together has this one's words with the verse before.
    if (passage.verses[0].verse !== range.verse) throw new Error(`${passage.reference} starts partway through a verse there.`);
    return { bible: passage.translation_id, reference: passage.reference, text: quoted(passage) };
  } catch (e) {
    const online = ONLINE_BIBLES.find((b) => b.id === id);
    return { bible: (own ?? online)!.abbreviation, problem: e instanceof Error ? e.message : String(e) };
  }
}

/** The passages shown so far, so none comes round again before the others have. */
const SEEN = 'lumen-verses-seen';
function seen(): string[] {
  try {
    return JSON.parse(localStorage.getItem(SEEN) ?? '[]') as string[];
  } catch {
    return [];
  }
}

/** Another passage may do when a Bible on this computer hasn't this one's words; not when it's the internet that's missing. */
const TRIES = 5;

/** Picks a passage at random and reads it from each of the Bibles. */
export async function pickVerse(ids: string[], bibles: BibleMeta[]): Promise<VersePart[]> {
  const own = offlineBibles(bibles).filter((b) => ids.includes(b.id));
  const all = PASSAGES.filter((name) => own.every((b) => numberedAlike(b, rangeOf(name))));
  let before = seen();
  let left = all.filter((name) => !before.includes(name));
  if (!left.length) {
    // All of them have been shown: round again, though not with the last one.
    before = before.slice(-1);
    left = all.filter((name) => !before.includes(name));
  }
  let best = { name: '', parts: [] as VersePart[] };
  const read = ({ parts }: typeof best) => parts.filter((p) => p.text).length;
  for (let n = 0; n < TRIES && left.length; n++) {
    const [name] = left.splice(Math.floor(Math.random() * left.length), 1);
    const now = { name, parts: await Promise.all(ids.map((id) => readFrom(id, rangeOf(name), bibles))) };
    if (!best.name || read(now) > read(best)) best = now;
    if (now.parts.every((p, i) => p.text || !own.some((b) => b.id === ids[i]))) break;
  }
  if (read(best)) {
    try {
      localStorage.setItem(SEEN, JSON.stringify([...before, best.name]));
    } catch {
      // No room beside a very large library: it may come round again sooner.
    }
  }
  return best.parts;
}

/** Shows one now (`asked`: by the button in Settings). */
export async function showVerse(asked = true): Promise<void> {
  const { settings, bibles } = useStore.getState();
  const parts = await pickVerse(verseBibles(settings, bibles), bibles);
  if (parts.some((p) => p.text)) return useVerse.setState({ shown: parts });
  // With no Bible chosen or imported, an online one stands in: without the internet, Lumen just opens.
  if (asked || settings.verseBible || bibles.length)
    notify(`No verse of the day: ${parts[0]?.problem ?? 'none of its verses are in the Bibles chosen for it.'}`, 'error');
}

const OPENED = 'lumen-opened';

/** As Lumen opens, unless it's turned off. Its window reloading isn't another opening. */
export async function verseOnOpening(): Promise<void> {
  if (sessionStorage.getItem(OPENED)) return;
  sessionStorage.setItem(OPENED, '1');
  if (useStore.getState().settings.verseOfDay !== false) await showVerse(false);
}
