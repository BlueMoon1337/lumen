/**
 * Deleting things, from menus, buttons and the Delete key. Whatever holds other things (a
 * presentation, a playlist, a group of slides, a library) asks first and says what goes with
 * it; a single slide or playlist entry goes straight away, as in ProPresenter. All of it can
 * be undone.
 */
import { filesGoToo } from '../mediaFiles';
import { undoBatch } from '../history';
import { getSequence, UNNAMED_GROUP } from '../lyrics';
import { useMissingMedia } from '../media';
import { notify } from '../notices';
import { useStore } from '../store';
import { backgroundMedia } from '../theme';
import type { MediaItem, Presentation, Slide, SpecialTab } from '../types';
import { confirmThen } from './Ask';
import { placeInShow } from './slideSelection';
import { shortcut } from './ui';

const st = () => useStore.getState();
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const sentences = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');

/** "You can undo this with ⌘Z." */
export const undoHint = () => `You can undo this with ${shortcut('Z')}.`;

const slidesOf = (p: Presentation) => p.groups.flatMap((g) => g.slides);

const usesMedia = (p: Presentation, id: string) =>
  slidesOf(p).filter((sl) => sl.media === id || backgroundMedia(sl.background) === id).length;

export function deletePresentation(id: string) {
  const s = st();
  const p = s.presentations[id];
  if (!p) return;
  const playlists = s.playlists.filter((pl) => pl.items.some((it) => it.type === 'presentation' && it.presentationId === id)).length;
  const live = s.live.slide?.presentationId === id || s.live.announcement?.presentationId === id;
  confirmThen(
    {
      title: `Delete “${p.title}”?`,
      message: sentences(
        playlists > 0 && `It comes out of ${playlists === 1 ? 'the playlist' : `the ${playlists} playlists`} it’s in, too.`,
        live && 'It’s on screen, and will be cleared.',
        undoHint(),
      ),
      confirmLabel: 'Delete',
      danger: true,
    },
    () => st().deletePresentation(id),
  );
}

/** Deletes several presentations (the library's highlight) after one question, as one step to undo. */
export function deletePresentations(ids: string[]) {
  const s = st();
  const doomed = ids.flatMap((id) => s.presentations[id] ?? []);
  if (doomed.length <= 1) return doomed[0] && deletePresentation(doomed[0].id);
  const gone = new Set(doomed.map((p) => p.id));
  const inPlaylists = s.playlists.some((pl) => pl.items.some((it) => it.type === 'presentation' && gone.has(it.presentationId)));
  const live = [s.live.slide, s.live.announcement].some((ref) => ref && gone.has(ref.presentationId));
  confirmThen(
    {
      title: `Delete ${count(doomed.length, 'presentation')}?`,
      message: sentences(
        inPlaylists && 'They come out of the playlists they’re in, too.',
        live && 'One of them is on screen, and will be cleared.',
        undoHint(),
      ),
      confirmLabel: 'Delete',
      danger: true,
    },
    () => st().deletePresentations(doomed.map((p) => p.id)),
  );
}

/** Deletes a slide (no question: it's one slide, and Undo brings it back). */
export const deleteSlide = (presentationId: string, slideId: string) => deleteSlides(presentationId, [slideId]);

/** Takes slides away with `remove`, then selects the slide after them (in Edit, it opens on the canvas). Returns how many went, and where the first was. */
function removeSlides(presentationId: string, slideIds: string[], remove: (ids: string[]) => void) {
  const s = st();
  const p = s.presentations[presentationId];
  if (!p) return null;
  // In Show, by the order there, where a repeated group's slides come again: from the one that was clicked.
  const inShow = s.mode === 'show';
  const slides = inShow ? getSequence(p).map((e) => e.slide) : slidesOf(p);
  const gone = new Set(slideIds);
  const ids = slidesOf(p).flatMap((sl) => (gone.has(sl.id) ? [sl.id] : []));
  const positions = ids.map((id) => (inShow ? placeInShow(p, id) : slides.findIndex((sl) => sl.id === id))).filter((i) => i >= 0);
  if (!positions.length) return null;
  const first = Math.min(...positions);
  const stays = (sl: Slide) => !gone.has(sl.id);
  const neighbour = slides.slice(Math.max(...positions) + 1).find(stays) ?? slides.slice(0, first).reverse().find(stays);
  const editing = s.editSlideId !== null && gone.has(s.editSlideId);
  remove(ids);
  if (neighbour)
    st().setUI({ selectedSlideIds: [neighbour.id], ...(editing ? { editSlideId: neighbour.id, editTextSelected: false } : {}) });
  return { count: ids.length, first };
}

/** Deletes slides straight away (Undo brings them back), and selects the slide after them. */
export function deleteSlides(presentationId: string, slideIds: string[]) {
  const done = removeSlides(presentationId, slideIds, (ids) => st().deleteSlides(presentationId, ids));
  if (!done) return;
  notify(`${done.count === 1 ? `Deleted slide ${done.first + 1}` : `Deleted ${done.count} slides`}. ${undoHint()}`, 'info', 3500);
}

/** Cuts slides, and selects the slide after them, as deleting does (so a Paste goes where the selection is). */
export function cutSlides(presentationId: string, slideIds: string[]) {
  removeSlides(presentationId, slideIds, (ids) => st().cutSlides(presentationId, ids));
}

export function deleteGroup(presentationId: string, groupId: string) {
  const p = st().presentations[presentationId];
  const group = p?.groups.find((g) => g.id === groupId);
  if (!p || !group) return;
  const run = () => st().deleteGroup(presentationId, groupId);
  const name = group.name || UNNAMED_GROUP;
  if (group.slides.length <= 1) {
    run();
    return void notify(`Deleted “${name}”. ${undoHint()}`, 'info', 3500);
  }
  confirmThen(
    {
      title: `Delete “${name}” and its ${count(group.slides.length, 'slide')}?`,
      message: undoHint(),
      confirmLabel: 'Delete',
      danger: true,
    },
    run,
  );
}

export function deletePlaylist(id: string) {
  const s = st();
  const pl = s.playlists.find((x) => x.id === id);
  if (!pl) return;
  if (s.playlists.length <= 1) return void notify('Lumen keeps at least one playlist. Make another before deleting this one.', 'info');
  const items = pl.items.filter((it) => it.type === 'presentation').length;
  confirmThen(
    {
      title: `Delete the playlist “${pl.name}”?`,
      message: sentences(items > 0 && `Its ${count(items, 'presentation')} stay in the library.`, undoHint()),
      confirmLabel: 'Delete',
      danger: true,
    },
    () => st().deletePlaylist(id),
  );
}

/** Takes an entry (a presentation or a header) out of the open playlist; the presentation stays in the library. */
export function removePlaylistItem(itemId: string) {
  const s = st();
  const pl = s.playlists.find((x) => x.items.some((it) => it.id === itemId));
  const item = pl?.items.find((it) => it.id === itemId);
  if (!pl || !item) return;
  // Select the entry that takes its place, so Delete can go on down the list.
  const at = pl.items.indexOf(item);
  const next = [...pl.items.slice(at + 1), ...pl.items.slice(0, at).reverse()].find((it) => it.type === 'presentation');
  const wasSelected = s.selectedPlaylistItemId === itemId;
  s.removePlaylistItem(itemId);
  if (wasSelected && next?.type === 'presentation') st().select(next.presentationId, next.id);
  const name =
    item.type === 'header' ? `the header “${item.label}”` : `“${s.presentations[item.presentationId]?.title ?? 'Missing presentation'}”`;
  notify(`Removed ${name} from ${pl.name}. ${undoHint()}`, 'info', 3500);
}

/** Takes several entries out of the open playlist (one step to undo); the presentations stay in the library. */
export function removePlaylistItems(ids: string[]) {
  if (ids.length === 1) return removePlaylistItem(ids[0]);
  const s = st();
  const pl = s.playlists.find((x) => x.items.some((it) => ids.includes(it.id)));
  const gone = pl?.items.filter((it) => ids.includes(it.id)) ?? [];
  if (!pl || !gone.length) return;
  // Select the entry left after the first of them (else the one before), so Delete can go on down the list.
  const first = pl.items.indexOf(gone[0]);
  const next = [...pl.items.slice(first + 1), ...pl.items.slice(0, first).reverse()].find(
    (it) => it.type === 'presentation' && !ids.includes(it.id),
  );
  const wasSelected = !!s.selectedPlaylistItemId && ids.includes(s.selectedPlaylistItemId);
  s.removePlaylistItems(ids);
  if (wasSelected && next?.type === 'presentation') st().select(next.presentationId, next.id);
  notify(`Removed ${count(gone.length, 'item')} from ${pl.name}. ${undoHint()}`, 'info', 3500);
}

/** What deleting media does to its files, where they're kept in Documents ▸ Lumen (the desktop app). */
function filesGo(items: MediaItem[]) {
  const { ids: missing } = useMissingMedia.getState();
  const there = items.filter((m) => !missing.includes(m.id));
  if (!filesGoToo() || !there.length) return null;
  const folder = there.every((m) => m.kind === 'audio') ? 'Media ▸ Audio' : 'Media ▸ Assets';
  const bin = /Win/.test(navigator.platform) ? 'Recycle Bin' : 'Trash';
  return items.length === 1
    ? `Its file leaves ${folder} too, and goes to the ${bin} the next time Lumen opens.`
    : `Their files leave ${folder} too, and go to the ${bin} the next time Lumen opens.`;
}

export function deleteMedia(id: string) {
  const s = st();
  const m = s.media.find((x) => x.id === id);
  if (!m) return;
  const slides = Object.values(s.presentations).reduce((n, p) => n + usesMedia(p, id), 0);
  const themes = s.themes.filter((t) => backgroundMedia(t.background) === id).length;
  const live = s.live.mediaId === id || s.live.audioId === id;
  const uses = [
    slides > 0 && count(slides, 'slide'),
    themes > 0 && count(themes, 'theme'),
    s.settings.logoMediaId === id && 'the logo',
    s.settings.outroMediaId === id && 'the outro',
  ]
    .filter(Boolean)
    .join(', ');
  confirmThen(
    {
      title: `Delete “${m.name}”?`,
      message: sentences(
        uses && `It’s used by ${uses}, which will do without it.`,
        live && 'It’s playing now, and will be cleared.',
        filesGo([m]),
        undoHint(),
      ),
      confirmLabel: 'Delete',
      danger: true,
    },
    () => st().deleteMedia(id),
  );
}

/** Deletes several media items, after asking once (one step to undo). */
export function deleteMediaItems(ids: string[]) {
  if (ids.length === 1) return deleteMedia(ids[0]);
  const s = st();
  const items = s.media.filter((m) => ids.includes(m.id));
  if (!items.length) return;
  const slides = Object.values(s.presentations).reduce((n, p) => n + ids.reduce((k, id) => k + usesMedia(p, id), 0), 0);
  const themes = s.themes.filter((t) => ids.includes(backgroundMedia(t.background) ?? '')).length;
  const live = items.some((m) => s.live.mediaId === m.id || s.live.audioId === m.id);
  // As deleting one says: what uses them, the logo and the outro too.
  const uses = [
    slides > 0 && count(slides, 'slide'),
    themes > 0 && count(themes, 'theme'),
    !!s.settings.logoMediaId && ids.includes(s.settings.logoMediaId) && 'the logo',
    !!s.settings.outroMediaId && ids.includes(s.settings.outroMediaId) && 'the outro',
  ]
    .filter(Boolean)
    .join(', ');
  confirmThen(
    {
      title: `Delete ${items.length} items?`,
      message: sentences(
        uses && `They’re used by ${uses}, which will do without them.`,
        live && 'One is playing now, and will be cleared.',
        filesGo(items),
        undoHint(),
      ),
      confirmLabel: 'Delete',
      danger: true,
    },
    () => undoBatch(`Delete ${items.length} Items`, () => items.forEach((m) => st().deleteMedia(m.id))),
  );
}

export { TAB_NAMES, type SpecialTab } from '../types';

/** Takes an item out of the Backgrounds, Countdowns, Outro or Logo tab; it stays in the media bin (All Media). */
export function removeFromTab(m: MediaItem, tab: SpecialTab) {
  st().setInTab(tab, [m.id], false);
}

export function deleteMediaPlaylist(id: string) {
  const pl = st().mediaPlaylists.find((x) => x.id === id);
  if (!pl) return;
  confirmThen(
    {
      title: `Delete the media playlist “${pl.name}”?`,
      message: sentences(pl.items.length > 0 && 'Its media stays in the media bin.', undoHint()),
      confirmLabel: 'Delete',
      danger: true,
    },
    () => st().deleteMediaPlaylist(id),
  );
}

export function deleteAudioPlaylist(id: string) {
  const pl = st().audioPlaylists.find((x) => x.id === id);
  if (!pl) return;
  confirmThen(
    {
      title: `Delete the audio playlist “${pl.name}”?`,
      message: sentences(pl.items.length > 0 && 'Its tracks stay in the Audio Library.', undoHint()),
      confirmLabel: 'Delete',
      danger: true,
    },
    () => st().deleteAudioPlaylist(id),
  );
}

export function deleteTheme(id: string) {
  const s = st();
  const t = s.themes.find((x) => x.id === id);
  if (!t) return;
  if (s.themes.length <= 1) return void notify('Lumen needs at least one theme.', 'info');
  const users = Object.values(s.presentations).filter((p) => p.themeId === id && !p.hidden).length;
  confirmThen(
    {
      title: `Delete the theme “${t.name}”?`,
      message: sentences(users > 0 && `${count(users, 'presentation')} using it will use the default theme.`, undoHint()),
      confirmLabel: 'Delete',
      danger: true,
    },
    () => st().deleteTheme(id),
  );
}

/** Bibles and fonts are files on this computer rather than library edits, so these can't be undone. */
export function deleteBible(id: string) {
  const b = st().bibles.find((x) => x.id === id);
  if (!b) return;
  confirmThen(
    {
      title: `Remove ${b.abbreviation} from this computer?`,
      message: 'Passages already saved as presentations stay. This can’t be undone: import the Bible file again to get it back.',
      confirmLabel: 'Remove',
      danger: true,
    },
    () => st().deleteBible(id),
  );
}

export function deleteFont(id: string, name: string) {
  confirmThen(
    {
      title: `Remove ${name}?`,
      message: 'Text set in it falls back to a standard font. This can’t be undone: add the font file again to get it back.',
      confirmLabel: 'Remove',
      danger: true,
    },
    () => st().deleteFont(id),
  );
}

export function deleteLibrary(id: string) {
  const s = st();
  const lib = s.libraries.find((l) => l.id === id);
  if (!lib) return;
  if (s.libraries.length <= 1) return void notify('Lumen keeps at least one library. Make another before deleting this one.', 'info');
  const n = Object.values(s.presentations).filter((p) => p.category === id && !p.hidden).length;
  confirmThen(
    {
      title: `Delete the library “${lib.name}”?`,
      message: sentences(
        n > 0 && `Its ${count(n, 'presentation')} ${n === 1 ? 'is' : 'are'} deleted with it, and taken out of any playlists.`,
        undoHint(),
      ),
      confirmLabel: 'Delete',
      danger: true,
    },
    () => st().deleteLibrary(id),
  );
}
