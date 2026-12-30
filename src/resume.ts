/**
 * When Lumen's window has to start again (its page crashed and the app loads it again, or it was
 * reloaded), it goes on where it was. The screens are windows of their own, and show what they had
 * until this one says otherwise: it used to come back with nothing live, so they went blank until a
 * slide was clicked.
 *
 * What's live is kept, as it changes, in the window's session storage. That outlives its page but not
 * the window: opened anew, Lumen starts with nothing on the screens.
 */
import { useCapture } from './capture';
import { useAudioStatus } from './components/AudioPlayer';
import { useMediaStatus, useVideoClock } from './components/MediaClock';
import { findMessage } from './countdowns';
import { refreshFrame } from './liveFrame';
import { getSequence } from './lyrics';
import { notify } from './notices';
import { resumeOutputs, useDisplays, useWindowedOutputs } from './outputs';
import { useStore, whenTimerEnds, type AppState } from './store';
import type { LiveSlideRef, LiveState, TimerState, VideoClock } from './types';

const KEPT = 'lumen-live';
/** Having to start again this soon after the last time, it starts with nothing live: what was may be what brings it down. */
const TOO_SOON = 30_000;

/** Where the operator was: what's selected, and what the sidebar, live panel and media bin show. */
const PLACE = [
  'selectedPresentationId',
  'selectedPlaylistItemId',
  'mode',
  'sidebar',
  'libraryCategory',
  'liveTab',
  'showMediaBin',
  'mediaFilter',
  'mediaPlaylistId',
] as const;
type Place = Pick<AppState, (typeof PLACE)[number]>;

interface Kept {
  live: LiveState;
  timer: TimerState;
  place: Place;
  /** The live video's clock, and its length in seconds. */
  video: VideoClock & { duration: number };
  /** How far the playing track was, in seconds. */
  music: number;
  /** The desktop app's outputs waiting for their display, and the windowed ones. */
  waiting: string[];
  windowed: { key: string; screenId: string }[];
  /** The file being recorded to. */
  recording: string | null;
  /** When the window last had to start again. */
  startedAgain?: number;
}

let startedAgain: number | undefined;
let forgotten = false;
/** The track the music's place is for (each time it's started), so one just started isn't begun partway through. */
let music = { of: '', time: 0 };
const trackOf = (live: LiveState) => `${live.audioId} ${live.audioRestart}`;

function read(): Kept | null {
  try {
    const kept = sessionStorage.getItem(KEPT);
    // A browser's tab opened again (or copied) days later isn't this window starting again.
    if (window.lumenDesktop || performance.getEntriesByType('navigation').some((n) => (n as PerformanceNavigationTiming).type === 'reload'))
      return JSON.parse(kept ?? 'null') as Kept | null;
  } catch {
    // Nothing that can be read.
  }
  return null;
}

function write(kept: string) {
  try {
    sessionStorage.setItem(KEPT, kept);
  } catch {
    // Nowhere to keep it: should the window have to start again, nothing is live, as it used to be.
  }
}

/** What was live, but for what the library no longer has. */
function stillThere(live: LiveState, s: AppState): LiveState {
  const slide = (ref: LiveSlideRef | null | undefined) => {
    const p = ref && s.presentations[ref.presentationId];
    return p && getSequence(p)[ref.index] ? ref : null;
  };
  const item = (id: string | null) => (s.media.some((m) => m.id === id) ? id : null);
  return {
    ...s.live,
    ...live,
    slide: slide(live.slide),
    announcement: slide(live.announcement),
    stageSlide: slide(live.stageSlide),
    mediaId: item(live.mediaId),
    audioId: item(live.audioId),
    messageId: findMessage(s.messages, live.messageId) ? live.messageId : null,
  };
}

/** Where the operator was: Show or Bible (an editor may be what brought it down), with what's still there selected. */
function placeIn(place: Place, s: AppState): Place {
  const playlist = s.mediaPlaylists.some((p) => p.id === place.mediaPlaylistId);
  return {
    ...place,
    mode: place.mode === 'bible' ? 'bible' : 'show',
    selectedPresentationId:
      place.selectedPresentationId && s.presentations[place.selectedPresentationId] ? place.selectedPresentationId : null,
    selectedPlaylistItemId: s.playlists.some((p) => p.items.some((i) => i.id === place.selectedPlaylistItemId))
      ? place.selectedPlaylistItemId
      : null,
    libraryCategory: s.libraries.some((l) => l.id === place.libraryCategory) ? place.libraryCategory : s.libraryCategory,
    mediaFilter: place.mediaFilter === 'playlist' && !playlist ? 'all' : place.mediaFilter,
    mediaPlaylistId: playlist ? place.mediaPlaylistId : null,
  };
}

/** Goes on where the window was. Before the first frame is sent, so the screens see no change. */
export function resume() {
  const kept = read();
  if (!kept) return;
  const before = kept.startedAgain;
  startedAgain = Date.now();
  // Written down before anything is drawn, as that may be what brings it down.
  write(JSON.stringify({ ...kept, startedAgain }));
  resumeOutputs(kept.waiting, kept.windowed);

  const bridge = window.lumenDesktop;
  // The file is complete as far as it goes.
  if (kept.recording) void bridge?.captureClose().catch(() => {});
  const recording = kept.recording ? ` The recording stopped: what it had is in ${kept.recording}.` : '';
  const say = (words: string) => bridge && notify(`Lumen’s window had to start again${words}${recording}`, 'info', 15000);

  if (before !== undefined && startedAgain - before < TOO_SOON)
    return void say(' twice in a row, so nothing was put back on the screens. Click a slide to show it.');

  const s = useStore.getState();
  const live = stillThere(kept.live, s);
  // A video that had ended holds its last frame: paused, it isn't played again.
  if (kept.video.endedAt && kept.video.remainingMs === 0) live.mediaPaused = true;
  useStore.setState({ live, timer: kept.timer, ...placeIn(kept.place, s) });
  // One that ran out meanwhile does now what it does at its end.
  if (kept.timer.running) whenTimerEnds(kept.timer.endsAt);
  // The players take these up as they load (MediaClock, AudioPlayer).
  const { duration, ...clock } = kept.video;
  if (live.mediaId) {
    useVideoClock.setState(clock);
    useMediaStatus.setState({ time: 0, duration });
  }
  if (live.audioId) {
    music = { of: trackOf(live), time: kept.music };
    useAudioStatus.setState({ time: kept.music });
  }
  refreshFrame();
  const { slide, mediaId, logo, messageId, announcement, videoInput } = live;
  say(slide || mediaId || logo || messageId || announcement || videoInput ? '. Your screens kept going.' : '.');
}

const now = (): Kept => {
  const s = useStore.getState();
  const { recording, stopping, file } = useCapture.getState();
  return {
    live: s.live,
    timer: s.timer,
    place: Object.fromEntries(PLACE.map((key) => [key, s[key]])) as unknown as Place,
    video: { ...useVideoClock.getState(), duration: useMediaStatus.getState().duration },
    music: music.of === trackOf(s.live) ? music.time : 0,
    waiting: useDisplays.getState().waiting,
    windowed: useWindowedOutputs.getState().windows,
    recording: recording || stopping ? file : null,
    startedAgain,
  };
};

/** Keeps what's live from here on, for a page that may have to go on from it. Returns a cleanup. */
export function startKeeping(): () => void {
  let last = '';
  const keep = () => {
    const kept = JSON.stringify(now());
    if (kept === last || forgotten) return;
    last = kept;
    write(kept);
  };
  keep();
  const stops = [
    ...[useStore, useVideoClock, useDisplays, useWindowedOutputs, useCapture].map((store) => store.subscribe(keep)),
    // About once a second as it plays.
    useAudioStatus.subscribe(({ time }) => {
      const of = trackOf(useStore.getState().live);
      if (music.of === of && Math.abs(time - music.time) < 1) return;
      music = { of, time };
      keep();
    }),
  ];
  return () => stops.forEach((stop) => stop());
}

/** Keeps nothing more, and drops what's kept: the window is about to start again with another library. */
export function forgetLive() {
  forgotten = true;
  try {
    sessionStorage.removeItem(KEPT);
  } catch {
    // Nor was anything kept.
  }
}
