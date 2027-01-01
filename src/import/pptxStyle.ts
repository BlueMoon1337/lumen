/**
 * The parts of a PowerPoint file (slides, layouts, masters, themes) with the files each refers to,
 * and what its shapes are drawn with: colors, fills, lines and shadows, and the theme's own styles
 * of those, which shapes and backgrounds name by number. See src/import/pptx.ts, which reads the
 * slides with these.
 */
import type { DeckArrow, DeckColor, DeckFill, DeckRecolor, DeckShadow, DeckShape, DeckStroke, DeckTile } from '../deck';
import { attrOf, child, children, element, local, numAttr, parseXml, path, type XmlElement } from './xml';

export const EMU_PER_PT = 12700;

export interface Part {
  path: string;
  xml: XmlElement;
  /** Relationship id → target path in the file. */
  rels: Map<string, string>;
  /** The first target of each kind of relationship ("slideLayout", "notesSlide"…). */
  relsByType: Map<string, string>;
}

const STYLE_LISTS = ['fillStyleLst', 'lnStyleLst', 'effectStyleLst', 'bgFillStyleLst'] as const;

export interface Theme {
  colors: Record<string, string>;
  majorFont: string;
  minorFont: string;
  /** Its fills, lines, effects and background fills, which a shape's style names by number. */
  styles: Partial<Record<(typeof STYLE_LISTS)[number], XmlElement[]>>;
  /** The file they're in, whose pictures they use. */
  part?: Part;
}

/** The files in a PowerPoint file, by name. */
export type Files = Pick<ReadonlyMap<string, Uint8Array>, 'get'>;

export interface Ctx {
  files: Files;
  /** Pixels per EMU. */
  scale: number;
  theme: Theme;
  clrMap: Record<string, string>;
  parts: Map<string, Part>;
  /** The fill of the group being read, for shapes filled "as the group" (grpFill). */
  groupFill?: DeckFill | null;
  /** Counts what can't be drawn on the slide being read. */
  undrawn?: { count: number };
  /** That slide's number. */
  number?: number;
  /** In SmartArt, the color of each shape's words (see wordColorsOf). */
  wordColors?: Map<string, XmlElement>;
}

const utf8 = new TextDecoder('utf-8');

function dirOf(p: string) {
  return p.slice(0, p.lastIndexOf('/') + 1);
}

/** "../media/image1.png" relative to "ppt/slides/" → "ppt/media/image1.png". */
function resolvePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = (dirOf(base) + target).split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.' && p !== '') out.push(p);
  }
  return out.join('/');
}

export function loadPart(ctx: Pick<Ctx, 'files' | 'parts'>, partPath: string | undefined): Part | undefined {
  if (!partPath) return undefined;
  const cached = ctx.parts.get(partPath);
  if (cached) return cached;
  const bytes = ctx.files.get(partPath);
  if (!bytes) return undefined;
  const relsPath = `${dirOf(partPath)}_rels/${partPath.slice(partPath.lastIndexOf('/') + 1)}.rels`;
  const rels = new Map<string, string>();
  const relsByType = new Map<string, string>();
  const relBytes = ctx.files.get(relsPath);
  if (relBytes) {
    for (const r of children(parseXml(utf8.decode(relBytes)), 'Relationship')) {
      if (r.attrs.TargetMode === 'External') continue;
      const target = resolvePath(partPath, r.attrs.Target ?? '');
      rels.set(r.attrs.Id, target);
      const type = (r.attrs.Type ?? '').replace(/^.*\//, '');
      if (!relsByType.has(type)) relsByType.set(type, target);
    }
  }
  const part = { path: partPath, xml: parseXml(utf8.decode(bytes)), rels, relsByType };
  ctx.parts.set(partPath, part);
  return part;
}

/** A master's theme, with what a slide or layout has of its own in place of it (`over`). */
export function themeOf(theme: Part | undefined, over?: Part): Theme {
  const from = [
    { part: over, xml: over?.xml },
    { part: theme, xml: child(theme?.xml, 'themeElements') },
  ];
  const section = (name: string) => {
    const found = from.find((f) => child(f.xml, name));
    return { part: found?.part, xml: child(found?.xml, name) };
  };
  const colors: Theme['colors'] = {};
  for (const c of section('clrScheme').xml?.children ?? []) {
    const v = c.children[0];
    if (v) colors[local(c.name)] = local(v.name) === 'sysClr' ? (v.attrs.lastClr ?? '000000') : (v.attrs.val ?? '000000');
  }
  const fonts = section('fontScheme').xml;
  const format = section('fmtScheme');
  return {
    colors,
    majorFont: path(fonts, 'majorFont', 'latin')?.attrs.typeface || 'Calibri Light',
    minorFont: path(fonts, 'minorFont', 'latin')?.attrs.typeface || 'Calibri',
    styles: Object.fromEntries(STYLE_LISTS.map((name) => [name, child(format.xml, name)?.children])),
    part: format.part,
  };
}

// ---- Colors -----------------------------------------------------------------------------------

type Triple = [number, number, number];

function hexToRgb(hex: string): Triple {
  const n = parseInt(hex.slice(0, 6).padEnd(6, '0'), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = (rgb: number[]) =>
  rgb
    .map((v) =>
      Math.round(Math.max(0, Math.min(255, v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');

function rgbToHsl([r, g, b]: Triple): Triple {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb([h, s, l]: Triple): Triple {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}

/** A color's part (0 to 255) as an amount of light (0 to 1), and back. */
const toLight = (c: number) => (c <= 10.31475 ? c / 3294.6 : ((c / 255 + 0.055) / 1.055) ** 2.4);
const fromLight = (v: number) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/** An xsd:boolean attribute, which may be written 1/0 or true/false. */
export const isOn = (v: string | undefined) => v === '1' || v === 'true';
export const isOff = (v: string | undefined) => v === '0' || v === 'false';

const PRESET_COLORS: Record<string, string> = {
  black: '000000',
  white: 'FFFFFF',
  red: 'FF0000',
  green: '008000',
  blue: '0000FF',
  yellow: 'FFFF00',
  gray: '808080',
  grey: '808080',
  silver: 'C0C0C0',
  ltGray: 'D3D3D3',
  dkGray: 'A9A9A9',
  orange: 'FFA500',
  purple: '800080',
  navy: '000080',
  maroon: '800000',
  gold: 'FFD700',
  cyan: '00FFFF',
  magenta: 'FF00FF',
};

/** One change a color element makes to its color: tint, shade, lumMod… */
function changed(rgb: Triple, name: string, val: number): Triple {
  // Less light or more, as PowerPoint reckons it: from the light a screen gives, not the color's numbers.
  if (name === 'shade') return rgb.map((c) => fromLight(toLight(c) * val)) as Triple;
  if (name === 'tint') return rgb.map((c) => fromLight(1 - (1 - toLight(c)) * val)) as Triple;
  // Presentations from PowerPoint 2003 and before put these around a shade, which then darkens the numbers.
  if (name === 'gamma') return rgb.map((c) => fromLight(c / 255)) as Triple;
  if (name === 'invGamma') return rgb.map((c) => 255 * toLight(c)) as Triple;
  if (name === 'gray') return rgb.map(() => 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) as Triple;
  if (name === 'inv') return rgb.map((c) => fromLight(1 - toLight(c))) as Triple;
  const part = /^(hue|sat|lum)(Mod|Off)?$/.exec(name === 'comp' ? 'hueOff' : name);
  if (!part) return rgb;
  const hsl = rgbToHsl(rgb);
  const k = ['hue', 'sat', 'lum'].indexOf(part[1]);
  // A hue is in 60,000ths of a degree, but a change of so much of it (hueMod) isn't.
  const by = name === 'comp' ? 0.5 : k === 0 && part[2] !== 'Mod' ? val / 216 : val;
  hsl[k] = part[2] === 'Mod' ? hsl[k] * by : part[2] === 'Off' ? hsl[k] + by : by;
  // Themes ask for three times the saturation and more. PowerPoint goes past the most there is, and
  // cuts off what each part of the color then has too much or too little.
  const most = hslToRgb([((hsl[0] % 1) + 1) % 1, Math.max(0, hsl[1]), Math.max(0, Math.min(1, hsl[2]))]);
  return most.map((c) => Math.max(0, Math.min(255, c))) as Triple;
}

/** A color element's color (srgbClr, schemeClr…) with its changes. `phClr` is the one a theme's style is used with. */
export function colorOf(ctx: Ctx, holder: XmlElement | undefined, phClr?: string): DeckColor | undefined {
  const el = holder?.children.find((c) => /^(srgbClr|schemeClr|sysClr|prstClr|scrgbClr|hslClr)$/.test(local(c.name)));
  if (!el) return undefined;
  const part = (k: string) => Math.min(1, Math.max(0, (numAttr(el, k) ?? 0) / 100000));
  let hex: string | undefined;
  switch (local(el.name)) {
    case 'srgbClr':
      hex = el.attrs.val;
      break;
    case 'sysClr':
      hex = el.attrs.lastClr ?? (el.attrs.val === 'window' ? 'FFFFFF' : '000000');
      break;
    case 'prstClr':
      hex = PRESET_COLORS[el.attrs.val] ?? '000000';
      break;
    case 'scrgbClr':
      hex = toHex([part('r'), part('g'), part('b')].map(fromLight));
      break;
    case 'hslClr':
      hex = toHex(hslToRgb([((((Number(el.attrs.hue) || 0) / 21600000) % 1) + 1) % 1, part('sat'), part('lum')]));
      break;
    default: {
      const v = el.attrs.val;
      hex = v === 'phClr' ? phClr : (ctx.theme.colors[ctx.clrMap[v] ?? v] ?? ctx.theme.colors[v]);
    }
  }
  if (!hex) return undefined;
  let rgb = hexToRgb(hex);
  let alpha = 1;
  for (const m of el.children) {
    const val = (numAttr(m, 'val') ?? 100000) / 100000;
    const name = local(m.name);
    if (name === 'alpha') alpha = val;
    else if (name === 'alphaMod') alpha *= val;
    else if (name === 'alphaOff') alpha += val;
    else rgb = changed(rgb, name, val);
  }
  return rgba(rgb, alpha);
}

const rgba = (rgb: number[], alpha: number): DeckColor => {
  const [r, g, b] = rgb.map((c) => Math.round(Math.max(0, Math.min(255, c))));
  return `rgba(${r}, ${g}, ${b}, ${Math.round(Math.max(0, Math.min(1, alpha)) * 1000) / 1000})`;
};

const numbersOf = (color: DeckColor) => color.match(/[\d.]+/g)!.map(Number);

/** The plain hex of a color element's color, for phClr. */
export function hexOf(ctx: Ctx, holder: XmlElement | undefined): string | undefined {
  const c = colorOf(ctx, holder);
  return c && toHex(numbersOf(c).slice(0, 3));
}

const mix = (a: DeckColor, b: DeckColor, t: number): DeckColor => {
  const [x, y] = [numbersOf(a), numbersOf(b)];
  const [r, g, bl, alpha] = x.map((v, i) => v + (y[i] - v) * t);
  return rgba([r, g, bl], alpha);
};

/** One color for a fill: a gradient's in the middle. None for a picture. */
export function plainColor(fill: DeckFill | null | undefined): DeckColor | undefined {
  if (fill?.kind === 'solid') return fill.color;
  if (fill?.kind !== 'gradient') return undefined;
  const after = fill.stops.findIndex((s) => s.pos >= 0.5);
  if (after <= 0) return fill.stops[after < 0 ? fill.stops.length - 1 : 0].color;
  const [a, b] = [fill.stops[after - 1], fill.stops[after]];
  return mix(a.color, b.color, (0.5 - a.pos) / (b.pos - a.pos || 1));
}

// ---- Fills ------------------------------------------------------------------------------------

type Stop = { pos: number; color: DeckColor };

/**
 * A gradient's colors, with those on the way from one to the next where PowerPoint mixes them
 * otherwise than a canvas. Two colors, or one that goes over into another and back, it mixes as light
 * (red and green make yellow, not brown), slowly at either end. Three or more it mixes as a canvas does.
 */
function mixed(stops: Stop[]): Stop[] {
  const [first, last] = [stops[0], stops[stops.length - 1]];
  const two = stops.length === 2 || (stops.length === 3 && first.color === last.color);
  if (!two || first.pos !== 0 || last.pos !== 1) return stops;
  const STEPS = 16;
  return stops.flatMap((to, i) => {
    if (!i || to.color === stops[i - 1].color) return [to];
    const from = stops[i - 1];
    const [a, b] = [numbersOf(from.color), numbersOf(to.color)];
    return Array.from({ length: STEPS }, (_, n): Stop => {
      const t = (n + 1) / STEPS;
      const share = t * t * (3 - 2 * t);
      const rgb = [0, 1, 2].map((k) => fromLight(toLight(a[k]) + (toLight(b[k]) - toLight(a[k])) * share));
      return { pos: from.pos + (to.pos - from.pos) * t, color: rgba(rgb, a[3] + (b[3] - a[3]) * share) };
    });
  });
}

/** A fill from an element holding one (spPr, bgPr…): undefined when it names none, null for noFill. */
export function fillOf(ctx: Ctx, part: Part | undefined, holder: XmlElement | undefined, phClr?: string): DeckFill | null | undefined {
  for (const c of holder?.children ?? []) {
    switch (local(c.name)) {
      case 'noFill':
        return null;
      case 'solidFill': {
        const color = colorOf(ctx, c, phClr);
        return color ? { kind: 'solid', color } : undefined;
      }
      case 'gradFill': {
        const stops = children(child(c, 'gsLst'), 'gs')
          .map((gs) => ({ pos: (numAttr(gs, 'pos') ?? 0) / 100000, color: colorOf(ctx, gs, phClr) ?? 'rgba(0, 0, 0, 1)' }))
          .sort((a, b) => a.pos - b.pos);
        if (!stops.length) return undefined;
        const [line, radial] = [child(c, 'lin'), child(c, 'path')];
        const from = child(radial, 'fillToRect');
        const at = (a: string, b: string) => (1 + (numAttr(from, a) ?? 0) / 100000 - (numAttr(from, b) ?? 0) / 100000) / 2;
        const center = { x: at('l', 'r'), y: at('t', 'b') };
        return {
          kind: 'gradient',
          angle: (numAttr(line, 'ang') ?? 0) / 60000,
          ...(isOn(line?.attrs.scaled) ? { scaled: true } : {}),
          radial: !!radial,
          ...(center.x !== 0.5 || center.y !== 0.5 ? { center } : {}),
          stops: mixed(stops),
        };
      }
      case 'blipFill': {
        const picture = pictureIn(ctx, part, c, phClr);
        if (!picture) return undefined;
        // One not said to be stretched is repeated, in its own size.
        const tile = child(c, 'tile') ?? (child(c, 'stretch') ? undefined : element('a:tile'));
        return { kind: 'image', ...picture, ...(tile ? { tile: tileOf(ctx, tile, picture.image) } : {}) };
      }
      case 'pattFill': {
        const ink = colorOf(ctx, child(c, 'fgClr'), phClr);
        const paper = colorOf(ctx, child(c, 'bgClr'), phClr);
        if (!ink) return undefined;
        // From where people sit, a fine pattern looks like its two colors mixed.
        const [, percent] = /^pct(\d+)$/.exec(c.attrs.prst) ?? [];
        const much = percent ? Number(percent) / 100 : /^(lt|dot|sm)/.test(c.attrs.prst) ? 0.25 : /^dk/.test(c.attrs.prst) ? 0.6 : 0.4;
        return { kind: 'solid', color: paper ? mix(paper, ink, much) : ink };
      }
      case 'grpFill':
        return ctx.groupFill;
    }
  }
  return undefined;
}

/** A picture (blipFill): its file, what's cut off it, how see-through it is and its color changes. */
export function pictureIn(ctx: Ctx, part: Part | undefined, blipFill: XmlElement | undefined, phClr?: string) {
  const blip = child(blipFill, 'blip');
  const image = part?.rels.get(attrOf(blip, 'embed') ?? '');
  if (!image) return undefined;
  const alpha = child(blip, 'alphaModFix');
  const recolor = recolorOf(ctx, blip!, phClr);
  return {
    image,
    crop: cropOf(child(blipFill, 'srcRect'), path(blipFill, 'stretch', 'fillRect')),
    alpha: alpha ? (numAttr(alpha, 'amt') ?? 100000) / 100000 : undefined,
    ...(recolor ? { recolor } : {}),
  };
}

/**
 * What's cut off each side of a picture: its crop, and how it's stretched. That's onto a box of its
 * own (fillRect), which may reach past the shape's: a photo that keeps its proportions on a slide does.
 */
function cropOf(source: XmlElement | undefined, onto: XmlElement | undefined) {
  const v = (el: XmlElement | undefined, k: string) => (numAttr(el, k) ?? 0) / 100000;
  const along = (from: string, to: string) => {
    const [a, b] = [v(onto, from), v(onto, to)];
    const [cutA, cutB] = [v(source, from), v(source, to)];
    const k = (1 - cutA - cutB) / (1 - a - b);
    return Number.isFinite(k) && k > 0 ? [cutA - a * k, cutB - b * k] : [cutA, cutB];
  };
  const [l, r] = along('l', 'r');
  const [t, b] = along('t', 'b');
  return l || t || r || b ? { l, t, r, b } : undefined;
}

function recolorOf(ctx: Ctx, blip: XmlElement, phClr?: string): DeckRecolor | undefined {
  const out: DeckRecolor = {};
  for (const c of blip.children) {
    const name = local(c.name);
    if (name === 'duotone') {
      const [dark, light] = c.children.map((color) => colorOf(ctx, element('a:duotone', {}, [color]), phClr));
      if (dark && light) out.duotone = [dark, light];
    } else if (name === 'grayscl' || name === 'biLevel') out.duotone = ['rgba(0, 0, 0, 1)', 'rgba(255, 255, 255, 1)'];
    else if (name === 'lum') {
      const [bright, contrast] = [(numAttr(c, 'bright') ?? 0) / 100000, (numAttr(c, 'contrast') ?? 0) / 100000];
      if (bright || contrast) Object.assign(out, { bright, contrast });
    } else if (name === 'clrChange' && /, 0\)$/.test(colorOf(ctx, child(c, 'clrTo'), phClr) ?? ''))
      out.clear = colorOf(ctx, child(c, 'clrFrom'), phClr);
  }
  return Object.keys(out).length ? out : undefined;
}

/** The spot of a box that PowerPoint calls tl, t, tr, l, ctr, r, bl, b or br, as fractions of it. */
function spotOf(name: string): { x: number; y: number } {
  return {
    x: /l$/.test(name) ? 0 : /r$/.test(name) && name !== 'ctr' ? 1 : 0.5,
    y: /^t/.test(name) ? 0 : /^b/.test(name) ? 1 : 0.5,
  };
}

function tileOf(ctx: Ctx, tile: XmlElement, image: string): DeckTile {
  // A picture is as large as its resolution makes it, on the slide's own inches.
  const pixel = (914400 / pictureDpi(ctx.files.get(image))) * ctx.scale;
  const align = spotOf(tile.attrs.algn ?? 'tl');
  return {
    scaleX: ((numAttr(tile, 'sx') ?? 100000) / 100000) * pixel,
    scaleY: ((numAttr(tile, 'sy') ?? 100000) / 100000) * pixel,
    x: (numAttr(tile, 'tx') ?? 0) * ctx.scale,
    y: (numAttr(tile, 'ty') ?? 0) * ctx.scale,
    alignX: align.x,
    alignY: align.y,
  };
}

/** A PNG's or JPEG's own resolution, in dots per inch: 96 if it doesn't say. */
export function pictureDpi(bytes: Uint8Array | undefined): number {
  if (!bytes || bytes.length < 40) return 96;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let dpi = 0;
  if (view.getUint32(0) === 0x89504e47) {
    // PNG: in its pHYs chunk, before its pixels (IDAT), as dots per meter.
    for (let at = 8; at + 17 <= bytes.length && view.getUint32(at + 4) !== 0x49444154; at += 12 + view.getUint32(at))
      if (view.getUint32(at + 4) === 0x70485973 && bytes[at + 16] === 1) dpi = view.getUint32(at + 8) * 0.0254;
  } else if (view.getUint16(0) === 0xffd8 && view.getUint32(6) === 0x4a464946)
    // JPEG: in its JFIF header, per inch or per centimeter.
    dpi = view.getUint16(14) * ([0, 1, 2.54][bytes[13]] ?? 0);
  return dpi >= 1 ? dpi : 96;
}

/** The theme's fill or background that a style names by number (fillRef, bgRef), in the color it gives. */
export function styleFill(ctx: Ctx, ref: XmlElement | undefined): DeckFill | null | undefined {
  const idx = numAttr(ref, 'idx') ?? 0;
  if (!ref || idx % 1000 === 0) return undefined;
  const { styles, part } = ctx.theme;
  const el = idx > 1000 ? styles.bgFillStyleLst?.[idx - 1001] : styles.fillStyleLst?.[idx - 1];
  const fill = el && fillOf(ctx, part, element('a:style', {}, [el]), hexOf(ctx, ref));
  if (fill !== undefined) return fill;
  const color = colorOf(ctx, ref);
  return color ? { kind: 'solid', color } : undefined;
}

// ---- Lines and shadows ------------------------------------------------------------------------

/** Dashes and the spaces between them, in widths of the line. */
const DASHES: Record<string, number[]> = {
  dot: [1, 3],
  dash: [4, 3],
  lgDash: [8, 3],
  dashDot: [4, 3, 1, 3],
  lgDashDot: [8, 3, 1, 3],
  lgDashDotDot: [8, 3, 1, 3, 1, 3],
  sysDash: [3, 1],
  sysDot: [1, 1],
  sysDashDot: [3, 1, 1, 1],
  sysDashDotDot: [3, 1, 1, 1, 1, 1],
};
const ARROWS = new Set(['triangle', 'stealth', 'arrow', 'diamond', 'oval']);
const ARROW_SIZES: Record<string, number> = { sm: 2, med: 3, lg: 5 };

/** A place a line is described (a:ln), and the color its theme style is used with. */
export interface LineSource {
  part: Part | undefined;
  ln: XmlElement | undefined;
  phClr?: string;
}

/** The theme's line that a style names by number (lnRef), in the color it gives. */
export function styleLine(ctx: Ctx, ref: XmlElement | undefined): LineSource | undefined {
  const idx = numAttr(ref, 'idx') ?? 0;
  if (!ref || !idx) return undefined;
  const ln = ctx.theme.styles.lnStyleLst?.[idx - 1] ?? element('a:ln', { w: '12700' }, [element('a:solidFill', {}, ref.children)]);
  return { part: ctx.theme.part, ln, phClr: hexOf(ctx, ref) };
}

/**
 * A line, or null for none, from the places that describe it, the closest first: the shape's own,
 * its placeholder's, its style's. Each part of it (color, width, dashes…) is from the first with one.
 */
export function strokeOf(ctx: Ctx, sources: (LineSource | undefined)[]): DeckStroke | null {
  const lines = sources.filter((s): s is LineSource & { ln: XmlElement } => !!s?.ln);
  let fill: DeckFill | null | undefined;
  for (const s of lines) if ((fill = fillOf(ctx, s.part, s.ln, s.phClr)) !== undefined) break;
  const color = plainColor(fill);
  if (!color) return null;
  const attr = (k: string) => lines.map((s) => s.ln.attrs[k]).find((v) => v !== undefined);
  const part = (...names: string[]) =>
    lines.map((s) => s.ln.children.find((c) => names.includes(local(c.name)))).find((c) => c !== undefined);
  const width = Math.max(1, Number(attr('w') ?? 9525) * ctx.scale);
  const dashes = part('prstDash', 'custDash');
  const dash =
    dashes && local(dashes.name) === 'custDash'
      ? children(dashes, 'ds').flatMap((d) => [(numAttr(d, 'd') ?? 0) / 100000, (numAttr(d, 'sp') ?? 0) / 100000])
      : DASHES[dashes?.attrs.val ?? ''];
  const cap = ({ rnd: 'round', sq: 'square' } as const)[attr('cap') ?? ''];
  const corner = part('round', 'miter', 'bevel');
  const join = corner && local(corner.name);
  const arrow = (name: string): DeckArrow | undefined => {
    const a = part(name)?.attrs;
    return a && ARROWS.has(a.type)
      ? { type: a.type as DeckArrow['type'], w: ARROW_SIZES[a.w] ?? 3, l: ARROW_SIZES[a.len] ?? 3 }
      : undefined;
  };
  const [start, end] = [arrow('headEnd'), arrow('tailEnd')];
  return {
    color,
    width,
    ...(dash?.length ? { dash: dash.map((d) => d * width) } : {}),
    ...(cap ? { cap } : {}),
    ...(join === 'miter' || join === 'bevel' ? { join } : {}),
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
  };
}

function shadowOf(ctx: Ctx, el: XmlElement | undefined, phClr?: string): DeckShadow | undefined {
  const color = colorOf(ctx, el, phClr);
  if (!el || !color) return undefined;
  const direction = ((numAttr(el, 'dir') ?? 0) / 60000 / 180) * Math.PI;
  const distance = (numAttr(el, 'dist') ?? 0) * ctx.scale;
  const [x, y] = ['sx', 'sy'].map((a) => (numAttr(el, a) ?? 100000) / 100000);
  return {
    color,
    // PowerPoint's number is how far it reaches, which for a canvas takes two thirds of it.
    blur: ((numAttr(el, 'blurRad') ?? 0) * ctx.scale * 2) / 3,
    dx: distance * Math.cos(direction),
    dy: distance * Math.sin(direction),
    ...(x !== 1 || y !== 1 ? { size: { x, y, at: spotOf(el.attrs.algn ?? 'b') } } : {}),
  };
}

/** How one fill is mixed with another, by PowerPoint's names for it. */
const BLENDS: Record<string, GlobalCompositeOperation> = {
  over: 'source-over',
  mult: 'multiply',
  screen: 'screen',
  darken: 'darken',
  lighten: 'lighten',
};

export type Effects = Pick<DeckShape, 'shadow' | 'glow' | 'innerShadow' | 'overlay'>;

/** What a shape's, picture's or words' effects (a:effectLst) add to it. */
export function effectsOf(ctx: Ctx, part: Part | undefined, effects: XmlElement | undefined, phClr?: string): Effects {
  const cast = child(effects, 'outerShdw');
  // One that lies on the ground (squashed or slanted) isn't drawn.
  const flat = (numAttr(cast, 'sy') ?? 100000) > 80000 && !numAttr(cast, 'kx') && !numAttr(cast, 'ky');
  const shadow = flat && shadowOf(ctx, cast, phClr);
  const inner = shadowOf(ctx, child(effects, 'innerShdw'), phClr);
  const light = child(effects, 'glow');
  const color = colorOf(ctx, light, phClr);
  const over = child(effects, 'fillOverlay');
  const [fill, blend] = [fillOf(ctx, part, over, phClr), BLENDS[over?.attrs.blend ?? '']];
  return {
    ...(shadow ? { shadow } : {}),
    ...(color ? { glow: { color, radius: (numAttr(light, 'rad') ?? 0) * ctx.scale } } : {}),
    // Its direction is the side it's on, from where it falls the other way.
    ...(inner ? { innerShadow: { ...inner, dx: 0 - inner.dx, dy: 0 - inner.dy } } : {}),
    ...(fill && blend ? { overlay: { fill, blend } } : {}),
  };
}

/** The theme's effects that a style names by number (effectRef). */
export function styleEffects(ctx: Ctx, ref: XmlElement | undefined): Effects | undefined {
  const { styles, part } = ctx.theme;
  const effects = child(styles.effectStyleLst?.[(numAttr(ref, 'idx') ?? 0) - 1], 'effectLst');
  return effects && effectsOf(ctx, part, effects, hexOf(ctx, ref));
}
