import { putBibleText, type BibleMeta } from './bible';
import { readLumenFile, planImport, safeFileName } from './fileFormats';
import { COPPERPLATE, faceName, readFontInfo, splitFontCollection } from './fonts';
import { parseProPlaylist } from './import/proplaylist';
import { parseProPresenter7, type ImportedPresentation } from './import/propresenter';
import { parseRvBible } from './import/rvbible';
import { baseName } from './import/zip';
import { groupPresets, importedGroupColor } from './labels';
import { getSequence, HEADER, readLyrics, songsIn } from './lyrics';
import { undoBatch } from './history';
import { finderName } from './finder';
import { putMediaBlob, storeMediaFile } from './media';
import { dismiss, notify, renotify } from './notices';
import { createSlideshow, readKeynote, readPowerPoint, slideshowLibrary } from './slideshowImport';
import { useStore } from './store';
import type { EditableSlide } from './deck';
import { renderDeckSlide } from './deckRender';
import { OLD_POWERPOINT_FILES, POWERPOINT_FILES, slideWords } from './slideshows';
import { putSlidePicture } from './thumbnails';
import type { Category, FontMeta, Group, PlaylistItem, Slide, SlideSource } from './types';
import { fileTitle, newlines, readTextFile, uid } from './util';
import { bytesOf } from './zip';

/** File types File ▸ Import ▸ File… and drag-and-drop accept. */
const IMPORTED = [
  'pro',
  'proplaylist',
  'txt',
  'rvbible',
  'lumen',
  'lumenbundle',
  'lumenplaylist',
  'lumenthemes',
  ...POWERPOINT_FILES,
  'key',
];
export const IMPORT_ACCEPT = [...IMPORTED.map((e) => `.${e}`), 'text/plain'].join();

/** Files `importFiles` takes (or explains it can't: old PowerPoint and ProPresenter 6), rather than the media bin. */
export const isImportFile = (file: File) => [...IMPORTED, ...OLD_POWERPOINT_FILES, 'pro6'].includes(extension(file));

export interface LumenImportResult {
  presentationIds: string[];
  playlistId: string | null;
  playlistName: string | null;
  themes: number;
  /** Themes the library already had, the same, so shared rather than added. */
  sharedThemes: number;
  media: number;
  /** Media and slide files that couldn't be stored, so were left out. */
  failed: string[];
}

/**
 * Imports a Lumen file (File ▸ Export's): its presentations into `category`, and its playlist, themes
 * and media. `progress` hears how much of a big video is copied, in percent.
 */
export async function importLumenFile(
  file: File,
  category: Category,
  progress?: (name: string, percent: number) => void,
): Promise<LumenImportResult> {
  const { file: data, blobs } = await readLumenFile(file);
  const s = useStore.getState();
  let plan = planImport(s, data, blobs, category);
  // A file that can't be stored (the disk is full, say) is left out; the rest still come in.
  const failed: string[] = [];
  const unstored = new Set<string>();
  for (const m of plan.media) {
    try {
      await storeMediaFile(m.id, await blobs.get(m.id)!(), finderName(m), m.kind, m.mime, {
        progress: (percent) => progress?.(m.name, percent),
      });
    } catch (e) {
      unstored.add(m.id);
      failed.push(`${m.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  for (const m of plan.files) {
    try {
      await putMediaBlob(m.id, new Blob([await bytesOf(await blobs.get(m.id)!())], { type: m.mime }));
    } catch (e) {
      unstored.add(m.id);
      failed.push(`A slide picture: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // Planned again without what couldn't be stored, so no theme or slide points at it.
  if (unstored.size) plan = planImport(s, data, new Map([...blobs].filter(([id]) => !unstored.has(id))), category);
  const media = plan.media;
  if (media.length) s.addMedia(media);
  if (plan.themes.length) s.addThemes(plan.themes);
  if (plan.presentations.length) s.addPresentations(plan.presentations);
  const playlistId = plan.playlist ? s.addPlaylist(plan.playlist.name, plan.playlist.items) : null;
  return {
    presentationIds: plan.presentations.map((p) => p.id),
    playlistId,
    playlistName: playlistId ? (useStore.getState().playlists.find((pl) => pl.id === playlistId)?.name ?? null) : null,
    themes: plan.themes.length,
    sharedThemes: data.themes.filter((t) => plan.themeIds.get(t.id) === t.id && !plan.themes.some((x) => x.id === t.id)).length,
    media: media.length,
    failed,
  };
}

/**
 * File ▸ New Presentation, as in ProPresenter: one blank slide in a group called "Group", with no
 * background (transparent, so it shows over whatever media is playing), open in the editor.
 */
export function newPresentation(category: Category = 'song', title?: string): string {
  const s = useStore.getState();
  const group: Group = { id: uid(), name: 'Group', color: NEW_GROUP_COLOR, slides: [{ id: uid(), text: '' }] };
  const id = s.createPresentation({
    title: title || (category === 'song' ? 'Untitled Song' : 'Untitled'),
    category,
    groups: [group],
    arrangement: [group.id],
    background: { type: 'none', color: '#000000', color2: '#000000' },
  });
  s.select(id);
  s.setUI({ mode: 'edit', sidebar: 'library', libraryCategory: category, editSlideId: group.slides[0].id, editTextSelected: true });
  return id;
}

/** A new presentation's group: grey, as ProPresenter's. */
const NEW_GROUP_COLOR = '#5f6368';

export const extension = (file: File) => file.name.toLowerCase().match(/\.([^.]+)$/)?.[1] ?? '';

/** Songs set in Copperplate in ProPresenter get the matching Lumen theme: transparent, no shadow, wide text box. */
function themeFor(data: ImportedPresentation): string | undefined {
  if (data.style?.fontFamily !== COPPERPLATE) return undefined;
  return useStore.getState().themes.some((t) => t.id === 'theme-copperplate') ? 'theme-copperplate' : undefined;
}

/** An imported slide kept as boxes: its model and its picture (drawn with nothing behind it), stored. */
async function storeBoxSlide(deck: EditableSlide, number: number): Promise<SlideSource> {
  const model = uid();
  await putMediaBlob(model, new Blob([JSON.stringify(deck)], { type: 'application/json' }));
  const picture = uid();
  await putSlidePicture(picture, await renderDeckSlide(deck, deck.slide, new Map()));
  return { picture, text: deck.slide.text, number, model };
}

export async function createFromImport(data: ImportedPresentation, category: Category): Promise<string> {
  const presets = groupPresets(useStore.getState().settings);
  let number = 0;
  const groups: Group[] = [];
  for (const g of data.groups) {
    const slides: Slide[] = [];
    for (const sl of g.slides) {
      number++;
      const extra = { ...(sl.notes ? { notes: sl.notes } : {}), ...(sl.label ? { label: sl.label } : {}) };
      if (sl.deck) slides.push({ id: uid(), text: '', ...extra, source: await storeBoxSlide(sl.deck, number) });
      else slides.push({ id: uid(), text: sl.text, ...extra, ...(sl.style ? { style: sl.style } : {}) });
    }
    groups.push({ id: uid(), name: g.name, color: importedGroupColor(g.name, g.color, presets), slides });
  }
  return useStore.getState().createPresentation({
    title: data.title,
    category,
    groups,
    arrangement: data.arrangement.map((i) => groups[i].id),
    author: data.author,
    artist: data.artist,
    album: data.album,
    publisher: data.publisher,
    year: data.year,
    ccli: data.ccli,
    showCopyright: data.showCopyright,
    transition: data.transition,
    style: data.style,
    themeId: themeFor(data),
  });
}

/** Reuses an identical song already in the library (giving it the imported font if it has none), or creates it. */
async function reuseOrCreate(data: ImportedPresentation, category: Category): Promise<{ id: string; reused: boolean }> {
  const existing = findIdentical(data);
  if (!existing) return { id: await createFromImport(data, category), reused: false };
  const s = useStore.getState();
  const p = s.presentations[existing];
  if (data.style && !p.style) s.updatePresentation(existing, { style: data.style, themeId: p.themeId ?? themeFor(data) });
  return { id: existing, reused: true };
}

/** A library presentation with the same title and slides, so re-importing doesn't duplicate songs. */
function findIdentical(data: ImportedPresentation): string | undefined {
  const texts = data.arrangement.flatMap((i) => data.groups[i].slides.map((s) => s.text)).join('\u0000');
  const title = data.title.toLowerCase();
  return Object.values(useStore.getState().presentations).find(
    (p) =>
      !p.hidden &&
      p.title.toLowerCase() === title &&
      getSequence(p)
        .map((e) => slideWords(e.slide))
        .join('\u0000') === texts,
  )?.id;
}

export interface PlaylistImportResult {
  playlistIds: string[];
  names: string[];
  added: number;
  reused: number;
  missing: string[];
  /** Songs in the file that couldn't be read, with why. */
  unreadable: string[];
}

/** Imports a ProPresenter `.proplaylist`: its songs (once each) and then the playlist(s) in order. */
export async function importPlaylistFile(file: File, category: Category = 'song'): Promise<PlaylistImportResult> {
  const bundle = parseProPlaylist(new Uint8Array(await file.arrayBuffer()));
  if (!bundle.playlists.length) throw new Error('This playlist file has no playlists in it.');
  const s = useStore.getState();
  const result: PlaylistImportResult = { playlistIds: [], names: [], added: 0, reused: 0, missing: [], unreadable: [] };
  const done = new Map<string, string>();

  for (const playlist of bundle.playlists) {
    const items: PlaylistItem[] = [];
    for (const item of playlist.items) {
      if (item.type === 'header') {
        items.push({ id: uid(), type: 'header', label: item.label });
        continue;
      }
      if (!item.file) {
        result.missing.push(item.name);
        continue;
      }
      const key = `${item.file}#${item.arrangementId ?? ''}`;
      let id = done.get(key);
      if (!id) {
        // A song that can't be read is left out; the rest of the playlist still comes in.
        let data: ImportedPresentation;
        try {
          data = parseProPresenter7(bundle.files.get(item.file)!, fileTitle(baseName(item.file)), item.arrangementId);
        } catch (e) {
          result.unreadable.push(`${item.name}: ${e instanceof Error ? e.message : String(e)}`);
          continue;
        }
        const r = await reuseOrCreate(data, category);
        id = r.id;
        if (r.reused) result.reused++;
        else result.added++;
        done.set(key, id);
      }
      items.push({ id: uid(), type: 'presentation', presentationId: id });
    }
    result.playlistIds.push(s.addPlaylist(playlist.name, items));
    result.names.push(playlist.name);
  }
  return result;
}

/** Adds font files (.ttf, .otf, .woff, .woff2, .ttc) for use on slides; collections add each face. */
export async function addFontFiles(files: File[]): Promise<FontMeta[]> {
  const added: FontMeta[] = [];
  const failed: string[] = [];
  for (const file of files) {
    if (!/\.(ttf|otf|woff2?|ttc)$/i.test(file.name)) {
      failed.push(`${file.name}: not a font file`);
      continue;
    }
    try {
      for (const face of splitFontCollection(new Uint8Array(await file.arrayBuffer()))) {
        const data = face.slice();
        // Make sure this browser can actually use the font before keeping it.
        if (typeof FontFace !== 'undefined') await new FontFace('lumen-font-check', data.buffer).load();
        const meta: FontMeta = { id: uid(), ...readFontInfo(data, file.name), fileName: file.name };
        await putMediaBlob(meta.id, new Blob([data]));
        added.push(meta);
      }
    } catch {
      failed.push(`${file.name}: this font file could not be read`);
    }
  }
  if (added.length) {
    useStore.getState().addFonts(added);
    const families = [...new Set(added.map((f) => f.family))].map(
      (family) =>
        `${family} (${added
          .filter((f) => f.family === family)
          .map(faceName)
          .join(', ')})`,
    );
    notify(`Added ${families.join(', ')}. Choose ${families.length === 1 ? 'it' : 'them'} from any font menu.`, 'success');
  }
  if (failed.length) notify(`Could not add ${failed.join('\n')}`, 'error');
  return added;
}

export async function importBibleFile(file: File): Promise<BibleMeta> {
  const bible = parseRvBible(new Uint8Array(await file.arrayBuffer()), fileTitle(file.name));
  const meta: BibleMeta = {
    id: uid(),
    name: bible.name,
    abbreviation: bible.abbreviation,
    language: bible.language,
    license: bible.license,
    books: bible.books.map((b) => ({ code: b.code, name: b.name, short: b.short, abbr: b.abbr, verses: b.chapters.map((c) => c.length) })),
  };
  await putBibleText(meta.id, {
    books: Object.fromEntries(bible.books.map((b) => [b.code, b.chapters])),
    joined: Object.fromEntries(bible.books.map((b) => [b.code, b.joined])),
  });
  useStore.getState().addBible(meta);
  return meta;
}

/** A playlist files were dropped on, and where: the presentations they bring go in it there. */
export interface ImportInto {
  playlistId: string;
  index: number;
}

/** What Edit ▸ Undo calls an import of these files. */
export const importLabel = (files: File[]) => (files.length === 1 ? `Import ${files[0].name}` : `Import ${files.length} Files`);

/**
 * Imports songs, playlists, lyrics and Bibles; the whole import is one step to undo. Presentations go
 * in `category`: one library for all the files, or each file's own.
 */
export function importFiles(
  files: File[],
  category: Category | ((file: File) => Category) = useStore.getState().libraryCategory,
  into?: ImportInto,
) {
  const libraryOf = typeof category === 'function' ? category : () => category;
  return undoBatch(importLabel(files), () => importAll(files, libraryOf, into));
}

/**
 * Imports ProPresenter 7 presentations (.pro) and playlists (.proplaylist), slideshows, Lumen's own
 * files, plain-text lyrics (.txt) and ProPresenter Bibles (.rvbible), then reports what happened.
 */
async function importAll(files: File[], libraryOf: (file: File) => Category, into?: ImportInto) {
  if (!files.length) return;
  const working =
    files.length > 3 ||
    files.some((f) =>
      ['rvbible', 'proplaylist', 'lumenbundle', 'lumenplaylist', 'lumenthemes', ...POWERPOINT_FILES, 'key'].includes(extension(f)),
    )
      ? notify(`Importing ${files.length} file${files.length === 1 ? '' : 's'}…`, 'info', 0)
      : null;
  const s = useStore.getState();
  const failed: string[] = [];
  const bibles: string[] = [];
  const playlists: string[] = [];
  const missing: string[] = [];
  /** Slideshows with something on their slides that couldn't be drawn, and what. */
  const undrawn: string[] = [];
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  let presentations = 0;
  let themes = 0;
  let sharedThemes = 0;
  let media = 0;
  let reused = 0;
  let lastId: string | null = null;
  /** The presentations the files brought (new, or already in the library), outside playlist files. */
  const brought: string[] = [];
  let lastCategory = libraryOf(files[0]);
  let openPlaylist: string | null = null;

  for (const file of files) {
    const category = libraryOf(file);
    try {
      switch (extension(file)) {
        case 'pro': {
          const data = parseProPresenter7(new Uint8Array(await file.arrayBuffer()), fileTitle(file.name));
          const r = await reuseOrCreate(data, category);
          if (r.reused) reused++;
          else presentations++;
          lastId = r.id;
          brought.push(r.id);
          break;
        }
        case 'txt': {
          // (ProPresenter writes several songs to one file.)
          for (const song of songsIn(newlines(await readTextFile(file)))) {
            // SongSelect's (and song sites') section names and footer are read for what they are, not words.
            const { text, title, details } = readLyrics(song, true);
            // A first line on its own that the file is named after is the title, not a slide.
            const head = /^([^\n]+)\n[ \t]*\n/.exec(text);
            const titled = !title && head && !HEADER.test(head[1].trim()) && safeFileName(head[1]) === fileTitle(file.name);
            lastId = s.createPresentation(
              { title: title ?? (titled ? head[1].trim() : fileTitle(file.name)), category, ...details },
              titled ? text.slice(head[0].length) : text,
            );
            brought.push(lastId);
            presentations++;
          }
          break;
        }
        case 'proplaylist': {
          const r = await importPlaylistFile(file, category);
          playlists.push(...r.names);
          missing.push(...r.missing);
          failed.push(...r.unreadable.map((why) => `${file.name} ▸ ${why}`));
          presentations += r.added;
          reused += r.reused;
          openPlaylist = r.playlistIds[0] ?? openPlaylist;
          break;
        }
        case 'rvbible':
          bibles.push((await importBibleFile(file)).abbreviation);
          break;
        case 'lumen':
        case 'lumenbundle':
        case 'lumenplaylist':
        case 'lumenthemes': {
          const r = await importLumenFile(file, category, (name, percent) => {
            if (working) renotify(working, `Importing ${file.name}: “${name}”, ${percent}%…`);
          });
          presentations += r.presentationIds.length;
          lastId = r.presentationIds.at(-1) ?? lastId;
          if (!r.playlistId) brought.push(...r.presentationIds);
          if (r.playlistId) {
            playlists.push(r.playlistName ?? 'Playlist');
            openPlaylist = r.playlistId;
          }
          themes += r.themes;
          sharedThemes += r.sharedThemes;
          media += r.media;
          failed.push(...r.failed.map((why) => `${file.name} ▸ ${why}`));
          break;
        }
        case 'pptx':
        case 'ppsx':
        case 'pptm':
        case 'ppsm':
        case 'key': {
          // PowerPoint and Keynote presentations go in their own library, whichever is open.
          const progress = (done: number, total: number) =>
            working && renotify(working, `Importing ${file.name}: slide ${done} of ${total}…`);
          const data = extension(file) === 'key' ? await readKeynote(file, progress) : await readPowerPoint(file, progress);
          lastId = await createSlideshow(data);
          const { objects = 0, pictures = 0 } = data.undrawn ?? {};
          const left = [
            objects && plural(objects, objects === 1 ? 'chart or other object' : 'charts or other object'),
            pictures && plural(pictures, 'picture'),
          ].filter(Boolean);
          if (left.length) undrawn.push(`“${data.title}” has ${left.join(' and ')}`);
          brought.push(lastId);
          lastCategory = slideshowLibrary();
          presentations++;
          break;
        }
        case 'ppt':
        case 'pps':
          throw new Error(`PowerPoint 97–2003 files (.${extension(file)}) can’t be read. Open it in PowerPoint and save it as .pptx`);
        case 'pro6':
          throw new Error('ProPresenter 6 files are not supported yet');
        default:
          throw new Error('not a supported file type');
      }
    } catch (e) {
      failed.push(`${file.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (working) dismiss(working);
  if (into && brought.length) {
    // Dropped on a playlist: they go in it, where they were dropped, and it stays open (also when a
    // playlist file, which makes a playlist of its own, was dropped with them).
    const st = useStore.getState();
    st.addManyToPlaylist(brought, into.index, into.playlistId);
    st.setActivePlaylist(into.playlistId);
    st.setUI({ sidebar: 'playlist', mode: 'show' });
    const items = useStore.getState().playlists.find((p) => p.id === into.playlistId)?.items ?? [];
    // The one just put there, of a song that's in the playlist twice now.
    const item = [items[into.index], ...items].find((it) => it?.type === 'presentation' && it.presentationId === brought[0]);
    if (item) st.select(brought[0], item.id);
  } else if (openPlaylist) {
    // Show the imported playlist with its first song selected, ready to run.
    const st = useStore.getState();
    const first = st.playlists.find((p) => p.id === openPlaylist)?.items.find((it) => it.type === 'presentation');
    st.setActivePlaylist(openPlaylist);
    st.setUI({ sidebar: 'playlist', mode: 'show' });
    if (first?.type === 'presentation') st.select(first.presentationId, first.id);
  } else if (lastId) {
    s.select(lastId);
    // The library it's in: a song already kept elsewhere is shown where it is.
    const where = useStore.getState().presentations[lastId]?.category ?? lastCategory;
    s.setUI({ sidebar: 'library', libraryCategory: where, mode: 'show' });
  }
  const done = [
    playlists.length && `playlist${playlists.length === 1 ? '' : 's'} ${playlists.map((n) => `“${n}”`).join(', ')}`,
    presentations && plural(presentations, playlists.length ? 'new song' : 'presentation'),
    bibles.length && `Bible ${bibles.join(', ')} (use it from the Bible button)`,
    themes && plural(themes, 'theme'),
    media && `${plural(media, 'media file')} (in the media bin)`,
  ].filter(Boolean);
  if (!done.length && reused) notify(`${plural(reused, 'song')} already in your library, so nothing was duplicated.`, 'success');
  else if (!done.length && sharedThemes)
    notify(
      `${sharedThemes === 1 ? 'That theme is' : `Those ${sharedThemes} themes are`} already in Lumen, so nothing was duplicated.`,
      'success',
    );
  if (done.length) {
    const kept = reused
      ? ` ${plural(reused, 'song')} already in your library ${reused === 1 ? 'was' : 'were'} kept instead of duplicated.`
      : '';
    notify(`Imported ${done.join(' and ')}.${kept}`, 'success');
  }
  if (missing.length) notify(`Not included in the playlist file, so skipped: ${missing.join(', ')}`, 'error');
  if (undrawn.length)
    notify(
      `${undrawn.join(', ')} that Lumen can’t draw, so ${undrawn.length === 1 ? 'its' : 'their'} slides show without. ` +
        'In PowerPoint, cut each one and put it back with Paste Special ▸ Picture (PNG), then import the file again.',
      'info',
      15000,
    );
  if (failed.length)
    notify(`Could not import ${failed.length === 1 ? failed[0] : `${failed.length} files:\n${failed.join('\n')}`}`, 'error');
}
