import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { countdownFade, countdownVolume, songCrossfade } from '../countdowns';
import { useMedia, useMissingMedia } from '../media';
import { notify } from '../notices';
import { every } from '../steadyTimer';
import { nextAudio, useStore } from '../store';
import { setVolume, volumeOf } from '../volume';
import { liveVideoElement } from './MediaClock';

/** Where the playing audio is, for the transport. */
export const useAudioStatus = create<{ time: number; duration: number }>(() => ({ time: 0, duration: 0 }));

let element: HTMLAudioElement | null = null;
/** The Audio layer's element (the track playing now): the capture records its sound. */
export const audioElement = () => element;
let elements: HTMLAudioElement[] = [];
/** Both decks' elements: during a crossfade the outgoing track still sounds, so the capture records both. */
export const audioElements = () => elements;

export function seekAudio(seconds: number) {
  if (element && Number.isFinite(seconds)) element.currentTime = Math.max(0, seconds);
}

const FADE_MS = 600;
/** How long the next clearing of the Audio layer fades for (fadeOutMusic), instead of FADE_MS. */
let nextClearMs: number | null = null;

/** The transport's Fade button: as long as Player's Fade Length is unless changed there. */
export const FADE_OUT_SECONDS = 4;

/**
 * The track Fade is taking out: the Audio layer has cleared already, and the transport keeps
 * showing it ("Fading…") until it's quiet. Null when nothing is fading out.
 */
export const useAudioFade = create<{ id: string | null }>(() => ({ id: null }));

/**
 * Fades the music on the Audio layer out over `seconds`, then clears the layer (the transport's
 * Fade button, and Player's Fade Out Music box; see src/remote.ts). Nothing playing: nothing to do.
 */
export function fadeOutMusic(seconds: number) {
  const s = useStore.getState();
  if (!s.live.audioId) return;
  nextClearMs = Math.max(0.1, Math.min(30, Number.isFinite(seconds) ? seconds : FADE_OUT_SECONDS)) * 1000;
  useAudioFade.setState({ id: s.live.audioId });
  s.clearLayers(['audio']);
}

/** A browser may not let a page play sound until it's clicked (one it has just loaded again): the track is shown paused, then. */
const refused = (e: DOMException) => {
  const s = useStore.getState();
  if (e.name === 'NotAllowedError' && s.live.audioId) s.setAudioPaused(true);
};

/** Two tracks crossfade at equal power, so the sound doesn't dip in the middle. */
const fadeIn = (t: number) => Math.sin((t * Math.PI) / 2);
const fadeOut = (t: number) => Math.cos((t * Math.PI) / 2);

/**
 * Plays the Audio layer on this computer, as ProPresenter does (outputs only play a video's own
 * sound). Clearing it fades the sound out rather than cutting it off; a track that ends plays the
 * next one in its audio playlist, or clears it.
 *
 * There are two players, so that with Crossfade Songs on, a track fades into the next: a playlist's
 * next track starts that many seconds before the end of the one playing, and a track started while
 * another plays fades in as the other fades out.
 */
export function AudioPlayer() {
  const audioId = useStore((s) => s.live.audioId);
  const paused = useStore((s) => s.live.audioPaused);
  const restart = useStore((s) => s.live.audioRestart);
  const crossfade = useStore(useShallow((s) => songCrossfade(s.settings)));
  // The track in each player (kept while it fades out), and which player is the Audio layer's.
  const [decks, setDecks] = useState<[string | null, string | null]>([audioId, null]);
  const [cur, setCur] = useState(0);
  const decksRef = useRef(decks);
  decksRef.current = decks;
  const curRef = useRef(cur);
  curRef.current = cur;
  const looping = useStore((s) => s.live.audioLoop);
  const mediaA = useMedia(decks[0]);
  const mediaB = useMedia(decks[1]);
  const media = [mediaA, mediaB];
  const refs = [useRef<HTMLAudioElement>(null), useRef<HTMLAudioElement>(null)];
  const el = (i: number) => refs[i].current;
  // Volume fades under way, by player; the players still to go quiet as the Audio layer clears; a
  // crossfade asked for (the playlist's next track coming in early); the player fading in.
  const ramps = useRef(new Map<HTMLAudioElement, () => void>());
  const clearing = useRef(new Set<number>());
  const crossNext = useRef(false);
  const incoming = useRef<HTMLAudioElement | null>(null);
  // Seconds to fade the next track in over, once it has loaded.
  const inMs = useRef(0);
  // Music a countdown video took away at its end, to bring back if the countdown is pushed back
  // (rewound) after all; and where a track brought back starts.
  const resumable = useRef<{
    mediaId: string;
    audioId: string;
    from: string | null;
    time: number;
    /** Its round: what had played, the queue after it, whether the operator arranged it, and ↻. */
    played: string[];
    queue: string[];
    arranged: boolean;
    loop: boolean;
  } | null>(null);
  // The end of the Timers countdown whose end has cleared the music already.
  const timerCleared = useRef<number | null>(null);
  // Where a track starts other than at its top: one playing as this window started again (src/resume.ts)
  // goes on where it was, as does music brought back.
  const startAt = useRef(audioId ? { id: audioId, time: useAudioStatus.getState().time } : null);

  // Players Lumen paused itself, so a pause from anywhere else (macOS, a keyboard's play/pause key)
  // can be told apart and shown as one.
  const ours = useRef(new WeakSet<HTMLAudioElement>());
  const hold = (a: HTMLAudioElement) => {
    if (a.paused) return;
    ours.current.add(a);
    a.pause();
  };

  const stopRamp = (a: HTMLAudioElement) => {
    ramps.current.get(a)?.();
    ramps.current.delete(a);
  };
  const ramp = (a: HTMLAudioElement, rising: boolean, ms: number, done?: () => void) => {
    stopRamp(a);
    const start = volumeOf(a);
    const began = performance.now();
    const step = () => {
      const t = Math.min(1, (performance.now() - began) / Math.max(1, ms));
      setVolume(a, rising ? Math.max(start, fadeIn(t)) : start * fadeOut(t));
      if (t >= 1) {
        stopRamp(a);
        done?.();
      }
    };
    ramps.current.set(a, every(30, step));
    step();
  };
  /** Stops a player and empties it, unless it has become the Audio layer's again. */
  const release = (i: number) => {
    const a = el(i);
    if (a) {
      stopRamp(a);
      hold(a);
    }
    const clears = clearing.current.delete(i);
    if (i !== curRef.current || clears) setDecks((d) => (i === 0 ? [null, d[1]] : [d[0], null]));
    // The last to go quiet, faded out or because its song ended first (one going out in a crossfade does).
    if (clears && !clearing.current.size) useAudioFade.setState({ id: null });
  };

  useEffect(() => {
    element = el(cur);
    elements = refs.map((r) => r.current).filter((a): a is HTMLAudioElement => !!a);
  });
  useEffect(
    () => () => {
      element = null;
      elements = [];
      ramps.current.forEach((stop) => stop());
    },
    [],
  );

  // An emptied player lets go of its file, and with it a connection to Lumen's media server (there
  // are only so many): losing its address doesn't do that by itself.
  const [urlA, urlB] = [mediaA?.url, mediaB?.url];
  useEffect(() => void (urlA || el(0)?.load()), [urlA]);
  useEffect(() => void (urlB || el(1)?.load()), [urlB]);

  // A new track: in the same player, or, crossfading, in the other one as this one fades out.
  useEffect(() => {
    const i = curRef.current;
    const a = el(i);
    const asked = crossNext.current;
    crossNext.current = false;
    if (!audioId) {
      // Cleared: whatever is playing fades out (quickly, or over the time fadeOutMusic asked for).
      const ms = nextClearMs ?? FADE_MS;
      nextClearMs = null;
      clearing.current = new Set([0, 1]);
      [0, 1].forEach((j) => {
        const p = el(j);
        if (!p || p.paused) release(j);
        else ramp(p, false, ms, () => release(j));
      });
      return;
    }
    clearing.current.clear();
    // Another track started: whatever was fading out is done with.
    useAudioFade.setState({ id: null });
    const { on, seconds } = songCrossfade(useStore.getState().settings);
    const playing = !!a && !a.paused && !!decksRef.current[i];
    if (on && playing && (asked || audioId !== decksRef.current[i])) {
      const o = 1 - i;
      const next = el(o);
      if (next) {
        stopRamp(next);
        hold(next);
        setVolume(next, 0);
        incoming.current = next;
      }
      const left = Number.isFinite(a.duration) ? (a.duration - a.currentTime) * 1000 : Infinity;
      inMs.current = seconds * 1000;
      ramp(a, false, Math.min(seconds * 1000, left), () => release(i));
      setDecks((d) => (o === 0 ? [audioId, d[1]] : [d[0], audioId]));
      setCur(o);
      return;
    }
    // Otherwise the track plays in this player, at full volume (the other one stops).
    const o = el(1 - i);
    if (o && !o.paused) release(1 - i);
    if (a) {
      stopRamp(a);
      setVolume(a, 1);
    }
    if (incoming.current === a) incoming.current = null;
    setDecks((d) => (i === 0 ? [audioId, d[1]] : [d[0], audioId]));
  }, [audioId, restart]);

  // Crossfade Songs: the next track in the playlist starts this many seconds before the end.
  useEffect(() => {
    if (!crossfade.on || !audioId || paused) return;
    let asked = false;
    return every(100, () => {
      const a = el(curRef.current);
      if (asked || !a || a.paused || a.loop || clearing.current.size || !Number.isFinite(a.duration) || a.duration <= 0) return;
      // A short track (a jingle) plays to its end: crossfading it would take most of it away.
      if (a.duration < crossfade.seconds * 2) return;
      if (a.duration - a.currentTime > crossfade.seconds) return;
      asked = true;
      const s = useStore.getState();
      if (!s.live.audioId || !nextAudio(s, s.live.audioId, s.live.audioFrom, s.live.audioPlayed, s.live.audioQueue, s.live.audioArranged))
        return;
      crossNext.current = true;
      s.audioEnded();
    });
  }, [crossfade.on, crossfade.seconds, audioId, restart, paused]);

  // Countdown Fade: a countdown video on the Media layer, or the Timers tab's countdown, takes the
  // music down over its last seconds, and when it's over the Audio layer clears. If the countdown
  // goes (or the timer is paused or reset) before its end, the music comes back up.
  const fadeSettings = useStore(useShallow((s) => countdownFade(s.settings)));
  const videoCountdown = useStore((s) => fadeSettings.videos && !!s.media.find((m) => m.id === s.live.mediaId)?.countdown);
  const timerRunning = useStore((s) => fadeSettings.timer && s.timer.running && s.timer.endsAt !== null);
  useEffect(() => {
    const a = el(cur);
    if (!a || !audioId) return;
    if (!videoCountdown && !timerRunning) {
      if (!clearing.current.size && !ramps.current.has(a) && incoming.current !== a) setVolume(a, 1);
      return;
    }
    const step = () => {
      if (clearing.current.size) return;
      const left: number[] = [];
      // A countdown that's already over (a video holding its last frame, a timer running into overtime)
      // leaves music started after it alone.
      const v = videoCountdown ? liveVideoElement() : null;
      if (v && !v.ended && Number.isFinite(v.duration) && v.duration > 0) left.push(v.duration - v.currentTime);
      const endsAt = timerRunning ? useStore.getState().timer.endsAt : null;
      // Once a timer's end has cleared the music, music started after it is left alone.
      if (endsAt !== null && endsAt !== timerCleared.current && endsAt - Date.now() > -1000) left.push((endsAt - Date.now()) / 1000);
      if (!left.length) return;
      const remaining = Math.min(...left);
      const p = el(curRef.current);
      if (p && !ramps.current.has(p) && incoming.current !== p) setVolume(p, countdownVolume(remaining, fadeSettings.seconds));
      if (remaining <= 0.1) {
        const live = useStore.getState().live;
        // The video's end (not the timer's) keeps the music's place, in case it's pushed back.
        resumable.current =
          v && live.mediaId && live.audioId && v.duration - v.currentTime <= remaining + 0.05
            ? {
                mediaId: live.mediaId,
                audioId: live.audioId,
                from: live.audioFrom,
                time: p?.currentTime ?? 0,
                played: live.audioPlayed,
                queue: live.audioQueue,
                arranged: !!live.audioArranged,
                loop: live.audioLoop,
              }
            : null;
        if (endsAt !== null && endsAt - Date.now() <= 100) timerCleared.current = endsAt;
        useStore.getState().clearLayers(['audio']);
      }
    };
    // At once too, so music starting (or brought back) late in a countdown starts at its faded volume.
    step();
    return every(50, step);
  }, [videoCountdown, timerRunning, audioId, cur, fadeSettings.seconds]);

  // A countdown pushed back (rewound) after it ended brings back the music it took away, where it
  // was, at the volume the fade has for the time now left. Anything else (another video, other
  // music) forgets it.
  useEffect(() => {
    const tick = window.setInterval(() => {
      const keep = resumable.current;
      if (!keep) return;
      const live = useStore.getState().live;
      if (live.mediaId !== keep.mediaId || live.audioId) {
        resumable.current = null;
        return;
      }
      const v = liveVideoElement();
      if (!v || !Number.isFinite(v.duration) || v.duration - v.currentTime < 0.5) return;
      resumable.current = null;
      startAt.current = { id: keep.audioId, time: keep.time };
      useStore.getState().playAudio(keep.audioId, keep.from);
      // The round goes on where it was: the same songs played, the same ones to come, in the order arranged.
      useStore.setState((s) => ({
        live: { ...s.live, audioPlayed: keep.played, audioQueue: keep.queue, audioArranged: keep.arranged, audioLoop: keep.loop },
      }));
    }, 200);
    return () => window.clearInterval(tick);
  }, []);

  // A new track, or the same one again, starts from the top (fading in, when it's crossfading).
  const current = media[cur];
  useEffect(() => {
    const a = el(curRef.current);
    // While a crossfade switches players, only the incoming one starts.
    if (!a || !current || !audioId || (incoming.current && incoming.current !== a)) return;
    // One that couldn't be played is tried again (its file may have been put right), so it's skipped again if not.
    if (a.error) a.load();
    a.currentTime = startAt.current?.id === audioId ? startAt.current.time : 0;
    startAt.current = null;
    if (useStore.getState().live.audioPaused) return;
    void a.play().catch(refused);
    if (incoming.current === a) {
      ramp(a, true, inMs.current, () => {
        if (incoming.current === a) incoming.current = null;
      });
    }
  }, [current, restart, audioId, cur]);

  // A track that can't play (its file missing or damaged, or in a format this computer can't play)
  // never ends: on to the next, as if it had ended. Once every one left has been skipped, the
  // layer clears rather than going round again.
  const skipped = useRef(new Set<string>());
  const skip = (id: string, why: string) => {
    const s = useStore.getState();
    if (s.live.audioId !== id) return;
    const name = s.media.find((m) => m.id === id)?.name ?? 'A track';
    notify(`Skipped “${name}”: ${why}`, 'error', 6000);
    if (skipped.current.has(id)) {
      skipped.current.clear();
      return s.clearLayers(['audio']);
    }
    skipped.current.add(id);
    s.audioEnded();
  };
  const missing = useMissingMedia((m) => !!audioId && m.ids.includes(audioId));
  useEffect(() => {
    if (missing && audioId) skip(audioId, 'its file is missing. Right-click it ▸ Reconnect File… to find it.');
  }, [missing, audioId, restart]);

  // Pausing pauses the track; one fading out stops.
  useEffect(() => {
    const a = el(curRef.current);
    if (!a || !current || !audioId) return;
    if (paused) {
      hold(a);
      const o = 1 - curRef.current;
      if (decksRef.current[o]) release(o);
    } else void a.play().catch(refused);
  }, [paused, current, audioId]);

  const report = () => {
    const a = el(curRef.current);
    if (a) useAudioStatus.setState({ time: a.currentTime, duration: Number.isFinite(a.duration) ? a.duration : 0 });
  };

  return (
    <>
      {[0, 1].map((i) => (
        <audio
          // Files come from Lumen's media server on this computer; the capture records this sound.
          crossOrigin="anonymous"
          key={i}
          ref={refs[i]}
          src={media[i]?.url}
          loop={i === cur && looping}
          preload="auto"
          // The pause of a player emptied right after goes unsaid, so it isn't waited for.
          onEmptied={(e) => ours.current.delete(e.currentTarget)}
          onPlaying={() => skipped.current.clear()}
          onError={() => {
            const id = decksRef.current[i];
            if (i === curRef.current && id)
              skip(id, 'it couldn’t be played. Its file may be damaged, or in a format this computer can’t play.');
          }}
          // Paused or played from outside Lumen (macOS, a keyboard's play/pause key): the transport shows it.
          onPause={(e) => {
            const a = e.currentTarget;
            if (ours.current.delete(a)) return;
            const s = useStore.getState();
            // Not the end of a track, or one starting: its pause is part of playing on.
            if (a.ended || a.readyState < 2 || clearing.current.size || i !== curRef.current) return;
            if (s.live.audioId && !s.live.audioPaused && decksRef.current[i] === s.live.audioId) s.setAudioPaused(true);
          }}
          onPlay={() => {
            const s = useStore.getState();
            if (i === curRef.current && s.live.audioId && s.live.audioPaused && decksRef.current[i] === s.live.audioId)
              s.setAudioPaused(false);
          }}
          onTimeUpdate={() => i === curRef.current && report()}
          onLoadedMetadata={() => i === curRef.current && report()}
          onEnded={() => {
            // (One that ends as it fades out is done: nothing plays after it.)
            if (i === curRef.current && decksRef.current[i] && !clearing.current.size) useStore.getState().audioEnded();
            else release(i);
          }}
          hidden
        />
      ))}
    </>
  );
}
