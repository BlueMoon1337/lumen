/**
 * Reads a PowerPoint file (.pptx, as PowerPoint, Keynote and Google Slides save them) into
 * Lumen's deck model (src/deck.ts): every slide's shapes, pictures, tables, SmartArt and text,
 * with what they inherit from the slide's layout, the master and the theme worked out (positions
 * of placeholders, text styles, theme colors, fonts and styles, backgrounds). Colors, fills and lines
 * are read in src/import/pptxStyle.ts, words in pptxText.ts and tables in pptxTable.ts.
 *
 * Not read: charts, animations, videos (their first picture is) and words bent along a curve
 * (they're set straight). The embedded fonts are MicroType-compressed and can't be loaded, so
 * text is set in the nearest font installed (see fontStack).
 */
import {
  DECK_WIDTH,
  type Deck,
  type DeckElement,
  type DeckFill,
  type DeckGeometry,
  type DeckGroup,
  type DeckShadow,
  type DeckShape,
  type DeckSlide,
  type DeckText,
} from '../deck';
import { moveElement, placeElement } from '../deckEdit';
import { shapeIn, type ShapeDef } from '../deckShapes';
import { readingOrder } from '../util';
import {
  type Ctx,
  type Files,
  fillOf,
  hexOf,
  isOff,
  isOn,
  type LineSource,
  loadPart,
  type Part,
  pictureIn,
  shadowOf,
  strokeOf,
  styleFill,
  styleLine,
  styleShadow,
  themeOf,
} from './pptxStyle';
import { tableOf } from './pptxTable';
import { hasWords, plainText, textOf } from './pptxText';
import { attrOf, child, children, descendants, element, local, numAttr, path, type XmlElement } from './xml';

// ---- Shapes -----------------------------------------------------------------------------------

interface Placeholder {
  type: string;
  idx?: string;
}

/** A shape's own names and settings (p:nvSpPr, p:nvPicPr…). */
const ownPr = (el: XmlElement) => el.children.find((c) => /^nv.*Pr$/.test(local(c.name)));

/** Hidden in PowerPoint's Selection pane: it isn't on the slide. */
const isHidden = (el: XmlElement) => isOn(child(ownPr(el), 'cNvPr')?.attrs.hidden);

/** The shapes in a slide or group: those shown, and for newer content the fallback older readers understand. */
const shapesIn = (tree: XmlElement | undefined): XmlElement[] =>
  (tree?.children ?? []).flatMap((el) =>
    local(el.name) === 'AlternateContent' ? shapesIn(child(el, 'Fallback') ?? child(el, 'Choice')) : isHidden(el) ? [] : [el],
  );

function placeholderOf(el: XmlElement): Placeholder | undefined {
  const ph = path(ownPr(el), 'nvPr', 'ph');
  if (!ph) return undefined;
  return { type: ph.attrs.type ?? 'body', idx: ph.attrs.idx };
}

/** The shape a placeholder inherits from, in a layout or master. */
function findPlaceholder(part: Part | undefined, ph: Placeholder, byTypeOnly = false): XmlElement | undefined {
  if (!part) return undefined;
  const shapes = descendants(path(part.xml, 'cSld', 'spTree'), 'sp');
  const typeOf = (t: string) => (t === 'ctrTitle' ? 'title' : t === 'subTitle' || t === 'obj' ? 'body' : t);
  if (!byTypeOnly && ph.idx !== undefined) {
    const byIdx = shapes.find((s) => placeholderOf(s)?.idx === ph.idx);
    if (byIdx) return byIdx;
  }
  return (
    shapes.find((s) => placeholderOf(s)?.type === ph.type) ??
    shapes.find((s) => {
      const t = placeholderOf(s)?.type;
      return t !== undefined && typeOf(t) === typeOf(ph.type);
    })
  );
}

interface Inherit {
  layout?: Part;
  master?: Part;
  /** presentation.xml's defaultTextStyle. */
  defaultTextStyle?: XmlElement;
}

/** A shape and the ones it takes what it doesn't say from: a placeholder's in the layout, then the master. */
interface Source {
  part: Part;
  el: XmlElement;
}

function sourcesOf(part: Part, el: XmlElement, { layout, master }: Inherit): Source[] {
  const ph = placeholderOf(el);
  const layoutPh = ph && findPlaceholder(layout, ph);
  const masterPh = ph && (findPlaceholder(master, ph, true) ?? findPlaceholder(master, ph));
  return [{ part, el }, ...(layoutPh ? [{ part: layout!, el: layoutPh }] : []), ...(masterPh ? [{ part: master!, el: masterPh }] : [])];
}

/** What the first source with something to say about it says. */
function first<T>(sources: Source[], get: (s: Source) => T | undefined): T | undefined {
  for (const s of sources) {
    const v = get(s);
    if (v !== undefined) return v;
  }
  return undefined;
}

type Box = Omit<DeckGroup, 'kind' | 'children'>;

function xfrmBox(ctx: Ctx, xfrm: XmlElement | undefined): Box | undefined {
  const off = child(xfrm, 'off');
  const ext = child(xfrm, 'ext');
  if (!off || !ext) return undefined;
  return {
    x: (numAttr(off, 'x') ?? 0) * ctx.scale,
    y: (numAttr(off, 'y') ?? 0) * ctx.scale,
    w: (numAttr(ext, 'cx') ?? 0) * ctx.scale,
    h: (numAttr(ext, 'cy') ?? 0) * ctx.scale,
    rotation: (numAttr(xfrm, 'rot') ?? 0) / 60000,
    flipH: isOn(xfrm?.attrs.flipH),
    flipV: isOn(xfrm?.attrs.flipV),
  };
}

/** The steps of a shape drawn in PowerPoint, and how many numbers each takes. */
const STEPS: Record<string, [string, number]> = {
  moveTo: ['M', 2],
  lnTo: ['L', 2],
  quadBezTo: ['Q', 4],
  cubicBezTo: ['C', 6],
  arcTo: ['A', 4],
  close: ['Z', 0],
};

function geometryOf(ctx: Ctx, spPr: XmlElement | undefined, box: Box): DeckGeometry | undefined {
  const guides = (list: XmlElement | undefined) =>
    children(list, 'gd').map((g): [string, string] => [g.attrs.name, (g.attrs.fmla ?? '').trim()]);
  const prst = child(spPr, 'prstGeom');
  if (prst) {
    const adjust = guides(child(prst, 'avLst')).map(([name, fmla]) => [name, Number(fmla.replace(/^val\s+/, ''))]);
    return { preset: prst.attrs.prst ?? 'rect', adjust: Object.fromEntries(adjust.filter(([, v]) => Number.isFinite(v))) };
  }
  const cust = child(spPr, 'custGeom');
  if (!cust) return undefined;
  const rect = child(cust, 'rect');
  const def: ShapeDef = {
    guides: [...guides(child(cust, 'avLst')), ...guides(child(cust, 'gdLst'))],
    area: rect ? ['l', 't', 'r', 'b'].map((side) => rect.attrs[side] ?? side) : [],
    paths: children(child(cust, 'pathLst'), 'path').map((p) => ({
      w: numAttr(p, 'w') ?? 0,
      h: numAttr(p, 'h') ?? 0,
      fill: p.attrs.fill,
      stroke: !isOff(p.attrs.stroke),
      steps: p.children.flatMap((c) => {
        const [op, count] = STEPS[local(c.name)] ?? ['', -1];
        const at =
          op === 'A' ? [c.attrs.wR, c.attrs.hR, c.attrs.stAng, c.attrs.swAng] : children(c, 'pt').flatMap((pt) => [pt.attrs.x, pt.attrs.y]);
        return at.length === count ? [op, ...at.map((v) => v ?? '0')] : [];
      }),
    })),
  };
  // Its formulas are worked out for the shape's own size.
  const [w, h] = [box.w / ctx.scale, box.h / ctx.scale];
  const { paths, area } = shapeIn(def, w, h);
  const whole = area.r <= area.l || area.b <= area.t || (area.l === 0 && area.t === 0 && area.r === w && area.b === h);
  return { paths, ...(whole ? {} : { area: { l: area.l / w, t: area.t / h, r: area.r / w, b: area.b / h } }) };
}

const RECT: DeckGeometry = { preset: 'rect', adjust: {} };

/** Where a shape's line is described, the closest first: in the shape, in its style, then in its placeholder's. */
const linesOf = (ctx: Ctx, from: Source[]): (LineSource | undefined)[] =>
  from.flatMap(({ part, el }) => {
    const ref = path(el, 'style', 'lnRef');
    return [{ part, ln: path(el, 'spPr', 'ln'), phClr: hexOf(ctx, ref) }, styleLine(ctx, ref)];
  });

/** A shape's own shadow, or its style's; null if it has effects, but no shadow. */
function shadowFrom(ctx: Ctx, { el }: Source): DeckShadow | null | undefined {
  const effects = path(el, 'spPr', 'effectLst');
  return effects ? (shadowOf(ctx, effects) ?? null) : styleShadow(ctx, path(el, 'style', 'effectRef'));
}

function shapeOf(ctx: Ctx, part: Part, sp: XmlElement, inherit: Inherit): DeckShape | undefined {
  const from = sourcesOf(part, sp, inherit);
  const box = first(from, (s) => xfrmBox(ctx, path(s.el, 'spPr', 'xfrm')));
  if (!box) return undefined;

  // Fill, line and shadow: the shape's own, or its style's (p:style: the theme's, by number), or else
  // its placeholder's in the layout and master.
  const ref = (s: Source, name: string) => path(s.el, 'style', name);
  const fill = isOn(sp.attrs.useBgFill)
    ? { kind: 'background' as const }
    : first(from, (s) => {
        const own = fillOf(ctx, s.part, child(s.el, 'spPr'), hexOf(ctx, ref(s, 'fillRef')));
        return own === undefined ? styleFill(ctx, ref(s, 'fillRef')) : own;
      });
  const stroke = strokeOf(ctx, linesOf(ctx, from));
  const shadow = first(from, (s) => shadowFrom(ctx, s));

  const ph = placeholderOf(sp);
  const txBody = child(sp, 'txBody');
  let text: DeckText | undefined;
  if (txBody && hasWords(txBody)) {
    const styles = path(inherit.master?.xml, 'txStyles');
    const kind = !ph ? 'otherStyle' : /itle$/.test(ph.type) && ph.type !== 'subTitle' ? 'titleStyle' : 'bodyStyle';
    const known = !ph || ['title', 'ctrTitle', 'body', 'subTitle', 'obj'].includes(ph.type);
    const fontRef = first(from, (s) => ref(s, 'fontRef'));
    const wordColor = ctx.wordColors?.get(sp.attrs.modelId ?? '');
    const above = from.slice(1).reverse();
    text = textOf(ctx, txBody, {
      part,
      chain: [
        child(styles, known ? kind : 'otherStyle'),
        // Not the master's: a text box's words are in the presentation's own usual style.
        ...(ph ? [] : [inherit.defaultTextStyle]),
        ...above.map((s) => path(s.el, 'txBody', 'lstStyle')),
      ],
      bodyPrs: above.map((s) => path(s.el, 'txBody', 'bodyPr')),
      fontRef: wordColor ? element('a:fontRef', fontRef?.attrs ?? {}, [wordColor]) : fontRef,
      rotation: box.rotation,
    });
  }
  if (!text && !fill && !stroke) return undefined;
  return {
    kind: 'shape',
    ...box,
    ...(ph ? { placeholder: ph.type } : {}),
    geometry: first(from, (s) => geometryOf(ctx, child(s.el, 'spPr'), box)) ?? RECT,
    fill: fill ?? null,
    stroke,
    ...(shadow ? { shadow } : {}),
    text,
  };
}

/** A picture; `box` is where it goes when it isn't where it says (an embedded object's). */
function pictureOf(ctx: Ctx, part: Part, pic: XmlElement, inherit: Inherit, box?: Box): DeckElement | undefined {
  // A picture put into a layout's picture placeholder usually has no position of its own.
  const from = sourcesOf(part, pic, inherit);
  const at = box ?? first(from, (s) => xfrmBox(ctx, path(s.el, 'spPr', 'xfrm')));
  const picture = pictureIn(ctx, part, child(pic, 'blipFill'));
  if (!at || !picture) return undefined;
  const fill = fillOf(ctx, part, child(pic, 'spPr'));
  const shadow = first(from, (s) => shadowFrom(ctx, s));
  return {
    kind: 'picture',
    ...at,
    ...picture,
    geometry: first(from, (s) => geometryOf(ctx, child(s.el, 'spPr'), at)) ?? RECT,
    ...(fill ? { fill } : {}),
    stroke: strokeOf(ctx, linesOf(ctx, from)),
    ...(shadow ? { shadow } : {}),
  };
}

function elementsOf(ctx: Ctx, part: Part, tree: XmlElement | undefined, inherit: Inherit, skipPlaceholders: boolean): DeckElement[] {
  const out: DeckElement[] = [];
  for (const el of shapesIn(tree)) {
    const n = local(el.name);
    if (skipPlaceholders && (n === 'sp' || n === 'pic') && placeholderOf(el)) continue;
    let made: DeckElement | undefined;
    if (n === 'sp' || n === 'cxnSp') {
      made = shapeOf(ctx, part, el, inherit);
      // SmartArt's words can have a box of their own, away from their shape's. It's turned along with
      // the shape, so that the words in a shape on its side are turned back to stand upright.
      const words = made?.kind === 'shape' && made.text && xfrmBox(ctx, child(el, 'txXfrm'));
      if (made && words) {
        const { text, ...shape } = made as DeckShape;
        if (shape.fill || shape.stroke) out.push(shape);
        made = {
          kind: 'shape',
          ...words,
          rotation: (words.rotation + shape.rotation) % 360,
          geometry: RECT,
          fill: null,
          stroke: null,
          text,
        };
      }
    } else if (n === 'pic') made = pictureOf(ctx, part, el, inherit);
    else if (n === 'grpSp') made = groupOf(ctx, part, el, inherit, skipPlaceholders);
    else if (n === 'graphicFrame') made = frameOf(ctx, part, el, inherit);
    if (made) out.push(made);
    else if (ctx.undrawn && (n === 'pic' || n === 'graphicFrame')) ctx.undrawn.count++;
  }
  return out;
}

function groupOf(ctx: Ctx, part: Part, grp: XmlElement, inherit: Inherit, skipPlaceholders: boolean): DeckElement | undefined {
  const xfrm = path(grp, 'grpSpPr', 'xfrm');
  const box = xfrmBox(ctx, xfrm);
  const own = fillOf(ctx, part, child(grp, 'grpSpPr'));
  const groupCtx = { ...ctx, groupFill: own === undefined ? ctx.groupFill : own };
  const kids = elementsOf(groupCtx, part, grp, inherit, skipPlaceholders);
  if (!box || !kids.length) return undefined;
  // Children are placed in the group's own coordinates; map them onto the group's box.
  const [off, ext] = [child(xfrm, 'chOff'), child(xfrm, 'chExt')];
  const inner: DeckGroup = {
    kind: 'group',
    ...box,
    x: (numAttr(off, 'x') ?? 0) * ctx.scale,
    y: (numAttr(off, 'y') ?? 0) * ctx.scale,
    w: (numAttr(ext, 'cx') ?? 0) * ctx.scale || box.w,
    h: (numAttr(ext, 'cy') ?? 0) * ctx.scale || box.h,
    children: kids,
  };
  return placeElement(inner, box);
}

// ---- Tables, SmartArt and embedded objects ----------------------------------------------------

function frameOf(ctx: Ctx, part: Part, frame: XmlElement, inherit: Inherit): DeckElement | undefined {
  const box = xfrmBox(ctx, child(frame, 'xfrm'));
  if (!box) return undefined;
  const table = descendants(frame, 'tbl')[0];
  if (table) return tableOf(ctx, part, table, box, [path(inherit.master?.xml, 'txStyles', 'otherStyle'), inherit.defaultTextStyle]);
  const { data, drawing } = diagramOf(ctx, part, frame);
  if (drawing) {
    const own = { ...ctx, wordColors: wordColorsOf(ctx, part, frame, data) };
    const kids = elementsOf(own, drawing, child(drawing.xml, 'spTree'), inherit, false).map((e) => moveElement(e, box.x, box.y));
    // SmartArt can have a background and an outline of its own.
    const model = { part: data, ln: path(data?.xml, 'whole', 'ln') };
    const [fill, stroke] = [fillOf(ctx, data, child(data?.xml, 'bg')) ?? null, strokeOf(ctx, [model])];
    if (fill || stroke) kids.unshift({ kind: 'shape', ...box, geometry: RECT, fill, stroke });
    return kids.length ? { kind: 'group', ...box, children: kids } : undefined;
  }
  // An object of another program's (a sheet, a formula) keeps a picture of itself.
  const objects = descendants(frame, 'oleObj');
  const pic = objects.flatMap((o) => children(o, 'pic'))[0];
  return pic ? pictureOf(ctx, part, pic, inherit, box) : olderPictureOf(ctx, part, objects[0], box);
}

/** PowerPoint 2007 has an object's picture in a drawing of the older kind (VML) that goes with the slide. */
function olderPictureOf(ctx: Ctx, part: Part, object: XmlElement | undefined, box: Box): DeckElement | undefined {
  const drawing = loadPart(ctx, part.relsByType.get('vmlDrawing'));
  const id = attrOf(object, 'spid');
  const shape = descendants(drawing?.xml, 'shape').find((s) => id && (s.attrs.id === id || attrOf(s, 'spid') === id));
  const picture = descendants(shape, 'imagedata')[0];
  const image = drawing?.rels.get(attrOf(picture, 'relid') ?? attrOf(picture, 'id') ?? '');
  if (!image) return undefined;
  // What's cut off a side: 0.1 of it, or 6554f for as many 65536ths.
  const cut = (side: string) => {
    const v = attrOf(picture, `crop${side}`) ?? '';
    return parseFloat(v) / (v.endsWith('f') ? 65536 : 1) || 0;
  };
  const crop = { l: cut('left'), t: cut('top'), r: cut('right'), b: cut('bottom') };
  return {
    kind: 'picture',
    ...box,
    image,
    ...(Object.values(crop).some(Boolean) ? { crop } : {}),
    geometry: RECT,
    stroke: null,
  };
}

/** A piece of SmartArt, and the picture of it PowerPoint keeps in the file: shapes in a part of their own. */
function diagramOf(ctx: Ctx, part: Part, frame: XmlElement): { data?: Part; drawing?: Part } {
  const data = loadPart(ctx, part.rels.get(attrOf(descendants(frame, 'relIds')[0], 'dm') ?? ''));
  return { data, drawing: loadPart(ctx, part.rels.get(descendants(data?.xml, 'dataModelExt')[0]?.attrs.relId ?? '')) };
}

/**
 * The colors of the words in a piece of SmartArt's shapes, by shape, where the colors chosen for it
 * give them one: black in white boxes with an outline, say. The picture of it in the file has only
 * what its style says, which is white.
 */
function wordColorsOf(ctx: Ctx, part: Part, frame: XmlElement, data: Part | undefined): Map<string, XmlElement> {
  const colors = loadPart(ctx, part.rels.get(attrOf(descendants(frame, 'relIds')[0], 'cs') ?? ''));
  const labels = new Map(
    children(colors?.xml, 'styleLbl').map((label) => [label.attrs.name, child(label, 'txFillClrLst')?.children ?? []] as const),
  );
  return new Map(
    descendants(data?.xml, 'pt').flatMap((point) => {
      const role = child(point, 'prSet')?.attrs;
      const list = labels.get(role?.presStyleLbl ?? '') ?? [];
      return list.length && point.attrs.modelId
        ? [[point.attrs.modelId, list[(Number(role?.presStyleIdx) || 0) % list.length]] as const]
        : [];
    }),
  );
}

// ---- Slides -----------------------------------------------------------------------------------

/** A slide's, layout's or master's background, if it has one of its own. */
function backgroundOf(ctx: Ctx, part: Part | undefined): DeckFill | null | undefined {
  const bg = path(part?.xml, 'cSld', 'bg');
  const fill = fillOf(ctx, part, child(bg, 'bgPr'));
  return fill === undefined ? styleFill(ctx, child(bg, 'bgRef')) : fill;
}

/** What a layout's or slide's shapes are read with: it can swap the theme's colors (light words on dark), or bring its own. */
function contextOf(ctx: Ctx, part: Part | undefined, theme: Part | undefined): Ctx {
  const own = loadPart(ctx, part?.relsByType.get('themeOverride'));
  return {
    ...ctx,
    clrMap: path(part?.xml, 'clrMapOvr', 'overrideClrMapping')?.attrs ?? ctx.clrMap,
    theme: own ? themeOf(theme, own) : ctx.theme,
  };
}

/** The slide's words, shape by shape (tables and SmartArt too) from the top down, for search and the stage display. */
function wordsOf(ctx: Ctx, slide: Part, inherit: Inherit): string {
  const isFooter = (el: XmlElement) => ['sldNum', 'dt', 'ftr'].includes(placeholderOf(el)?.type ?? '');
  const bodies = (tree: XmlElement | undefined): XmlElement[] =>
    shapesIn(tree).flatMap((el) => {
      if (isFooter(el)) return [];
      if (local(el.name) === 'grpSp') return bodies(el);
      if (local(el.name) !== 'graphicFrame') return children(el, 'txBody');
      const { drawing } = diagramOf(ctx, slide, el);
      return drawing ? bodies(child(drawing.xml, 'spTree')) : descendants(el, 'txBody');
    });
  const placed = shapesIn(path(slide.xml, 'cSld', 'spTree')).map((el) => {
    const off = first(sourcesOf(slide, el, inherit), (s) => path(child(s.el, 'spPr') ?? child(s.el, 'grpSpPr') ?? s.el, 'xfrm', 'off'));
    return { el, y: numAttr(off, 'y') ?? 0, x: numAttr(off, 'x') ?? 0 };
  });
  return readingOrder(placed, 100000)
    .flatMap(({ el }) => bodies({ ...el, children: [el] }))
    .map(plainText)
    .filter(Boolean)
    .join('\n\n');
}

/** Lumen's model of a PowerPoint file, from the files in it. */
export function parsePptx(files: Files): Deck {
  const parts = new Map<string, Part>();
  const presPath = 'ppt/presentation.xml';
  const pres = loadPart({ files, parts }, presPath);
  if (!pres) throw new Error('This isn’t a PowerPoint file (there’s no ppt/presentation.xml in it).');
  const sldSz = path(pres.xml, 'sldSz');
  const cx = numAttr(sldSz, 'cx') ?? 12192000;
  const cy = numAttr(sldSz, 'cy') ?? 6858000;
  const scale = DECK_WIDTH / cx;
  const defaultTextStyle = path(pres.xml, 'defaultTextStyle');

  const slideIds = children(path(pres.xml, 'sldIdLst'), 'sldId');
  const fonts = new Set<string>(
    children(path(pres.xml, 'embeddedFontLst'), 'embeddedFont')
      .map((f) => path(f, 'font')?.attrs.typeface ?? '')
      .filter(Boolean),
  );
  const slides: DeckSlide[] = [];
  const numbers = new Map<string, number>();
  for (const sldId of slideIds) {
    // r:id, the relationship (plain id is the slide's number).
    const relId = Object.entries(sldId.attrs).find(([k]) => k !== 'id' && local(k) === 'id')?.[1];
    const slidePath = pres.rels.get(relId ?? '');
    if (!slidePath) continue;
    const slide = loadPart({ files, parts }, slidePath);
    if (!slide) continue;
    const layout = loadPart({ files, parts }, slide.relsByType.get('slideLayout'));
    const master = loadPart({ files, parts }, layout?.relsByType.get('slideMaster'));
    const theme = loadPart({ files, parts }, master?.relsByType.get('theme'));
    const usual = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };
    const number = (numAttr(pres.xml, 'firstSlideNum') ?? 1) + slides.length;
    const masterCtx: Ctx = { files, parts, scale, theme: themeOf(theme), clrMap: path(master?.xml, 'clrMap')?.attrs ?? usual, number };
    const layoutCtx = contextOf(masterCtx, layout, theme);
    const undrawn = { count: 0 };
    const ctx = { ...contextOf(layoutCtx, slide, theme), undrawn };
    const inherit: Inherit = { layout, master, defaultTextStyle };

    const elements: DeckElement[] = [];
    // The master's and layout's own shapes, unless the slide hides them.
    const design = (from: Ctx, part: Part | undefined, inherits: Inherit) => {
      if (part)
        elements.push(...elementsOf(from, part, path(part.xml, 'cSld', 'spTree'), inherits, true).map((e) => ({ ...e, template: true })));
    };
    if (!isOff(slide.xml.attrs.showMasterSp)) {
      if (!isOff(layout?.xml.attrs.showMasterSp)) design(masterCtx, master, { master, defaultTextStyle });
      design(layoutCtx, layout, inherit);
    }
    elements.push(...elementsOf(ctx, slide, path(slide.xml, 'cSld', 'spTree'), inherit, false));

    const notes = loadPart({ files, parts }, slide.relsByType.get('notesSlide'));
    const notesBody = descendants(path(notes?.xml, 'cSld', 'spTree'), 'sp').find((sp) => placeholderOf(sp)?.type === 'body');

    numbers.set(sldId.attrs.id, slides.length + 1);
    slides.push({
      background: backgroundOf(ctx, slide) ??
        backgroundOf(layoutCtx, layout) ??
        backgroundOf(masterCtx, master) ?? { kind: 'solid', color: 'rgba(255, 255, 255, 1)' },
      elements,
      text: wordsOf(ctx, slide, inherit),
      notes: plainText(child(notesBody, 'txBody')),
      hidden: isOff(slide.xml.attrs.show),
      ...(undrawn.count ? { undrawn: undrawn.count } : {}),
    });
  }
  const sections = descendants(path(pres.xml, 'extLst'), 'section').map((sec) => ({
    name: sec.attrs.name ?? '',
    slides: descendants(sec, 'sldId').flatMap((id) => numbers.get(id.attrs.id) ?? []),
  }));
  return { width: DECK_WIDTH, height: Math.round((cy / cx) * DECK_WIDTH), slides, fonts: [...fonts], sections };
}
