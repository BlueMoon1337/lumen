/**
 * The words of a PowerPoint file's shapes: paragraphs and runs with the styles they inherit from
 * the master, the layout and the shape worked out, their numbers and bullets, tab stops, columns
 * and direction. See src/import/pptx.ts, which reads the shapes.
 */
import type { DeckBullet, DeckLook, DeckParagraph, DeckRun, DeckText } from '../deck';
import { hasText, numbered } from '../deckNumbers';
import { COPPERPLATE } from '../fonts';
import { composed } from '../util';
import { colorOf, type Ctx, effectsOf, EMU_PER_PT, fillOf, isOn, type Part, plainColor, strokeOf } from './pptxStyle';
import { plainSymbols, symbolBullet } from './symbols';
import { child, children, descendants, element, local, numAttr, path, type XmlElement } from './xml';

/** Paragraph and run properties gathered from the levels a paragraph inherits, later ones winning. */
interface Props {
  algn?: string;
  marL?: number;
  indent?: number;
  defTabSz?: number;
  tabs?: XmlElement;
  lnSpc?: XmlElement;
  spcBef?: XmlElement;
  spcAft?: XmlElement;
  bullet?: XmlElement;
  buFont?: string;
  buClr?: XmlElement;
  buSz?: XmlElement;
  sz?: number;
  b?: boolean;
  i?: boolean;
  u?: boolean;
  strike?: boolean;
  cap?: string;
  baseline?: number;
  spc?: number;
  fill?: XmlElement;
  ln?: XmlElement;
  effects?: XmlElement;
  highlight?: XmlElement;
  font?: string;
}

function mergePPr(into: Props, pPr: XmlElement | undefined): Props {
  if (!pPr) return into;
  let out = { ...into };
  if (pPr.attrs.algn) out.algn = pPr.attrs.algn;
  for (const k of ['marL', 'indent', 'defTabSz'] as const) out[k] = numAttr(pPr, k) ?? out[k];
  for (const c of pPr.children) {
    const n = local(c.name);
    switch (n) {
      case 'lnSpc':
      case 'spcBef':
      case 'spcAft':
        out[n] = c;
        break;
      case 'tabLst':
        out.tabs = c;
        break;
      case 'buNone':
      case 'buChar':
      case 'buAutoNum':
        out.bullet = c;
        break;
      case 'buBlip':
        // A picture for a bullet: a plain one stands in for it.
        out.bullet = element('a:buChar', { char: '•' });
        break;
      // The bullet's own font, color and size, or (…Tx) the text's.
      case 'buFont':
      case 'buFontTx':
        out.buFont = c.attrs.typeface;
        break;
      case 'buClr':
      case 'buClrTx':
        out.buClr = n === 'buClr' ? c : undefined;
        break;
      case 'buSzPct':
      case 'buSzPts':
      case 'buSzTx':
        out.buSz = n === 'buSzTx' ? undefined : c;
        break;
      case 'defRPr':
        out = mergeRPr(out, c);
        break;
    }
  }
  return out;
}

function mergeRPr(into: Props, rPr: XmlElement | undefined): Props {
  if (!rPr) return into;
  const out: Props = { ...into };
  const a = rPr.attrs;
  if (a.sz) out.sz = Number(a.sz);
  if (a.b !== undefined) out.b = isOn(a.b);
  if (a.i !== undefined) out.i = isOn(a.i);
  if (a.u !== undefined) out.u = a.u !== 'none';
  if (a.strike !== undefined) out.strike = a.strike !== 'noStrike';
  if (a.cap !== undefined) out.cap = a.cap;
  if (a.baseline !== undefined) out.baseline = (numAttr(rPr, 'baseline') ?? 0) / 100000;
  if (a.spc !== undefined) out.spc = Number(a.spc) || 0;
  for (const c of rPr.children) {
    const n = local(c.name);
    if (/^(solid|no|grad|blip|patt)Fill$/.test(n)) out.fill = c;
    else if (n === 'ln') out.ln = c;
    else if (n === 'effectLst') out.effects = c;
    else if (n === 'highlight') out.highlight = c;
    else if (n === 'latin' && c.attrs.typeface) out.font = c.attrs.typeface;
  }
  return out;
}

/** Fonts the file names, as CSS lists with what's likely installed when they aren't. */
const FONT_FALLBACKS: [RegExp, string][] = [
  // A PC's Copperplate Gothic is a Mac's Copperplate, and the other way round.
  [/^copperplate/i, COPPERPLATE],
  [/^arvo/i, '"Rockwell", "Roboto Slab", "Courier New", serif'],
  [/roboto condensed|narrow|condensed/i, '"Avenir Next Condensed", "Arial Narrow", "Roboto Condensed", "Helvetica Neue", sans-serif'],
  [/^calibri/i, '"Calibri", "Carlito", "Helvetica Neue", Arial, sans-serif'],
  [/^cambria/i, '"Cambria", "Caladea", Georgia, serif'],
  [/^(times|georgia|garamond|book antiqua|palatino)/i, 'Georgia, "Times New Roman", serif'],
  [/^(montserrat|raleway|lato|open sans|roboto|source sans|poppins|oswald|nunito)/i, '"Helvetica Neue", Arial, sans-serif'],
  [/^(courier|consolas|menlo|monaco)/i, 'Menlo, "Courier New", monospace'],
];

export function fontStack(name: string): string {
  const fallback = FONT_FALLBACKS.find(([re]) => re.test(name))?.[1] ?? '"Helvetica Neue", Arial, sans-serif';
  return `"${name.replace(/"/g, '')}", ${fallback}`;
}

function fontName(ctx: Ctx, typeface: string | undefined): string {
  if (!typeface || typeface === '+mn-lt' || typeface === '+mn-ea') return ctx.theme.minorFont;
  if (typeface === '+mj-lt' || typeface === '+mj-ea') return ctx.theme.majorFont;
  return typeface;
}

/** The theme's colors for text that's given none, and for links. */
const TEXT_COLOR = element('a:solidFill', {}, [element('a:schemeClr', { val: 'tx1' })]);
const LINK_COLOR = element('a:solidFill', {}, [element('a:schemeClr', { val: 'hlink' })]);

export interface TextStyle {
  part: Part;
  /** Where its styles come from, lowest first: one list of lvlNpPr-holders per source. */
  chain: (XmlElement | undefined)[];
  bodyPrs: (XmlElement | undefined)[];
  /** The text color of its shape's style. */
  fontRef?: XmlElement;
  /** How far its shape is turned, for text that stays upright. */
  rotation?: number;
}

/** A run's words. */
const wordsIn = (run: XmlElement) =>
  plainSymbols(child(run, 't')?.text ?? '', path(run, 'rPr', 'sym')?.attrs.typeface, path(run, 'rPr', 'latin')?.attrs.typeface);

export function textOf(ctx: Ctx, txBody: XmlElement, { part, chain, bodyPrs, fontRef, rotation = 0 }: TextStyle): DeckText {
  const scale = ctx.scale;
  // bodyPr: insets, anchoring, wrapping and autofit, from the master's placeholder up to this one.
  const bodyAttrs: Record<string, string> = {};
  let autofit: XmlElement | undefined;
  for (const b of [...bodyPrs, child(txBody, 'bodyPr')]) {
    if (!b) continue;
    Object.assign(bodyAttrs, b.attrs);
    const fit = child(b, 'normAutofit') ?? child(b, 'noAutofit') ?? child(b, 'spAutoFit');
    if (fit) autofit = fit;
  }
  const inset = (k: string, d: number) => (bodyAttrs[k] !== undefined ? Number(bodyAttrs[k]) : d) * scale;
  const fontScale = autofit && local(autofit.name) === 'normAutofit' ? (numAttr(autofit, 'fontScale') ?? 100000) / 100000 : 1;
  const lineReduction = autofit && local(autofit.name) === 'normAutofit' ? (numAttr(autofit, 'lnSpcReduction') ?? 0) / 100000 : 0;
  const points = (hundredths: number) => (hundredths / 100) * EMU_PER_PT * scale;

  const lstStyle = child(txBody, 'lstStyle');
  const styleColor = colorOf(ctx, fontRef);
  const defaultColor = styleColor ?? colorOf(ctx, TEXT_COLOR) ?? 'rgba(0, 0, 0, 1)';
  const paragraphs = children(txBody, 'p').map((p): DeckParagraph => {
    const pPr = child(p, 'pPr');
    const level = Number(pPr?.attrs.lvl) || 0;
    const lvlName = `lvl${level + 1}pPr`;
    let props: Props = {};
    for (const source of chain) props = mergePPr(mergePPr(props, child(source, 'defPPr')), child(source, lvlName));
    // A shape style's text color (fontRef) wins over the master's text styles, not the shape's own.
    if (styleColor) props = { ...props, fill: undefined };
    props = mergePPr(mergePPr(mergePPr(props, child(lstStyle, 'defPPr')), child(lstStyle, lvlName)), pPr);
    const size = points(props.sz ?? 1800);

    const lookOf = (rPr: XmlElement | undefined): DeckLook => {
      const rp = mergeRPr(props, rPr);
      const fill = rp.fill && fillOf(ctx, part, element('a:rPr', {}, [rp.fill]));
      // A link is in the theme's color for them, unless it says to keep the text's.
      const link = child(rPr, 'hlinkClick');
      const linkColor = link && !descendants(link, 'hlinkClr').some((c) => c.attrs.val === 'tx') && LINK_COLOR;
      const outline = rp.ln && strokeOf(ctx, [{ part, ln: rp.ln }]);
      const highlight = colorOf(ctx, rp.highlight);
      const { shadow, glow } = effectsOf(ctx, part, rp.effects);
      return {
        font: fontStack(fontName(ctx, rp.font)),
        size: points(rp.sz ?? 1800),
        bold: !!rp.b,
        italic: !!rp.i,
        underline: !!rp.u || !!link,
        strike: !!rp.strike,
        color: (linkColor && colorOf(ctx, linkColor)) || (fill === null ? 'rgba(0, 0, 0, 0)' : (plainColor(fill) ?? defaultColor)),
        caps: rp.cap === 'all',
        baseline: rp.baseline ?? 0,
        ...(rp.cap === 'small' ? { smallCaps: true } : {}),
        ...(rp.spc ? { spacing: points(rp.spc) } : {}),
        ...(outline ? { outline: { color: outline.color, width: outline.width } } : {}),
        ...(highlight ? { highlight } : {}),
        ...(shadow ? { shadow } : {}),
        ...(glow ? { glow } : {}),
      };
    };
    const runs: DeckRun[] = [];
    for (const c of p.children) {
      const n = local(c.name);
      // A design has "‹#›" where the slide's number goes, and so has a slide of Google's.
      const number = n === 'fld' && c.attrs.type === 'slidenum' ? ctx.number : undefined;
      if (n === 'r' || n === 'fld') runs.push({ text: number?.toString() ?? composed(wordsIn(c)), ...lookOf(child(c, 'rPr')) });
      else if (n === 'br') runs.push({ text: '', ...lookOf(child(c, 'rPr')), br: true });
    }
    const end = child(p, 'endParaRPr');
    const empty = hasText({ runs }) ? undefined : lookOf(end);

    // Bullets: a character, an automatic number, or none. In the look of its first words, but for what it's given.
    let bullet: DeckBullet | undefined;
    const bu = props.bullet && local(props.bullet.name) !== 'buNone' ? props.bullet : undefined;
    if (bu) {
      const first = runs.find((r) => r.text) ?? lookOf(end);
      const sized = numAttr(props.buSz, 'val');
      const scale = sized === undefined ? 1 : local(props.buSz!.name) === 'buSzPts' ? points(sized) / first.size : sized / 100000;
      const color = colorOf(ctx, props.buClr);
      const look = { ...(color ? { color } : {}), scale };
      if (local(bu.name) === 'buChar') {
        // (Some of SmartArt's have two, of which PowerPoint shows one.)
        const char = [...(bu.attrs.char ?? '')][0] ?? '•';
        const symbol = symbolBullet(props.buFont, char);
        const font = !symbol && props.buFont && !props.buFont.startsWith('+') ? { font: fontStack(props.buFont) } : {};
        bullet = { text: symbol ?? char, ...font, ...look };
      } else bullet = { text: '', ...look, auto: { type: bu.attrs.type ?? 'arabicPeriod', start: numAttr(bu, 'startAt') ?? 1 } };
    }

    const spacing = (el: XmlElement | undefined): number => {
      const pts = child(el, 'spcPts');
      if (pts) return points(numAttr(pts, 'val') ?? 0);
      const pct = child(el, 'spcPct');
      if (pct) return ((numAttr(pct, 'val') ?? 0) / 100000) * size;
      return 0;
    };
    const lnPts = child(props.lnSpc, 'spcPts');
    const lnPct = child(props.lnSpc, 'spcPct');
    const align =
      ({ ctr: 'center', r: 'right', just: 'justify', dist: 'justify' } as Record<string, DeckParagraph['align']>)[props.algn ?? ''] ??
      'left';
    const endSize = numAttr(end, 'sz');
    return {
      align,
      marginLeft: (props.marL ?? 0) * scale,
      indent: (props.indent ?? 0) * scale,
      lineSpacing: lnPts ? { px: points(numAttr(lnPts, 'val') ?? 0) } : { factor: (numAttr(lnPct, 'val') ?? 100000) / 100000 },
      spaceBefore: spacing(props.spcBef),
      spaceAfter: spacing(props.spcAft),
      ...(bullet ? { bullet } : {}),
      ...(level ? { level } : {}),
      runs,
      emptySize: endSize ? points(endSize) : size,
      ...(empty ? { empty } : {}),
      ...(runs.some((r) => r.text.includes('\t'))
        ? {
            tabs: children(props.tabs, 'tab').map((tab) => ({
              x: (numAttr(tab, 'pos') ?? 0) * scale,
              align: tab.attrs.algn === 'ctr' ? 'center' : tab.attrs.algn === 'r' || tab.attrs.algn === 'dec' ? 'right' : 'left',
            })),
            tabSize: (props.defTabSz || 914400) * scale,
          }
        : {}),
    };
  });

  const columns = Number(bodyAttrs.numCol) || 1;
  const turned = (Number(bodyAttrs.rot) || 0) / 60000 - (isOn(bodyAttrs.upright) ? rotation : 0);
  const turn = !bodyAttrs.vert || bodyAttrs.vert === 'horz' ? undefined : bodyAttrs.vert === 'vert270' ? 270 : 90;
  // They're the sides of the shape: words turned a quarter have its left below them, or above.
  const [l, t, r, b] = [inset('lIns', 91440), inset('tIns', 45720), inset('rIns', 91440), inset('bIns', 45720)];
  return {
    paragraphs: numbered(paragraphs),
    insets: turn === 90 ? { l: t, t: r, r: b, b: l } : turn === 270 ? { l: b, t: l, r: t, b: r } : { l, t, r, b },
    anchor: bodyAttrs.anchor === 'ctr' ? 'middle' : bodyAttrs.anchor === 'b' ? 'bottom' : 'top',
    wrap: bodyAttrs.wrap !== 'none',
    fontScale,
    lineReduction,
    ...(turn ? { turn } : {}),
    ...(turned ? { rotation: turned } : {}),
    ...(isOn(bodyAttrs.anchorCtr) ? { centered: true } : {}),
    ...(columns > 1 ? { columns, columnGap: inset('spcCol', 0) } : {}),
  };
}

/** A text body's words: paragraphs on lines of their own. */
export function plainText(txBody: XmlElement | undefined): string {
  if (!txBody) return '';
  return children(txBody, 'p')
    .map((p) =>
      p.children.map((c) => (local(c.name) === 'br' ? '\n' : local(c.name) === 'r' || local(c.name) === 'fld' ? wordsIn(c) : '')).join(''),
    )
    .join('\n')
    .trim();
}

export const hasWords = (txBody: XmlElement | undefined) => descendants(txBody, 't').some((t) => t.text.trim());
