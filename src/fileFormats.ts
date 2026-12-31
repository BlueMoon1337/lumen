/**
 * Lumen's own files, written by File ▸ Export and read by File ▸ Import ▸ File…:
 *
 *   .lumen          a presentation, with the theme it uses
 *   .lumenbundle    the same, zipped with the images and videos its slides use
 *   .lumenplaylist  a playlist with its presentations, themes and media, zipped
 *   .lumenthemes    themes
 *
 * Each is (or, zipped, holds as lumen.json) a `LumenFile`; media files sit beside it as
 * media/<id>. Export ▸ Text… writes plain text in the lyrics format Reflow uses.
 */
import { zipSync, type Zippable } from 'fflate';
import { CCLI_LINE, presentationToText, withNewlines } from './lyrics';
import { plainText } from './richText';
import type { AppState } from './store';
import { ownFiles, withoutMissingFiles } from './slideshows';
import { backgroundMedia, withoutMedia } from './theme';
import type { Category, MediaItem, Playlist, PlaylistItem, Presentation, Slide, Theme } from './types';
import { cloneGroups } from './slideOps';
import { fitBytes, NAME_BYTES, uid, windowsSafeName } from './util';
import { bytesOf, filePart, readZip } from './zip';

export interface LumenFile {
  format: 'lumen';
  version: 1;
  kind: 'presentation' | 'playlist' | 'themes';
  presentations: Presentation[];
  themes: Theme[];
  /** Media the slides and themes use. A zipped file has each one's file at media/<id>. */
  media: MediaItem[];
  /**
   * Files presentations keep for themselves: an imported PowerPoint's or Keynote's slide pictures,
   * original file and model. A zipped file has each at media/<id>, as media.
   */
  files?: { id: string; mime: string }[];
  playlist?: { name: string; items: PlaylistItem[] };
}

export const EXTENSIONS = {
  presentation: 'lumen',
  bundle: 'lumenbundle',
  playlist: 'lumenplaylist',
  themes: 'lumenthemes',
} as const;

const JSON_NAME = 'lumen.json';
const mediaPath = (id: string) => `media/${id}`;

type Library = Pick<AppState, 'presentations' | 'themes' | 'media' | 'playlists'>;

/** Media a presentation or theme shows: slide media cues and backgrounds, theme backgrounds. */
export function mediaUsedBy(presentations: Presentation[], themes: Theme[]): string[] {
  const ids = new Set<string>();
  const add = (id: string | undefined) => id && ids.add(id);
  for (const p of presentations)
    for (const g of p.groups)
      for (const sl of g.slides) {
        add(sl.media);
        add(backgroundMedia(sl.background));
      }
  for (const t of themes) add(backgroundMedia(t.background));
  return [...ids];
}

/** The media items presentations and themes show. */
function mediaOf(s: Library, presentations: Presentation[], themes: Theme[]): MediaItem[] {
  const used = new Set(mediaUsedBy(presentations, themes));
  return used.size ? s.media.filter((m) => used.has(m.id)) : [];
}

function fileFor(s: Library, kind: LumenFile['kind'], presentations: Presentation[], themes: Theme[]): LumenFile {
  return {
    format: 'lumen',
    version: 1,
    kind,
    presentations: structuredClone(presentations),
    themes: structuredClone(themes),
    media: mediaOf(s, presentations, themes),
    files: [...new Map(presentations.flatMap(ownFiles).map((f) => [f.id, f])).values()],
  };
}

/** The themes presentations chose (those using the default theme follow the default where they're opened). */
const themesOf = (s: Library, presentations: Presentation[]) => s.themes.filter((t) => presentations.some((p) => p.themeId === t.id));

export function presentationFile(s: Library, id: string): LumenFile {
  const p = s.presentations[id];
  if (!p) throw new Error('There’s no presentation to export.');
  return fileFor(s, 'presentation', [p], themesOf(s, [p]));
}

/** What a presentation's file has besides the presentation: the theme it chose, and the media the two show. */
export function besidesIn(s: Library, p: Presentation): (Theme | MediaItem)[] {
  const themes = themesOf(s, [p]);
  return [...themes, ...mediaOf(s, [p], themes)];
}

export function playlistFile(s: Library, playlist: Playlist): LumenFile {
  const ids = [...new Set(playlist.items.flatMap((it) => (it.type === 'presentation' ? [it.presentationId] : [])))];
  const presentations = ids.map((id) => s.presentations[id]).filter(Boolean);
  const items = playlist.items.filter((it) => it.type === 'header' || s.presentations[it.presentationId]);
  return { ...fileFor(s, 'playlist', presentations, themesOf(s, presentations)), playlist: { name: playlist.name, items } };
}

export function themesFile(s: Library, themes: Theme[]): LumenFile {
  return fileFor(s, 'themes', [], themes);
}

export const encodeJson = (file: LumenFile) => new TextEncoder().encode(JSON.stringify(file, null, 2));

/** What a zipped file has in it, by name: lumen.json, and the media files there are (`stored`, by item). */
export function zipParts<T>(file: LumenFile, stored: ReadonlyMap<string, T>): { name: string; contents: T | Uint8Array }[] {
  return [
    { name: JSON_NAME, contents: encodeJson(file) },
    ...[...file.media, ...(file.files ?? [])].flatMap((m) => {
      const contents = stored.get(m.id);
      return contents === undefined ? [] : [{ name: mediaPath(m.id), contents }];
    }),
  ];
}

/** The zipped file, as a browser saves it (the media stored as it is: photos and videos don't compress). In the desktop app, the app makes it. */
export function zipFile(file: LumenFile, blobs: Map<string, Uint8Array>): Uint8Array {
  const entries: Zippable = {};
  for (const { name, contents } of zipParts(file, blobs)) entries[name] = name === JSON_NAME ? contents : [contents, { level: 0 }];
  return zipSync(entries);
}

/** Export ▸ Text…: the slides' words, with [Group] headers, as Reflow shows them, without the <b>, <i> and <u>. */
export function presentationText(p: Presentation): string {
  // A slide that's a picture (PowerPoint, Keynote, ProPresenter boxes) keeps its words beside it,
  // a gap between its boxes' words as there is on it. All plain before they're written, so ones
  // that are bold and look like a header still get the backslash that keeps them words.
  const words = (sl: Slide): Slide => ({
    ...sl,
    text: plainText(sl.source && !sl.text.trim() ? sl.source.text : sl.text),
    source: undefined,
  });
  const text = presentationToText({ ...p, groups: p.groups.map((g) => ({ ...g, slides: g.slides.map(words) })) });
  // Import takes SongSelect's line with the song's number for its credits.
  const lines = text.split('\n').map((l) => (CCLI_LINE.test(l) ? `\\${l}` : l));
  return `${p.title}\n\n${lines.join('\n')}\n`;
}

const isText = (...values: unknown[]) => values.every((v) => typeof v === 'string');
const isList = <T>(list: T[] | undefined, sound: (item: T) => boolean) =>
  Array.isArray(list) && list.every((item) => !!item && sound(item));

/** Whether a file has what everything in the library has: a part without it, damaged or made wrongly by something else, would come in broken. */
const isSound = (file: LumenFile) =>
  isList(
    file.presentations,
    (p) =>
      isText(p.id, p.title) &&
      isList(p.groups, (g) => isText(g.id, g.name, g.color) && isList(g.slides, (sl) => isText(sl.id, sl.text))) &&
      isList(p.arrangement ?? [], (id) => isText(id)),
  ) &&
  isList(file.themes, (t) => isText(t.id, t.name, t.background?.type)) &&
  isList(file.media, (m) => isText(m.id, m.name, m.kind)) &&
  (!file.playlist || (isText(file.playlist.name) && isList(file.playlist.items, (it) => isText(it.type))));

/** The media in a zipped Lumen file, by its items' ids: each is read when it's asked for. */
export type MediaInFile = Map<string, () => Promise<Blob>>;

/** Reads a Lumen file, zipped or not. Throws a message for the operator if it isn't one. */
export async function readLumenFile(from: Blob): Promise<{ file: LumenFile; blobs: MediaInFile }> {
  let json = from;
  const blobs: MediaInFile = new Map();
  // A zip starts "PK".
  const start = await bytesOf(filePart(from, 0, Math.min(2, from.size)));
  if (start[0] === 0x50 && start[1] === 0x4b) {
    const damaged = () => {
      throw new Error('This Lumen file is damaged: part of it is missing.');
    };
    const entries = await readZip(from).catch(damaged);
    if (!entries.has(JSON_NAME)) throw new Error('This isn’t a Lumen file.');
    json = await entries.get(JSON_NAME)!().catch(damaged);
    for (const [name, read] of entries) if (name.startsWith('media/')) blobs.set(name.slice(6), read);
  }
  let file: LumenFile;
  try {
    file = JSON.parse(new TextDecoder().decode(await bytesOf(json))) as LumenFile;
  } catch {
    throw new Error('This isn’t a Lumen file.');
  }
  if (file?.format !== 'lumen' || !Array.isArray(file.presentations) || !Array.isArray(file.themes) || !Array.isArray(file.media))
    throw new Error('This isn’t a Lumen file.');
  if (file.version > 1) throw new Error('This file is from a newer Lumen. Update Lumen to open it.');
  if (!isSound(file)) throw new Error('This Lumen file is damaged.');
  return { file, blobs };
}

export interface ImportPlan {
  /** Themes to add, and what each file theme's id becomes. */
  themes: Theme[];
  themeIds: Map<string, string>;
  /** Media to add (their files are in the bundle). */
  media: MediaItem[];
  /** Presentations' own files to store (their files are in the bundle). */
  files: { id: string; mime: string }[];
  /** The presentations to create, with the themes and media they point at sorted out. */
  presentations: Presentation[];
  /** File presentation id → its new id. */
  presentationIds: Map<string, string>;
  playlist?: { name: string; items: PlaylistItem[] };
}

/** `name`, or "name 2", "name 3"… if `taken` has it. */
function freeName(name: string, taken: string[]): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  let n = 2;
  while (used.has(`${name} ${n}`.toLowerCase())) n++;
  return `${name} ${n}`;
}

/** Whether `name` is `base`, or `base` numbered by freeName ("Worship 2"). */
const isNamed = (name: string, base: string) =>
  name.toLowerCase() === base.toLowerCase() ||
  (name.toLowerCase().startsWith(`${base.toLowerCase()} `) && /^\d+$/.test(name.slice(base.length + 1)));

/** What a theme looks like, whatever its name and id (and a picture it had before its color). */
const lookOf = (t: Theme) =>
  JSON.stringify({ ...t, id: '', name: '', background: { ...t.background, mediaId: backgroundMedia(t.background) } });

/**
 * Works out what importing a Lumen file adds to a library. Presentations always come in as
 * new ones in `category`. A theme the library already has (the same, or the copy an earlier
 * import made of it) is shared; one that differs comes in as a copy (named "Name 2"). Media the
 * library already has is shared too; media the file has no file for, and the library doesn't have,
 * is left off the slides.
 */
export function planImport(s: Library, file: LumenFile, blobs: ReadonlyMap<string, unknown>, category: Category): ImportPlan {
  const media = file.media.filter((m) => !s.media.some((x) => x.id === m.id) && blobs.has(m.id));
  const known = new Set([...s.media.map((m) => m.id), ...media.map((m) => m.id)]);
  const keep = (id: string | undefined) => (id && known.has(id) ? id : undefined);

  const themes: Theme[] = [];
  const themeIds = new Map<string, string>();
  for (const inFile of file.themes) {
    const t = keep(inFile.background.mediaId) ? inFile : { ...inFile, background: { ...inFile.background, mediaId: undefined } };
    const mine = s.themes.find((x) => x.id === t.id);
    const same =
      mine && (JSON.stringify(mine) === JSON.stringify(inFile) || lookOf(mine) === lookOf(t))
        ? mine
        : s.themes.find((x) => isNamed(x.name, t.name) && lookOf(x) === lookOf(t));
    if (same) themeIds.set(t.id, same.id);
    else {
      // A changed copy of one the library has, or another theme by a name it uses, gets a name of its own ("Worship 2").
      const name = freeName(
        t.name,
        [...s.themes, ...themes].map((x) => x.name),
      );
      const theme = mine ? { ...t, id: uid(), name } : { ...t, name };
      themes.push(theme);
      themeIds.set(t.id, theme.id);
    }
  }

  // Presentations' own files: those in the bundle, or already kept by the library's.
  const files = (file.files ?? []).filter((f) => blobs.has(f.id));
  const stored = new Set([...files.map((f) => f.id), ...Object.values(s.presentations).flatMap((p) => ownFiles(p).map((f) => f.id))]);

  const presentationIds = new Map<string, string>();
  const presentations = file.presentations.map((original): Presentation => {
    const p = withNewlines(withoutMissingFiles(original, (id) => stored.has(id)));
    const id = uid();
    presentationIds.set(p.id, id);
    const { hidden: _hidden, ...rest } = p;
    return {
      ...rest,
      id,
      category,
      themeId: p.themeId && themeIds.get(p.themeId),
      // Slides and groups of its own, as one file imported twice makes two presentations.
      ...cloneGroups({
        groups: p.groups.map((g) => ({
          ...g,
          slides: g.slides.map((sl) => withoutMedia(sl, (m) => !known.has(m))),
        })),
        arrangement: p.arrangement ?? [],
      }),
      updatedAt: Date.now(),
    };
  });
  const playlist = file.playlist && {
    name: file.playlist.name,
    items: file.playlist.items.flatMap((it): PlaylistItem[] => {
      if (it.type === 'header') return [{ ...it, id: uid() }];
      const id = presentationIds.get(it.presentationId);
      return id ? [{ id: uid(), type: 'presentation', presentationId: id }] : [];
    }),
  };
  return { themes, themeIds, media, files, presentations, presentationIds, playlist };
}

/** A file name from a title: no characters file systems refuse, not too long. */
export function safeFileName(title: string, fallback = 'Untitled'): string {
  const name = title
    .replace(/[/\\:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+/, '');
  return windowsSafeName(fitBytes([...name].slice(0, 120).join(''), NAME_BYTES).trim()) || fallback;
}
