/** The right-click menus: what each thing in the window offers, as in ProPresenter. */
import { canShowInFinder, FINDER_LABEL, missingEntries, showInFinder } from '../finder';
import { useMissingMedia } from '../media';
import { undoBatch } from '../history';
import { revealLibrary, revealPresentation } from '../libraryFiles';
import { notify } from '../notices';
import { groupPresets, LABEL_SWATCHES, labelPresets, presentationLabels, sameLabel } from '../labels';
import { colorForGroup, UNNAMED_GROUP } from '../lyrics';
import { canUngroup, type SlideScope } from '../slideOps';
import { isNewSlide, useStore } from '../store';
import {
  DEFAULT_TRANSITION,
  directionLabel,
  directionOf,
  EASINGS,
  easingOf,
  QUICK_DURATIONS,
  TRANSITION_KINDS,
  transitionLabel,
  withChanges,
} from '../transitions';
import { fitsTab } from '../types';
import { libraryIcon, LIBRARY_ICONS } from '../libraryIcons';
import type { Group, Library, MediaItem, Playlist, PlaylistItem, Presentation, Slide, SlideTransition, VideoPlayback } from '../types';
import { ColorPickerPanel } from './ColorPicker';
import { editGroupsAndLabels } from './Dialogs';
import { QuickEdit } from './EditView';
import { NamePopup, openPopupAtMenu, openPopupBelow, type ContextEntries } from './ContextMenu';
import { LabelPopup } from './LabelPopup';
import {
  cutSlides,
  deleteGroup,
  deleteLibrary,
  deleteMedia,
  deleteMediaItems,
  deletePlaylist,
  deletePresentation,
  deleteSlide,
  deleteSlides,
  removeFromTab,
  removePlaylistItem,
  removePlaylistItems,
  TAB_NAMES,
  type SpecialTab,
} from './deleting';
import { selectedSlides } from './slideSelection';
import {
  exportBundle,
  exportPlaylist,
  exportPresentation,
  exportSlideImagesCommand,
  exportText,
  failed,
  importFileCommand,
  newLibrary,
  newPlaylist,
  newPresentationNamed,
} from './fileCommands';
import { shortcut, type IconName } from './ui';
import { setTransitionFor, TargetTransitionPicker, transitionState, type TransitionTarget } from './TransitionPicker';
import { insertBlankSlide } from '../deckSlides';
import { isSlideshow } from '../slideshows';

const st = () => useStore.getState();

// ---- Shared submenus ----------------------------------------------------------------

/** Choose a transition: follow the default, a kind (by direction for those that move), a length, an easing, or the panel. */
export function transitionEntries(target: TransitionTarget): ContextEntries {
  const state = transitionState(st(), target);
  const own = state.value;
  const base = own ?? state.inherited ?? DEFAULT_TRANSITION;
  const set = (patch: Partial<SlideTransition>) => setTransitionFor(target, withChanges(base, patch));
  return [
    state.mixed && { label: 'Slides Have Different Transitions', disabled: true, action: () => {} },
    state.inherited && {
      label: `${state.inheritedLabel?.includes('presentation') ? 'Presentation Default' : 'Global Default'} (${transitionLabel(state.inherited)})`,
      checked: !own && !state.mixed,
      action: () => setTransitionFor(target, undefined),
    },
    state.inherited && '-',
    ...TRANSITION_KINDS.map((k) =>
      k.directions
        ? {
            label: k.label,
            submenu: k.directions.map((d) => ({
              label: directionLabel(k.kind, d),
              checked: own?.kind === k.kind && directionOf(own) === d,
              action: () => set({ kind: k.kind, direction: d }),
            })),
          }
        : { label: k.label, checked: own?.kind === k.kind, title: k.hint, action: () => set({ kind: k.kind }) },
    ),
    '-',
    {
      label: 'Duration',
      disabled: base.kind === 'cut',
      submenu: QUICK_DURATIONS.map((ms) => ({
        label: `${ms / 1000}s`,
        checked: !!own && own.kind !== 'cut' && own.ms === ms,
        action: () => set({ ms }),
      })),
    },
    {
      label: 'Easing',
      disabled: base.kind === 'cut',
      submenu: EASINGS.map((e) => ({
        label: e.label,
        checked: !!own && own.kind !== 'cut' && easingOf(own) === e.value,
        action: () => set({ easing: e.value }),
      })),
    },
    { label: 'Transition Options…', action: () => openPopupAtMenu(<TargetTransitionPicker target={target} />) },
  ];
}

/** Copy, paste and clear text formatting; `slideIds` are the slides Paste Text Style goes on (the selection, if the slide is in it). */
function styleEntries(p: Presentation, slide: Slide, group: Group, slideIds: string[] = [slide.id]): ContextEntries {
  const s = st();
  const clip = !!s.styleClipboard;
  return [
    { label: 'Copy Text Style', shortcut: shortcut('C', true), action: () => s.copyTextStyle(p.id, slide.id) },
    {
      label: slideIds.length > 1 ? `Paste Text Style to ${slideIds.length} Slides` : 'Paste Text Style',
      shortcut: shortcut('V', true),
      disabled: !clip,
      action: () => s.pasteTextStyle(p.id, { slideIds }),
    },
    {
      label: 'Paste Text Style To',
      disabled: !clip,
      submenu: [
        { label: `Group “${group.name || UNNAMED_GROUP}”`, action: () => s.pasteTextStyle(p.id, { groupId: group.id }) },
        { label: 'All Slides', action: () => s.pasteTextStyle(p.id, 'presentation') },
      ],
    },
    { label: 'Clear Text Style', disabled: !slide.style, action: () => s.clearTextStyle(p.id, { slideId: slide.id }) },
  ];
}

/** The color a new group of this name gets: the saved group's it is (Groups & Labels), or ProPresenter's. */
export const newGroupColor = (name: string) => colorForGroup(name, groupPresets(useStore.getState().settings));

const newGroupPopup = (onSave: (g: { name: string; color: string }) => void, title = 'New Group') =>
  openPopupAtMenu(
    <NamePopup
      title={title}
      initial={{ name: '', color: newGroupColor('') }}
      action="Create"
      suggestColor={newGroupColor}
      onSave={onSave}
    />,
  );

/** Put a slide in a group (it and the slides after it in its group), or make a new one. */
function slideGroupEntries(p: Presentation, slide: Slide, group: Group): ContextEntries {
  const s = st();
  return [
    // As in ProPresenter: the slide's group joins the one before it (the first becomes unnamed).
    { label: 'Ungroup', disabled: !canUngroup(p, slide.id), action: () => s.ungroup(p.id, slide.id) },
    '-',
    ...groupPresets(s.settings).map((g) => ({
      label: g.name,
      swatch: g.color,
      checked: group.name === g.name,
      action: () => s.assignGroup(p.id, slide.id, g),
    })),
    '-',
    { label: 'New Group…', action: () => newGroupPopup((g) => s.assignGroup(p.id, slide.id, g)) },
    { label: 'Edit Groups…', action: () => s.setUI({ dialog: 'labels' }) },
  ];
}

/** Label ▸, for the slide right-clicked and the others selected with it. */
function labelEntries(p: Presentation, slide: Slide, ids: string[], anchor?: Element | null): ContextEntries {
  const s = st();
  const set = (label: Slide['label']) => s.setSlideLabels(p.id, ids, label);
  const presets = labelPresets(s.settings);
  // Then the presentation's other labels (the slide's own among them).
  const own = presentationLabels(p, presets);
  const popup = <LabelPopup presentationId={p.id} slideIds={ids} />;
  return [
    {
      label: ids.length > 1 ? `Edit ${ids.length} Slides…` : 'Edit…',
      action: () => (anchor?.isConnected ? openPopupBelow(anchor, popup) : openPopupAtMenu(popup)),
    },
    '-',
    { label: 'None', checked: !slide.label, action: () => set(undefined) },
    '-',
    ...presets.map((l) => ({ label: l.name, swatch: l.color, checked: sameLabel(slide.label, l), action: () => set(l) })),
    own.length > 0 && '-',
    ...own.map((l) => ({ label: l.name, swatch: l.color, checked: sameLabel(slide.label, l), action: () => set(l) })),
    '-',
    { label: 'Edit Labels…', action: () => editGroupsAndLabels('labels') },
  ];
}

// ---- Slides and groups --------------------------------------------------------------

/**
 * A slide's menu, in Show mode's slides (with `index`, its place in the arrangement, to show it)
 * or Edit mode's slide list (`inEdit`). Cut, Copy, Duplicate, Delete and Paste Text Style work
 * on all the selected slides when the slide is one of them.
 */
export function slideMenu(
  p: Presentation,
  slide: Slide,
  group: Group,
  /** `anchor`: the slide's element, for panels that open under it. */
  opts: { index?: number; playlistItemId?: string | null; inEdit?: boolean; anchor?: Element | null },
): ContextEntries {
  const s = st();
  const inEdit = !!opts.inEdit;
  const chosen = selectedSlides(s, p);
  const ids = chosen.includes(slide.id) ? chosen : [slide.id];
  const many = ids.length > 1 ? ` ${ids.length} Slides` : '';
  // In Edit mode a new slide becomes the one on the canvas, and selected (pasted and duplicated slides already are).
  const select = (id: string | null) => {
    const now = useStore.getState();
    if (inEdit && id)
      s.setUI({
        editSlideId: id,
        editTextSelected: isNewSlide(now, id),
        ...(now.selectedSlideIds.includes(id) ? {} : { selectedSlideIds: [id] }),
      });
  };
  // As clicking the slide does: in a continuous playlist, its presentation becomes the selected one
  // (which the arrows go on from, and Edit opens).
  const pick = () => {
    const now = st();
    const item = opts.playlistItemId ?? null;
    if (now.selectedPresentationId !== p.id || now.selectedPlaylistItemId !== item) now.select(p.id, item);
  };
  return [
    // ProPresenter's Quick Edit: type on the slide, larger, without leaving Show (text slides).
    !inEdit &&
      !slide.source && { label: 'Quick Edit', action: () => openPopupAtMenu(<QuickEdit presentationId={p.id} slideId={slide.id} />) },
    opts.index != null && { label: 'Show Slide', action: () => (pick(), st().goLive(p.id, opts.index!, opts.playlistItemId)) },
    !inEdit && { label: 'Edit Slide', action: () => (pick(), st().openEditor(slide.id)) },
    '-',
    { label: `Cut${many}`, shortcut: shortcut('X'), action: () => cutSlides(p.id, ids) },
    { label: `Copy${many}`, shortcut: shortcut('C'), action: () => s.copySlides(p.id, ids) },
    {
      label: s.slideClipboard && s.slideClipboard.length > 1 ? `Paste ${s.slideClipboard.length} Slides` : 'Paste',
      shortcut: shortcut('V'),
      disabled: !s.slideClipboard,
      action: () => select(s.pasteSlides(p.id, ids[ids.length - 1])),
    },
    { label: `Duplicate${many}`, shortcut: shortcut('D'), action: () => select(s.duplicateSlides(p.id, ids)[0] ?? null) },
    {
      label: 'Insert Blank Slide',
      // In a PowerPoint or Keynote presentation, a blank slide with the same design.
      action: () =>
        isSlideshow(p)
          ? void insertBlankSlide(p.id, slide.id).then(select, failed('Couldn’t add a slide'))
          : select(s.addSlide(p.id, slide.id)),
    },
    { label: many ? `Delete${many}` : 'Delete Slide', shortcut: '⌫', danger: true, action: () => deleteSlides(p.id, ids) },
    '-',
    // A picture slide's text is edited on the slide itself, not with text styles.
    ...(slide.source ? [] : [...styleEntries(p, slide, group, ids), '-' as const]),
    { label: 'Group', swatch: group.color, submenu: () => slideGroupEntries(p, slide, group) },
    { label: 'Label', swatch: slide.label?.color, submenu: () => labelEntries(p, slide, ids, opts.anchor) },
    {
      label: 'Transition',
      submenu: () => transitionEntries({ presentationId: p.id, scope: ids.length > 1 ? { slideIds: ids } : { slideId: slide.id } }),
    },
    { label: 'Media', submenu: () => mediaCueEntries(p, slide) },
  ];
}

/** The slide's media cue: none, or an image or video from the media bin. */
function mediaCueEntries(p: Presentation, slide: Slide): ContextEntries {
  const s = st();
  const visual = s.media.filter((m) => m.kind !== 'audio');
  return [
    { label: 'None', checked: !slide.media, action: () => s.updateSlide(p.id, slide.id, { media: undefined }) },
    '-',
    ...visual.map((m) => ({ label: m.name, checked: slide.media === m.id, action: () => s.updateSlide(p.id, slide.id, { media: m.id }) })),
    !visual.length && { label: 'Import images or videos in the media bin first', disabled: true, action: () => {} },
  ];
}

/** Edit mode's slide-list group header. */
export function groupMenu(p: Presentation, group: Group): ContextEntries {
  const s = st();
  const scope: SlideScope = { groupId: group.id };
  return [
    {
      label: 'Rename Group…',
      action: () => openPopupAtMenu(<NamePopup title="Group" initial={group} onSave={(v) => s.updateGroup(p.id, group.id, v)} />),
    },
    {
      label: 'Group',
      submenu: () =>
        groupPresets(st().settings).map((g) => ({
          label: g.name,
          swatch: g.color,
          checked: group.name === g.name,
          action: () => s.updateGroup(p.id, group.id, g),
        })),
    },
    {
      label: 'Color',
      swatch: group.color,
      submenu: [
        ...LABEL_SWATCHES.map((c) => ({
          label: c.name,
          swatch: c.color,
          checked: group.color === c.color,
          action: () => s.updateGroup(p.id, group.id, { color: c.color }),
        })),
        '-',
        {
          label: 'Any Color…',
          action: () =>
            openPopupAtMenu(<ColorPickerPanel value={group.color} onChange={(color) => s.updateGroup(p.id, group.id, { color })} />),
        },
      ],
    },
    '-',
    {
      label: 'Add Slide to Group',
      action: () => {
        const last = group.slides.at(-1)?.id ?? null;
        if (isSlideshow(p)) return void insertBlankSlide(p.id, last).then((id) => id && s.openEditor(id), failed('Couldn’t add a slide'));
        const id = s.addSlide(p.id, last);
        if (id) s.openEditor(id);
      },
    },
    { label: 'Duplicate Group', action: () => s.duplicateGroup(p.id, group.id) },
    '-',
    !isSlideshow(p) && { label: 'Paste Text Style to Group', disabled: !s.styleClipboard, action: () => s.pasteTextStyle(p.id, scope) },
    !isSlideshow(p) && {
      label: 'Clear Text Style',
      disabled: !group.slides.some((sl) => sl.style),
      action: () => s.clearTextStyle(p.id, scope),
    },
    { label: 'Transition', submenu: () => transitionEntries({ presentationId: p.id, scope }) },
    '-',
    { label: group.slides.length > 1 ? 'Delete Group…' : 'Delete Group', danger: true, action: () => deleteGroup(p.id, group.id) },
  ];
}

// ---- Library, playlists, media ---------------------------------------------------------

/** A presentation in the library, or (with `playlistItemId`) in a playlist. */
export function presentationMenu(p: Presentation, playlistItemId?: string): ContextEntries {
  const s = st();
  const open = () => s.select(p.id, playlistItemId ?? null);
  const pictures = isSlideshow(p);
  return [
    { label: 'Open', action: open },
    {
      label: 'Edit Slides',
      action: () => {
        open();
        s.openEditor();
      },
    },
    !pictures && {
      label: 'Reflow',
      action: () => {
        open();
        s.setUI({ mode: 'reflow' });
      },
    },
    '-',
    {
      label: 'Add to Playlist',
      submenu: () => st().playlists.map((pl) => ({ label: pl.name, action: () => s.addToPlaylist(p.id, undefined, pl.id) })),
    },
    {
      label: 'Library',
      submenu: () =>
        st().libraries.map((l) => ({
          label: l.name,
          checked: p.category === l.id,
          action: () => s.updatePresentation(p.id, { category: l.id }),
        })),
    },
    {
      label: 'Theme',
      submenu: () => [
        { label: 'Default', checked: !p.themeId, action: () => s.updatePresentation(p.id, { themeId: undefined }) },
        '-',
        ...st().themes.map((t) => ({
          label: t.name,
          checked: p.themeId === t.id,
          action: () => s.updatePresentation(p.id, { themeId: t.id }),
        })),
      ],
    },
    { label: 'Transition', submenu: () => transitionEntries({ presentationId: p.id, scope: 'presentation' }) },
    {
      label: 'Plays On',
      submenu: [
        { label: 'Slides', checked: !p.destination, action: () => s.updatePresentation(p.id, { destination: undefined }) },
        {
          label: 'Announcements',
          checked: p.destination === 'announcements',
          action: () => s.updatePresentation(p.id, { destination: 'announcements' }),
        },
      ],
    },
    {
      label: 'Auto-Advance',
      submenu: [
        { label: 'Off', checked: !p.autoAdvance, action: () => s.updatePresentation(p.id, { autoAdvance: undefined }) },
        '-',
        ...[5, 8, 10, 15, 30, 60].map((seconds) => ({
          label: `Every ${seconds}s`,
          checked: p.autoAdvance?.seconds === seconds,
          action: () => s.updatePresentation(p.id, { autoAdvance: { loop: p.autoAdvance?.loop ?? true, seconds } }),
        })),
        '-',
        {
          label: 'Loop',
          checked: !!p.autoAdvance?.loop,
          disabled: !p.autoAdvance,
          action: () => p.autoAdvance && s.updatePresentation(p.id, { autoAdvance: { ...p.autoAdvance, loop: !p.autoAdvance.loop } }),
        },
      ],
    },
    !pictures && {
      label: 'Paste Text Style to All Slides',
      disabled: !s.styleClipboard,
      action: () => s.pasteTextStyle(p.id, 'presentation'),
    },
    '-',
    {
      label: 'Rename…',
      action: () =>
        openPopupAtMenu(
          <NamePopup
            title="Rename Presentation"
            colors={false}
            initial={{ name: p.title, color: '' }}
            onSave={(v) => s.updatePresentation(p.id, { title: v.name })}
          />,
        ),
    },
    { label: 'Duplicate', action: () => s.duplicatePresentation(p.id) },
    canShowInFinder() && { label: FINDER_LABEL, action: () => void revealPresentation(p.id) },
    {
      label: 'Export',
      submenu: [
        { label: 'Presentation…', action: () => void exportPresentation(p.id) },
        { label: 'Presentation Bundle…', action: () => void exportBundle(p.id) },
        { label: 'Text…', action: () => void exportText(p.id) },
        { label: 'Slide Images…', action: () => exportSlideImagesCommand(p.id) },
      ],
    },
    '-',
    playlistItemId
      ? { label: 'Remove from Playlist', shortcut: '⌫', action: () => removePlaylistItem(playlistItemId) }
      : { label: 'Delete…', shortcut: '⌫', danger: true, action: () => deletePresentation(p.id) },
    // A presentation in a playlist can be deleted from the library from here too.
    !!playlistItemId && { label: 'Delete from Library…', danger: true, action: () => deletePresentation(p.id) },
  ];
}

export function playlistHeaderMenu(item: Extract<PlaylistItem, { type: 'header' }>, onRename: () => void): ContextEntries {
  return [
    { label: 'Rename Header', action: onRename },
    { label: 'Remove Header', shortcut: '⌫', action: () => removePlaylistItem(item.id) },
  ];
}

/** The menu for several highlighted entries of the open playlist (presentations, headers or both). */
export function playlistItemsMenu(ids: string[]): ContextEntries {
  const s = st();
  const open = s.playlists.find((pl) => pl.id === s.activePlaylistId);
  const presentationIds = (open?.items ?? []).flatMap((it) =>
    ids.includes(it.id) && it.type === 'presentation' ? [it.presentationId] : [],
  );
  // To another playlist: this one has them already.
  const others = s.playlists.filter((pl) => pl.id !== open?.id);
  return [
    { label: `${ids.length} Items`, disabled: true, action: () => {} },
    presentationIds.length > 0 &&
      others.length > 0 && {
        label: 'Add to Playlist',
        submenu: () =>
          others.map((pl) => ({
            label: pl.name,
            action: () => addedNotice(s.addManyToPlaylist(presentationIds, undefined, pl.id), presentationIds.length, pl.name),
          })),
      },
    '-',
    { label: 'Remove from Playlist', shortcut: '⌫', action: () => removePlaylistItems(ids) },
  ];
}

export function libraryMenu(lib: Library, onRename: () => void): ContextEntries {
  const s = st();
  const open = () => s.setUI({ sidebar: 'library', libraryCategory: lib.id });
  return [
    { label: 'Open', action: open },
    { label: 'Rename…', action: onRename },
    {
      label: 'Icon',
      submenu: () =>
        LIBRARY_ICONS.map(({ id, name }) => ({
          label: name,
          icon: id,
          checked: libraryIcon(lib) === id,
          action: () => s.setLibraryIcon(lib.id, id),
        })),
    },
    canShowInFinder() && { label: FINDER_LABEL, action: () => void revealLibrary(lib.name) },
    '-',
    { label: 'New Presentation…', action: () => void newPresentationNamed(lib.id) },
    {
      label: 'Import Files…',
      action: () => {
        open();
        void importFileCommand(lib.id);
      },
    },
    { label: 'New Library…', action: () => void newLibrary() },
    '-',
    { label: 'Delete Library…', danger: true, disabled: s.libraries.length <= 1, action: () => deleteLibrary(lib.id) },
  ];
}

export function playlistMenu(pl: Playlist, onRename: () => void): ContextEntries {
  const s = st();
  return [
    {
      label: 'Open',
      action: () => {
        s.setActivePlaylist(pl.id);
        s.setUI({ sidebar: 'playlist' });
      },
    },
    { label: 'Rename…', action: onRename },
    {
      label: 'Add Header',
      action: () => {
        s.setActivePlaylist(pl.id);
        s.addPlaylistHeader('Header');
      },
    },
    '-',
    { label: 'New Playlist…', action: () => void newPlaylist() },
    { label: 'Export Playlist…', action: () => void exportPlaylist(pl.id) },
    '-',
    {
      label: 'Delete Playlist…',
      danger: true,
      disabled: s.playlists.length <= 1,
      action: () => deletePlaylist(pl.id),
    },
  ];
}

/** What a video does when it ends. */
export const PLAYBACK: { value: VideoPlayback; label: string; short: string; icon: IconName }[] = [
  { value: 'loop', label: 'Loop', short: 'Loop', icon: 'repeat' },
  { value: 'stop', label: 'Stop on the Last Frame', short: 'Stop', icon: 'pause' },
  { value: 'clear', label: 'Clear', short: 'Clear', icon: 'close' },
  { value: 'next', label: 'Play the Next One', short: 'Next', icon: 'forward10' },
];

export function playbackEntries(mediaId: string): ContextEntries {
  const s = st();
  const item = s.media.find((m) => m.id === mediaId);
  return [
    { header: 'When It Ends' },
    ...PLAYBACK.map((p) => ({
      label: p.label,
      checked: (item?.playback ?? 'loop') === p.value,
      action: () => s.updateMedia(mediaId, { playback: p.value }),
    })),
  ];
}

/** After adding several presentations to a playlist: says which were there already and left out. */
export function addedNotice(added: number, asked: number, playlist?: string) {
  if (asked < 2 || added === asked) return;
  const skipped = asked - added;
  notify(
    added
      ? `Added ${added} to ${playlist ?? 'the playlist'}; ${skipped} ${skipped === 1 ? 'was' : 'were'} in it already.`
      : `They’re all in ${playlist ?? 'the playlist'} already.`,
    'info',
    3500,
  );
}

/** The menu for several highlighted presentations in the library. */
export function presentationsMenu(ids: string[]): ContextEntries {
  const s = st();
  return [
    { label: `${ids.length} Presentations`, disabled: true, action: () => {} },
    {
      label: 'Add to Playlist',
      submenu: () =>
        st().playlists.map((pl) => ({
          label: pl.name,
          checked: ids.every((id) => pl.items.some((it) => it.type === 'presentation' && it.presentationId === id)),
          action: () => addedNotice(s.addManyToPlaylist(ids, undefined, pl.id), ids.length, pl.name),
        })),
    },
    {
      label: 'Library',
      submenu: () =>
        st().libraries.map((l) => ({
          label: l.name,
          checked: ids.every((id) => st().presentations[id]?.category === l.id),
          action: () => s.updatePresentations(ids, { category: l.id }),
        })),
    },
  ];
}

/**
 * The menu for several highlighted media items. Adding them to a tab or a playlist adds the ones
 * that aren't in it yet; a tab they're all in takes them out.
 */
export function mediaSelectionMenu(items: MediaItem[], playlistId?: string | null, tab?: SpecialTab | null): ContextEntries {
  const s = st();
  const ids = items.map((m) => m.id);
  const videos = items.filter((m) => m.kind === 'video');
  const muted = videos.filter((m) => m.muted);
  return [
    { label: `${items.length} Items`, disabled: true, action: () => {} },
    videos.length > 0 && {
      label: muted.length && muted.length < videos.length ? 'Mute the Rest' : 'Mute',
      checked: muted.length === videos.length,
      action: () => s.muteMedia(ids, muted.length < videos.length),
    },
    {
      label: 'Tabs',
      submenu: () =>
        (['background', 'countdown', 'outro', 'logo'] as const).flatMap((t) => {
          const fit = items.filter((m) => fitsTab(m, t));
          if (!fit.length) return [];
          const all = fit.every((m) => m[t]);
          return [
            {
              label: all || !fit.some((m) => m[t]) ? TAB_NAMES[t] : `${TAB_NAMES[t]} (Add the Rest)`,
              checked: all,
              action: () =>
                all
                  ? s.setInTab(
                      t,
                      fit.map((m) => m.id),
                      false,
                    )
                  : s.setInTab(
                      t,
                      fit.filter((m) => !m[t]).map((m) => m.id),
                      true,
                    ),
            },
          ];
        }),
    },
    '-',
    {
      label: 'Add to Media Playlist',
      submenu: () => [
        ...st().mediaPlaylists.map((pl) => ({
          label: pl.name,
          checked: ids.every((id) => pl.items.includes(id)),
          action: () => s.addToMediaPlaylist(pl.id, ids),
        })),
        st().mediaPlaylists.length > 0 && '-',
        {
          label: 'New Playlist…',
          action: () =>
            openPopupAtMenu(
              <NamePopup
                title="New Media Playlist"
                colors={false}
                action="Create"
                initial={{ name: 'Playlist', color: '' }}
                onSave={(v) => s.addToMediaPlaylist(s.createMediaPlaylist(v.name), ids)}
              />,
            ),
        },
      ],
    },
    !!playlistId && {
      label: 'Remove from Playlist',
      action: () => undoBatch('Remove from Playlist', () => ids.forEach((id) => s.removeFromMediaPlaylist(playlistId, id))),
    },
    !!tab && { label: `Remove from ${TAB_NAMES[tab]}`, action: () => s.setInTab(tab, ids, false) },
    '-',
    canShowInFinder() && { label: FINDER_LABEL, action: () => void showInFinder(items) },
    { label: `Delete ${items.length} Items…`, danger: true, action: () => deleteMediaItems(ids) },
  ];
}

/**
 * A media bin item; `playlistId` when it's shown in a media playlist, `tab` in the Countdowns or
 * Outro or Logo tab (where removing it only takes it out of the tab).
 */
export function mediaMenu(m: MediaItem, playlistId?: string | null, tab?: SpecialTab | null): ContextEntries {
  const s = st();
  const live = s.live.mediaId === m.id;
  const logo = s.settings.logoMediaId === m.id;
  return [
    ...(useMissingMedia.getState().ids.includes(m.id) ? missingEntries(m) : []),
    { label: live ? 'Clear from Screen' : 'Show on Media Layer', action: () => s.setLiveMedia(live ? null : m.id, playlistId ?? null) },
    m.kind === 'video' && { label: 'When It Ends', submenu: () => playbackEntries(m.id).slice(1) },
    m.kind === 'video' && { label: 'Mute', checked: !!m.muted, action: () => s.muteMedia([m.id], !m.muted) },
    // The media bin's own tabs, by hand: ticked ones it's in; choosing one adds it or takes it out.
    {
      label: 'Tabs',
      submenu: () =>
        (['background', 'countdown', 'outro', 'logo'] as const)
          .filter((tab) => fitsTab(m, tab))
          .map((tab) => ({ label: TAB_NAMES[tab], checked: !!m[tab], action: () => s.setInTab(tab, [m.id], !m[tab]) })),
    },
    // Play Outro and Logo (beside the clear buttons) play the active one.
    m.kind === 'video' && {
      label: 'Active Outro',
      checked: s.settings.outroMediaId === m.id,
      action: () => s.setActiveMedia('outro', s.settings.outroMediaId === m.id ? null : m.id),
    },
    // The logo is a picture or a video, never a sound.
    fitsTab(m, 'logo') && { label: 'Active Logo', checked: logo, action: () => s.setActiveMedia('logo', logo ? null : m.id) },
    { label: 'Media Transition…', action: () => openPopupAtMenu(<TargetTransitionPicker target="media" />) },
    '-',
    {
      label: 'Add to Media Playlist',
      submenu: () => [
        ...st().mediaPlaylists.map((pl) => ({
          label: pl.name,
          checked: pl.items.includes(m.id),
          action: () => s.addToMediaPlaylist(pl.id, [m.id]),
        })),
        st().mediaPlaylists.length > 0 && '-',
        {
          label: 'New Playlist…',
          action: () =>
            openPopupAtMenu(
              <NamePopup
                title="New Media Playlist"
                colors={false}
                action="Create"
                initial={{ name: 'Playlist', color: '' }}
                onSave={(v) => s.addToMediaPlaylist(s.createMediaPlaylist(v.name), [m.id])}
              />,
            ),
        },
      ],
    },
    !!playlistId && { label: 'Remove from Playlist', action: () => s.removeFromMediaPlaylist(playlistId, m.id) },
    '-',
    canShowInFinder() && { label: FINDER_LABEL, action: () => void showInFinder([m]) },
    {
      label: 'Rename…',
      action: () =>
        openPopupAtMenu(
          <NamePopup
            title="Rename"
            colors={false}
            initial={{ name: m.name, color: '' }}
            onSave={(v) => s.updateMedia(m.id, { name: v.name })}
          />,
        ),
    },
    tab
      ? { label: `Remove from ${TAB_NAMES[tab]}`, danger: true, action: () => removeFromTab(m, tab) }
      : { label: 'Delete…', danger: true, action: () => deleteMedia(m.id) },
  ];
}

/** The text box on Edit mode's canvas. */
export function canvasMenu(p: Presentation, slide: Slide, group: Group, editText: () => void, center: () => void): ContextEntries {
  return [
    { label: 'Edit Text', shortcut: '↩', action: editText },
    { label: 'Center on Slide', action: center },
    '-',
    ...styleEntries(p, slide, group),
    '-',
    { label: 'Label', swatch: slide.label?.color, submenu: () => labelEntries(p, slide, [slide.id]) },
    { label: 'Transition', submenu: () => transitionEntries({ presentationId: p.id, scope: { slideId: slide.id } }) },
    '-',
    { label: 'Delete Slide', danger: true, action: () => deleteSlide(p.id, slide.id) },
  ];
}
