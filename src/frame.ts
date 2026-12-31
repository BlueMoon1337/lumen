import { BIBLE_LIVE_ID } from './bibleSlides';
import { getSequence } from './lyrics';
import { adjacentPlaylistItem, type AppState } from './store';
import { copyrightLine, resolveTheme, slideTheme, toFrameBackground } from './theme';
import { effectiveTransition, mediaTransitionOf, transitionDuration } from './transitions';
import { screenLook } from './looks';
import { countdownFade, findMessage } from './countdowns';
import { slideWords } from './slideshows';
import { layoutFor } from './stageLayouts';
import { linkedText } from './textEffects';
import type { FrameBackground, LiveState, OutputFrame, Presentation, SequenceEntry, SlidePicture, Theme } from './types';

const label = (p: Presentation, groupName: string) => `${p.title} · ${groupName}`;

/** The words a slide's box shows: its own, or with Linked Text the clock, a countdown, the title… instead. */
const shownText = (p: Presentation, e: SequenceEntry, theme: Theme, after: SequenceEntry | undefined) =>
  theme.linked ? linkedText(theme.linkedTo, { title: p.title, group: e.group.name, next: after?.slide.text ?? '' }) : e.slide.text;

/**
 * What tells a slide on screen apart, for its transition: the slide, and which time round when the
 * order repeats it. Not its place, which slides added or deleted before it change.
 */
const slideKey = (pid: string, seq: SequenceEntry[], index: number) => {
  const id = seq[index]?.slide.id;
  return `${pid}:${id}:${seq.slice(0, index).filter((e) => e.slide.id === id).length}`;
};

/** The Media layer's: another video, or the same one played from the start, comes in anew. */
export const mediaKey = (live: Pick<LiveState, 'mediaId' | 'mediaRestart'>) => `m:${live.mediaId}:${live.mediaRestart}`;

/** Derives what the outputs should show from the operator's state. */
export function buildFrame(s: AppState): OutputFrame {
  const ref = s.live.slide;
  const p = ref ? s.presentations[ref.presentationId] : undefined;
  const seq = p ? getSequence(p) : [];
  const entry = ref ? seq[ref.index] : undefined;
  const theme = slideTheme(resolveTheme(s, p), p, entry?.slide);

  let next: {
    text: string;
    label: string;
    notes?: string;
    presentation: Presentation;
    entry: SequenceEntry;
    after: SequenceEntry | undefined;
  } | null = null;
  if (p && ref && entry) {
    const following = seq[ref.index + 1];
    if (following) {
      next = {
        text: slideWords(following.slide),
        label: label(p, following.group.name),
        notes: following.slide.notes,
        presentation: p,
        entry: following,
        after: seq[ref.index + 2],
      };
    } else if (s.settings.advanceAcrossItems) {
      const item = adjacentPlaylistItem(s, ref.playlistItemId, 1);
      const np = item && s.presentations[item.presentationId];
      const npSeq = np ? getSequence(np) : [];
      const first = npSeq[0];
      if (np && first)
        next = {
          text: slideWords(first.slide),
          label: label(np, first.group.name),
          notes: first.slide.notes,
          presentation: np,
          entry: first,
          after: npSeq[1],
        };
    }
  }

  const message = findMessage(s.messages, s.live.messageId);
  const showCredit = p?.showCopyright && ref && (ref.index === 0 || ref.index === seq.length - 1);
  const slide =
    p && entry && ref
      ? {
          // Every Bible passage goes live as the same presentation: its copy's time tells them apart,
          // so a new passage comes in with its transition even at the same verse number.
          key: p.id === BIBLE_LIVE_ID ? `${p.id}:${p.updatedAt}:${ref.index}` : slideKey(p.id, seq, ref.index),
          text: shownText(p, entry, theme, next?.entry),
          caption: entry.slide.caption,
          footer: showCredit ? copyrightLine(p, s.settings) : undefined,
          theme,
          background: entry.slide.background,
          picture: entry.slide.source?.picture,
        }
      : null;
  // Media from the media bin replaces slide backgrounds; so does a camera, which shows underneath.
  const loops = (id: string) => (s.media.find((m) => m.id === id)?.playback ?? 'loop') === 'loop';
  // Theme and slide background videos loop unless the video says otherwise.
  const withLoop = (bg: FrameBackground | null): FrameBackground | null => (bg?.kind === 'media' ? { ...bg, loop: loops(bg.mediaId) } : bg);
  const background: FrameBackground | null = s.live.mediaId
    ? {
        key: mediaKey(s.live),
        kind: 'media',
        mediaId: s.live.mediaId,
        paused: s.live.mediaPaused,
        live: true,
        loop: loops(s.live.mediaId),
        seek: s.live.mediaSeek,
        // A countdown's sound fades away as it ends (src/countdowns.ts).
        ...(s.media.find((m) => m.id === s.live.mediaId)?.countdown && countdownFade(s.settings).videos
          ? { fadeOut: countdownFade(s.settings).seconds }
          : {}),
      }
    : slide && entry && !s.live.videoInput
      ? withLoop(toFrameBackground(entry.slide.background ?? theme.background))
      : null;
  // A theme set to keep its background puts it over the media, which plays on underneath.
  const cover =
    s.live.mediaId && slide && entry && theme?.keepBackground
      ? withLoop(toFrameBackground(entry.slide.background ?? theme.background))
      : null;

  // The Announcements layer: its own slide, theme and background, over the slides.
  const aRef = s.live.announcement;
  const ap = aRef ? s.presentations[aRef.presentationId] : undefined;
  const aSeq = ap ? getSequence(ap) : [];
  const aEntry = aRef ? aSeq[aRef.index] : undefined;
  const aTheme = ap && aEntry ? slideTheme(resolveTheme(s, ap), ap, aEntry.slide) : undefined;
  const announcement =
    ap && aEntry && aTheme && aRef
      ? {
          key: slideKey(ap.id, aSeq, aRef.index),
          text: shownText(ap, aEntry, aTheme, aSeq[aRef.index + 1]),
          caption: aEntry.slide.caption,
          theme: aTheme,
          background: withLoop(toFrameBackground(aEntry.slide.background ?? aTheme.background)),
          picture: aEntry.slide.source?.picture,
        }
      : null;

  // Show Slide on Stage Screens Only: the stage shows that slide (and the one after it) instead.
  const sRef = s.live.stageSlide;
  const sp = sRef ? s.presentations[sRef.presentationId] : undefined;
  const sSeq = sp ? getSequence(sp) : [];
  const sEntry = sRef ? sSeq[sRef.index] : undefined;
  const sNext = sRef ? sSeq[sRef.index + 1] : undefined;
  const sAfter = sRef ? sSeq[sRef.index + 2] : undefined;
  // As the audience sees the slide, Linked Text and all: `after` is the slide after it.
  const picture = (q: Presentation, e: SequenceEntry | undefined, after: SequenceEntry | undefined): SlidePicture | null => {
    if (!e) return null;
    const theme = slideTheme(resolveTheme(s, q), q, e.slide);
    return {
      text: shownText(q, e, theme, after),
      caption: e.slide.caption,
      theme,
      background: e.slide.background,
      media: e.slide.media,
      picture: e.slide.source?.picture,
    };
  };
  const stage =
    sp && sEntry
      ? {
          title: sp.title,
          current: slideWords(sEntry.slide),
          currentLabel: label(sp, sEntry.group.name),
          next: sNext ? slideWords(sNext.slide) : null,
          nextLabel: sNext ? label(sp, sNext.group.name) : null,
          notes: sEntry.slide.notes ?? null,
          nextNotes: sNext?.slide.notes ?? null,
          currentSlide: picture(sp, sEntry, sNext),
          nextSlide: picture(sp, sNext, sAfter),
        }
      : {
          title: p?.title ?? null,
          current: entry ? slideWords(entry.slide) : null,
          currentLabel: p && entry ? label(p, entry.group.name) : null,
          next: next?.text ?? null,
          nextLabel: next?.label ?? null,
          notes: entry?.slide.notes ?? null,
          nextNotes: next?.notes ?? null,
          currentSlide: p ? picture(p, entry, next?.entry) : null,
          nextSlide: next ? picture(next.presentation, next.entry, next.after) : null,
        };

  const fadeMs = s.settings.lookFadeMs ?? 1000;
  const looks = Object.fromEntries(
    s.screens.screens.filter((sc) => sc.kind === 'audience').map((sc) => [sc.id, screenLook(s.liveLook, sc.id, s.themes, fadeMs)]),
  );
  const stageLayouts = Object.fromEntries(
    s.screens.screens.filter((sc) => sc.kind === 'stage').map((sc) => [sc.id, layoutFor(sc, s.stageLayouts)]),
  );

  return {
    slide,
    background,
    cover,
    message: message ? { key: message.id, text: message.text } : null,
    announcement,
    videoInput: s.live.videoInput ? { deviceId: s.live.videoInput.deviceId } : null,
    logoMediaId: s.live.logo ? (s.settings.logoMediaId ?? null) : null,
    transition: effectiveTransition(s.settings, p, entry?.slide),
    mediaTransition: mediaTransitionOf(s.settings),
    announcementTransition: effectiveTransition(s.settings, ap, aEntry?.slide),
    fadeMs: transitionDuration(s.settings.transition),
    fonts: s.fonts,
    screens: s.screens,
    screenTools: s.screenTools,
    timer: s.timer,
    stage: { ...stage, message: s.live.stageMessage },
    looks,
    stageLayouts,
  };
}
