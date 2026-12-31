import { defaultThemes } from './seed';
import { linkedText } from './textEffects';
import type { FrameBackground, Presentation, SequenceEntry, Settings, Slide, TextStyle, Theme, ThemeBackground } from './types';

export function resolveTheme(s: { themes: Theme[]; settings: Settings }, p?: Presentation): Theme {
  return (
    s.themes.find((t) => t.id === p?.themeId) ?? s.themes.find((t) => t.id === s.settings.defaultThemeId) ?? s.themes[0] ?? defaultThemes[0]
  );
}

/** Theme, then presentation formatting, then slide formatting. Returns `theme` itself when nothing overrides it. */
export function applyStyles(theme: Theme, ...styles: (TextStyle | undefined)[]): Theme {
  let out = theme;
  for (const style of styles) {
    if (!style) continue;
    for (const [k, v] of Object.entries(style)) {
      if (v === undefined) continue;
      if (out === theme) out = { ...theme };
      (out as unknown as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

/** Themes with a style or a background over them, kept: the same two give the same theme, and what's drawn with it needn't be drawn again. */
const made = new WeakMap<Theme, WeakMap<TextStyle | ThemeBackground, Theme>>();
function kept<T extends TextStyle | ThemeBackground>(theme: Theme, over: T | undefined, make: (over: T) => Theme): Theme {
  if (!over) return theme;
  let from = made.get(theme);
  if (!from) made.set(theme, (from = new WeakMap()));
  let out = from.get(over);
  if (!out) from.set(over, (out = make(over)));
  return out;
}

/** Theme, then the presentation's background and formatting, then the slide's formatting. */
export function slideTheme(theme: Theme, p: Presentation | undefined, slide: Slide | undefined): Theme {
  let out = theme;
  for (const style of [p?.style, slide?.style]) out = kept(out, style, (over) => applyStyles(out, over));
  return kept(out, p?.background, (background) => ({ ...out, background }));
}

/**
 * The image or video a background shows. One that's a color now still names the picture it was
 * before, in case it's chosen again: that isn't shown, so nothing else goes by it.
 */
export const backgroundMedia = (bg: ThemeBackground | undefined) => (bg?.type === 'media' ? bg.mediaId : undefined);

/** A slide without media that's gone. One whose background it was goes back to its theme's; a color stays. */
export function withoutMedia(sl: Slide, gone: (mediaId: string) => boolean): Slide {
  const cue = !!sl.media && gone(sl.media);
  const bg = sl.background;
  const behind = !!bg?.mediaId && gone(bg.mediaId);
  if (!cue && !behind) return sl;
  return {
    ...sl,
    media: cue ? undefined : sl.media,
    background: !behind ? bg : bg.type === 'media' ? undefined : { ...bg, mediaId: undefined },
  };
}

export function toFrameBackground(bg: ThemeBackground): FrameBackground | null {
  switch (bg.type) {
    case 'color':
      return { key: `c:${bg.color}`, kind: 'color', color: bg.color };
    case 'gradient':
      return { key: `g:${bg.color}:${bg.color2}`, kind: 'gradient', color: bg.color, color2: bg.color2 };
    case 'media':
      return bg.mediaId ? { key: `m:${bg.mediaId}`, kind: 'media', mediaId: bg.mediaId } : null;
    default:
      return null;
  }
}

/** What's behind a slide's words: its media cue, or its background (its own or its theme's), which a theme that keeps it puts over the media. */
export function backdropOf(theme: Theme, slide: Pick<Slide, 'background' | 'media'>): FrameBackground | null {
  const own = toFrameBackground(slide.background ?? theme.background);
  if (!slide.media || (own && theme.keepBackground)) return own;
  return { key: `m:${slide.media}`, kind: 'media', mediaId: slide.media };
}

/** The words a slide's box shows: its own, or with Linked Text the clock, a countdown, the title… instead. */
export const shownText = (p: Presentation, e: SequenceEntry, theme: Theme, after: SequenceEntry | undefined): string =>
  theme.linked ? linkedText(theme.linkedTo, { title: p.title, group: e.group.name, next: after?.slide.text ?? '' }) : e.slide.text;

/** The credit line under a slide: with "Show on screen" turned on, the first and the last of a presentation's have it. */
export const footerOf = (p: Presentation, index: number, count: number, settings: Settings): string | undefined =>
  p.showCopyright && (index === 0 || index === count - 1) ? copyrightLine(p, settings) : undefined;

/** The CCLI-style credit line shown when a presentation has "Show on screen" turned on. */
export function copyrightLine(p: Presentation, settings: Settings): string {
  const credit = [p.title, p.author || p.artist].filter(Boolean).join(' — ');
  const rights = p.copyright || [p.year && `© ${p.year}`, p.publisher].filter(Boolean).join(' ');
  return [credit, rights, p.ccli && `CCLI Song # ${p.ccli}`, settings.ccliLicense && `CCLI License # ${settings.ccliLicense}`]
    .filter(Boolean)
    .join(' · ');
}

/** Readable label text on a group color. */
export function inkFor(hex: string): string {
  const m = hex.match(/^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
  if (!m) return '#fff';
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6 ? '#3a3a3a' : '#fff';
}
