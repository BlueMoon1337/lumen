import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type SyntheticEvent,
} from 'react';
import { screenPlace, shownTimer, shownVideoClock, useNow } from '../clock';
import { countdownVolume } from '../countdowns';
import { useFontsVersion } from '../fonts';
import { liveVideoElement, seekTo } from '../liveVideo';
import { parseRich, plainText } from '../richText';
import { anew, loadMedia, useMedia, type LoadedMedia } from '../media';
import { every } from '../steadyTimer';
import { backdropOf, toFrameBackground } from '../theme';
import { DEFAULT_TRANSITION, directionOf, easingCss } from '../transitions';
import { maskClip } from '../looks';
import { THUMBNAIL_WIDTHS, useSmallCopy, useThumbnail, type ThumbnailSize } from '../thumbnails';
import type {
  FrameBackground,
  OutputFrame,
  ScreenLook,
  SlideTransition,
  TextScaling,
  Theme,
  ThemeBackground,
  ThemeTextBox,
} from '../types';
import { formatClock, formatDuration } from '../util';
import { capitalizationOf, linesFill, LINES_PADDING_EM, scrollPxPerSecond, shapeText, textShadowCss, ticks } from '../textEffects';
import { Video } from './Video';

export const CANVAS_W = 1920;
export const CANVAS_H = 1080;

/** Where a picture shown whole (a GIF) goes on the canvas: as large as fits, in the middle. */
export function wholePlace(width: number, height: number) {
  const scale = Math.min(CANVAS_W / width, CANVAS_H / height);
  const [w, h] = [width * scale, height * scale];
  return { x: (CANVAS_W - w) / 2, y: (CANVAS_H - h) / 2, w, h };
}

/** How much smaller than it's laid out what's on a canvas is shown (a slide on a stage layout: by both). */
const Zoom = createContext(1);

/**
 * Lays out children on a 1920x1080 canvas and scales it to fit the parent,
 * so thumbnails, monitors and outputs all wrap text identically.
 */
export function ScaledCanvas({
  children,
  className = '',
  width = CANVAS_W,
  height = CANVAS_H,
}: {
  children: ReactNode;
  className?: string;
  /** A canvas of another size (a stage layout's). */
  width?: number;
  height?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const zoom = useContext(Zoom) * scale;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setScale(Math.min(el.clientWidth / width, el.clientHeight / height));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width, height]);
  return (
    <div ref={ref} className={`scaled-canvas ${className}`}>
      <div className="canvas" style={{ width, height, transform: `translate(-50%, -50%) scale(${scale})` }}>
        {scale > 0 && <Zoom.Provider value={zoom}>{children}</Zoom.Provider>}
      </div>
    </div>
  );
}

/** What's been measured of texts in their boxes: the largest size found to fit, and the smallest found not to. */
const fitCache = new Map<string, { fits: number; fails: number }>();

/** Everything a text's room in its box depends on, but for the size it's measured at. */
function fitKey(text: string, caption: string | undefined, t: Theme) {
  return JSON.stringify([
    text,
    caption,
    t.fontFamily,
    t.fontWeight,
    t.italic,
    capitalizationOf(t),
    t.lineHeight,
    t.outline,
    t.inset,
    !!t.boxColor,
    t.captionScale,
    t.letterSpacing,
    t.linesOnly,
  ]);
}

/**
 * Whether a text fits its box at a size, as `measure` says, asked only what isn't known yet: one
 * that fits at a size fits at any smaller one. Without it, each step of the size arrows measured it
 * all again. A null (it can't be told now) isn't kept.
 */
export function rememberedFit(key: string, measure: (px: number) => boolean | null) {
  let known = fitCache.get(key);
  if (!known) {
    // Kept small: every text measured while typing would otherwise stay for the whole session.
    if (fitCache.size > 4000) fitCache.clear();
    fitCache.set(key, (known = { fits: 0, fails: Infinity }));
  }
  const at = known;
  return (px: number) => {
    if (px <= at.fits) return true;
    if (px >= at.fails) return false;
    const fits = measure(px);
    if (fits !== null) at[fits ? 'fits' : 'fails'] = px;
    return !!fits;
  };
}

/** Largest font size the box takes when scaling text up (or up or down) to fit. */
const MAX_FIT = 1000;

/** The size a text is shown at: the one set, or the largest that `fits` as its Scaling has it. */
export function scaledSize(size: number, scaling: TextScaling, fits: (px: number) => boolean): number {
  if (scaling === 'none') return size;
  // The largest size from lo (which fits) up to hi that fits.
  const largest = (lo: number, hi: number) => {
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (fits(mid)) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  if (fits(size)) return scaling === 'down' ? size : largest(size, MAX_FIT);
  return scaling === 'up' ? size : largest(8, size);
}

/** Output screens scroll Scrolling text; thumbnails and the editor show it still. */
export const ScrollingText = createContext(false);

/** The screen's color, which is at the sides of a GIF that isn't 16:9. */
const ScreenColor = createContext('#000');

/** The timers a linked text box's clock and countdowns show (Linked Text). */
export const LinkedTimers = createContext<Pick<OutputFrame, 'timer' | 'videoClock'> | null>(null);

/**
 * The text box. Text shrunk or grown to fit isn't cut at its edges: with close line spacing, the
 * last line's descenders (g, y, p) and the first line's accents reach a little past the lines, and
 * were cut off. Scrolling text, and text that isn't made smaller when there's too much, stay in the box.
 */
export function slideBoxStyle(theme: Theme, scrolling = false): CSSProperties {
  const { inset } = theme;
  const scaling = theme.scaling ?? 'down';
  const fitted = !scrolling && (scaling === 'down' || scaling === 'fit');
  return {
    overflow: fitted ? 'visible' : 'hidden',
    top: `${inset.top}%`,
    right: `${inset.right}%`,
    bottom: `${inset.bottom}%`,
    left: `${inset.left}%`,
    justifyContent: { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[theme.verticalAlign],
    background: theme.boxColor || undefined,
    padding: theme.boxColor ? '24px 48px' : 0,
  };
}

export function slideTextStyle(theme: Theme, size: number): CSSProperties {
  // Half of the outline is under the words, whose lines (underlined, struck through) are in the words' color.
  const outline = theme.outline
    ? {
        WebkitTextStroke: `${theme.outline}px ${theme.outlineColor}`,
        // Only with an outline: on a Mac, words drawn after a stroke that isn't there have no shadow.
        paintOrder: 'stroke fill',
        textDecorationColor: theme.color,
        '--words': theme.color,
      }
    : {};
  return {
    fontSize: size,
    fontFamily: theme.fontFamily,
    fontWeight: theme.fontWeight,
    fontStyle: theme.italic ? 'italic' : 'normal',
    color: theme.color,
    textAlign: theme.textAlign,
    textTransform: TEXT_TRANSFORMS[capitalizationOf(theme)],
    fontVariantCaps: capitalizationOf(theme) === 'smallCaps' ? 'small-caps' : undefined,
    letterSpacing: theme.letterSpacing ? `${theme.letterSpacing}px` : undefined,
    textDecorationLine: [theme.underline && 'underline', theme.strike && 'line-through'].filter(Boolean).join(' ') || undefined,
    lineHeight: theme.lineHeight,
    textShadow: textShadowCss(theme),
    ...outline,
  };
}

const TEXT_TRANSFORMS = { none: 'none', upper: 'uppercase', smallCaps: 'none', title: 'capitalize', lower: 'lowercase' } as const;

/** The theme a caption box draws with: the box's own position and type, the rest from the main text. */
export function captionBoxTheme(theme: Theme, box: ThemeTextBox): Theme {
  return {
    ...theme,
    inset: box.inset,
    textAlign: box.textAlign,
    verticalAlign: box.verticalAlign,
    fontSize: box.fontSize,
    fontFamily: box.fontFamily ?? theme.fontFamily,
    fontWeight: box.fontWeight ?? theme.fontWeight,
    color: box.color ?? theme.color,
    uppercase: box.uppercase ?? theme.uppercase,
    capitalization: box.uppercase === undefined ? theme.capitalization : box.uppercase ? 'upper' : 'none',
    italic: box.italic ?? theme.italic,
    boxColor: '',
    captionBox: undefined,
    // The caption is the caption: not a list, scrolling, or linked to something else.
    list: false,
    lineTransform: 'none',
    scrolling: false,
    linked: false,
  };
}

/** A slide's words with their bold, italic and underlined parts (src/richText.ts). */
export function RichText({ text }: { text: string }) {
  if (!text.includes('<')) return <>{text}</>;
  return (
    <>
      {parseRich(text).map((r, k) =>
        r.b || r.i || r.u ? (
          <span
            key={k}
            style={{
              fontWeight: r.b ? 'bolder' : undefined,
              fontStyle: r.i ? 'italic' : undefined,
              textDecorationLine: r.u ? 'underline' : undefined,
              textDecorationColor: r.u ? 'var(--words, currentcolor)' : undefined,
            }}
          >
            {r.text}
          </span>
        ) : (
          r.text
        ),
      )}
    </>
  );
}

/**
 * A slide's text in its theme. The caption sits under the text, or in the theme's
 * own caption box (a Bible template's Reference box), each shrinking to fit. An imported
 * PowerPoint or Keynote slide is its picture instead.
 */
export function SlideText({ picture, ...words }: TextProps & { picture?: string }) {
  const { text, caption, theme, onSize } = words;
  if (picture) return <SlideImage mediaId={picture} />;
  // Linked Text showing a clock or a countdown: the words tick.
  if (ticks(theme, text)) return <TickingText {...words} />;
  if (!theme.captionBox) return <FittedText {...words} />;
  return (
    <>
      <FittedText text={text} theme={theme} onSize={onSize} />
      {caption && <FittedText text={caption} theme={captionBoxTheme(theme, theme.captionBox)} />}
    </>
  );
}

interface TextProps {
  text: string;
  caption?: string;
  theme: Theme;
  /** Told the size the text is shown at, now and whenever it changes: words typed over it have the same. */
  onSize?: (px: number) => void;
}

function TickingText({ text, theme, ...rest }: TextProps) {
  const now = useNow(500);
  const timers = useContext(LinkedTimers);
  return <SlideText text={resolveTokens(text, timers?.timer, now, timers?.videoClock)} theme={{ ...theme, linked: false }} {...rest} />;
}

let endsCount: boolean | undefined;

/**
 * Whether the room Lines Only's fill takes after a wrapped line's last word counts when the web view breaks
 * lines. Not in Chromium (so not on Windows): the fill stuck out of the box, and the words shrank to fit it.
 */
function lineEndsCount(): boolean {
  if (endsCount === undefined) {
    const box = document.createElement('div');
    box.style.cssText = 'position: absolute; width: 55px; font-size: 1px';
    // With the padding at both ends, two of these take 60 pixels.
    const piece = '<i style="display: inline-block; width: 20px"></i><wbr>';
    box.innerHTML = `<span class="slide-lines" style="padding: 0 10px">${piece.repeat(3)}</span>`;
    document.body.append(box);
    endsCount = box.firstElementChild!.getClientRects().length === 3;
    box.remove();
  }
  return endsCount;
}

/** Text in a theme's box, at the theme's font size, or scaled to fit the box (Scaling), or scrolling by (Scrolling). */
function FittedText({ text: words, caption, theme, onSize }: TextProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  // Line Transform and List change the words shown.
  const text = shapeText(words, theme);
  const scroll = useContext(ScrollingText) && !!theme.scrolling;
  // Re-measure once fonts finish loading; until then the fallback font was measured.
  const fontsVersion = useFontsVersion();
  const key = box && `${fitKey(text, caption, theme)}|${box.w}x${box.h}|${fontsVersion}|${scroll}`;
  const [size, setSize] = useState(theme.fontSize);

  // The box is sized by the theme's insets on the fixed canvas, so it only
  // changes when the surrounding layout does (e.g. the stage message row).
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () =>
      setBox((prev) => (prev?.w === el.clientWidth && prev.h === el.clientHeight ? prev : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Scrolling text goes past the box at its own size.
  const scaling = scroll ? 'none' : (theme.scaling ?? 'down');
  useLayoutEffect(() => {
    const el = boxRef.current;
    const content = contentRef.current;
    if (!key || !el || !content) return;
    let room: { w: number; h: number; hidden: boolean } | undefined;
    const fits = rememberedFit(key, (px) => {
      if (!room) {
        const cs = getComputedStyle(el);
        const [w, h] = [el.clientWidth, el.clientHeight];
        room = {
          w: w - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
          h: h - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom),
          hidden: !w,
        };
      }
      if (room.hidden) return null;
      content.style.fontSize = `${px}px`;
      return content.scrollHeight <= room.h + 1 && content.scrollWidth <= room.w + 1;
    });
    const best = scaledSize(theme.fontSize, scaling, fits);
    // Hidden (Show while editing): there was nothing to measure; it fits again when it's shown.
    if (room?.hidden) return;
    if (room) content.style.fontSize = `${best}px`;
    setSize(best);
    onSize?.(best);
  }, [key, theme.fontSize, scaling, onSize]);

  // Scrolling: from just past one edge of the box to just past the other, at its speed.
  const direction = theme.scrollDirection ?? 'left';
  const across = direction === 'left' || direction === 'right';
  const [run, setRun] = useState<{ from: number; to: number; seconds: number } | null>(null);
  useLayoutEffect(() => {
    const boxEl = boxRef.current;
    const content = contentRef.current;
    if (!scroll || !boxEl || !content) return setRun(null);
    const cs = getComputedStyle(boxEl);
    const room = across
      ? boxEl.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
      : boxEl.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const length = across ? content.offsetWidth : content.offsetHeight;
    const forward = direction === 'left' || direction === 'up';
    const seconds = Math.max(0.5, (room + length) / scrollPxPerSecond(theme));
    setRun((prev) => {
      const next = { from: forward ? room : -length, to: forward ? -length : room, seconds };
      return prev && prev.from === next.from && prev.to === next.to && prev.seconds === next.seconds ? prev : next;
    });
  }, [scroll, key, size, direction, across, theme]);

  const lines = linesFill(theme);
  // The space a wrapped line ends in would be filled too, wider on that side than the other. So it goes, unless
  // there are spaces that count: an indent, or two together.
  const spaced = !!lines && /\s[\t ]|\t|^ | $/m.test(plainText(text));
  // Where the web view leaves out the room at a line's end, the box keeps it free instead.
  const room = lines && !lineEndsCount() ? LINES_PADDING_EM : 0;
  const rich = <RichText text={text} />;
  const boxStyle = slideBoxStyle(theme, scroll);
  const contentStyle = slideTextStyle(theme, size);
  if (scroll) {
    // Across: each line stays whole, and the lines go by together. Up or down: from the top.
    if (across) Object.assign(contentStyle, { width: 'max-content', alignSelf: 'flex-start' });
    else boxStyle.justifyContent = 'flex-start';
    Object.assign(contentStyle, {
      visibility: run ? undefined : 'hidden',
      '--scroll-from': `${run?.from ?? 0}px`,
      '--scroll-to': `${run?.to ?? 0}px`,
      animation: run
        ? `${across ? 'lumen-scroll-x' : 'lumen-scroll-y'} ${run.seconds}s linear 0s ${theme.scrollRepeat === false ? 1 : 'infinite'} both`
        : undefined,
    });
  }

  return (
    <div ref={boxRef} className="slide-box" style={boxStyle}>
      <div ref={contentRef} className="slide-content" style={contentStyle}>
        <div className="slide-text" style={room ? { padding: `0 ${room}em` } : undefined}>
          {lines ? (
            <span
              className="slide-lines"
              style={{
                background: lines,
                padding: `0 ${LINES_PADDING_EM}em`,
                margin: room ? `0 -${room}em` : undefined,
                whiteSpace: spaced ? undefined : 'pre-line',
              }}
            >
              {rich}
            </span>
          ) : (
            rich
          )}
        </div>
        {caption && (
          <div className="slide-caption" style={{ fontSize: `${theme.captionScale}em` }}>
            {caption}
          </div>
        )}
      </div>
    </div>
  );
}

/** Colors the sides of a picture shown whole, and not what's behind the picture, which can have clear parts. */
function sidesOf(width: number, height: number, color: string) {
  const { x, y } = wholePlace(width, height);
  if (!(x > 0) && !(y > 0)) return undefined;
  // Reaching just under its edges, so nothing shows between.
  const [across, side, far] = x > 0 ? ['to right', x + 1, CANVAS_W - x - 1] : ['to bottom', y + 1, CANVAS_H - y - 1];
  return `linear-gradient(${across}, ${color} ${side}px, transparent ${side}px ${far}px, ${color} ${far}px)`;
}

/**
 * Whether pictures in here may be small copies of their files, as long as they're shown no larger than those
 * are: in a slide's thumbnail, and the operator's preview. A web view may decode a file at its full size
 * however small it's shown, and a photo takes some 50 MB that way.
 */
export const SmallCopies = createContext(false);

/**
 * A picture that can't be shown (its file damaged, or in a format this computer can't read) leaves its place
 * empty: the web view's sign for a broken picture is nothing for the congregation to see.
 */
const hideBroken = {
  onLoad: (e: SyntheticEvent<HTMLImageElement>) => void (e.currentTarget.style.visibility = ''),
  onError: (e: SyntheticEvent<HTMLImageElement>) => void (e.currentTarget.style.visibility = 'hidden'),
};

/** An image, or an imported slide's picture. */
function Picture({ mediaId, media, className }: { mediaId: string; media: LoadedMedia; className: string }) {
  const width = useContext(Zoom) * CANVAS_W * window.devicePixelRatio;
  const small = useContext(SmallCopies) && width <= THUMBNAIL_WIDTHS.slide;
  const copy = useSmallCopy(small ? mediaId : null, media);
  const found = !small || copy === null ? media.url : copy?.url;
  // What it showed until then stays while the next is looked for.
  const shown = useRef(found);
  const instead = shown.current !== undefined && shown.current !== found;
  const url = found ?? shown.current;
  useEffect(() => void (shown.current = url), [url]);
  if (!url) return null;
  return (
    <img
      className={className}
      src={url}
      // Asked for as the small copy's maker does, so both draw from the file decoded once.
      crossOrigin={small ? 'anonymous' : undefined}
      // A small copy, once it's made, takes the file's place without a blink.
      decoding={instead && copy ? 'sync' : undefined}
      alt=""
      draggable={false}
      {...hideBroken}
    />
  );
}

/** How many pictures this window's screens have shown. */
let showings = 0;

/**
 * An image as big as the screen, cropped to its shape. A GIF is shown whole instead, with the
 * screen's color at its sides: it hides what's behind there too (the media it replaces, the slide
 * under an announcement), as a picture that fills the screen does. On the screens (`live`), one
 * that plays once plays each time it's shown.
 */
function ImageFill({ mediaId, media, live = false }: { mediaId: string; media: LoadedMedia; live?: boolean }) {
  const color = useContext(ScreenColor);
  const [size, setSize] = useState<[number, number] | null>(null);
  const [showing] = useState(() => ++showings);
  if (!media.whole) return <Picture mediaId={mediaId} media={media} className="media-fill" />;
  return (
    <img
      className="media-fill"
      style={{ objectFit: 'contain', background: size ? sidesOf(...size, color) : undefined }}
      src={live && media.stops ? anew(media.url, showing) : media.url}
      alt=""
      draggable={false}
      {...hideBroken}
      onLoad={(e) => {
        hideBroken.onLoad(e);
        setSize([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight]);
      }}
    />
  );
}

/** Seconds behind the live video at which a screen's copy starts further in, as it loads. */
const LATE = 0.5;
/** Seconds behind at which one that's playing catches up. Its picture stops for a moment as it does, so not for less. */
const FAR_BEHIND = 2;
/** The least time between two such catches (ms): a computer too slow to keep up would do nothing else. */
const CATCH_UP_EVERY = 10_000;

function MediaFill({
  mediaId,
  showing,
  muted,
  paused = false,
  loop = true,
  seek,
  fadeOut,
  live = false,
}: {
  mediaId: string;
  /** Its background's key: another one each time it's started. */
  showing: string;
  muted: boolean;
  paused?: boolean;
  loop?: boolean;
  seek?: { to: number; n: number };
  /**
   * On the Media layer: it starts where the live video is (a preview shown again after Edit, or a
   * screen turned on partway through it), and catches up when it falls behind.
   */
  live?: boolean;
  /** Seconds over which its sound fades away at the end (a countdown). */
  fadeOut?: number;
}) {
  const media = useMedia(mediaId);
  const video = useRef<HTMLVideoElement>(null);
  // On the Media layer, it goes to where the live video is by now. The operator window keeps its
  // time itself; the screens go by the clock they're sent.
  const clock = useContext(LinkedTimers)?.videoClock;
  const goWhereLive = (v: HTMLVideoElement, late: number) => {
    const place = liveVideoElement()?.currentTime ?? screenPlace(clock, showing, seek ?? { to: 0, n: 0 }, v.duration, loop);
    // Put at its very end, it would play again from the start.
    const at = Math.min(place, v.duration - 0.05);
    if (!(at - v.currentTime > late)) return false;
    v.currentTime = at;
    return true;
  };
  const started = useRef(false);
  const caughtUp = useRef(-Infinity);
  // Seeks made before this window showed the video don't apply to it.
  const seen = useRef(seek?.n);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (paused) v.pause();
    else void v.play().catch(() => {});
  }, [paused, media]);
  useEffect(() => {
    const v = video.current;
    if (!v || !seek || seek.n === seen.current) return;
    seen.current = seek.n;
    seekTo(v, seek.to, paused);
  }, [seek, media]);
  // A countdown's sound goes down with it over its last seconds.
  useEffect(() => {
    const v = video.current;
    // A muted copy (the screens, the preview) has no sound to fade: nothing to do every 50 ms.
    if (!v || !fadeOut || muted) return;
    const stop = every(50, () => {
      if (Number.isFinite(v.duration) && v.duration > 0) v.volume = countdownVolume(v.duration - v.currentTime, fadeOut);
    });
    return () => {
      stop();
      v.volume = 1;
    };
  }, [fadeOut, media, muted]);
  if (!media) return null;
  return media.isVideo ? (
    <Video
      ref={video}
      className="media-fill"
      src={media.url}
      autoPlay={!paused}
      loop={loop}
      muted={muted}
      playsInline
      onLoadedMetadata={(e) => {
        started.current = false;
        if (live) goWhereLive(e.currentTarget, liveVideoElement() ? 0 : LATE);
      }}
      // Slow to start, or held up since (a busy computer). A loop only as it starts: later on, a jump
      // would show more than being behind does.
      onPlaying={(e) => {
        const first = !started.current;
        started.current = true;
        if (!live || (loop && !first) || performance.now() - caughtUp.current < CATCH_UP_EVERY) return;
        if (goWhereLive(e.currentTarget, FAR_BEHIND)) caughtUp.current = performance.now();
      }}
    />
  ) : (
    <ImageFill mediaId={mediaId} media={media} live />
  );
}

/**
 * A camera or capture card, live. Each window opens it for itself (a stream can't be sent
 * between windows); it's closed again when the layer goes.
 */
export function CameraFill({ deviceId }: { deviceId: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let alive = true;
    navigator.mediaDevices
      ?.getUserMedia({ video: { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then((s) => {
        if (!alive) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        if (ref.current) ref.current.srcObject = s;
      })
      .catch(() => {});
    return () => {
      alive = false;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [deviceId]);
  return <Video ref={ref} className="media-fill" autoPlay muted playsInline />;
}

export function BackgroundFill({ bg, muted = true }: { bg: FrameBackground; muted?: boolean }) {
  switch (bg.kind) {
    case 'color':
      return <div className="fill" style={{ background: bg.color }} />;
    case 'gradient':
      return <div className="fill" style={{ background: `linear-gradient(135deg, ${bg.color}, ${bg.color2})` }} />;
    case 'media':
      return (
        <MediaFill
          mediaId={bg.mediaId}
          showing={bg.key}
          muted={muted}
          paused={bg.paused}
          loop={bg.loop ?? true}
          seek={bg.seek}
          fadeOut={bg.fadeOut}
          live={!!bg.live}
        />
      );
  }
}

interface Layer {
  id: number;
  key: string | null;
  node: ReactNode;
  leaving: boolean;
  /** The animation classes, length and easing, fixed when the layer arrives or starts leaving so later changes don't restart it. */
  effect: string;
  duration: number;
  easing: string;
  /** Milliseconds before it starts (an incoming item waiting for the old one to go). */
  delay?: number;
  /** When it came in (performance.now()), to tell a change made before its transition finished. */
  born?: number;
}

let layerSeq = 0;

/** A layer's classes for a transition: "tr-in tr-push dir-left", and so on. */
function effectClass(t: Pick<SlideTransition, 'kind' | 'direction'>, phase: 'in' | 'out') {
  return `tr-${phase} tr-${t.kind} dir-${directionOf(t) ?? 'none'}`;
}

/**
 * Transitions between children whenever `itemKey` changes, with the effect the incoming
 * item brings (a dissolve, a push, a wipe…). "over" keeps the old content still underneath
 * while the new arrives, which avoids a dip to black between backgrounds. "sequence" lets the
 * old one go before the new one comes (each in half the time), so the two never overlap.
 * Stepping on before a "cross" transition has finished (going through slides quickly) clears
 * what's still moving, so the new item comes in alone rather than over two or three others.
 */
export function Transition({
  itemKey,
  duration,
  effect = DISSOLVE,
  mode = 'cross',
  still = false,
  children,
}: {
  itemKey: string | null;
  duration: number;
  effect?: Pick<SlideTransition, 'kind' | 'direction' | 'easing'>;
  mode?: 'cross' | 'over' | 'sequence';
  /** What's there when it appears is simply there, without coming in. */
  still?: boolean;
  children: ReactNode;
}) {
  const ms = effect.kind === 'cut' ? 0 : duration;
  const easing = easingCss(effect);
  const [layers, setLayers] = useState<Layer[]>(() => [
    { id: layerSeq++, key: itemKey, node: children, leaving: false, effect: still ? '' : effectClass(effect, 'in'), duration: ms, easing },
  ]);
  const [shownKey, setShownKey] = useState(itemKey);
  const lastChildren = useRef(children);

  if (itemKey !== shownKey) {
    const outgoing = lastChildren.current;
    // Clearing (nothing comes in) fades out, as kinds that keep the old picture still while the new
    // one arrives would otherwise leave it up and then drop it. Arriving from nothing, a Reveal (which
    // only moves the old picture) fades in.
    const fade = { kind: 'dissolve' } as const;
    const out =
      itemKey === null && effect.kind !== 'cut'
        ? effectClass(fade, 'out')
        : mode === 'over' && effect.kind === 'dissolve'
          ? 'tr-hold'
          : effectClass(effect, 'out');
    const into = shownKey === null && effect.kind === 'reveal' ? effectClass(fade, 'in') : effectClass(effect, 'in');
    // One item replacing another in sequence: out in the first half, in during the second.
    const half = mode === 'sequence' && shownKey !== null && itemKey !== null ? ms / 2 : 0;
    setShownKey(itemKey);
    setLayers((prev) => {
      const now = performance.now();
      const incoming: Layer = {
        id: layerSeq++,
        key: itemKey,
        node: null,
        leaving: false,
        effect: into,
        duration: half || ms,
        easing,
        delay: half,
        born: now,
      };
      const current = prev.find((l) => !l.leaving);
      if (mode === 'cross' && ms > 0 && current?.born !== undefined && now - current.born < ms) return [incoming];
      return [
        ...prev
          .filter((l) => l.key !== itemKey)
          .map((l) => (l.leaving ? l : { ...l, node: outgoing, leaving: true, effect: out, duration: half || ms, easing, delay: 0 })),
        incoming,
      ];
    });
  }

  useEffect(() => {
    lastChildren.current = children;
  });

  const leaving = layers.filter((l) => l.leaving);
  const longest = Math.max(0, ...leaving.map((l) => l.duration));
  useEffect(() => {
    if (!leaving.length) return;
    const t = setTimeout(() => setLayers((prev) => prev.filter((l) => !l.leaving)), longest + 50);
    return () => clearTimeout(t);
  }, [leaving.length, layers, longest]);

  // The group keeps its layers' stacking (Reveal puts the old slide on top) to itself.
  return (
    <div className="tr-group">
      {layers.map((l) => (
        <div
          key={l.id}
          className={`layer ${l.effect}`}
          style={{
            animationDuration: `${l.duration}ms`,
            animationTimingFunction: l.easing,
            animationDelay: l.delay ? `${l.delay}ms` : undefined,
          }}
        >
          {l.leaving ? l.node : children}
        </div>
      ))}
    </div>
  );
}

const DISSOLVE = { kind: 'dissolve' } as const;

export function resolveTokens(text: string, timer: OutputFrame['timer'] | undefined, now: number, videoClock?: OutputFrame['videoClock']) {
  return text
    .replace(/\{countdown\}/gi, () => formatDuration((timer && shownTimer(timer, now)) ?? 0))
    .replace(/\{clock\}/gi, () => formatClock(new Date(now)))
    .replace(/\{video\}/gi, () => formatDuration(shownVideoClock(videoClock, now) ?? 0));
}

function MessageBanner({ text, timer }: { text: string; timer: OutputFrame['timer'] }) {
  const now = useNow(500);
  return <div className="message-banner">{resolveTokens(text, timer, now)}</div>;
}

/**
 * The audience picture, layer by layer. Used by output windows and the operator's monitor.
 * `alphaKey` "fill" drops the background layers; "key" also draws what's left as a
 * white matte on black, for keying in a video switcher.
 */
export function OutputView({
  frame,
  muted = true,
  screenColor,
  alphaKey = 'off',
  look,
  still = false,
}: {
  frame: OutputFrame | null;
  muted?: boolean;
  screenColor?: string;
  alphaKey?: 'off' | 'fill' | 'key';
  /** The screen's part of the live look: layers it hides fade out, its theme dresses the slides, its mask crops. */
  look?: ScreenLook;
  /** What's up when it appears is simply there: its transitions play only for what changes after. */
  still?: boolean;
}) {
  // The slide layer changes the way the incoming slide says, and so does a background that
  // changes with it; backgrounds from the media bin use the media transition. Messages and
  // the logo fade.
  const slideFx = frame?.transition ?? DEFAULT_TRANSITION;
  const mediaFx = frame?.mediaTransition ?? DEFAULT_TRANSITION;
  const announcementFx = frame?.announcementTransition ?? DEFAULT_TRANSITION;
  const d = frame?.fadeMs ?? 400;
  const isLive = (bg: FrameBackground | null) => bg?.kind === 'media' && !!bg.live;
  const camera = frame?.videoInput?.deviceId ?? null;
  // A look's theme dresses the slides, and gives them its background unless they have their own.
  const lookTheme = look?.theme;
  const slideBackground =
    lookTheme && frame?.slide && !camera && !isLive(frame.background)
      ? toFrameBackground(frame.slide.background ?? lookTheme.background)
      : (frame?.background ?? null);
  const background = slideBackground;
  const show = look?.show;
  // Layers the look hides fade away (and keep playing underneath), so switching looks is smooth.
  const layer = (visible: boolean | undefined, node: ReactNode) =>
    look ? (
      <div className="look-layer" style={{ opacity: visible === false ? 0 : 1, transition: `opacity ${look.fadeMs}ms ease` }}>
        {node}
      </div>
    ) : (
      node
    );
  // The slide's Linked Text clock or countdown still ticks in the look's theme.
  const slideTheme = (t: Theme) => (lookTheme ? { ...lookTheme, linked: t.linked } : t);
  const last = useRef({ background, camera });
  // A background that changes because media or a camera came or went uses the media transition.
  const backgroundFx = isLive(background) || isLive(last.current.background) || camera !== last.current.camera ? mediaFx : slideFx;
  useEffect(() => {
    last.current = { background, camera };
  });
  const foreground = (
    <>
      {layer(
        show?.slide,
        <Transition still={still} itemKey={frame?.slide?.key ?? null} duration={slideFx.ms} effect={slideFx}>
          {frame?.slide && (
            <>
              <SlideText
                text={frame.slide.text}
                caption={frame.slide.caption}
                theme={slideTheme(frame.slide.theme)}
                picture={frame.slide.picture}
              />
              {frame.slide.footer && <div className="slide-footer">{frame.slide.footer}</div>}
            </>
          )}
        </Transition>,
      )}
      {layer(
        show?.announcements,
        <Transition still={still} itemKey={frame?.announcement?.key ?? null} duration={announcementFx.ms} effect={announcementFx}>
          {frame?.announcement && (
            <>
              {alphaKey === 'off' && frame.announcement.background && <BackgroundFill bg={frame.announcement.background} />}
              <SlideText
                text={frame.announcement.text}
                caption={frame.announcement.caption}
                theme={frame.announcement.theme}
                picture={frame.announcement.picture}
              />
            </>
          )}
        </Transition>,
      )}
      {layer(
        show?.messages,
        <Transition still={still} itemKey={frame?.message?.key ?? null} duration={d} mode="sequence">
          {frame?.message && <MessageBanner text={frame.message.text} timer={frame.timer} />}
        </Transition>,
      )}
      {layer(
        show?.logo,
        <Transition still={still} itemKey={frame?.logoMediaId ? `logo:${frame.logoMediaId}` : null} duration={d}>
          {frame?.logoMediaId && (
            <div className="fill logo-layer">
              {/* On black, whatever the screen's color. */}
              <ScreenColor.Provider value="#000">
                <BackgroundFill bg={{ key: '', kind: 'media', mediaId: frame.logoMediaId }} muted={muted} />
              </ScreenColor.Provider>
            </div>
          )}
        </Transition>,
      )}
    </>
  );
  const picture = (
    <>
      <div className="fill" style={{ background: alphaKey === 'off' ? (screenColor ?? '#000') : '#000' }} />
      {alphaKey === 'off' && (
        <>
          {layer(
            show?.videoInput,
            <Transition still={still} itemKey={camera} duration={mediaFx.ms} effect={mediaFx} mode="over">
              {camera && <CameraFill deviceId={camera} />}
            </Transition>,
          )}
          {/* Media from the media bin is the Media layer; any other background belongs to the slide. */}
          {layer(
            isLive(background) ? show?.media : show?.slide,
            <Transition still={still} itemKey={background?.key ?? null} duration={backgroundFx.ms} effect={backgroundFx} mode="over">
              {background && <BackgroundFill bg={background} muted={muted} />}
            </Transition>,
          )}
          {/* A theme that keeps its background over the media: the media plays on underneath. */}
          {layer(
            show?.slide,
            <Transition still={still} itemKey={frame?.cover?.key ?? null} duration={slideFx.ms} effect={slideFx} mode="over">
              {frame?.cover && <BackgroundFill bg={frame.cover} muted={muted} />}
            </Transition>,
          )}
        </>
      )}
      {alphaKey === 'key' ? <div className="fill key-matte">{foreground}</div> : foreground}
    </>
  );
  return (
    <ScaledCanvas className="output-view">
      <ScrollingText.Provider value>
        <LinkedTimers.Provider value={frame}>
          <ScreenColor.Provider value={screenColor ?? '#000'}>
            {/* Kept for None too (the whole screen), so a mask coming or going eases instead of rebuilding the picture. */}
            {look ? (
              <div className="look-mask" style={{ clipPath: maskClip(look.mask), transition: `clip-path ${look.fadeMs}ms ease` }}>
                {picture}
              </div>
            ) : (
              picture
            )}
          </ScreenColor.Provider>
        </LinkedTimers.Provider>
      </ScrollingText.Provider>
    </ScaledCanvas>
  );
}

/**
 * A static slide preview, used for thumbnails and theme swatches. A slide
 * with no background shows a checkerboard, as in ProPresenter, so it reads as
 * transparent over whatever media is playing. `sharp`: big, as on a stage screen,
 * so what's behind it is the image itself, or a frame of the video, not its thumbnail.
 */
export function SlidePreview({
  text,
  caption,
  theme,
  background,
  media,
  picture,
  sharp,
}: {
  text: string;
  caption?: string;
  theme: Theme;
  background?: ThemeBackground;
  /** The slide's media cue, shown behind it as it will be on screen. */
  media?: string;
  /** An imported slide's picture. */
  picture?: string;
  sharp?: boolean;
}) {
  const fill = backdropOf(theme, { background, media });
  const small = useContext(SmallCopies) || !sharp;
  const Still = small ? SlideStill : MediaStill;
  return (
    <SmallCopies.Provider value={small}>
      <ScaledCanvas>
        <div className={fill ? 'fill' : 'fill checker'} />
        {fill?.kind === 'media' ? <Still mediaId={fill.mediaId} /> : fill && <BackgroundFill bg={fill} />}
        <SlideText text={text} caption={caption} theme={theme} picture={picture} />
      </ScaledCanvas>
    </SmallCopies.Provider>
  );
}

/** An imported slide's picture, fitted to the slide. Drawn anew after an edit, the one there was stays until it's loaded. */
function SlideImage({ mediaId }: { mediaId: string }) {
  const media = useMedia(mediaId);
  const [last, setLast] = useState({ mediaId, media });
  useEffect(() => {
    let alive = true;
    // (Or found to be missing: then there's nothing to show.)
    void loadMedia(mediaId).then((m) => alive && setLast({ mediaId, media: m }));
    return () => {
      alive = false;
    };
  }, [mediaId, media]);
  const shown = media ? { mediaId, media } : last;
  return shown.media && <Picture mediaId={shown.mediaId} media={shown.media} className="media-fill slide-picture" />;
}

/** A still of an image or video (half a second in), for thumbnails: nothing plays. */
export function MediaStill({ mediaId }: { mediaId: string }) {
  const media = useMedia(mediaId);
  if (!media) return null;
  return media.isVideo ? (
    <Video className="media-fill" src={`${media.url}#t=0.5`} muted preload="metadata" playsInline />
  ) : (
    <ImageFill mediaId={mediaId} media={media} />
  );
}

/**
 * What's behind a slide in its thumbnail. A video is a small picture of it, made once: a video
 * player for each slide with one took a lot of memory (a song over a moving background has dozens)
 * and connections the live video needs.
 */
function SlideStill({ mediaId }: { mediaId: string }) {
  const media = useMedia(mediaId);
  return media?.isVideo ? <MediaThumb mediaId={mediaId} size="slide" className="media-fill" /> : <MediaStill mediaId={mediaId} />;
}

/** A small picture of a GIF is whole too, as the screens show it. */
export const wholeStyle = (media: LoadedMedia): CSSProperties | undefined => (media.whole ? { objectFit: 'contain' } : undefined);

/** A small picture of an image or video; the file itself when one can't be made. */
export function MediaThumb({ mediaId, size, className }: { mediaId: string; size?: ThumbnailSize; className?: string }) {
  const media = useMedia(mediaId);
  const thumb = useThumbnail(mediaId, media, size);
  if (!media || thumb === undefined) return null;
  if (!thumb && media.isVideo) return <Video className={className} src={`${media.url}#t=0.5`} muted preload="metadata" playsInline />;
  return <img className={className} style={wholeStyle(media)} src={thumb?.url ?? media.url} alt="" decoding="async" draggable={false} />;
}
