import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { videoPlace } from '../clock';
import { mediaKey } from '../frame';
import { seekTo, setLiveVideoElement } from '../liveVideo';
import { useMedia, useMissingMedia } from '../media';
import { notify } from '../notices';
import { tryVideo, videoPlays } from '../playable';
import { every } from '../steadyTimer';
import { useStore } from '../store';
import { hasThumbnail } from '../thumbnails';
import { countdownFade, countdownVolume } from '../countdowns';
import type { VideoClock } from '../types';
import { setVolume } from '../volume';

/** Where the live video is, for the transport. */
export const useMediaStatus = create<{ time: number; duration: number }>(() => ({ time: 0, duration: 0 }));

/**
 * When the live video ends, for stage layouts' Video Countdown: its end time while it plays, or
 * the time left while paused. Changes only when the video starts, stops, seeks or loops, so the
 * screens count down by themselves.
 */
export const useVideoClock = create<VideoClock>(() => ({ endsAt: null, remainingMs: null, endedAt: null }));

/**
 * The live video's clock: an audio player of the video's file, which plays its sound without
 * decoding its picture (the screens and the preview already decode it; a 4K countdown decoded a
 * third time stuttered as it faded out). The capture records its sound.
 */
export { liveVideoElement } from '../liveVideo';

/**
 * A muted video's volume: far too low to hear, but not nothing, nor the player's own muting. A web
 * view may stop a player without any sound while its window is minimized or covered, and this one
 * keeps the video's time.
 */
const SILENT = 1e-9;

/**
 * Keeps time for the video on the Media layer in the operator window: a copy that starts, pauses
 * and seeks with the screens, so the transport can show where it is and Lumen knows when it ends
 * (to stop, clear or play the next, as the video is set to). It plays the video's sound, from this
 * computer, as the Audio layer does (the screens are silent: a projector window, never clicked,
 * may not be let play sound). Showing the Stage preview, or no preview, doesn't stop it.
 */
export function MediaClock() {
  const mediaId = useStore((s) => s.live.mediaId);
  const item = useStore((s) => s.media.find((m) => m.id === s.live.mediaId && m.kind === 'video'));
  const paused = useStore((s) => s.live.mediaPaused);
  const restart = useStore((s) => s.live.mediaRestart);
  const seek = useStore((s) => s.live.mediaSeek);
  const media = useMedia(item ? mediaId : null);
  const ref = useRef<HTMLAudioElement>(null);
  const seen = useRef(seek.n);
  // The video that was live when this window started again (src/resume.ts) goes on where the screens have it by now.
  const goingOn = useRef(item ? { id: item.id, clock: useVideoClock.getState(), duration: useMediaStatus.getState().duration } : null);

  useEffect(() => {
    const v = ref.current;
    if (!v || !media) return;
    const was = goingOn.current?.id === mediaId ? goingOn.current : null;
    goingOn.current = null;
    // One that couldn't be played is tried again (its file may have been put right).
    if (v.error) v.load();
    // Until its own time is known, the clock is still that of what was up before.
    if (!was) useVideoClock.setState({ key: undefined });
    const place = () => (was ? videoPlace(was.clock, was.duration, v.loop) : 0);
    v.currentTime = place();
    seen.current = useStore.getState().live.mediaSeek.n;
    if (useStore.getState().live.mediaPaused) return;
    void v
      .play()
      .then(() => {
        // One going on where it was took a moment to load, which the screens didn't wait for.
        if (was && !v.ended && ref.current === v) v.currentTime = place();
      })
      .catch(() => {});
  }, [media, restart]);

  useEffect(() => {
    const v = ref.current;
    if (!v || !media) return;
    if (paused) v.pause();
    else void v.play().catch(() => {});
  }, [paused, media]);

  useEffect(() => {
    const v = ref.current;
    if (!v || seek.n === seen.current) return;
    seen.current = seek.n;
    seekTo(v, seek.to, paused);
  }, [seek]);

  useEffect(() => {
    // One going on where it was keeps its clock while its file loads.
    if (media || (goingOn.current && goingOn.current.id === item?.id)) return;
    useMediaStatus.setState({ time: 0, duration: 0 });
    useVideoClock.setState({ endsAt: null, remainingMs: null, key: undefined });
    // Cleared (the Logo button, a clear, another layer taking over): stop it. Taking its src away
    // isn't enough, as a video keeps playing what it loaded, and this copy plays the sound.
    const v = ref.current;
    if (v) {
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
  }, [media, item?.id]);

  // A video that can't be played (its file missing or damaged, or in a format this computer can't
  // play) never ends: that's said, and it does what it's set to when done (the next one plays, say).
  // Once every one left has been skipped, the layer clears rather than going round again.
  const skipped = useRef(new Set<string>());
  const skip = (id: string, why: string) => {
    const s = useStore.getState();
    if (s.live.mediaId !== id) return;
    const name = s.media.find((m) => m.id === id)?.name ?? 'A video';
    notify(`“${name}” couldn’t be played. ${why}`, 'error', 6000);
    if (skipped.current.has(id)) {
      skipped.current.clear();
      return s.clearLayers(['media']);
    }
    skipped.current.add(id);
    s.mediaEnded();
  };
  const failed = () => {
    const id = useStore.getState().live.mediaId;
    const url = media?.url;
    if (!id || !url) return;
    // This plays only its sound: one it can't play may still show (its sound in a format this computer can't play).
    void tryVideo(url, { decoded: true, patience: 10000 }).then(
      (plays) => plays === 'no' && skip(id, 'Its file may be damaged, or in a format this computer can’t play.'),
    );
  };
  // One whose picture this computer can't read goes on as sound over a black screen, without an error. That's
  // said too, once for each, when it has had a moment to start. (A small picture of it, in the media bin, is
  // proof that it shows.)
  const told = useRef(new Set<string>());
  useEffect(() => {
    if (!media || !item || told.current.has(item.id)) return;
    const { id, name } = item;
    const look = async () => {
      if ((await hasThumbnail(id)) || (await videoPlays(media.url)) !== 'heard' || useStore.getState().live.mediaId !== id) return;
      told.current.add(id);
      notify(
        `“${name}” plays as sound over a black screen: it has no picture, or one in a format this computer can’t show (HEVC, say, which iPhones film in). An H.264 MP4 plays everywhere.`,
        'error',
        12000,
      );
    };
    const timer = window.setTimeout(() => void look(), 800);
    return () => window.clearTimeout(timer);
  }, [media, restart]);
  const missing = useMissingMedia((m) => !!item && m.ids.includes(item.id));
  useEffect(() => {
    if (missing && item) skip(item.id, 'Its file is missing: right-click it in the media bin ▸ Reconnect File… to find it.');
  }, [missing, item?.id, restart]);

  const report = () => {
    const v = ref.current;
    if (v) useMediaStatus.setState({ time: v.currentTime, duration: Number.isFinite(v.duration) ? v.duration : 0 });
  };
  const clock = () => {
    const v = ref.current;
    const left = v && media && Number.isFinite(v.duration) ? Math.max(0, (v.duration - v.currentTime) * 1000) : null;
    const next =
      left === null
        ? { endsAt: null, remainingMs: null }
        : v && !v.paused
          ? { endsAt: Math.round(Date.now() + left), remainingMs: null }
          : { endsAt: null, remainingMs: Math.round(left) };
    // Holding the last frame after it ended (a countdown) is still ended.
    if (v?.ended && next.endsAt === null) return;
    const now = useVideoClock.getState();
    // A screen turned on goes by it once it's really playing, or paused there.
    const key = v && (v.paused || v.readyState > 2) ? mediaKey({ mediaId, mediaRestart: restart }) : undefined;
    if (now.key === key && now.seek === seen.current) {
      // Within a tenth of a second is the same end: no need to send the screens a new frame.
      if (next.endsAt !== null && now.endsAt !== null && Math.abs(next.endsAt - now.endsAt) < 100) return;
      if (next.endsAt === now.endsAt && next.remainingMs === now.remainingMs && now.endedAt == null) return;
    }
    useVideoClock.setState({ ...next, endedAt: null, key, seek: seen.current });
  };

  // Muted in the media bin, it has no sound. Otherwise a countdown's goes down with it over its last
  // seconds (Countdown Fade's videos switch).
  const fadeOut = useStore((s) => (item?.countdown && countdownFade(s.settings).videos ? countdownFade(s.settings).seconds : 0));
  const muted = !!item?.muted;
  useEffect(() => {
    const v = ref.current;
    if (!v || !media) return;
    const set = () => setVolume(v, muted ? SILENT : countdownVolume(v.duration - v.currentTime, fadeOut));
    set();
    return fadeOut && !muted ? every(50, set) : undefined;
  }, [fadeOut, media, muted]);

  useEffect(() => {
    setLiveVideoElement(ref.current);
    return () => setLiveVideoElement(null);
  }, []);

  return (
    <audio
      // Files from Documents ▸ Lumen come through the asset protocol; the capture records this sound.
      crossOrigin="anonymous"
      ref={ref}
      className="media-clock"
      src={media?.url}
      preload="auto"
      loop={(item?.playback ?? 'loop') === 'loop'}
      onTimeUpdate={report}
      onLoadedMetadata={() => (report(), clock())}
      onPlaying={() => {
        skipped.current.clear();
        clock();
      }}
      onError={failed}
      onPause={clock}
      onSeeked={clock}
      onRateChange={clock}
      onEnded={() => {
        // One that had ended before this window started again was only put back at its end.
        if (useVideoClock.getState().endedAt != null) return;
        useVideoClock.setState({ endsAt: null, remainingMs: 0, endedAt: Date.now() });
        useStore.getState().mediaEnded();
      }}
      hidden
    />
  );
}
