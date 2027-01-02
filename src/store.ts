import { create } from 'zustand';
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware';
import { deleteBibleText, KJV, type BibleMeta } from './bible';
import { BIBLE_DRAFT_ID, BIBLE_LIVE_ID } from './bibleSlides';
import {
  colorForGroup,
  getSequence,
  laidOutWords,
  parseLyrics,
  textGroupNames,
  withNewlines,
  writtenWords,
  type UnplacedRepeat,
} from './lyrics';
import { applyPresets, groupPresets, upgradeGroupPresets } from './labels';
import { liveVideoElement } from './liveVideo';
import { deleteMediaBlob, leftAlone, storeMediaFile } from './media';
import { mimeFromName } from './mime';
import { defaultScreenSetup, newOutput, newScreen, nextScreenName, normalizeScreens } from './screens';
import { defaultThemes, seedMessages, seedPlaylist, seedPresentations } from './seed';
import * as ops from './slideOps';
import { after } from './steadyTimer';
import type { SlideScope } from './slideOps';
import { effectsOf } from './textEffects';
import { applyStyles, resolveTheme, withoutMedia } from './theme';
import { DEFAULT_TRANSITION, fromMs } from './transitions';
import { ALL_LAYERS, clearLive, slideOff } from './layers';
import { DEFAULT_LOOK, lookScreen } from './looks';
import { DEFAULT_STAGE_LAYOUTS } from './stageLayouts';
import { deckFileOf, isSlideshow, SLIDESHOW_LIBRARY_ID, SLIDESHOW_LIBRARY_NAME } from './slideshows';
import { countdownFade, isBackgroundName, isCountdownName, isLogoName, isOutroName } from './countdowns';
import type {
  BibleTranslation,
  Category,
  Library,
  Look,
  LookScreen,
  StageLayout,
  StageObject,
  MediaPlaylist,
  ClearLayer,
  ColorLabel,
  FontMeta,
  Group,
  LiveSlideRef,
  LiveState,
  MarkedTab,
  SpecialTab,
  MediaItem,
  Message,
  Playlist,
  PlaylistItem,
  Presentation,
  ScreenConfig,
  ScreenKind,
  ScreenOutput,
  ScreenSetup,
  ScreenTools,
  Settings,
  Slide,
  SlideTransition,
  TextStyle,
  Theme,
  TimerState,
} from './types';
import { fitsTab, type LibraryIcon } from './types';
import { versesLibrary } from './libraryIcons';
import { fileTitle, nextOccurrence, uid } from './util';
import { dismiss, notify, slowNotice } from './notices';

/** The part of the state that is saved and exported. */
export interface LibraryData {
  presentations: Record<string, Presentation>;
  themes: Theme[];
  playlists: Playlist[];
  media: MediaItem[];
  messages: Message[];
  settings: Settings;
  activePlaylistId: string;
  /** Imported Bibles; their text is stored in IndexedDB. */
  bibles: BibleMeta[];
  /** Added font files; the files are stored in IndexedDB. */
  fonts: FontMeta[];
  /** Audience and stage screens, their outputs and where each output goes. */
  screens: ScreenSetup;
  /** The media bin's playlists. */
  mediaPlaylists: MediaPlaylist[];
  /** The Audio tab's playlists. */
  audioPlaylists: MediaPlaylist[];
  /** The libraries presentations are kept in, in sidebar order. */
  libraries: Library[];
  /** Saved looks (Screens ▸ Live), and the one on the screens now. */
  looks: Look[];
  liveLook: Look;
  /** Stage screen layouts (Screens ▸ Edit Layouts…). */
  stageLayouts: StageLayout[];
}

/** The libraries a new Lumen starts with. */
export const DEFAULT_LIBRARIES: Library[] = [
  { id: 'song', name: 'Songs' },
  { id: 'scripture', name: 'Scripture' },
  { id: 'announcement', name: 'Announcements' },
  { id: 'other', name: 'Other' },
  { id: SLIDESHOW_LIBRARY_ID, name: SLIDESHOW_LIBRARY_NAME },
];

/**
 * What Groups & Labels ▸ Apply Globally changes: the library's presentations (not Bible mode's
 * passage) whose groups are saved groups in other colors or spellings, changed (see applyPresets).
 */
export const groupPresetChanges = (s: Pick<AppState, 'presentations' | 'settings'>) =>
  applyPresets(
    Object.values(s.presentations).filter((p) => p.id !== BIBLE_LIVE_ID && p.id !== BIBLE_DRAFT_ID),
    groupPresets(s.settings),
  );

/**
 * The libraries, with one added back for any presentation whose library is missing (from an
 * older version, or an imported backup), so no presentation is left out of the sidebar.
 */
export function librariesFor(libraries: Library[] | undefined, presentations: Record<string, Presentation>): Library[] {
  const list = libraries?.length ? [...libraries] : [...DEFAULT_LIBRARIES];
  for (const p of Object.values(presentations)) {
    if (p.hidden || list.some((l) => l.id === p.category)) continue;
    list.push(DEFAULT_LIBRARIES.find((l) => l.id === p.category) ?? { id: p.category, name: p.category || 'Library' });
  }
  return list;
}

export type Mode = 'show' | 'edit' | 'reflow' | 'bible' | 'layouts';
export type LiveTab = 'audio' | 'timers' | 'stage' | 'messages' | 'props';

interface UIState {
  selectedPresentationId: string | null;
  selectedPlaylistItemId: string | null;
  mode: Mode;
  /** Which collection the sidebar item list shows. */
  sidebar: 'library' | 'playlist';
  libraryCategory: Category;
  /**
   * Slides selected in the selected presentation (click, ⌘-click, ⇧-click, Select All), which
   * Edit ▸ Cut, Copy, Duplicate, Delete and the rest act on.
   */
  selectedSlideIds: string[];
  /** Slide selected in Edit mode. */
  editSlideId: string | null;
  /** Whether the slide's text element is selected on the Edit canvas. */
  editTextSelected: boolean;
  editingThemeId: string | null;
  showMediaBin: boolean;
  /** What the media bin shows: its images and videos, a media playlist, or the cameras for the Video Input layer. */
  mediaFilter: 'all' | 'image' | 'video' | 'background' | 'countdown' | 'outro' | 'logo' | 'playlist' | 'inputs';
  /** The media playlist shown when mediaFilter is "playlist". */
  mediaPlaylistId: string | null;
  liveTab: LiveTab;
  /** Copy Text Style's formatting, for Paste Text Style. */
  styleClipboard: TextStyle | null;
  /** Copied slides, for Paste. */
  slideClipboard: Slide[] | null;
  /** The open window: Settings, Screen Configuration, Groups & Labels, Clear Groups, one of File's (Import's library question too), Looks, or Capture Settings. */
  dialog:
    | 'settings'
    | 'screens'
    | 'labels'
    | 'clearGroups'
    | 'textImport'
    | 'slideImages'
    | 'exportThemes'
    | 'looks'
    | 'capture'
    | 'update'
    | 'audioLibrary'
    | 'importLibrary'
    | null;
  /** The stage layout open in the layout editor, and its selected object. */
  stageLayoutId: string | null;
  stageObjectId: string | null;
}

interface Actions {
  select(presentationId: string | null, playlistItemId?: string | null): void;
  setUI(patch: Partial<UIState>): void;

  createPresentation(init: Partial<Presentation> & { title: string }, text?: string): string;
  updatePresentation(id: string, patch: Partial<Presentation>): void;
  /** The same change to several (moved to a library together). */
  updatePresentations(ids: string[], patch: Partial<Presentation>): void;
  setPresentationText(id: string, text: string): void;
  /** Adds presentations as they are (an imported file's), keeping their ids. */
  addPresentations(list: Presentation[]): void;
  duplicatePresentation(id: string): string | null;
  deletePresentation(id: string): void;
  deletePresentations(ids: string[]): void;

  updateSlide(presentationId: string, slideId: string, patch: Partial<Slide>): void;
  updateGroup(presentationId: string, groupId: string, patch: Partial<Group>): void;
  addSlide(presentationId: string, afterSlideId?: string | null): string | null;
  duplicateSlide(presentationId: string, slideId: string): string | null;
  deleteSlide(presentationId: string, slideId: string): void;
  openEditor(slideId?: string | null): void;
  /** Puts a slide (and the rest of its group after it) in a group; see assignGroup in src/slideOps.ts. */
  assignGroup(presentationId: string, slideId: string, preset: ColorLabel): void;
  /** Ungroup: the slide's group joins the group before it (or, first, becomes unnamed); see ungroup in src/slideOps.ts. */
  ungroup(presentationId: string, slideId: string): void;
  /** Apply to All Slides: the slide's Text Style (as it looks) becomes the presentation's, and no slide keeps its own. */
  applyStyleToAll(presentationId: string, slideId: string): void;
  /** Reset to Theme: the slide looks as `theme` (the presentation's theme) does, whatever the presentation's style. */
  resetSlideStyle(presentationId: string, slideId: string, theme: Theme): void;
  deleteGroup(presentationId: string, groupId: string): void;
  duplicateGroup(presentationId: string, groupId: string): void;
  setSlideLabel(presentationId: string, slideId: string, label: ColorLabel | undefined): void;
  /** One label (or none) on several slides, as one step. */
  setSlideLabels(presentationId: string, slideIds: string[], label: ColorLabel | undefined): void;
  /** Groups & Labels ▸ Apply Globally: the saved groups' colors and spellings, given once (see groupPresetChanges). */
  applyGroupsGlobally(): void;
  /** Copies a slide's text formatting, as it looks, for Paste Text Style. */
  copyTextStyle(presentationId: string, slideId: string): void;
  pasteTextStyle(presentationId: string, scope: SlideScope): void;
  clearTextStyle(presentationId: string, scope: SlideScope): void;
  /** Sets or (undefined) clears the transition of a slide, a group's slides, or the presentation. */
  setTransition(presentationId: string, scope: SlideScope, transition: SlideTransition | undefined): void;
  /** Slides stop having their own transitions and use the presentation's. */
  clearSlideTransitions(presentationId: string): void;
  /** Every presentation (and its slides) uses the global transition. */
  clearPresentationTransitions(): void;
  copySlides(presentationId: string, slideIds: string[]): void;
  /** Duplicates slides, each copy after its slide, and selects the copies; returns their ids. */
  duplicateSlides(presentationId: string, slideIds: string[]): string[];
  deleteSlides(presentationId: string, slideIds: string[]): void;
  /** Copies slides, then deletes them. */
  cutSlides(presentationId: string, slideIds: string[]): void;
  /**
   * Pastes copied slides after a slide (or at the end) and selects them; returns the first
   * pasted slide's id. `matchStyle` drops their own text formatting (Paste and Match Style).
   */
  pasteSlides(presentationId: string, afterSlideId: string | null, options?: { matchStyle?: boolean }): string | null;

  addToPlaylist(presentationId: string, index?: number, playlistId?: string): void;
  /**
   * Adds several presentations to a playlist (the open one unless given), at `index` (the end
   * unless given): only the ones not in it already. One alone is added even if it's there (a song
   * can be sung twice). Returns how many were added.
   */
  addManyToPlaylist(presentationIds: string[], index?: number, playlistId?: string): number;
  addPlaylistHeader(label: string): void;
  updatePlaylistItem(itemId: string, patch: Partial<{ label: string }>): void;
  movePlaylistItem(from: number, to: number): void;
  /** Moves several entries of the open playlist, in their order, to before the entry at `to` (as it is now). */
  movePlaylistItems(ids: string[], to: number): void;
  removePlaylistItem(itemId: string): void;
  removePlaylistItems(ids: string[]): void;
  createPlaylist(name: string): void;
  /** Adds a complete playlist (e.g. an imported one), makes it active and returns its id. */
  addPlaylist(name: string, items: PlaylistItem[]): string;
  renamePlaylist(id: string, name: string): void;
  deletePlaylist(id: string): void;
  /** Changes what an audience screen shows in the live look. */
  updateLiveLook(screenId: string, patch: Partial<LookScreen>): void;
  /** Puts a saved look on the screens. */
  triggerLook(id: string): void;
  /** Saves a look as a preset: a new one, or over the one with its id. Returns its id. */
  saveLook(look: Look): string;
  deleteLook(id: string): void;

  addStageLayout(layout: StageLayout): string;
  updateStageLayout(id: string, patch: Partial<Omit<StageLayout, 'id'>>): void;
  deleteStageLayout(id: string): void;
  addStageObject(layoutId: string, object: StageObject): void;
  updateStageObject(layoutId: string, objectId: string, patch: Partial<StageObject>): void;
  deleteStageObject(layoutId: string, objectId: string): void;
  /** Moves an object in front of (1) or behind (-1) the next one, or to the front or back (±Infinity). */
  restackStageObject(layoutId: string, objectId: string, by: number): void;

  /** Adds a library to the sidebar, opens it and returns its id. */
  createLibrary(name: string): Category;
  renameLibrary(id: Category, name: string): void;
  setLibraryIcon(id: Category, icon: LibraryIcon): void;
  /** Deletes a library and the presentations in it (they come out of playlists too). One library always stays. */
  deleteLibrary(id: Category): void;
  /** Moves libraries to before another one (null: to the end). */
  moveLibraries(ids: Category[], beforeId: Category | null): void;
  /** Moves playlists to before another one (null: to the end). */
  movePlaylists(ids: string[], beforeId: string | null): void;
  setActivePlaylist(id: string): void;

  createTheme(from?: Theme): string;
  /** Adds themes as they are (an imported file's), keeping their ids. */
  addThemes(themes: Theme[]): void;
  updateTheme(id: string, patch: Partial<Theme>): void;
  deleteTheme(id: string): void;

  /**
   * Imports images, videos and audio (into a media playlist, if given) and returns what was added.
   * `countdown`, `outro`: the videos are countdowns or outros (imported into that tab).
   */
  addMediaFiles(
    files: File[],
    playlistId?: string | null,
    options?: { background?: boolean; countdown?: boolean; outro?: boolean; logo?: boolean },
  ): Promise<MediaItem[]>;
  /** Adds media whose files are already stored (from an imported bundle). */
  addMedia(items: MediaItem[]): void;
  deleteMedia(id: string): void;
  updateMedia(id: string, patch: Partial<Pick<MediaItem, 'name' | 'mime' | 'loop' | 'playback' | 'countdown' | 'background'>>): void;
  /** Turns the videos' own sound off, or back on (at once, for the one that's live). Items without any are left alone. */
  muteMedia(ids: string[], muted: boolean): void;
  /** Puts an item in the Outro or Logo tab, or takes it out. The first one in a tab becomes its active one. */
  markMedia(tab: MarkedTab, id: string, on: boolean): void;
  /** Adds items to (or takes them out of) the Backgrounds, Countdowns, Outro or Logo tab, by hand. They stay in the media bin. */
  setInTab(tab: SpecialTab, ids: string[], on: boolean): void;
  /** The tab's active item (it joins the tab too), or none: the outro Play Outro plays, the logo the Logo layer shows. */
  setActiveMedia(tab: MarkedTab, id: string | null): void;
  /** Play Outro: the active outro on the Media layer, from the start. */
  playOutro(): void;
  createMediaPlaylist(name: string): string;
  renameMediaPlaylist(id: string, name: string): void;
  deleteMediaPlaylist(id: string): void;
  addToMediaPlaylist(playlistId: string, mediaIds: string[]): void;
  removeFromMediaPlaylist(playlistId: string, mediaId: string): void;
  /** Reorders the media bin: `ids` go before `beforeId` (or to the end). */
  moveMedia(ids: string[], beforeId: string | null): void;
  /** Reorders a media playlist: `ids` (already in it) go before `beforeId` (or to the end). */
  moveInMediaPlaylist(playlistId: string, ids: string[], beforeId: string | null): void;
  createAudioPlaylist(name: string): string;
  renameAudioPlaylist(id: string, name: string): void;
  deleteAudioPlaylist(id: string): void;
  /**
   * Adds tracks to an audio playlist. Dropped at a place (before `before`, or at the end for null),
   * tracks already in it move there; with no place given, they stay where they are.
   */
  addToAudioPlaylist(playlistId: string, mediaIds: string[], before?: string | null): void;
  removeFromAudioPlaylist(playlistId: string, mediaId: string): void;
  updateAudioPlaylist(id: string, patch: Partial<Pick<MediaPlaylist, 'loop' | 'shuffle'>>): void;

  addBible(meta: BibleMeta): void;
  deleteBible(id: string): void;

  addFonts(fonts: FontMeta[]): void;
  deleteFont(id: string): void;

  setScreensEnabled(kind: ScreenKind, enabled: boolean): void;
  addScreen(kind: ScreenKind): string;
  removeScreen(id: string): void;
  updateScreen(id: string, patch: Partial<ScreenConfig>): void;
  setOutputCount(screenId: string, count: number): void;
  updateOutput(screenId: string, outputId: string, patch: Partial<ScreenOutput>): void;
  setScreenTools(patch: Partial<ScreenTools>): void;

  /** Adds a message; returns its id. */
  addMessage(text: string): string;
  updateMessage(id: string, text: string): void;
  deleteMessage(id: string): void;
  showMessage(id: string | null): void;

  updateSettings(patch: Partial<Settings>): void;

  /** Shows a slide, on the slide layer or (for an announcements presentation) the Announcements layer. */
  goLive(presentationId: string, index: number, playlistItemId?: string | null): void;
  /** Auto-advance: the next slide on a layer, back to the first after the last if the presentation loops. */
  advanceLayer(layer: 'slide' | 'announcement'): void;
  /** Plays a track on the Audio layer; from an audio playlist, its next track follows. */
  playAudio(mediaId: string, playlistId?: string | null): void;
  /** Up Next: moves tracks to before `beforeId` (null: the end), for this time through only. */
  moveInAudioQueue(ids: string[], beforeId: string | null): void;
  /** The track ended: the next one in its playlist plays, or the Audio layer clears. */
  audioEnded(): void;
  /** Skips to the next track of the playlist playing (nothing after the last, unless it loops). */
  nextTrack(): void;
  /** Goes back to the track before (in a shuffled playlist, the one played before); with none, plays this one from the start. */
  previousTrack(): void;
  /** Loops the playing track, or stops looping it (nothing when no track is playing). */
  loopAudio(on: boolean): void;
  /** Moves audio playlists to before another one (null: to the end). */
  moveAudioPlaylists(ids: string[], beforeId: string | null): void;
  /** Plays a playlist (or AUDIO_LIBRARY, the whole library) shuffled, from a random track. */
  shuffleAudio(from: string): void;
  /** A random countdown video (not the one up now) on the Media layer. */
  playRandomCountdown(): void;
  /** Puts one of the Backgrounds tab's items (not the one up now) on the Media layer, at random. */
  playRandomBackground(): void;
  setAudioPaused(paused: boolean): void;
  restartAudio(): void;
  setVideoInput(input: LiveState['videoInput']): void;
  clearLayers(layers: ClearLayer[]): void;
  /** Bible mode: replace the working passage's slides. */
  setBibleDraft(draft: Pick<Presentation, 'title' | 'themeId' | 'groups' | 'arrangement'>): void;
  /** Bible mode: put a slide of the working passage on screen (a copy, so editing the passage doesn't change the screen). */
  showBibleSlide(index: number): void;
  /** Bible mode's arrow keys: the next or previous verse slide. */
  bibleStep(delta: 1 | -1): void;
  /** Saves the working passage as a presentation (and adds it to a playlist). Returns its id. */
  saveBible(init: { title: string; category: Category; playlistId?: string }): string | null;
  /** Appends the working passage's slides to a presentation. */
  copyBibleTo(presentationId: string): void;
  next(): void;
  prev(): void;
  jumpToGroup(letter: string): void;
  /** Media on the Media layer; `from` is the media playlist it was chosen in, for "play the next one". */
  setLiveMedia(id: string | null, from?: string | null): void;
  seekMedia(seconds: number): void;
  /** The live video ended: loop, stop, clear or play the next, as the video says. */
  mediaEnded(): void;
  toggleLogo(): void;
  /** An outro ended (Settings ▸ Outro): the logo comes up, and the chosen audio playlist plays with it. */
  afterOutro(): void;
  /** The Logo button: shows the logo, clearing the slide's words and the background (Media layer); or hides it. */
  pressLogo(): void;
  /** Presentation ▸ Clear to Logo: everything off the screens but the logo. */
  clearToLogo(): void;
  /** Presentation ▸ Next / Previous Background: the next or previous image or video, in its media playlist or the media bin. */
  stepMedia(delta: 1 | -1): void;
  /** Presentation ▸ Show Slide on Stage Screens Only. */
  showOnStage(presentationId: string, index: number): void;
  clearAll(): void;
  clearSlide(): void;
  clearMedia(): void;
  setMediaPaused(paused: boolean): void;
  restartMedia(): void;
  setStageMessage(text: string | null): void;

  setTimer(patch: Partial<Pick<TimerState, 'mode' | 'durationMs' | 'targetTime'>>): void;
  startTimer(): void;
  pauseTimer(): void;
  resetTimer(): void;

  importLibrary(data: LibraryData): void;
}

export type AppState = LibraryData &
  UIState & {
    live: LiveState;
    timer: TimerState;
    /** Identify Screens and test patterns: operator tools, never saved. */
    screenTools: ScreenTools;
  } & Actions;

const defaultSettings: Settings = {
  transition: DEFAULT_TRANSITION,
  advanceAcrossItems: true,
  defaultThemeId: 'theme-classic',
  gridSize: 220,
  slideView: 'grid',
};

function initialLibrary(): LibraryData {
  const presentations = seedPresentations();
  const playlist = seedPlaylist(presentations);
  return {
    presentations: Object.fromEntries(presentations.map((p) => [p.id, p])),
    themes: defaultThemes,
    playlists: [playlist],
    media: [],
    messages: seedMessages,
    settings: defaultSettings,
    activePlaylistId: playlist.id,
    bibles: [],
    fonts: [],
    screens: defaultScreenSetup(),
    mediaPlaylists: [],
    audioPlaylists: [],
    libraries: DEFAULT_LIBRARIES,
    looks: [DEFAULT_LOOK],
    liveLook: DEFAULT_LOOK,
    stageLayouts: DEFAULT_STAGE_LAYOUTS,
  };
}

const emptyLive: LiveState = {
  slide: null,
  mediaId: null,
  logo: false,
  messageId: null,
  stageMessage: null,
  mediaPaused: false,
  mediaRestart: 0,
  mediaSeek: { to: 0, n: 0 },
  mediaFrom: null,
  audioId: null,
  audioPaused: false,
  audioRestart: 0,
  audioFrom: null,
  audioPlayed: [],
  audioQueue: [],
  audioLoop: false,
  announcement: null,
  videoInput: null,
};

/** Which live layer a presentation's slides go to: the slide layer, or Announcements. */
export const layerOf = (p: Presentation | undefined) => (p?.destination === 'announcements' ? 'announcement' : 'slide');

const initialTimer: TimerState = {
  mode: 'duration',
  durationMs: 5 * 60_000,
  targetTime: '10:00',
  running: false,
  endsAt: null,
  remainingMs: 5 * 60_000,
};

let timerEnd: (() => void) | undefined;
/** The longest a browser's timer waits (about 25 days): given longer, it fires at once. */
const LONGEST_WAIT = 2 ** 31 - 1;

/**
 * The Timers tab's countdown stops at 0:00 (no overtime) and goes back to its length, ready to
 * start again. Music it's fading out (Countdown Fade) goes with it.
 */
export function whenTimerEnds(endsAt: number | null) {
  timerEnd?.();
  timerEnd = undefined;
  if (endsAt == null) return;
  timerEnd = after(Math.min(LONGEST_WAIT, Math.max(0, endsAt - Date.now())), () => {
    const s = useStore.getState();
    if (!s.timer.running || s.timer.endsAt !== endsAt) return;
    if (Date.now() < endsAt) return whenTimerEnds(endsAt);
    // Back to its length, ready to start again; the stage shows 0:00 for a moment (shownTimer).
    useStore.setState({ timer: { ...s.timer, running: false, endsAt: null, remainingMs: s.timer.durationMs, endedAt: Date.now() } });
    if (countdownFade(s.settings).timer && s.live.audioId) s.clearLayers(['audio']);
  });
}

export function activePlaylist(s: LibraryData): Playlist | undefined {
  return s.playlists.find((p) => p.id === s.activePlaylistId) ?? s.playlists[0];
}

/** Bible mode's translations with the Bibles that are gone swapped for another; a row that would repeat one above is dropped. */
function swapBibles(settings: Settings, gone: string[], next: (used: string[]) => string): Settings {
  const rows = settings.bible?.translations;
  if (!rows?.some((r) => gone.includes(r.bibleId))) return settings;
  const translations: BibleTranslation[] = [];
  for (const row of rows) {
    const bibleId = gone.includes(row.bibleId) ? next(rows.map((r) => r.bibleId)) : row.bibleId;
    if (!translations.some((t) => t.bibleId === bibleId)) translations.push({ ...row, bibleId });
  }
  return { ...settings, bible: { ...settings.bible, translations } };
}

/**
 * Whether a slide that's live (or was) is this presentation's: the same song twice in a playlist is
 * two items, and selecting the other one starts it afresh.
 */
function isOf(ref: LiveSlideRef | null | undefined, presentationId: string, playlistItemId?: string | null): ref is LiveSlideRef {
  if (ref?.presentationId !== presentationId) return false;
  return !playlistItemId || !ref.playlistItemId || ref.playlistItemId === playlistItemId;
}

/**
 * Where a presentation is: its slide on screen or, once that's been cleared (or a Bible passage came
 * up in its place), the one that was (`live` is false then). The arrow keys go on from there; with
 * neither, they start it from the top.
 */
export function placeOf(
  s: Pick<AppState, 'live' | 'presentations'>,
  presentationId: string,
  playlistItemId?: string | null,
): { ref: LiveSlideRef; live: boolean } | null {
  const layer = layerOf(s.presentations[presentationId]);
  const last = layer === 'slide' ? s.live.lastSlide : s.live.lastAnnouncement;
  if (isOf(s.live[layer], presentationId, playlistItemId)) return { ref: s.live[layer], live: true };
  return isOf(last, presentationId, playlistItemId) ? { ref: last, live: false } : null;
}

/** The live slides the operator brought up, with a click or a key. */
const broughtUp = new WeakSet<LiveSlideRef>();

/**
 * Whether the operator brought a live slide up. Not one that came by itself (Auto-Advance), nor one
 * whose place changed as its presentation was edited: those don't take the operator's list of slides
 * and highlight along with them.
 */
export const isBroughtUp = (ref: LiveSlideRef | null | undefined): boolean => !!ref && broughtUp.has(ref);

/** What the arrow keys go on from: the presentation on view in the operator window, or with none there, the one on screen. */
const steppedFrom = (s: AppState, selected: string | null) =>
  selected ? placeOf(s, selected, s.selectedPlaylistItemId) : s.live.slide && { ref: s.live.slide, live: true };

/** The slide to highlight in a presentation as it's opened: where it is, if it has been on screen. */
function slideAt(s: Pick<AppState, 'live' | 'presentations'>, presentationId: string | null, playlistItemId: string | null): string[] {
  const at = presentationId ? placeOf(s, presentationId, playlistItemId) : null;
  const slide = at && getSequence(s.presentations[at.ref.presentationId])[at.ref.index]?.slide;
  return slide ? [slide.id] : [];
}

/** The media cue of a slide that's live, or was. */
const cueAt = (s: Pick<AppState, 'presentations'>, ref: LiveSlideRef | null | undefined) =>
  ref && s.presentations[ref.presentationId] ? getSequence(s.presentations[ref.presentationId])[ref.index]?.slide.media : undefined;

/** Whether the live video stands still: paused, or holding its last frame. */
const standsStill = (live: LiveState) => live.mediaPaused || !!liveVideoElement()?.ended;

/** Puts media on the Media layer. What's there already plays on; if it stood still, it starts over. */
const withMedia = (live: LiveState, id: string | null, from: string | null): LiveState => ({
  ...live,
  mediaId: id,
  mediaPaused: false,
  mediaFrom: id ? from : null,
  mediaSeek: { to: 0, n: live.mediaSeek.n },
  mediaRestart: live.mediaRestart + (id && id === live.mediaId && standsStill(live) ? 1 : 0),
});

/** What's live once a slide is put on its layer, with its media. */
function withSlide(s: Pick<AppState, 'live' | 'presentations' | 'media'>, ref: LiveSlideRef): LiveState {
  const { presentationId, index } = ref;
  const last = presentationId === BIBLE_LIVE_ID ? { lastVerse: null } : { lastSlide: null };
  const announced = layerOf(s.presentations[presentationId]) === 'announcement';
  const live: LiveState = announced
    ? { ...s.live, announcement: ref, lastAnnouncement: null }
    : { ...s.live, ...slideOff(s.live), ...last, logo: false, slide: ref, stageSlide: null };
  // A slide with a media cue starts its media on the Media layer. Playing there already, it plays on; at its
  // end (or paused) it starts over, but not for the next slide with the same one: a background that plays
  // once, set on each slide of a song, holds its last frame.
  const cue = cueAt(s, ref);
  if (!cue || !s.media.some((m) => m.id === cue)) return live;
  const before = announced ? (s.live.announcement ?? s.live.lastAnnouncement) : (s.live.slide ?? s.live.lastSlide);
  const again = before?.presentationId === presentationId && before.index === index;
  const plays = cue === s.live.mediaId && (!standsStill(s.live) || (!again && cueAt(s, before) === cue));
  return plays ? live : withMedia(live, cue, null);
}

/** The live slides, and the ones that were before a clear: each keeps to its slide as its presentation is edited. */
const ON_SCREEN = ['slide', 'announcement', 'stageSlide'] as const;
const LAST_ON_SCREEN = ['lastSlide', 'lastAnnouncement'] as const;

/**
 * Where the passage in Bible mode is, as placeOf is for a presentation. Looked up again with more verses
 * or in another translation, or made again as one of its translations came in, it's `remade`: its place
 * is where it has the verse on screen.
 */
export function versePlace(
  s: Pick<AppState, 'live' | 'presentations'>,
): { ref: LiveSlideRef; index: number; live: boolean; remade: boolean } | null {
  const passage = s.presentations[BIBLE_DRAFT_ID];
  const shown = s.presentations[BIBLE_LIVE_ID];
  const live = isOf(s.live.slide, BIBLE_LIVE_ID);
  const ref = live ? s.live.slide : s.live.lastVerse;
  const verse = ref && shown && getSequence(shown)[ref.index];
  if (!passage || !verse) return null;
  if (passage.updatedAt === shown.updatedAt) return { ref, index: ref.index, live, remade: false };
  const index = getSequence(passage).findIndex((e) => e.group.name === verse.group.name && e.indexInGroup === verse.indexInGroup);
  return index < 0 ? null : { ref, index, live, remade: true };
}

/** The playlist Show lists whole (View ▸ Continuous Playlist), if it does. */
export const playlistOnView = (s: Pick<AppState, 'settings' | 'sidebar' | 'playlists' | 'activePlaylistId'>): Playlist | undefined =>
  s.settings.continuousPlaylist !== false && s.sidebar === 'playlist' ? s.playlists.find((pl) => pl.id === s.activePlaylistId) : undefined;

/**
 * The selected presentation, if Show has it on view: with View ▸ Continuous Playlist showing a
 * playlist, one picked in the library before and not in that playlist isn't, so it isn't the
 * one the arrow keys start or the + adds to.
 */
export function shownSelection(
  s: Pick<AppState, 'selectedPresentationId' | 'settings' | 'sidebar' | 'playlists' | 'activePlaylistId'>,
): string | null {
  const id = s.selectedPresentationId;
  const playlist = id ? playlistOnView(s) : undefined;
  return !playlist || playlist.items.some((it) => it.type === 'presentation' && it.presentationId === id) ? id : null;
}

/** The presentation item (one with slides) before/after `itemId` in whichever playlist holds it. */
export function adjacentPlaylistItem(
  s: LibraryData,
  itemId: string | null | undefined,
  dir: 1 | -1,
): Extract<PlaylistItem, { type: 'presentation' }> | null {
  const items = s.playlists.find((pl) => pl.items.some((it) => it.id === itemId))?.items ?? [];
  let i = items.findIndex((it) => it.id === itemId);
  if (i < 0) return null;
  for (i += dir; i >= 0 && i < items.length; i += dir) {
    const it = items[i];
    // One with no slides is passed over: going live with it would only blank the screen.
    const p = it.type === 'presentation' ? s.presentations[it.presentationId] : undefined;
    if (p && getSequence(p).length) return it as Extract<PlaylistItem, { type: 'presentation' }>;
  }
  return null;
}

/** Background cleanup of stored files; a failure only leaves an orphaned file behind. */
const quietly = (p: Promise<unknown>) => void p.catch(() => {});

/**
 * Library data from before slide transitions had kinds stored only a length ("transitionMs"):
 * 0 was a cut, anything else a dissolve.
 */
export function upgradeTransitions<T extends Partial<LibraryData>>(data: T): T {
  type Legacy = { transitionMs?: number };
  const settings = data.settings as (Settings & Legacy) | undefined;
  if (settings && !settings.transition) {
    const { transitionMs, ...rest } = settings;
    data.settings = { ...rest, transition: transitionMs == null ? DEFAULT_TRANSITION : fromMs(transitionMs) };
  }
  if (data.presentations)
    for (const [id, p] of Object.entries(data.presentations) as [string, Presentation & Legacy][]) {
      if (p.transitionMs === undefined) continue;
      const { transitionMs, ...rest } = p;
      data.presentations[id] = transitionMs == null || p.transition ? rest : { ...rest, transition: fromMs(transitionMs) };
    }
  return data;
}

/** Which setting holds a tab's active item. */
export const ACTIVE_SETTING = { outro: 'outroMediaId', logo: 'logoMediaId' } as const satisfies Record<MarkedTab, keyof Settings>;

/** An item put in the Outro or Logo tab. An outro video holds its last frame (unless set otherwise). */
function joinTab(m: MediaItem, tab: MarkedTab): MediaItem {
  return tab === 'outro' && m.kind === 'video' ? { ...m, outro: true, playback: m.playback ?? 'stop' } : { ...m, [tab]: true };
}

/** The list with the items whose keys are `ids` moved, in their order, before `beforeId` (or to the end). */
export function moveBefore<T>(list: T[], key: (x: T) => string, ids: string[], beforeId: string | null): T[] {
  const moving = list.filter((x) => ids.includes(key(x)));
  if (!moving.length) return list;
  // Before one of those moving: before the first after it that stays (or at the end).
  if (beforeId !== null && ids.includes(beforeId)) {
    const at = list.findIndex((x) => key(x) === beforeId);
    beforeId =
      list
        .slice(at + 1)
        .map(key)
        .find((k) => !ids.includes(k)) ?? null;
  }
  const rest = list.filter((x) => !ids.includes(key(x)));
  const at = beforeId === null ? -1 : rest.findIndex((x) => key(x) === beforeId);
  const moved = at < 0 ? [...rest, ...moving] : [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  // Dropped where they already were: the same list, so it isn't a change (or an Undo step).
  return moved.every((x, i) => x === list[i]) ? list : moved;
}

/**
 * A new slide (a text slide with nothing on it yet): the editor opens with its text box selected,
 * its eight handles showing, ready to type into or size.
 */
export function isNewSlide(s: Pick<AppState, 'presentations'>, slideId: string | null): boolean {
  if (!slideId) return false;
  for (const p of Object.values(s.presentations))
    for (const g of p.groups) {
      const slide = g.slides.find((sl) => sl.id === slideId);
      if (slide) return !slide.text && !slide.source && !slide.media;
    }
  return false;
}

/** Plays an audio playlist from the top (shuffled, from a random track, if it's set to shuffle). */
function startAudioPlaylist(s: AppState, playlistId: string) {
  const pl = s.audioPlaylists.find((x) => x.id === playlistId);
  const first = pl?.items.find((id) => s.media.some((m) => m.id === id && m.kind === 'audio'));
  if (!pl || !first) return;
  if (pl.shuffle) s.shuffleAudio(pl.id);
  else s.playAudio(first, pl.id);
}

/** Where audio plays from when the Audio Library is shuffled (in place of a playlist id). */
export const AUDIO_LIBRARY = 'audio-library';

/** The tracks a playlist (or the whole Audio Library) plays, and how. */
function audioSource(s: Pick<LibraryData, 'media' | 'audioPlaylists'>, from: string | null) {
  const audio = s.media.filter((m) => m.kind === 'audio').map((m) => m.id);
  if (from === AUDIO_LIBRARY) return { order: audio, loop: false, shuffle: true };
  const pl = s.audioPlaylists.find((x) => x.id === from);
  if (!pl) return null;
  const known = new Set(audio);
  return { order: pl.items.filter((x) => known.has(x)), loop: !!pl.loop, shuffle: !!pl.shuffle };
}

const pick = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)];

/** A list in a random order. */
function shuffled<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * The shuffled round's queue, kept in step with the playlist: tracks still in it and not played
 * keep their places, and ones added since (or not queued yet) go after them in a random order.
 */
function shuffleQueue(order: string[], current: string | null, played: string[], queue: string[]): string[] {
  const done = new Set([...played, ...(current ? [current] : [])]);
  const inOrder = new Set(order);
  const kept = queue.filter((x) => inOrder.has(x) && !done.has(x));
  const queued = new Set(kept);
  return [...kept, ...shuffled(order.filter((x) => !done.has(x) && !queued.has(x)))];
}

/** A shuffled playlist that's playing, changed (tracks added, shuffle turned on): its queue, kept in step. */
function requeued(s: Pick<LibraryData, 'media'> & { live: LiveState }, audioPlaylists: MediaPlaylist[]): { live?: LiveState } {
  const { audioId, audioFrom, audioPlayed, audioQueue } = s.live;
  const src = audioId ? audioSource({ media: s.media, audioPlaylists }, audioFrom) : null;
  if (!src?.shuffle) return {};
  return { live: { ...s.live, audioQueue: shuffleQueue(src.order, audioId, audioPlayed, audioQueue) } };
}

/**
 * What plays after the track playing now, in order: the rest of the playlist (and, if it loops,
 * the tracks before this one), or, shuffled, the rest of this round. Empty when nothing follows.
 */
export function upcomingAudio(s: Pick<LibraryData, 'media' | 'audioPlaylists'> & { live: LiveState }): string[] {
  const { audioId, audioFrom, audioPlayed, audioQueue, audioArranged } = s.live;
  const src = audioId ? audioSource(s, audioFrom) : null;
  if (!src || !audioId) return [];
  return queueAfter(src, audioId, audioPlayed, src.shuffle || audioArranged ? audioQueue : null);
}

/**
 * The tracks after `id`, in the order they'll play. Shuffled: the round's queue. In order: the rest
 * of the playlist (round again, if it loops), or, once the operator has rearranged Up Next, that
 * order (`queue`), with any other tracks not played yet after it.
 */
function queueAfter(
  src: { order: string[]; loop: boolean; shuffle: boolean },
  id: string,
  played: string[],
  /** The order the operator arranged (shuffled: the round's queue); null when they haven't. */
  queue: string[] | null,
): string[] {
  const inOrder = new Set(src.order);
  if (src.shuffle) return (queue ?? []).filter((x) => x !== id && inOrder.has(x));
  const at = src.order.indexOf(id);
  // A track no longer in the playlist has no place in it: the order arranged is what follows it.
  const base = at < 0 ? (queue ? [] : src.order) : [...src.order.slice(at + 1), ...(src.loop ? src.order.slice(0, at) : [])];
  if (!queue) return base;
  const kept = queue.filter((x) => x !== id && inOrder.has(x));
  const arranged = new Set(kept);
  return [...kept, ...base.filter((x) => !arranged.has(x) && !played.includes(x))];
}

/**
 * The track before `id` where it was played from: the one before in the playlist (the last, if it
 * loops), or, shuffled, the one played before it this round. Null when there's none.
 */
export function previousAudio(
  s: Pick<LibraryData, 'media' | 'audioPlaylists'>,
  id: string,
  playlistId: string | null,
  played: string[] = [],
): string | null {
  const src = audioSource(s, playlistId);
  if (!src || !src.order.length) return null;
  if (src.shuffle) {
    const at = played.lastIndexOf(id);
    return at > 0 ? played[at - 1] : null;
  }
  const at = src.order.indexOf(id);
  if (at > 0) return src.order[at - 1];
  return src.loop && src.order.length > 1 ? src.order[src.order.length - 1] : null;
}

/**
 * The track after `id` where it was played from: the next in Up Next's order (the playlist's,
 * back to the first if it loops, unless the operator rearranged it), or, shuffled, the round's
 * next (a new round if it loops). Null after the last.
 */
export function nextAudio(
  s: Pick<LibraryData, 'media' | 'audioPlaylists'>,
  id: string,
  playlistId: string | null,
  played: string[] = [],
  queue: string[] = [],
  /** In order: the operator rearranged Up Next, so `queue` is the order. */
  arranged = false,
): string | null {
  const src = audioSource(s, playlistId);
  if (!src || !src.order.length) return null;
  const { order, loop } = src;
  if (src.shuffle) {
    // The round's queue (what Up Next shows) first.
    const queued = queue.find((x) => x !== id && order.includes(x) && !played.includes(x));
    if (queued) return queued;
    let left = order.filter((x) => x !== id && !played.includes(x));
    if (!left.length && loop) left = order.length > 1 ? order.filter((x) => x !== id) : order;
    return left.length ? pick(left) : null;
  }
  // In order (as the operator arranged it, if they did); a single track that loops plays again.
  return queueAfter(src, id, played, arranged ? queue : null)[0] ?? (loop ? order[0] : null);
}

export function nextMedia(s: Pick<LibraryData, 'media' | 'mediaPlaylists'>, id: string, playlistId: string | null): string | null {
  const visual = new Set(s.media.filter((m) => m.kind !== 'audio').map((m) => m.id));
  const order = (s.mediaPlaylists.find((pl) => pl.id === playlistId)?.items ?? s.media.map((m) => m.id)).filter((x) => visual.has(x));
  const at = order.indexOf(id);
  return at >= 0 && at + 1 < order.length ? order[at + 1] : null;
}

/**
 * Which slide of a group each of its reflowed slides was: one with the same words, in order (a
 * slide typed in above or taken out leaves the others as they were, the one on screen included),
 * and between those, a changed slide for an old one, as they come.
 */
export function matchSlides(was: Slide[], now: Slide[], same = (a: Slide, b: Slide) => a.text === b.text): (Slide | undefined)[] {
  // The longest run, in order, of slides whose words are unchanged.
  const common = Array.from({ length: was.length + 1 }, () => new Array<number>(now.length + 1).fill(0));
  for (let i = was.length - 1; i >= 0; i--)
    for (let j = now.length - 1; j >= 0; j--)
      common[i][j] = same(was[i], now[j]) ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  const out: (Slide | undefined)[] = new Array(now.length).fill(undefined);
  let gone: number[] = [];
  let added: number[] = [];
  const pair = () => {
    added.forEach((j, k) => (out[j] = k < gone.length ? was[gone[k]] : undefined));
    gone = [];
    added = [];
  };
  let i = 0;
  let j = 0;
  while (i < was.length && j < now.length) {
    if (same(was[i], now[j])) {
      pair();
      out[j++] = was[i++];
    } else if (common[i + 1][j] >= common[i][j + 1]) gone.push(i++);
    else added.push(j++);
  }
  while (i < was.length) gone.push(i++);
  while (j < now.length) added.push(j++);
  pair();
  return out;
}

/** A laid-out slide's words as typed in Reflow: '' when they're the ones its boxes show (or none). */
function changedWords(was: Slide, text: string): string {
  const now = laidOutWords(text);
  return !now || now === laidOutWords(was.source?.text ?? '') ? '' : now;
}

function mergeParsed(
  p: Presentation,
  parsed: Pick<Presentation, 'groups' | 'arrangement'>,
  unplaced: UnplacedRepeat[] = [],
  presets?: ColorLabel[],
) {
  // By the names the text has them under, so two groups of the same name ("Chorus" and, written,
  // "Chorus 2") each find their own.
  const written = textGroupNames(p);
  const old = new Map(p.groups.map((g) => [(written.get(g.id) ?? g.name).toLowerCase(), g]));
  // A slide's words: a laid-out slide's (a ProPresenter or PowerPoint slide's, drawn from its
  // boxes) as Reflow writes them, and marked as such, so a slide typed the same is found but a
  // text slide isn't taken for one.
  const words = (sl: Slide) => (sl.source ? `\u0000${writtenWords(sl)}` : sl.text.trim());
  const typed = (sl: Slide) => [sl.text.trim(), `\u0000${laidOutWords(sl.text)}`];
  // Each group's old self: by its name, or, renamed ([Verse 1] made [Coro]), the one it has most of the words of.
  const prevOf = new Map<Group, Group>();
  const taken = new Set<string>();
  for (const g of parsed.groups) {
    const prev = old.get(g.name.toLowerCase());
    if (prev && !taken.has(prev.id)) {
      prevOf.set(g, prev);
      taken.add(prev.id);
    }
  }
  for (const g of parsed.groups) {
    if (prevOf.has(g)) continue;
    const texts = new Set(g.slides.flatMap(typed).filter((t) => t && t !== '\u0000'));
    let best: Group | undefined;
    let most = 0;
    for (const o of p.groups) {
      const shared = taken.has(o.id) ? 0 : o.slides.filter((sl) => texts.has(words(sl))).length;
      if (shared > most) {
        best = o;
        most = shared;
      }
    }
    if (best) {
      prevOf.set(g, best);
      taken.add(best.id);
    }
  }
  const matched = parsed.groups.map((g) => {
    const prev = prevOf.get(g);
    return { g, prev, match: prev ? matchSlides(prev.slides, g.slides, (a, b) => typed(b).includes(words(a))) : [] };
  });
  // A slide moved to another group (or to one typed in new) is found by its words.
  const used = new Set(matched.flatMap(({ match }) => match.flatMap((m) => (m ? [m.id] : []))));
  const loose = new Map<string, Slide[]>();
  // Blank ones too: a blank slide moved to another group keeps its media, or the slide it shows.
  for (const sl of p.groups.flatMap((g) => g.slides)) if (!used.has(sl.id)) loose.set(words(sl), [...(loose.get(words(sl)) ?? []), sl]);

  const ids = new Map<string, string>();
  const groups = matched.map(({ g, prev, match }) => {
    const slides = g.slides.map((slide, i) => {
      const was = match[i] ?? typed(slide).reduce<Slide | undefined>((found, t) => found ?? loose.get(t)?.shift(), undefined);
      // Everything about a slide but its words survives reflowing.
      return was
        ? {
            ...slide,
            // A laid-out slide's words are its boxes': new ones wait here (shown on the stage
            // display and in search) until its boxes have them (layOutWords). Taken out, they stay.
            ...(was.source && { text: changedWords(was, slide.text) }),
            id: was.id,
            style: was.style,
            background: was.background,
            label: was.label,
            transition: was.transition,
            media: was.media,
            // A PowerPoint or Keynote slide pasted into it keeps its picture.
            source: was.source,
          }
        : slide;
    });
    if (!prev) return { ...g, slides };
    ids.set(g.id, prev.id);
    // Left as written, a numbered name is still the group's own ("Chorus", not "Chorus 2").
    const name = g.name === written.get(prev.id) ? prev.name : g.name;
    // Renamed, it takes the new name's color, unless it was given one of its own: its old name's
    // was its name's (the saved group's, or ProPresenter's from before the saved one was recolored).
    const named = [colorForGroup(prev.name, presets), colorForGroup(prev.name)].map((c) => c.toLowerCase());
    const renamed = name.toLowerCase() !== prev.name.toLowerCase() && named.includes(prev.color.toLowerCase());
    return { ...g, id: prev.id, name, color: renamed ? colorForGroup(name, presets) : prev.color, slides };
  });
  const arrangement = parsed.arrangement.map((id) => ids.get(id) ?? id);
  // A repeat still under a renamed group's old name ([Chorus] further down, the chorus now [Coro]) repeats it.
  const names = new Set(parsed.groups.map((g) => g.name.toLowerCase()));
  for (const { name, at } of [...unplaced].reverse()) {
    const prev = old.get(name.toLowerCase());
    if (prev && taken.has(prev.id) && !names.has(name.toLowerCase())) arrangement.splice(at, 0, prev.id);
  }
  return { groups, arrangement };
}

/** The library's songs, their words as Lumen keeps them (see withNewlines). One that's damaged is left as it is. */
const softReturns = (all: Record<string, Presentation>): Record<string, Presentation> =>
  Object.fromEntries(
    Object.entries(all).map(([id, p]) => {
      try {
        return [id, withNewlines(p)];
      } catch {
        return [id, p];
      }
    }),
  );

/**
 * The library as saved, over the app as it starts. Saved settings from older versions may lack
 * newer keys, so they go over the defaults; the countdown comes back as it was last set.
 */
export function mergeSaved(persisted: unknown, current: AppState): AppState {
  const saved = (persisted ?? {}) as Partial<LibraryData>;
  const countdown = saved.settings?.countdown;
  return {
    ...current,
    ...saved,
    settings: { ...current.settings, ...saved.settings },
    screens: saved.screens ? normalizeScreens(saved.screens) : current.screens,
    // Ready to start, not running: a countdown left running is started again by hand.
    timer: countdown ? { ...current.timer, ...countdown, remainingMs: countdown.durationMs } : current.timer,
  };
}

/** The library's place in local storage, and where one that Lumen couldn't read is put aside. */
const LIBRARY = 'lumen-library';
const UNREAD = 'lumen-unread';
/** What the last automatic backup holds (see backups.ts). */
export const BACKED_UP = 'lumen.backup';
/** Words being typed that aren't in the library yet (see typing.ts). */
export const TYPING = 'lumen-typing';

/** Libraries Lumen couldn't open with: where they're kept, as they were, until deleted in Settings ▸ Library. */
export const unreadLibraries = (): string[] =>
  typeof localStorage === 'undefined' ? [] : Object.keys(localStorage).filter((k) => /^lumen-unread\d*$/.test(k));

/**
 * The saved library couldn't be read (it's damaged, or there's a fault in Lumen), so Lumen opens with
 * the sample one. Yours is put aside first, or the next change would be saved over it. While it's
 * there, nothing is cleared away as unused either: its media (ControlApp), its songs' files (libraryFiles).
 */
function putAside() {
  const text = localStorage.getItem(LIBRARY);
  if (text === null) return;
  // Its last backup may be all there is of it: the sample library's go beside it, not over it.
  localStorage.removeItem(BACKED_UP);
  let key = UNREAD;
  for (let n = 2; localStorage.getItem(key) !== null; n++) key = `${UNREAD}${n}`;
  // Moved, as there may not be room for it twice; under a name no longer than its own, it fits.
  localStorage.removeItem(LIBRARY);
  try {
    localStorage.setItem(key, text);
  } catch {
    localStorage.setItem(LIBRARY, text);
  }
}

/** How long changes are gathered while they keep coming (typing, a slider), so they're saved together. */
const SAVE_EVERY_MS = 400;

/**
 * The library as it's saved: JSON.stringify's words, put together from the parts. Each part's (and
 * each presentation's) are kept while it stays the same object, as the store never changes one in
 * place, so saving writes out only what changed rather than a thousand songs for one letter typed.
 */
export function libraryText(value: StorageValue<LibraryData>, kept: WeakMap<object, string>, pack = (json: string) => json): string {
  const text = (v: unknown): string | undefined => {
    if (!v || typeof v !== 'object') return JSON.stringify(v);
    let json = kept.get(v);
    if (json === undefined) kept.set(v, (json = pack(JSON.stringify(v))));
    return json;
  };
  const object = (o: object, of: (v: unknown, key: string) => string | undefined) => {
    const parts: string[] = [];
    for (const [key, v] of Object.entries(o)) {
      const json = of(v, key);
      if (json !== undefined) parts.push(`${JSON.stringify(key)}:${json}`);
    }
    return `{${parts.join(',')}}`;
  };
  const state = object(value.state, (v, key) => (key === 'presentations' && v ? object(v, text) : text(v)));
  return `{"state":${state},"version":${JSON.stringify(value.version)}}`;
}

/**
 * JSON with letters past ÿ written as codes (\u2019). A Mac's web view keeps text in one byte a
 * letter until one letter needs two (a single curly quote will do); then every letter takes two, and
 * the library fills its storage at half the size. Decoding it makes it one byte a letter again.
 */
export function oneByteJson(json: string): string {
  if (!/[\u0100-\uffff]/.test(json)) return json;
  const coded = json.replace(/[\u0100-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return new TextDecoder().decode(new TextEncoder().encode(coded));
}

/**
 * Where the library is kept: the web view's local storage. It's written only when part of the
 * library changed, not for every slide shown or selected, and once for everything an action changes
 * (deleting a library of songs), as soon as it's done. While changes keep coming, they're saved every
 * SAVE_EVERY_MS; what's waiting is saved at once when Lumen may be about to close.
 * A library too big for it (on a Mac, about 2,500 songs) isn't saved, but Lumen goes on working and
 * says so, rather than every change failing.
 */
export function libraryStorage(): PersistStorage<LibraryData> | undefined {
  if (typeof localStorage === 'undefined') return undefined;
  let last: StorageValue<LibraryData> | null = null;
  /** The latest library, until it's written. */
  let waiting: { name: string; value: StorageValue<LibraryData> } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let soon = false;
  let savedAt = -Infinity;
  let kept = new WeakMap<object, string>();
  /** Written in one byte a letter (oneByteJson), as it didn't fit otherwise. */
  let packed = false;
  let full: number | null = null;
  // Erased (Settings ▸ Reset…): nothing more is saved, so a change while the page reloads (a sync, a timer) can't bring it back.
  let erased = false;
  const same = (a: StorageValue<LibraryData> | null, b: StorageValue<LibraryData>) =>
    !!a && a.version === b.version && (Object.keys(b.state) as (keyof LibraryData)[]).every((k) => a.state[k] === b.state[k]);

  const put = (name: string, value: StorageValue<LibraryData>) => {
    try {
      localStorage.setItem(name, libraryText(value, kept, packed ? oneByteJson : undefined));
      return true;
    } catch {
      return false;
    }
  };
  const write = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!waiting || erased) return;
    const { name, value } = waiting;
    waiting = null;
    let saved = put(name, value);
    if (!saved) {
      // Perhaps it fits the other way (codes take more room in Korean or Russian, less in English or Spanish).
      packed = !packed;
      kept = new WeakMap();
      saved = put(name, value);
    }
    savedAt = performance.now();
    if (saved) {
      if (full !== null) dismiss(full);
      full = null;
      return;
    }
    full ??= notify(
      `Lumen’s library is too big to keep, so changes aren’t being saved and are lost when Lumen quits. Back it up (Settings ▸ Back Up Library), then delete ${
        unreadLibraries().length ? 'the library Lumen couldn’t open (Settings ▸ Library), or ' : ''
      }presentations you don’t need.`,
      'error',
      0,
    );
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    // Another app or window in front, the page going, or a shortcut that may be Quit.
    for (const event of ['pagehide', 'beforeunload', 'blur', 'visibilitychange']) window.addEventListener(event, write, true);
    window.addEventListener('keydown', (e) => (e.metaKey || e.ctrlKey || e.altKey) && write(), true);
    // The pointer out of the page may be on its way to the window's close button, or the menu bar's Quit.
    if (typeof document !== 'undefined') document.documentElement.addEventListener('mouseleave', write);
  }

  return {
    getItem: (name) => {
      write();
      const text = localStorage.getItem(name);
      return text === null ? null : (JSON.parse(text) as StorageValue<LibraryData>);
    },
    setItem: (name, value) => {
      if (erased || same(last, value)) return;
      last = value;
      waiting = { name, value };
      if (soon || timer !== undefined) return;
      // While it's full, it's tried again every few seconds, not at every change.
      const wait = savedAt + (full === null ? SAVE_EVERY_MS : 3000) - performance.now();
      if (wait > 0) {
        timer = setTimeout(write, wait);
        return;
      }
      soon = true;
      queueMicrotask(() => {
        soon = false;
        write();
      });
    },
    removeItem: (name) => {
      erased = true;
      localStorage.removeItem(name);
      localStorage.removeItem(TYPING);
    },
  };
}

export const useStore = create<AppState>()(
  persist(
    (set, get) => {
      const updatePlaylist = (fn: (p: Playlist) => Playlist, playlistId?: string) =>
        set((s) => {
          const target = playlistId ?? activePlaylist(s)?.id;
          return { playlists: s.playlists.map((p) => (p.id === target ? fn(p) : p)) };
        });
      const setGroups = (pid: string, fn: (groups: Group[]) => Group[]) => {
        const p = get().presentations[pid];
        if (p) get().updatePresentation(pid, { groups: fn(p.groups) });
      };
      /** Applies one of the slide operations in src/slideOps.ts to a presentation. */
      const edit = (pid: string, fn: (p: Presentation) => Partial<Presentation>) => {
        const p = get().presentations[pid];
        if (p) get().updatePresentation(pid, fn(p));
      };
      /** PowerPoint and Keynote presentations: their slides are pictures, which Reflow's text would replace. */
      const pictures = (pid: string | null) => !!pid && isSlideshow(get().presentations[pid]);

      return {
        ...initialLibrary(),
        selectedPresentationId: null,
        selectedPlaylistItemId: null,
        selectedSlideIds: [],
        stageLayoutId: null,
        stageObjectId: null,
        mode: 'show',
        sidebar: 'playlist',
        libraryCategory: 'song',
        editSlideId: null,
        editTextSelected: false,
        editingThemeId: null,
        showMediaBin: true,
        mediaFilter: 'all',
        mediaPlaylistId: null,
        liveTab: 'audio',
        styleClipboard: null,
        slideClipboard: null,
        dialog: null,
        live: emptyLive,
        timer: initialTimer,
        screenTools: { identify: false, testPattern: null },

        select: (presentationId, playlistItemId = null) =>
          set((s) => ({
            selectedPresentationId: presentationId,
            selectedPlaylistItemId: playlistItemId,
            // Opened again, it has the highlight where it is: that's the slide the arrow keys go on from.
            selectedSlideIds: s.selectedPresentationId === presentationId ? s.selectedSlideIds : slideAt(s, presentationId, playlistItemId),
          })),
        setUI: (patch) => set(patch),

        createPresentation: (init, text = '') => {
          const id = uid();
          const p: Presentation = {
            category: get().libraries[0]?.id ?? 'song',
            groups: [],
            arrangement: [],
            ...init,
            ...(text ? parseLyrics(text, undefined, groupPresets(get().settings)) : {}),
            id,
            updatedAt: Date.now(),
          };
          set((s) => ({ presentations: { ...s.presentations, [id]: p } }));
          return id;
        },
        updatePresentation: (id, patch) =>
          set((s) => {
            const p = s.presentations[id];
            if (!p) return {};
            return { presentations: { ...s.presentations, [id]: { ...p, ...patch, updatedAt: Date.now() } } };
          }),
        updatePresentations: (ids, patch) =>
          set((s) => {
            const updatedAt = Date.now();
            const changed = ids.flatMap((id) => {
              const p = s.presentations[id];
              return p ? [[id, { ...p, ...patch, updatedAt }] as const] : [];
            });
            return changed.length ? { presentations: { ...s.presentations, ...Object.fromEntries(changed) } } : {};
          }),
        addPresentations: (list) =>
          set((s) => ({ presentations: { ...s.presentations, ...Object.fromEntries(list.map((p) => [p.id, p])) } })),
        setPresentationText: (id, text) => {
          const p = get().presentations[id];
          if (!p || pictures(id)) return;
          const unplaced: UnplacedRepeat[] = [];
          const presets = groupPresets(get().settings);
          const parsed = parseLyrics(text, unplaced, presets);
          get().updatePresentation(id, mergeParsed(p, parsed, unplaced, presets));
        },
        duplicatePresentation: (id) => {
          const p = get().presentations[id];
          if (!p) return null;
          return get().createPresentation({ ...structuredClone(p), ...ops.cloneGroups(p), title: `${p.title} (copy)` });
        },
        deletePresentation: (id) => get().deletePresentations([id]),
        deletePresentations: (ids) =>
          set((s) => {
            if (!ids.length) return {};
            const gone = new Set(ids);
            const goes = (id: string | null | undefined) => !!id && gone.has(id);
            const selected = goes(s.selectedPresentationId);
            return {
              presentations: Object.fromEntries(Object.entries(s.presentations).filter(([id]) => !gone.has(id))),
              playlists: s.playlists.map((pl) => {
                const items = pl.items.filter((it) => it.type !== 'presentation' || !gone.has(it.presentationId));
                return items.length < pl.items.length ? { ...pl, items } : pl;
              }),
              selectedPresentationId: selected ? null : s.selectedPresentationId,
              selectedPlaylistItemId: selected ? null : s.selectedPlaylistItemId,
              live: {
                ...clearLive(s.live, [
                  ...(goes(s.live.slide?.presentationId) ? (['slide'] as const) : []),
                  ...(goes(s.live.announcement?.presentationId) ? (['announcements'] as const) : []),
                ]),
                // Its slide on the stage screens only goes as well; another's stays.
                stageSlide: goes(s.live.stageSlide?.presentationId) ? null : s.live.stageSlide,
              },
            };
          }),

        updateSlide: (pid, slideId, patch) =>
          setGroups(pid, (groups) =>
            groups.map((g) =>
              g.slides.some((sl) => sl.id === slideId)
                ? { ...g, slides: g.slides.map((sl) => (sl.id === slideId ? { ...sl, ...patch } : sl)) }
                : g,
            ),
          ),
        updateGroup: (pid, groupId, patch) => setGroups(pid, (groups) => groups.map((g) => (g.id === groupId ? { ...g, ...patch } : g))),
        addSlide: (pid, afterSlideId) => {
          const p = get().presentations[pid];
          if (!p) return null;
          const slide: Slide = { id: uid(), text: '' };
          if (!p.groups.length) {
            const group: Group = {
              id: uid(),
              name: 'Verse 1',
              color: colorForGroup('Verse 1', groupPresets(get().settings)),
              slides: [slide],
            };
            get().updatePresentation(pid, { groups: [group], arrangement: [group.id] });
            return slide.id;
          }
          const gi = p.groups.findIndex((g) => g.slides.some((sl) => sl.id === afterSlideId));
          const target = gi >= 0 ? gi : p.groups.length - 1;
          // It takes the Text Style of the slide it follows (the last one, added at the end), so it
          // looks like the rest of the song.
          const before = p.groups[target].slides.find((sl) => sl.id === afterSlideId) ?? p.groups[target].slides.at(-1);
          if (before?.style) slide.style = structuredClone(before.style);
          setGroups(pid, (groups) =>
            groups.map((g, i) => {
              if (i !== target) return g;
              const slides = [...g.slides];
              const at = slides.findIndex((sl) => sl.id === afterSlideId);
              slides.splice(at >= 0 ? at + 1 : slides.length, 0, slide);
              return { ...g, slides };
            }),
          );
          return slide.id;
        },
        duplicateSlide: (pid, slideId) => {
          const id = uid();
          setGroups(pid, (groups) =>
            groups.map((g) => {
              const at = g.slides.findIndex((sl) => sl.id === slideId);
              if (at < 0) return g;
              const slides = [...g.slides];
              slides.splice(at + 1, 0, { ...structuredClone(g.slides[at]), id });
              return { ...g, slides };
            }),
          );
          return id;
        },
        deleteSlide: (pid, slideId) => get().deleteSlides(pid, [slideId]),
        openEditor: (slideId = null) =>
          set((s) => ({
            mode: 'edit',
            editSlideId: slideId,
            editTextSelected: isNewSlide(s, slideId),
            selectedSlideIds: slideId ? [slideId] : [],
          })),
        assignGroup: (pid, slideId, preset) => edit(pid, (p) => ops.assignGroup(p, slideId, preset)),
        ungroup: (pid, slideId) => edit(pid, (p) => ops.ungroup(p, slideId)),
        applyStyleToAll: (pid, slideId) =>
          edit(pid, (p) => {
            const slide = p.groups.flatMap((g) => g.slides).find((sl) => sl.id === slideId);
            const style = { ...p.style, ...slide?.style };
            return {
              style: Object.keys(style).length ? style : undefined,
              groups: p.groups.map((g) =>
                g.slides.some((sl) => sl.style) ? { ...g, slides: g.slides.map(({ style: _own, ...sl }) => sl) } : g,
              ),
            };
          }),
        resetSlideStyle: (pid, slideId, theme) => {
          const p = get().presentations[pid];
          if (!p) return;
          // Over the presentation's own style, the slide puts back the theme's values for what it sets
          // (with the Text tab's defaults for the settings the theme leaves unset).
          const looks: Partial<Record<string, unknown>> = { ...theme, ...effectsOf(theme) };
          const back = Object.fromEntries(Object.keys(p.style ?? {}).map((k) => [k, structuredClone(looks[k])]));
          get().updateSlide(pid, slideId, { style: Object.keys(back).length ? (back as TextStyle) : undefined });
        },
        deleteGroup: (pid, groupId) => {
          edit(pid, (p) => ops.deleteGroup(p, groupId));
          const p = get().presentations[pid];
          if (p && !p.groups.some((g) => g.slides.some((sl) => sl.id === get().editSlideId))) set({ editSlideId: null });
        },
        duplicateGroup: (pid, groupId) => edit(pid, (p) => ops.duplicateGroup(p, groupId)),
        setSlideLabel: (pid, slideId, label) => edit(pid, (p) => ops.setLabel(p, slideId, label)),
        setSlideLabels: (pid, slideIds, label) => edit(pid, (p) => ops.setLabels(p, slideIds, label)),
        applyGroupsGlobally: () => {
          const { changed } = groupPresetChanges(get());
          if (!changed.length) return;
          const now = Date.now();
          set((s) => ({
            presentations: { ...s.presentations, ...Object.fromEntries(changed.map((p) => [p.id, { ...p, updatedAt: now }])) },
          }));
        },
        copyTextStyle: (pid, slideId) => {
          const s = get();
          const p = s.presentations[pid];
          const slide = p?.groups.flatMap((g) => g.slides).find((sl) => sl.id === slideId);
          if (p && slide) set({ styleClipboard: ops.textStyleOf(applyStyles(resolveTheme(s, p), p.style, slide.style)) });
        },
        pasteTextStyle: (pid, scope) => {
          const style = get().styleClipboard;
          if (style) edit(pid, (p) => ops.pasteTextStyle(p, scope, style));
        },
        clearTextStyle: (pid, scope) => edit(pid, (p) => ops.clearTextStyle(p, scope)),
        setTransition: (pid, scope, transition) => edit(pid, (p) => ops.setTransition(p, scope, transition)),
        clearSlideTransitions: (pid) => edit(pid, (p) => ops.clearSlideTransitions(p)),
        clearPresentationTransitions: () =>
          set((s) => ({
            presentations: Object.fromEntries(
              Object.entries(s.presentations).map(([id, p]) => {
                const own = p.transition || p.groups.some((g) => g.slides.some((sl) => sl.transition));
                return [id, own && !p.hidden ? { ...p, transition: undefined, ...ops.clearSlideTransitions(p), updatedAt: Date.now() } : p];
              }),
            ),
          })),
        copySlides: (pid, slideIds) => {
          const p = get().presentations[pid];
          const slides = p?.groups
            .flatMap((g) => g.slides)
            .filter((sl) => slideIds.includes(sl.id))
            // A PowerPoint slide takes its file along, so it can be edited wherever it's pasted.
            .map((sl) =>
              sl.source && !sl.source.file && deckFileOf(p, sl) ? { ...sl, source: { ...sl.source, file: deckFileOf(p, sl) } } : sl,
            );
          if (slides?.length) set({ slideClipboard: structuredClone(slides) });
        },
        cutSlides: (pid, slideIds) => {
          get().copySlides(pid, slideIds);
          get().deleteSlides(pid, slideIds);
        },
        pasteSlides: (pid, afterSlideId, options) => {
          const copied = get().slideClipboard;
          const p = get().presentations[pid];
          if (!copied?.length || !p) return null;
          // Media deleted since they were copied isn't there to show.
          const here = new Set(get().media.map((m) => m.id));
          const there = copied.map((sl) => withoutMedia(sl, (m) => !here.has(m)));
          const slides = options?.matchStyle ? ops.matchStyle(there) : there;
          const before = new Set(p.groups.flatMap((g) => g.slides.map((sl) => sl.id)));
          get().updatePresentation(pid, ops.insertSlides(p, afterSlideId, slides, colorForGroup('Verse 1', groupPresets(get().settings))));
          const pasted = (get().presentations[pid]?.groups.flatMap((g) => g.slides) ?? []).filter((sl) => !before.has(sl.id));
          set({ selectedSlideIds: pasted.map((sl) => sl.id) });
          return pasted[0]?.id ?? null;
        },
        duplicateSlides: (pid, slideIds) => {
          const there = new Set(get().presentations[pid]?.groups.flatMap((g) => g.slides.map((sl) => sl.id)));
          const copies = new Map(slideIds.filter((id) => there.has(id)).map((id) => [id, uid()]));
          if (copies.size)
            setGroups(pid, (groups) =>
              groups.map((g) =>
                g.slides.some((sl) => copies.has(sl.id))
                  ? {
                      ...g,
                      slides: g.slides.flatMap((sl) => {
                        const id = copies.get(sl.id);
                        return id ? [sl, { ...structuredClone(sl), id }] : [sl];
                      }),
                    }
                  : g,
              ),
            );
          const ids = [...copies.values()];
          set({ selectedSlideIds: ids });
          return ids;
        },
        deleteSlides: (pid, slideIds) =>
          set((s) => {
            const p = s.presentations[pid];
            const all = new Set(slideIds);
            if (!p?.groups.some((g) => g.slides.some((sl) => all.has(sl.id)))) return {};
            const groups = p.groups
              .map((g) => (g.slides.some((sl) => all.has(sl.id)) ? { ...g, slides: g.slides.filter((sl) => !all.has(sl.id)) } : g))
              .filter((g) => g.slides.length);
            const arrangement = p.arrangement.filter((id) => groups.some((g) => g.id === id));
            // What's on screen keeps its place among the slides left. If it's gone itself, the next one shows there
            // (and after a clear, the one before is where the keys go on from, so the next one still comes next).
            const before = getSequence(p).map((e) => e.slide.id);
            let live = s.live;
            for (const layer of [...ON_SCREEN, ...LAST_ON_SCREEN]) {
              const ref = live[layer];
              if (ref?.presentationId !== pid || ref.index >= before.length) continue;
              const upTo = LAST_ON_SCREEN.some((l) => l === layer) ? ref.index + 1 : ref.index;
              const gone = before.slice(0, upTo).filter((id) => all.has(id)).length;
              if (gone) live = { ...live, [layer]: { ...ref, index: ref.index - gone } };
            }
            return {
              presentations: { ...s.presentations, [pid]: { ...p, groups, arrangement, updatedAt: Date.now() } },
              editSlideId: s.editSlideId && all.has(s.editSlideId) ? null : s.editSlideId,
              selectedSlideIds: s.selectedSlideIds.some((id) => all.has(id))
                ? s.selectedSlideIds.filter((id) => !all.has(id))
                : s.selectedSlideIds,
              live,
            };
          }),

        addToPlaylist: (presentationId, index, playlistId) =>
          updatePlaylist((pl) => {
            const items = [...pl.items];
            items.splice(index ?? items.length, 0, { id: uid(), type: 'presentation', presentationId });
            return { ...pl, items };
          }, playlistId),
        addManyToPlaylist: (presentationIds, index, playlistId) => {
          if (presentationIds.length === 1) {
            get().addToPlaylist(presentationIds[0], index, playlistId);
            return 1;
          }
          const s = get();
          const target = s.playlists.find((pl) => pl.id === (playlistId ?? activePlaylist(s)?.id));
          if (!target) return 0;
          const there = new Set(target.items.flatMap((it) => (it.type === 'presentation' ? [it.presentationId] : [])));
          const adding = [...new Set(presentationIds)].filter((id) => !there.has(id) && s.presentations[id]);
          if (adding.length)
            updatePlaylist((pl) => {
              const items = [...pl.items];
              items.splice(
                index ?? items.length,
                0,
                ...adding.map((presentationId) => ({ id: uid(), type: 'presentation' as const, presentationId })),
              );
              return { ...pl, items };
            }, target.id);
          return adding.length;
        },
        addPlaylistHeader: (label) => updatePlaylist((pl) => ({ ...pl, items: [...pl.items, { id: uid(), type: 'header', label }] })),
        updatePlaylistItem: (itemId, patch) =>
          updatePlaylist((pl) => ({
            ...pl,
            items: pl.items.map((it) => (it.id === itemId && it.type === 'header' ? { ...it, ...patch } : it)),
          })),
        movePlaylistItem: (from, to) =>
          updatePlaylist((pl) => {
            const items = [...pl.items];
            const [moved] = items.splice(from, 1);
            if (!moved) return pl;
            items.splice(to > from ? to - 1 : to, 0, moved);
            return { ...pl, items };
          }),
        movePlaylistItems: (ids, to) =>
          updatePlaylist((pl) => {
            const moving = pl.items.filter((it) => ids.includes(it.id));
            if (!moving.length) return pl;
            const rest = pl.items.filter((it) => !ids.includes(it.id));
            const at = pl.items.slice(0, to).filter((it) => !ids.includes(it.id)).length;
            return { ...pl, items: [...rest.slice(0, at), ...moving, ...rest.slice(at)] };
          }),
        removePlaylistItem: (itemId) => get().removePlaylistItems([itemId]),
        removePlaylistItems: (ids) => {
          updatePlaylist((pl) => ({ ...pl, items: pl.items.filter((it) => !ids.includes(it.id)) }));
          const open = get().selectedPlaylistItemId;
          if (open && ids.includes(open)) set({ selectedPlaylistItemId: null });
        },
        createPlaylist: (name) => {
          const pl: Playlist = { id: uid(), name, items: [] };
          set((s) => ({ playlists: [...s.playlists, pl], activePlaylistId: pl.id }));
        },
        addPlaylist: (name, items) => {
          const taken = new Set(get().playlists.map((p) => p.name.toLowerCase()));
          let unique = name;
          for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = `${name} ${n}`;
          const pl: Playlist = { id: uid(), name: unique, items };
          set((s) => ({ playlists: [...s.playlists, pl], activePlaylistId: pl.id, sidebar: 'playlist' }));
          return pl.id;
        },
        renamePlaylist: (id, name) => set((s) => ({ playlists: s.playlists.map((p) => (p.id === id ? { ...p, name } : p)) })),
        deletePlaylist: (id) =>
          set((s) => {
            if (s.playlists.length <= 1) return {};
            const playlists = s.playlists.filter((p) => p.id !== id);
            // Deleting another playlist leaves the open one (and its selection) as it is.
            if (s.activePlaylistId !== id) return { playlists };
            return { playlists, activePlaylistId: playlists[0].id, selectedPlaylistItemId: null };
          }),
        setActivePlaylist: (id) => set({ activePlaylistId: id, selectedPlaylistItemId: null }),

        updateLiveLook: (screenId, patch) =>
          set((s) => ({
            liveLook: { ...s.liveLook, screens: { ...s.liveLook.screens, [screenId]: { ...lookScreen(s.liveLook, screenId), ...patch } } },
          })),
        triggerLook: (id) =>
          set((s) => {
            const look = s.looks.find((l) => l.id === id);
            return look ? { liveLook: structuredClone(look) } : {};
          }),
        saveLook: (look) => {
          const saved = { ...structuredClone(look), id: look.id && get().looks.some((l) => l.id === look.id) ? look.id : uid() };
          set((s) => ({
            looks: s.looks.some((l) => l.id === saved.id) ? s.looks.map((l) => (l.id === saved.id ? saved : l)) : [...s.looks, saved],
            // The live look keeps the name of the preset it now is.
            liveLook:
              s.liveLook.id === saved.id || s.liveLook.id === look.id ? { ...s.liveLook, id: saved.id, name: saved.name } : s.liveLook,
          }));
          return saved.id;
        },
        deleteLook: (id) => set((s) => (s.looks.length > 1 ? { looks: s.looks.filter((l) => l.id !== id) } : {})),

        addStageLayout: (layout) => {
          const added = { ...structuredClone(layout), id: uid() };
          set((s) => ({ stageLayouts: [...s.stageLayouts, added], stageLayoutId: added.id, stageObjectId: null }));
          return added.id;
        },
        updateStageLayout: (id, patch) => set((s) => ({ stageLayouts: s.stageLayouts.map((l) => (l.id === id ? { ...l, ...patch } : l)) })),
        deleteStageLayout: (id) =>
          set((s) => {
            if (s.stageLayouts.length <= 1) return {};
            const stageLayouts = s.stageLayouts.filter((l) => l.id !== id);
            // Stage screens that showed it show the first (layoutFor) and keep its id, so undoing puts it back on them.
            return { stageLayouts, stageLayoutId: s.stageLayoutId === id ? stageLayouts[0].id : s.stageLayoutId };
          }),
        addStageObject: (layoutId, object) =>
          set((s) => ({
            stageLayouts: s.stageLayouts.map((l) => (l.id === layoutId ? { ...l, objects: [...l.objects, object] } : l)),
            stageObjectId: object.id,
          })),
        updateStageObject: (layoutId, objectId, patch) =>
          set((s) => ({
            stageLayouts: s.stageLayouts.map((l) =>
              l.id === layoutId ? { ...l, objects: l.objects.map((o) => (o.id === objectId ? { ...o, ...patch } : o)) } : l,
            ),
          })),
        deleteStageObject: (layoutId, objectId) =>
          set((s) => ({
            stageLayouts: s.stageLayouts.map((l) =>
              l.id === layoutId ? { ...l, objects: l.objects.filter((o) => o.id !== objectId) } : l,
            ),
            stageObjectId: s.stageObjectId === objectId ? null : s.stageObjectId,
          })),
        restackStageObject: (layoutId, objectId, by) =>
          set((s) => ({
            stageLayouts: s.stageLayouts.map((l) => {
              if (l.id !== layoutId) return l;
              const objects = [...l.objects];
              const at = objects.findIndex((o) => o.id === objectId);
              if (at < 0) return l;
              const [o] = objects.splice(at, 1);
              objects.splice(Math.max(0, Math.min(objects.length, at + by)), 0, o);
              return { ...l, objects };
            }),
          })),

        createLibrary: (name) => {
          const library: Library = { id: uid(), name };
          set((s) => ({ libraries: [...s.libraries, library], sidebar: 'library', libraryCategory: library.id }));
          return library.id;
        },
        renameLibrary: (id, name) => set((s) => ({ libraries: s.libraries.map((l) => (l.id === id ? { ...l, name } : l)) })),
        setLibraryIcon: (id, icon) => set((s) => ({ libraries: s.libraries.map((l) => (l.id === id ? { ...l, icon } : l)) })),
        moveLibraries: (ids, beforeId) => set((s) => ({ libraries: moveBefore(s.libraries, (l) => l.id, ids, beforeId) })),
        movePlaylists: (ids, beforeId) => set((s) => ({ playlists: moveBefore(s.playlists, (pl) => pl.id, ids, beforeId) })),
        deleteLibrary: (id) => {
          const s = get();
          if (s.libraries.length <= 1 || !s.libraries.some((l) => l.id === id)) return;
          get().deletePresentations(Object.values(s.presentations).flatMap((p) => (p.category === id && !p.hidden ? [p.id] : [])));
          set((st) => {
            const libraries = st.libraries.filter((l) => l.id !== id);
            const at = st.libraries.findIndex((l) => l.id === id);
            const next = libraries[Math.min(at, libraries.length - 1)].id;
            return {
              libraries,
              libraryCategory: st.libraryCategory === id ? next : st.libraryCategory,
              settings:
                st.settings.bible?.library === id
                  ? { ...st.settings, bible: { ...st.settings.bible, library: versesLibrary(libraries) } }
                  : st.settings,
            };
          });
        },

        createTheme: (from) => {
          const base = from ?? get().themes[0] ?? defaultThemes[0];
          const theme: Theme = { ...structuredClone(base), id: uid(), name: from ? `${from.name} (copy)` : 'New Theme' };
          set((s) => ({ themes: [...s.themes, theme], editingThemeId: theme.id }));
          return theme.id;
        },
        addThemes: (themes) => set((s) => ({ themes: [...s.themes, ...themes.filter((t) => !s.themes.some((x) => x.id === t.id))] })),
        updateTheme: (id, patch) => set((s) => ({ themes: s.themes.map((t) => (t.id === id ? { ...t, ...patch } : t)) })),
        deleteTheme: (id) =>
          set((s) => {
            if (s.themes.length <= 1) return {};
            const themes = s.themes.filter((t) => t.id !== id);
            const presentations = Object.fromEntries(
              Object.entries(s.presentations).map(([pid, p]) => [pid, p.themeId === id ? { ...p, themeId: undefined } : p]),
            );
            const defaultThemeId = s.settings.defaultThemeId === id ? themes[0].id : s.settings.defaultThemeId;
            return {
              themes,
              presentations,
              settings: { ...s.settings, defaultThemeId },
              editingThemeId: s.editingThemeId === id ? null : s.editingThemeId,
            };
          }),

        addMediaFiles: async (files, playlistId, options) => {
          const added: MediaItem[] = [];
          const failed: string[] = [];
          const notice = slowNotice();
          for (const [i, file] of files.entries()) {
            // Some systems give no type for .mp4, .mov or .m4v files; go by the name then.
            const mime = file.type || mimeFromName(file.name);
            const kind = mime.startsWith('video/')
              ? 'video'
              : mime.startsWith('image/')
                ? 'image'
                : mime.startsWith('audio/')
                  ? 'audio'
                  : null;
            if (!kind) continue;
            const item: MediaItem = { id: uid(), name: fileTitle(file.name), kind, mime: mime || file.type };
            // Countdowns (imported into their tab, or named like one) hold their last frame rather than loop.
            if (kind === 'video' && (options?.countdown || isCountdownName(item.name)))
              Object.assign(item, { countdown: true, playback: 'stop' });
            // Outros, the same way: they hold their last frame at the end of the service.
            else if (kind === 'video' && (options?.outro || isOutroName(item.name))) Object.assign(item, joinTab(item, 'outro'));
            // Logos: images or videos imported into the Logo tab, or named like one.
            else if (kind !== 'audio' && (options?.logo || isLogoName(item.name))) item.logo = true;
            // Backgrounds: images or videos imported into the Backgrounds tab, or named like one.
            else if (kind !== 'audio' && (options?.background || isBackgroundName(item.name))) item.background = true;
            // In the desktop app, saved in Documents ▸ Lumen ▸ Media ▸ Assets (or Audio) and played from there.
            // One file that can't be saved (the disk is full, say) doesn't lose the others.
            const doing = `Adding “${item.name}”${files.length > 1 ? ` (${i + 1} of ${files.length})` : ''}…`;
            notice.say(doing);
            try {
              await storeMediaFile(item.id, file, file.name, kind, item.mime, {
                progress: (percent) => notice.say(`${doing} ${percent}%`),
              });
            } catch (e) {
              failed.push(`${file.name}: ${e instanceof Error ? e.message : String(e)}`);
              continue;
            }
            added.push(item);
          }
          notice.end();
          if (failed.length)
            notify(`Couldn’t add ${failed.length === 1 ? failed[0] : `${failed.length} files:\n${failed.join('\n')}`}`, 'error', 12000);
          // Audio added while the Audio Library shuffles joins this round, as a playlist's does.
          if (added.length)
            set((s) => {
              const media = [...s.media, ...added];
              return { media, ...requeued({ media, live: s.live }, s.audioPlaylists) };
            });
          for (const tab of ['outro', 'logo'] as const) {
            const first = added.find((m) => m[tab]);
            if (first && !get().settings[ACTIVE_SETTING[tab]]) get().setActiveMedia(tab, first.id);
          }
          if (added.length && playlistId)
            get().addToMediaPlaylist(
              playlistId,
              added.filter((m) => m.kind !== 'audio').map((m) => m.id),
            );
          return added;
        },
        addMedia: (items) =>
          set((s) => {
            const media = [...s.media, ...items.filter((m) => !s.media.some((x) => x.id === m.id))];
            return { media, ...requeued({ media, live: s.live }, s.audioPlaylists) };
          }),
        // What's stored of it stays until the next launch (deleteUnusedBlobs), so Undo can bring it back;
        // in the desktop app, its file leaves its folder (mediaFiles.ts).
        deleteMedia: (id) => {
          leftAlone.delete(id);
          set((s) => ({
            media: s.media.filter((m) => m.id !== id),
            mediaPlaylists: s.mediaPlaylists.map((pl) => (pl.items.includes(id) ? { ...pl, items: pl.items.filter((x) => x !== id) } : pl)),
            audioPlaylists: s.audioPlaylists.map((pl) => (pl.items.includes(id) ? { ...pl, items: pl.items.filter((x) => x !== id) } : pl)),
            presentations: Object.fromEntries(
              Object.entries(s.presentations).map(([pid, p]) => [
                pid,
                p.groups.some((g) => g.slides.some((sl) => sl.media === id || sl.background?.mediaId === id))
                  ? {
                      ...p,
                      groups: p.groups.map((g) => ({
                        ...g,
                        slides: g.slides.map((sl) => withoutMedia(sl, (m) => m === id)),
                      })),
                    }
                  : p,
              ]),
            ),
            live: clearLive(s.live, [
              ...(s.live.mediaId === id ? (['media'] as const) : []),
              ...(s.live.audioId === id ? (['audio'] as const) : []),
              // The logo goes with its picture; left on, the next one chosen would go straight on air.
              ...(s.settings.logoMediaId === id ? (['logo'] as const) : []),
            ]),
            settings:
              s.settings.logoMediaId === id || s.settings.outroMediaId === id
                ? {
                    ...s.settings,
                    logoMediaId: s.settings.logoMediaId === id ? undefined : s.settings.logoMediaId,
                    outroMediaId: s.settings.outroMediaId === id ? undefined : s.settings.outroMediaId,
                  }
                : s.settings,
            themes: s.themes.map((t) =>
              t.background.mediaId === id
                ? {
                    ...t,
                    background: { ...t.background, type: t.background.type === 'media' ? 'color' : t.background.type, mediaId: undefined },
                  }
                : t,
            ),
          }));
        },

        updateMedia: (id, patch) => set((s) => ({ media: s.media.map((m) => (m.id === id ? { ...m, ...patch } : m)) })),
        muteMedia: (ids, muted) =>
          set((s) => ({
            media: s.media.map((m) => (m.kind === 'video' && ids.includes(m.id) ? { ...m, muted: muted || undefined } : m)),
          })),
        markMedia: (tab, id, on) =>
          set((s) => {
            const key = ACTIVE_SETTING[tab];
            const active = s.settings[key];
            return {
              media: s.media.map((m) => (m.id === id ? (on ? joinTab(m, tab) : { ...m, [tab]: undefined }) : m)),
              settings:
                on && !active ? { ...s.settings, [key]: id } : !on && active === id ? { ...s.settings, [key]: undefined } : s.settings,
              // The logo on screen taken out of its tab goes off, as with no active logo (setActiveMedia):
              // left on, the next one added would go straight on air.
              ...(tab === 'logo' && !on && active === id && s.live.logo ? { live: { ...s.live, logo: false } } : {}),
            };
          }),
        setInTab: (tab, ids, on) => {
          for (const id of ids) {
            const m = get().media.find((x) => x.id === id);
            if (!m || (on && !fitsTab(m, tab))) continue;
            // A countdown holds its last frame (unless set otherwise), as one imported does.
            if (tab === 'countdown') get().updateMedia(id, on ? { countdown: true, playback: m.playback ?? 'stop' } : { countdown: false });
            else if (tab === 'background') get().updateMedia(id, { background: on });
            else get().markMedia(tab, id, on);
          }
        },
        setActiveMedia: (tab, id) =>
          set((s) => ({
            media: id ? s.media.map((m) => (m.id === id && !m[tab] ? joinTab(m, tab) : m)) : s.media,
            settings: { ...s.settings, [ACTIVE_SETTING[tab]]: id ?? undefined },
            // No logo any more: it's off, so choosing one later doesn't put it straight on air.
            ...(tab === 'logo' && !id && s.live.logo ? { live: { ...s.live, logo: false } } : {}),
          })),
        playOutro: () => {
          const s = get();
          const id = s.settings.outroMediaId;
          if (!id || !s.media.some((m) => m.id === id)) return;
          if (s.live.mediaId === id) s.restartMedia();
          else s.setLiveMedia(id);
        },
        createMediaPlaylist: (name) => {
          const pl: MediaPlaylist = { id: uid(), name, items: [] };
          set((s) => ({ mediaPlaylists: [...s.mediaPlaylists, pl], mediaFilter: 'playlist', mediaPlaylistId: pl.id }));
          return pl.id;
        },
        renameMediaPlaylist: (id, name) =>
          set((s) => ({ mediaPlaylists: s.mediaPlaylists.map((pl) => (pl.id === id ? { ...pl, name } : pl)) })),
        deleteMediaPlaylist: (id) =>
          set((s) => ({
            mediaPlaylists: s.mediaPlaylists.filter((pl) => pl.id !== id),
            ...(s.mediaPlaylistId === id ? { mediaPlaylistId: null, mediaFilter: 'all' as const } : {}),
          })),
        addToMediaPlaylist: (playlistId, mediaIds) =>
          set((s) => {
            const pl = s.mediaPlaylists.find((x) => x.id === playlistId);
            const adding = [...new Set(mediaIds)].filter((id) => !pl?.items.includes(id));
            // All in it already: nothing changes (and no Undo step that does nothing).
            if (!pl || !adding.length) return {};
            return { mediaPlaylists: s.mediaPlaylists.map((x) => (x === pl ? { ...pl, items: [...pl.items, ...adding] } : x)) };
          }),
        moveMedia: (ids, beforeId) => set((s) => ({ media: moveBefore(s.media, (m) => m.id, ids, beforeId) })),
        moveInMediaPlaylist: (playlistId, ids, beforeId) =>
          set((s) => {
            const pl = s.mediaPlaylists.find((x) => x.id === playlistId);
            if (!pl) return {};
            const items = moveBefore(pl.items, (x) => x, ids, beforeId);
            return items === pl.items ? {} : { mediaPlaylists: s.mediaPlaylists.map((x) => (x === pl ? { ...pl, items } : x)) };
          }),
        removeFromMediaPlaylist: (playlistId, mediaId) =>
          set((s) => ({
            mediaPlaylists: s.mediaPlaylists.map((pl) =>
              pl.id === playlistId ? { ...pl, items: pl.items.filter((x) => x !== mediaId) } : pl,
            ),
          })),

        createAudioPlaylist: (name) => {
          const pl: MediaPlaylist = { id: uid(), name, items: [] };
          set((s) => ({ audioPlaylists: [...s.audioPlaylists, pl] }));
          return pl.id;
        },
        renameAudioPlaylist: (id, name) =>
          set((s) => ({ audioPlaylists: s.audioPlaylists.map((pl) => (pl.id === id ? { ...pl, name } : pl)) })),
        // The track playing from it plays on, then the music stops (nothing plays from a playlist
        // that's gone); where it played from stays, so Undo brings the rest of the playlist back too.
        deleteAudioPlaylist: (id) => set((s) => ({ audioPlaylists: s.audioPlaylists.filter((pl) => pl.id !== id) })),
        addToAudioPlaylist: (playlistId, mediaIds, before) =>
          set((s) => {
            const audio = new Set(s.media.filter((m) => m.kind === 'audio').map((m) => m.id));
            const adding = [...new Set(mediaIds)].filter((id) => audio.has(id));
            // Dropped just before one of themselves: they stay where they are.
            if (before && adding.includes(before)) return {};
            const audioPlaylists = s.audioPlaylists.map((pl) => {
              if (pl.id !== playlistId) return pl;
              // Added (Add to Playlist, or dropped from elsewhere): tracks in it already stay where they are.
              if (before === undefined) return { ...pl, items: [...pl.items, ...adding.filter((x) => !pl.items.includes(x))] };
              const rest = pl.items.filter((x) => !adding.includes(x));
              const at = before ? rest.indexOf(before) : -1;
              return { ...pl, items: at < 0 ? [...rest, ...adding] : [...rest.slice(0, at), ...adding, ...rest.slice(at)] };
            });
            // Added to a shuffled playlist that's playing: they join this round's queue.
            return { audioPlaylists, ...requeued(s, audioPlaylists) };
          }),
        removeFromAudioPlaylist: (playlistId, mediaId) =>
          set((s) => {
            const audioPlaylists = s.audioPlaylists.map((pl) =>
              pl.id === playlistId ? { ...pl, items: pl.items.filter((x) => x !== mediaId) } : pl,
            );
            // The track playing, taken out of the playlist it plays from: the ones that were to follow
            // it still do, in order (its place goes with it, and the playlist would start over).
            const { live } = s;
            if (live.audioId !== mediaId || live.audioFrom !== playlistId || audioSource(s, playlistId)?.shuffle) return { audioPlaylists };
            return { audioPlaylists, live: { ...live, audioQueue: upcomingAudio(s), audioArranged: true } };
          }),
        updateAudioPlaylist: (id, patch) =>
          set((s) => {
            const audioPlaylists = s.audioPlaylists.map((pl) => (pl.id === id ? { ...pl, ...patch } : pl));
            // Shuffle turned on while it plays: the rest of the round is queued now.
            return { audioPlaylists, ...requeued(s, audioPlaylists) };
          }),

        addBible: (meta) =>
          set((s) => {
            // Re-importing the same translation replaces it, in Bible mode too.
            const replaced = s.bibles.filter((b) => b.abbreviation === meta.abbreviation && b.name === meta.name);
            for (const b of replaced) quietly(deleteBibleText(b.id));
            const settings = swapBibles(
              s.settings,
              replaced.map((b) => b.id),
              () => meta.id,
            );
            // The verse of the day's too.
            const now = (id?: string) => (replaced.some((b) => b.id === id) ? meta.id : id);
            return {
              bibles: [...s.bibles.filter((b) => !replaced.includes(b)), meta],
              settings: {
                ...settings,
                lastBible: meta.id,
                verseBible: now(settings.verseBible),
                verseSecondBible: now(settings.verseSecondBible),
              },
            };
          }),
        deleteBible: (id) => {
          quietly(deleteBibleText(id));
          set((s) => {
            const bibles = s.bibles.filter((b) => b.id !== id);
            // Bible mode reads another imported Bible instead, else the English one that comes with Lumen.
            const settings = swapBibles(s.settings, [id], (used) => (bibles.find((b) => !used.includes(b.id)) ?? bibles[0] ?? KJV).id);
            return { bibles, settings: settings.lastBible === id ? { ...settings, lastBible: undefined } : settings };
          });
        },

        addFonts: (fonts) =>
          set((s) => {
            // Adding the same family/weight/style again replaces the earlier file.
            const same = (a: FontMeta, b: FontMeta) => a.family === b.family && a.weight === b.weight && a.italic === b.italic;
            const replaced = s.fonts.filter((f) => fonts.some((n) => same(f, n)));
            for (const f of replaced) quietly(deleteMediaBlob(f.id));
            return { fonts: [...s.fonts.filter((f) => !replaced.includes(f)), ...fonts] };
          }),
        deleteFont: (id) => {
          quietly(deleteMediaBlob(id));
          set((s) => ({ fonts: s.fonts.filter((f) => f.id !== id) }));
        },

        setScreensEnabled: (kind, enabled) =>
          set((s) => ({ screens: { ...s.screens, [kind === 'audience' ? 'audienceEnabled' : 'stageEnabled']: enabled } })),
        addScreen: (kind) => {
          const screen = newScreen(kind, nextScreenName(get().screens, kind));
          set((s) => ({ screens: { ...s.screens, screens: [...s.screens.screens, screen] } }));
          return screen.id;
        },
        removeScreen: (id) => set((s) => ({ screens: { ...s.screens, screens: s.screens.screens.filter((sc) => sc.id !== id) } })),
        updateScreen: (id, patch) =>
          set((s) => ({ screens: { ...s.screens, screens: s.screens.screens.map((sc) => (sc.id === id ? { ...sc, ...patch } : sc)) } })),
        setOutputCount: (screenId, count) => {
          const screen = get().screens.screens.find((sc) => sc.id === screenId);
          if (!screen) return;
          const n = Math.max(1, Math.min(8, Math.round(count)));
          const outputs = screen.outputs.slice(0, n);
          while (outputs.length < n) {
            const prev = outputs[outputs.length - 1];
            const output = newOutput();
            // A new output beside one in a 2 x 1 (etc.) region takes the next region of the same signal.
            if (prev?.target.type === 'grid') {
              output.display = prev.display;
              output.target = { ...prev.target, cell: (prev.target.cell + 1) % (prev.target.cols * prev.target.rows) };
            }
            outputs.push(output);
          }
          get().updateScreen(screenId, { outputs });
        },
        updateOutput: (screenId, outputId, patch) => {
          const screen = get().screens.screens.find((sc) => sc.id === screenId);
          if (screen) get().updateScreen(screenId, { outputs: screen.outputs.map((o) => (o.id === outputId ? { ...o, ...patch } : o)) });
        },
        setScreenTools: (patch) => set((s) => ({ screenTools: { ...s.screenTools, ...patch } })),

        addMessage: (text) => {
          const id = uid();
          set((s) => ({ messages: [...s.messages, { id, text }] }));
          return id;
        },
        updateMessage: (id, text) => set((s) => ({ messages: s.messages.map((m) => (m.id === id ? { ...m, text } : m)) })),
        deleteMessage: (id) =>
          set((s) => ({
            messages: s.messages.filter((m) => m.id !== id),
            live: s.live.messageId === id ? { ...s.live, messageId: null } : s.live,
          })),
        showMessage: (id) => set((s) => ({ live: { ...s.live, messageId: id } })),

        updateSettings: (patch) => set((s) => ({ settings: { ...s.settings, ...patch } })),

        goLive: (presentationId, index, playlistItemId = null) => {
          const ref = { presentationId, index, playlistItemId: playlistItemId ?? undefined };
          broughtUp.add(ref);
          set((s) => ({ live: withSlide(s, ref) }));
        },
        advanceLayer: (layer) => {
          const s = get();
          const ref = s.live[layer];
          const p = ref && s.presentations[ref.presentationId];
          if (!ref || !p?.autoAdvance) return;
          const length = getSequence(p).length;
          const index = ref.index + 1 < length ? ref.index + 1 : p.autoAdvance.loop && length ? 0 : null;
          if (index !== null) set({ live: withSlide(s, { ...ref, index }) });
        },
        playAudio: (mediaId, playlistId = null) =>
          set((s) => {
            // From the same place, the round goes on; a track played again starts a new one.
            const same = !!playlistId && playlistId === s.live.audioFrom && !s.live.audioPlayed.includes(mediaId);
            const played = same ? [...s.live.audioPlayed, mediaId] : [mediaId];
            // Shuffled, the round's queue goes on (a new round gets a new one).
            const src = playlistId ? audioSource(s, playlistId) : null;
            const queue = src?.shuffle
              ? shuffleQueue(src.order, mediaId, played, same ? s.live.audioQueue : [])
              : // In order: an order the operator arranged goes on, without the track playing now.
                same && s.live.audioArranged
                ? s.live.audioQueue.filter((x) => x !== mediaId)
                : [];
            return {
              live: {
                ...s.live,
                audioId: mediaId,
                audioPaused: false,
                audioRestart: s.live.audioRestart + 1,
                audioFrom: playlistId,
                audioPlayed: played,
                audioQueue: queue,
                audioArranged: same && !!s.live.audioArranged,
                audioLoop: false,
              },
            };
          }),
        moveInAudioQueue: (ids, beforeId) =>
          set((s) => {
            const up = upcomingAudio(s);
            const moved = moveBefore(up, (x) => x, ids, beforeId);
            return moved === up ? {} : { live: { ...s.live, audioQueue: moved, audioArranged: true } };
          }),
        audioEnded: () => {
          const s = get();
          const next = s.live.audioId
            ? nextAudio(s, s.live.audioId, s.live.audioFrom, s.live.audioPlayed, s.live.audioQueue, s.live.audioArranged)
            : null;
          if (next) s.playAudio(next, s.live.audioFrom);
          else s.clearLayers(['audio']);
        },
        loopAudio: (on) => set((s) => (s.live.audioId ? { live: { ...s.live, audioLoop: on } } : {})),
        moveAudioPlaylists: (ids, beforeId) => set((s) => ({ audioPlaylists: moveBefore(s.audioPlaylists, (pl) => pl.id, ids, beforeId) })),
        nextTrack: () => {
          const s = get();
          const next = s.live.audioId
            ? nextAudio(s, s.live.audioId, s.live.audioFrom, s.live.audioPlayed, s.live.audioQueue, s.live.audioArranged)
            : null;
          if (next) s.playAudio(next, s.live.audioFrom);
        },
        previousTrack: () => {
          const s = get();
          const { audioId, audioFrom, audioPlayed } = s.live;
          if (!audioId) return;
          // Shuffled, or played in an order the operator arranged: back through what played.
          const arranged = !!audioSource(s, audioFrom)?.shuffle || !!s.live.audioArranged;
          const at = audioPlayed.lastIndexOf(audioId);
          const before = arranged ? (at > 0 ? audioPlayed[at - 1] : null) : previousAudio(s, audioId, audioFrom, audioPlayed);
          if (!before) return s.restartAudio();
          if (arranged) {
            // Back through this round: it ends at the track gone back to.
            const played = audioPlayed.slice(0, audioPlayed.lastIndexOf(audioId));
            return set((st) => ({
              live: {
                ...st.live,
                audioId: before,
                audioPaused: false,
                audioRestart: st.live.audioRestart + 1,
                audioPlayed: played,
                // The track gone back from plays next again.
                audioQueue: [audioId, ...st.live.audioQueue.filter((x) => x !== audioId && x !== before)],
                audioLoop: false,
              },
            }));
          }
          s.playAudio(before, audioFrom);
        },
        shuffleAudio: (from) => {
          const s = get();
          const order = audioSource(s, from)?.order ?? [];
          if (!order.length) return;
          // A fresh round: forget what was played.
          set((st) => ({ live: { ...st.live, audioFrom: null, audioPlayed: [] } }));
          s.playAudio(pick(order), from);
        },
        playRandomCountdown: () => {
          const s = get();
          const countdowns = s.media.filter((m) => m.kind === 'video' && m.countdown).map((m) => m.id);
          const choices = countdowns.length > 1 ? countdowns.filter((id) => id !== s.live.mediaId) : countdowns;
          if (!choices.length) return;
          // The countdown takes the screen: the slide, messages, announcements, logo and video input go,
          // and so does music other than its own playlist (which, already playing, carries on).
          const playlistId = s.settings.countdownPlaylistId;
          const ownMusic = !!playlistId && !!s.live.audioId && s.live.audioFrom === playlistId;
          s.clearLayers(['slide', 'messages', 'announcements', 'logo', 'videoInput', ...(ownMusic ? [] : (['audio'] as const))]);
          s.setLiveMedia(pick(choices));
          // Its music starts with it, unless that playlist is playing already (another countdown, same music).
          const live = get().live;
          if (playlistId && !(live.audioId && live.audioFrom === playlistId)) startAudioPlaylist(get(), playlistId);
        },
        playRandomBackground: () => {
          const s = get();
          const backgrounds = s.media.filter((m) => m.kind !== 'audio' && m.background).map((m) => m.id);
          const choices = backgrounds.length > 1 ? backgrounds.filter((id) => id !== s.live.mediaId) : backgrounds;
          if (choices.length) s.setLiveMedia(pick(choices));
        },
        setAudioPaused: (paused) => set((s) => ({ live: { ...s.live, audioPaused: paused } })),
        restartAudio: () => set((s) => ({ live: { ...s.live, audioPaused: false, audioRestart: s.live.audioRestart + 1 } })),
        // A camera takes the logo down, as putting media up does.
        setVideoInput: (input) => set((s) => ({ live: { ...s.live, videoInput: input, logo: input ? false : s.live.logo } })),
        clearLayers: (layers) => set((s) => ({ live: clearLive(s.live, layers) })),

        setBibleDraft: (draft) =>
          set((s) => ({
            presentations: {
              ...s.presentations,
              [BIBLE_DRAFT_ID]: {
                ...draft,
                id: BIBLE_DRAFT_ID,
                category: 'scripture',
                hidden: true,
                // Later than the one before, however soon after it: that's what tells them apart.
                updatedAt: Math.max(Date.now(), (s.presentations[BIBLE_DRAFT_ID]?.updatedAt ?? 0) + 1),
              },
            },
          })),
        showBibleSlide: (index) => {
          const draft = get().presentations[BIBLE_DRAFT_ID];
          if (!draft || index < 0 || index >= getSequence(draft).length) return;
          // Same updatedAt as the draft: that's how Bible mode knows the live copy is this passage.
          if (get().presentations[BIBLE_LIVE_ID]?.updatedAt !== draft.updatedAt)
            set((s) => ({ presentations: { ...s.presentations, [BIBLE_LIVE_ID]: { ...draft, id: BIBLE_LIVE_ID } } }));
          get().goLive(BIBLE_LIVE_ID, index);
        },
        bibleStep: (delta) => {
          // The passage looked up is what the keys show, as in Show: from its slide on screen (or the one there
          // before a clear), else from its first.
          const s = get();
          const at = versePlace(s);
          if (!at) {
            if (delta > 0) s.showBibleSlide(0);
            return;
          }
          // Back after a clear: the verse that was up.
          if (!at.live && delta < 0) return s.showBibleSlide(at.index);
          const to = at.index + delta;
          if (to < getSequence(s.presentations[BIBLE_DRAFT_ID]).length) s.showBibleSlide(to);
          // Nothing after it: the same verse if it's been made again (in another translation, say), and after a clear the first.
          else if (at.remade) s.showBibleSlide(at.index);
          else if (!at.live) s.showBibleSlide(0);
        },
        saveBible: ({ title, category, playlistId }) => {
          const draft = get().presentations[BIBLE_DRAFT_ID];
          if (!draft) return null;
          // The library chosen may have been deleted since.
          const { libraries } = get();
          const library = versesLibrary(libraries, category);
          const id = get().createPresentation({ title, category: library, themeId: draft.themeId, ...ops.cloneGroups(draft) });
          if (playlistId) get().addToPlaylist(id, undefined, playlistId);
          return id;
        },
        copyBibleTo: (presentationId) => {
          const s = get();
          const draft = s.presentations[BIBLE_DRAFT_ID];
          const target = s.presentations[presentationId];
          if (!draft || !target) return;
          const copy = ops.cloneGroups(draft);
          // Written out in full, where an order isn't (then it's the groups', in turn).
          const orderOf = (x: Pick<Presentation, 'groups' | 'arrangement'>) =>
            x.arrangement.length ? x.arrangement : x.groups.map((g) => g.id);
          s.updatePresentation(presentationId, {
            groups: [...target.groups, ...copy.groups],
            arrangement: [...orderOf(target), ...orderOf(copy)],
          });
        },
        next: () => {
          const s = get();
          const selected = shownSelection(s);
          const chosen = selected ? s.presentations[selected] : undefined;
          // Arrow keys drive the presentation on view in the operator window (an announcements one on its own
          // layer), starting it from the top if it's not on screen, nor was before a clear. With none on view
          // there, they drive the one that is live.
          const at = steppedFrom(s, selected);
          const ref = at?.ref;
          const p = ref && s.presentations[ref.presentationId];
          if (p && ref.index + 1 < getSequence(p).length) {
            s.goLive(ref.presentationId, ref.index + 1, ref.playlistItemId);
            return;
          }
          const nextItem = ref && s.settings.advanceAcrossItems ? adjacentPlaylistItem(s, ref.playlistItemId, 1) : null;
          if (nextItem) {
            s.select(nextItem.presentationId, nextItem.id);
            s.goLive(nextItem.presentationId, 0, nextItem.id);
            return;
          }
          // Cleared after its last slide, it starts again too. One with no slides leaves the screen as it is.
          if (!at?.live && chosen && getSequence(chosen).length) s.goLive(chosen.id, 0, s.selectedPlaylistItemId);
        },
        prev: () => {
          const s = get();
          const at = steppedFrom(s, shownSelection(s));
          if (!at) return;
          const { ref } = at;
          if (!at.live) {
            // The slide that was up before the clear comes back (or the last one, if there aren't as many any more).
            const index = Math.min(ref.index, getSequence(s.presentations[ref.presentationId]).length - 1);
            if (index >= 0) s.goLive(ref.presentationId, index, ref.playlistItemId);
            return;
          }
          if (ref.index > 0) {
            s.goLive(ref.presentationId, ref.index - 1, ref.playlistItemId);
            return;
          }
          if (!s.settings.advanceAcrossItems) return;
          const prevItem = adjacentPlaylistItem(s, ref.playlistItemId, -1);
          if (prevItem) {
            const length = getSequence(s.presentations[prevItem.presentationId]).length;
            s.select(prevItem.presentationId, prevItem.id);
            if (length) s.goLive(prevItem.presentationId, length - 1, prevItem.id);
          }
        },
        jumpToGroup: (letter) => {
          // Pressing C goes to the next Chorus, V to the next Verse, and so on: in the presentation on
          // view, or, with none picked there, in the one that's live (as the arrow keys do).
          const s = get();
          const selected = shownSelection(s);
          const ref = steppedFrom(s, selected)?.ref;
          const pid = selected ?? ref?.presentationId;
          const p = pid ? s.presentations[pid] : undefined;
          if (!p || p.hidden) return;
          const seq = getSequence(p);
          const from = ref?.index ?? -1;
          const item = selected ? s.selectedPlaylistItemId : ref?.playlistItemId;
          const matches = (i: number) => seq[i].indexInGroup === 0 && seq[i].group.name.toLowerCase().startsWith(letter.toLowerCase());
          for (let step = 1; step <= seq.length; step++) {
            const i = (from + step) % seq.length;
            if (matches(i)) return s.goLive(p.id, i, item);
          }
        },
        // Putting media up takes the logo down, as showing a slide does (goLive).
        setLiveMedia: (id, from = null) =>
          set((s) => {
            const item = id && id !== s.live.mediaId ? s.media.find((m) => m.id === id) : undefined;
            // An outro takes the screen to itself: the slide, messages, announcements, logo and video input go,
            // and the music does too, as the outro has its own sound. A muted one doesn't: the music plays on.
            const live = item?.outro
              ? clearLive(s.live, ['slide', 'messages', 'announcements', 'logo', 'videoInput', ...(item.muted ? [] : (['audio'] as const))])
              : s.live;
            return {
              live: {
                ...withMedia(live, id, from),
                logo: id ? false : s.live.logo,
                // The service starts after a countdown, and ends with an outro: no song shown before, to try the
                // screens, say, is gone on with. It starts from the top.
                ...((item?.countdown || item?.outro) && { lastSlide: null, lastAnnouncement: null, lastVerse: null }),
              },
            };
          }),
        seekMedia: (seconds) => set((s) => ({ live: { ...s.live, mediaSeek: { to: Math.max(0, seconds), n: s.live.mediaSeek.n + 1 } } })),
        mediaEnded: () => {
          const s = get();
          const item = s.media.find((m) => m.id === s.live.mediaId);
          if (!item || item.kind !== 'video') return;
          // Settings ▸ Outro: the logo (and a playlist with it) when the outro is over.
          if (item.outro && s.settings.logoAfterOutro) {
            s.afterOutro();
            // With no logo to show, the video still does what it's set to (clear, or play the next).
            if (s.media.some((m) => m.id === s.settings.logoMediaId)) return;
          }
          // Countdown Videos: the logo when the countdown is over (unless turned off).
          if (item.countdown && s.settings.logoAfterCountdown !== false && s.media.some((m) => m.id === s.settings.logoMediaId))
            return set((st) => ({ live: { ...clearLive(st.live, ['slide', 'media']), logo: true } }));
          if (item.playback === 'clear') s.clearLayers(['media']);
          if (item.playback === 'next') {
            const next = nextMedia(s, item.id, s.live.mediaFrom);
            if (next) s.setLiveMedia(next, s.live.mediaFrom);
            else s.clearLayers(['media']);
          }
        },
        afterOutro: () => {
          const s = get();
          if (s.settings.logoMediaId && s.media.some((m) => m.id === s.settings.logoMediaId))
            set((st) => ({ live: { ...clearLive(st.live, ['slide', 'media']), logo: true } }));
          // Playing already (it went on under a muted outro), it carries on.
          const playlistId = s.settings.outroPlaylistId;
          if (playlistId && !(s.live.audioId && s.live.audioFrom === playlistId)) startAudioPlaylist(s, playlistId);
        },
        toggleLogo: () => set((s) => ({ live: { ...s.live, logo: !s.live.logo } })),
        pressLogo: () =>
          set((s) =>
            s.live.logo
              ? { live: { ...s.live, logo: false } }
              : // A logo shown from the media bin lights the button too: pressing it takes that away.
                s.media.find((m) => m.id === s.live.mediaId)?.logo
                ? { live: clearLive(s.live, ['media']) }
                : { live: { ...clearLive(s.live, ['slide', 'media']), logo: !!s.settings.logoMediaId } },
          ),
        clearToLogo: () => set((s) => ({ live: { ...clearLive(s.live, ALL_LAYERS), logo: !!s.settings.logoMediaId } })),
        stepMedia: (delta) => {
          const s = get();
          const visual = new Set(s.media.filter((m) => m.kind !== 'audio').map((m) => m.id));
          const from = s.live.mediaId ? s.live.mediaFrom : s.mediaFilter === 'playlist' ? s.mediaPlaylistId : null;
          const order = (s.mediaPlaylists.find((pl) => pl.id === from)?.items ?? s.media.map((m) => m.id)).filter((id) => visual.has(id));
          if (!order.length) return;
          const at = s.live.mediaId ? order.indexOf(s.live.mediaId) : -1;
          const next = at < 0 ? (delta > 0 ? 0 : order.length - 1) : at + delta;
          if (next >= 0 && next < order.length) s.setLiveMedia(order[next], from);
        },
        showOnStage: (presentationId, index) => set((s) => ({ live: { ...s.live, stageSlide: { presentationId, index } } })),
        clearAll: () => get().clearLayers(ALL_LAYERS),
        clearSlide: () => get().clearLayers(['slide']),
        clearMedia: () => get().clearLayers(['media']),
        setMediaPaused: (paused) => set((s) => ({ live: { ...s.live, mediaPaused: paused } })),
        restartMedia: () => set((s) => ({ live: { ...s.live, mediaPaused: false, mediaRestart: s.live.mediaRestart + 1 } })),
        setStageMessage: (text) => set((s) => ({ live: { ...s.live, stageMessage: text } })),

        setTimer: (patch) =>
          set((s) => {
            const timer = { ...s.timer, ...patch, endedAt: null };
            if (!timer.running) timer.remainingMs = timer.durationMs;
            // Kept with the settings, so the countdown is as it was set at the next launch.
            const countdown = { mode: timer.mode, durationMs: timer.durationMs, targetTime: timer.targetTime };
            return { timer, settings: { ...s.settings, countdown } };
          }),
        startTimer: () => {
          set((s) => {
            if (s.timer.running) return {};
            const now = Date.now();
            const endsAt = s.timer.mode === 'toTime' ? nextOccurrence(s.timer.targetTime, now) : now + s.timer.remainingMs;
            return { timer: { ...s.timer, running: true, endsAt, endedAt: null } };
          });
          whenTimerEnds(get().timer.endsAt);
        },
        pauseTimer: () => {
          // A countdown to a time of day can't wait for anyone: it stops, ready to start again.
          if (get().timer.mode === 'toTime') return get().resetTimer();
          set((s) => {
            if (!s.timer.running || s.timer.endsAt == null) return {};
            return { timer: { ...s.timer, running: false, endsAt: null, remainingMs: Math.max(0, s.timer.endsAt - Date.now()) } };
          });
          whenTimerEnds(null);
        },
        resetTimer: () => {
          set((s) => ({ timer: { ...s.timer, running: false, endsAt: null, remainingMs: s.timer.durationMs, endedAt: null } }));
          whenTimerEnds(null);
        },

        importLibrary: (data) => {
          for (const m of [...get().media, ...data.media]) leftAlone.add(m.id);
          const libraries = librariesFor(data.libraries, data.presentations);
          const countdown = data.settings?.countdown;
          const upgraded = upgradeTransitions(data);
          set((s) => ({
            ...upgraded,
            presentations: softReturns(upgraded.presentations),
            // The countdown as it's set in the backup, as at launch, unless one is running.
            timer: s.timer.running
              ? s.timer
              : { ...initialTimer, ...countdown, remainingMs: countdown?.durationMs ?? initialTimer.durationMs },
            // Settings added since the backup was made take their defaults, as at launch (merge);
            // favorite screens are this computer's, like its displays, unless the backup has some, and
            // whether it makes backups by itself always is.
            settings: {
              ...defaultSettings,
              ...data.settings,
              favoriteDisplays: data.settings?.favoriteDisplays ?? s.settings.favoriteDisplays,
              autoBackup: s.settings.autoBackup,
            },
            // Bible text, font files and displays stay on this computer: a backup without them keeps these.
            bibles: data.bibles ?? s.bibles,
            mediaPlaylists: data.mediaPlaylists ?? [],
            audioPlaylists: data.audioPlaylists ?? [],
            libraries,
            // A library made since the backup is gone: open one it has, so what's made next shows up.
            libraryCategory: libraries.some((l) => l.id === s.libraryCategory) ? s.libraryCategory : libraries[0].id,
            looks: data.looks?.length ? data.looks : [DEFAULT_LOOK],
            liveLook: data.liveLook ?? DEFAULT_LOOK,
            stageLayouts: data.stageLayouts?.length ? data.stageLayouts : DEFAULT_STAGE_LAYOUTS,
            fonts: data.fonts ?? s.fonts,
            screens: data.screens ? normalizeScreens(data.screens) : s.screens,
            selectedPresentationId: null,
            selectedPlaylistItemId: null,
            selectedSlideIds: [],
            editSlideId: null,
            editingThemeId: null,
            // What was open belonged to the library being replaced.
            mediaFilter: 'all',
            mediaPlaylistId: null,
            stageLayoutId: null,
            stageObjectId: null,
            live: emptyLive,
          }));
        },
      };
    },
    {
      name: LIBRARY,
      version: 12,
      storage: libraryStorage(),
      onRehydrateStorage: () => (_state, error) => {
        if (!error) return;
        console.error('Lumen couldn’t read its library.', error);
        const backedUp = localStorage.getItem(BACKED_UP) !== null;
        putAside();
        notify(
          `Lumen couldn’t read its library, so it opened with the sample one. Yours is kept: save it to a file in Settings ▸ Library.${
            typeof window !== 'undefined' && window.lumenDesktop
              ? ` To go on with your songs now, ${backedUp ? 'restore the last backup there' : 'use File ▸ Import with the files in Documents ▸ Lumen ▸ Libraries'}.`
              : ''
          }`,
          'error',
          0,
        );
      },
      migrate: (persisted, version) => {
        const saved = persisted as Partial<LibraryData>;
        const addTheme = (id: string) => {
          const theme = defaultThemes.find((t) => t.id === id);
          if (theme && saved.themes && !saved.themes.some((t) => t.id === id)) saved.themes = [...saved.themes, theme];
        };
        // Version 2 added the Copperplate theme, version 3 the Bible template, version 4 transition kinds.
        if (version < 2) addTheme('theme-copperplate');
        if (version < 3) addTheme('theme-bible');
        if (version < 4) upgradeTransitions(saved);
        // Version 5 made libraries a list that can grow (New Library).
        if (version < 5) saved.libraries = librariesFor(saved.libraries, saved.presentations ?? {});
        // Version 6 added the PowerPoint & Keynote library, where those presentations are imported.
        if (version < 6 && saved.libraries && !saved.libraries.some((l) => l.id === SLIDESHOW_LIBRARY_ID))
          saved.libraries = [...saved.libraries, { id: SLIDESHOW_LIBRARY_ID, name: SLIDESHOW_LIBRARY_NAME }];
        // Version 8 put countdown videos (by their names) in the media bin's Countdowns tab.
        if (version < 8 && saved.media)
          saved.media = saved.media.map((m) =>
            m.kind === 'video' && m.countdown === undefined && isCountdownName(m.name) ? { ...m, countdown: true } : m,
          );
        // Version 9 put outro videos (by their names) in the media bin's Outro tab, the first as the active one.
        if (version < 9 && saved.media) {
          saved.media = saved.media.map((m) =>
            m.kind === 'video' && m.outro === undefined && !m.countdown && isOutroName(m.name) ? { ...m, outro: true } : m,
          );
          const first = saved.media.find((m) => m.outro);
          if (first && saved.settings && !saved.settings.outroMediaId) saved.settings = { ...saved.settings, outroMediaId: first.id };
        }
        // Version 10 added the Logo tab: the logo already chosen, and images and videos named like one, go there.
        if (version < 10 && saved.media) {
          const logoId = saved.settings?.logoMediaId;
          saved.media = saved.media.map((m) =>
            m.kind !== 'audio' && m.logo === undefined && (m.id === logoId || isLogoName(m.name)) ? { ...m, logo: true } : m,
          );
        }
        // Version 11 added the Backgrounds tab: images and videos named like a background go there.
        if (version < 11 && saved.media)
          saved.media = saved.media.map((m) =>
            m.kind !== 'audio' && m.background === undefined && isBackgroundName(m.name) ? { ...m, background: true } : m,
          );
        // Version 12 made the soft returns in imported songs line breaks.
        if (version < 12 && saved.presentations) saved.presentations = softReturns(saved.presentations);
        // Version 7 matched the group list (and colors) to ProPresenter's.
        if (version < 7 && saved.settings?.groupPresets)
          saved.settings = { ...saved.settings, groupPresets: upgradeGroupPresets(saved.settings.groupPresets) };
        return saved as LibraryData;
      },
      merge: (persisted, current) => mergeSaved(persisted, current),
      partialize: (s): LibraryData => ({
        presentations: s.presentations,
        themes: s.themes,
        playlists: s.playlists,
        media: s.media,
        messages: s.messages,
        settings: s.settings,
        activePlaylistId: s.activePlaylistId,
        bibles: s.bibles,
        fonts: s.fonts,
        screens: s.screens,
        mediaPlaylists: s.mediaPlaylists,
        audioPlaylists: s.audioPlaylists,
        libraries: s.libraries,
        looks: s.looks,
        liveLook: s.liveLook,
        stageLayouts: s.stageLayouts,
      }),
    },
  ),
);

/**
 * The place in `now` of the slide at `index` in `before`, or null when it's still there or is gone.
 * One that comes round again (a chorus) keeps its time round, or Next would skip the rest of the
 * song: what's before the change stays where it is, what's after it moves along with it.
 */
export function followSlide(before: Presentation, now: Presentation, index: number): number | null {
  const was = getSequence(before).map((e) => e.slide.id);
  const seq = getSequence(now).map((e) => e.slide.id);
  const id = was[index];
  const shorter = Math.min(was.length, seq.length);
  let start = 0;
  while (start < shorter && was[start] === seq[start]) start++;
  if (!id || index < start) return null;
  let end = 0;
  while (end < shorter - start && was[was.length - 1 - end] === seq[seq.length - 1 - end]) end++;
  const round = was.slice(0, index).filter((x) => x === id).length;
  const places = seq.flatMap((x, i) => (x === id ? [i] : []));
  const place = index >= was.length - end ? index + seq.length - was.length : (places[round] ?? places.at(-1));
  return place === undefined || place === index ? null : place;
}

// A slide on screen stays there while its presentation is edited: the screen's places are by
// position, so slides added, deleted or moved before it (or an Undo) put another slide up.
useStore.subscribe((s, before) => {
  if (s.presentations === before.presentations) return;
  let live = s.live;
  for (const layer of [...ON_SCREEN, ...LAST_ON_SCREEN]) {
    const ref = s.live[layer];
    // Unless it was just put up (with the presentation, as a Bible passage is).
    if (!ref || ref !== before.live[layer]) continue;
    const was = before.presentations[ref.presentationId];
    const now = s.presentations[ref.presentationId];
    const index = was && now && was !== now ? followSlide(was, now, ref.index) : null;
    if (index !== null) live = { ...live, [layer]: { ...ref, index } };
  }
  // One set to play on the other layer (Plays On) takes its slide on screen there with it.
  for (const layer of ['slide', 'announcement'] as const) {
    const ref = live[layer];
    const now = ref && s.presentations[ref.presentationId];
    if (!ref || !now || layerOf(now) === layer || now === before.presentations[ref.presentationId]) continue;
    live = { ...live, [layer]: null, [layerOf(now)]: ref };
  }
  if (live !== s.live) useStore.setState({ live });
});

/** Opens Lumen again with the sample library, this one put aside: the way on when its window can't be drawn with it. */
export function openSampleLibrary() {
  // Reading it saves what's still waiting to be.
  void useStore.persist.getOptions().storage?.getItem(LIBRARY);
  putAside();
  // From here nothing more is saved, or it would come back while the page goes.
  useStore.persist.clearStorage();
  location.reload();
}

/** A library as Back Up Library saves it, with what each media item's file is called (where Lumen keeps them as files). */
export type Backup = LibraryData & { mediaFiles?: Record<string, string> };

export function exportLibrary(): LibraryData {
  const s = useStore.getState();
  return useStore.persist.getOptions().partialize!(s) as LibraryData;
}

function isLibraryData(x: unknown): x is LibraryData {
  const d = x as LibraryData;
  return (
    !!d &&
    !!d.presentations &&
    typeof d.presentations === 'object' &&
    Array.isArray(d.themes) &&
    d.themes.length > 0 &&
    Array.isArray(d.playlists) &&
    d.playlists.length > 0 &&
    Array.isArray(d.media) &&
    Array.isArray(d.messages) &&
    !!d.settings &&
    typeof d.settings === 'object'
  );
}

/**
 * The library in a file: a backup, or one just as Lumen keeps it (Settings ▸ Library saves one it
 * couldn't read that way, for a version of Lumen that can). Null when it's neither.
 */
export function libraryFrom(json: string): Backup | null {
  try {
    const data = JSON.parse(json) as LibraryData | StorageValue<LibraryData>;
    const library = 'state' in data ? useStore.persist.getOptions().migrate!(data.state, data.version ?? 0) : data;
    return isLibraryData(library) ? library : null;
  } catch {
    return null;
  }
}
