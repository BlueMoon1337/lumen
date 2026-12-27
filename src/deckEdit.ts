/**
 * Editing a PowerPoint or Keynote slide (Lumen's model of it, src/deck.ts): what the slide
 * editor's moves, resizes, text and formatting changes do. Each takes a slide and gives a new
 * one, so the editor can show a change as it's made and keep it as one step for Undo.
 *
 * Elements are addressed by their place in `slide.elements`. The slide master's and layout's
 * shapes (the slide's design, `template`) stay put; the slide's own can be changed.
 */
import type {
  DeckElement,
  DeckFill,
  DeckGroup,
  DeckLook,
  DeckParagraph,
  DeckRun,
  DeckShape,
  DeckSlide,
  DeckStroke,
  DeckText,
  EditableSlide,
} from './deck';
import { numbered } from './deckNumbers';

export const MIN_ELEMENT = 8;

export type Box = Pick<DeckElement, 'x' | 'y' | 'w' | 'h' | 'rotation'>;

/** Which corner or side a resize handle is on: -1, 0 or 1 across and down. */
export type HandleDir = { sx: -1 | 0 | 1; sy: -1 | 0 | 1 };

const replaceAt = <T>(list: T[], i: number, item: T) => list.map((x, j) => (j === i ? item : x));

export const isEditable = (e: DeckElement) => !e.template;

/** The topmost of the slide's own elements under a point, if any. */
export function elementAt(slide: DeckSlide, x: number, y: number): number | null {
  for (let i = slide.elements.length - 1; i >= 0; i--) {
    const e = slide.elements[i];
    if (isEditable(e) && contains(e, x, y)) return i;
  }
  return null;
}

/** Whether a point is in an element's box, turned as it is. */
export function contains(e: Box, x: number, y: number, slack = 6): boolean {
  const cx = e.x + e.w / 2;
  const cy = e.y + e.h / 2;
  const a = (-e.rotation * Math.PI) / 180;
  const dx = x - cx;
  const dy = y - cy;
  const lx = dx * Math.cos(a) - dy * Math.sin(a);
  const ly = dx * Math.sin(a) + dy * Math.cos(a);
  return Math.abs(lx) <= e.w / 2 + slack && Math.abs(ly) <= e.h / 2 + slack;
}

/** Moves an element (a group's shapes go with it). */
export function moveElement(e: DeckElement, dx: number, dy: number): DeckElement {
  const moved = { ...e, x: e.x + dx, y: e.y + dy };
  if (moved.kind === 'group') moved.children = moved.children.map((c) => moveElement(c, dx, dy));
  return moved;
}

/**
 * The box after dragging a resize handle by (dx, dy) on the slide: the opposite side stays
 * where it is, also when the element is turned. `keepAspect` keeps its shape (Shift).
 */
export function resizeBox(box: Box, dir: HandleDir, dx: number, dy: number, keepAspect = false): Box {
  const a = (box.rotation * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  // The drag in the element's own (unturned) directions.
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  // A side not being dragged keeps its size: a straight line (no height) stays straight.
  let w = dir.sx ? Math.max(MIN_ELEMENT, box.w + dir.sx * lx) : box.w;
  let h = dir.sy ? Math.max(MIN_ELEMENT, box.h + dir.sy * ly) : box.h;
  if (keepAspect && box.w > 0 && box.h > 0) {
    const ratio = box.w / box.h;
    if (dir.sx && dir.sy) {
      if (w / box.w > h / box.h) h = w / ratio;
      else w = h * ratio;
    } else if (dir.sx) h = w / ratio;
    else w = h * ratio;
  }
  const dw = w - box.w;
  const dh = h - box.h;
  // The middle moves half the growth, toward the handle (or both ways when keeping the shape from a side).
  const mx = dir.sx ? (dir.sx * dw) / 2 : 0;
  const my = dir.sy ? (dir.sy * dh) / 2 : 0;
  const cx = box.x + box.w / 2 + mx * cos - my * sin;
  const cy = box.y + box.h / 2 + mx * sin + my * cos;
  return { x: cx - w / 2, y: cy - h / 2, w, h, rotation: box.rotation };
}

/** Puts an element in a new box: a group's shapes are scaled into it, text keeps its size. */
export function placeElement(e: DeckElement, box: Box): DeckElement {
  const placed = { ...e, ...box };
  if (placed.kind !== 'group') return placed;
  const sx = e.w ? box.w / e.w : 1;
  const sy = e.h ? box.h / e.h : 1;
  placed.children = placed.children.map((c) => {
    // One lying on its side gets longer as the group gets taller.
    const onSide = Math.abs(Math.sin((c.rotation * Math.PI) / 180)) > Math.SQRT1_2;
    const w = c.w * (onSide ? sy : sx);
    const h = c.h * (onSide ? sx : sy);
    const x = box.x + (c.x + c.w / 2 - e.x) * sx - w / 2;
    const y = box.y + (c.y + c.h / 2 - e.y) * sy - h / 2;
    return placeElement(c, { x, y, w, h, rotation: c.rotation });
  });
  return placed;
}

/** A table with its rows as tall as their cells need. One over several rows makes the last of them taller. */
export function growRows(table: DeckGroup, needs: (cell: DeckShape) => number): DeckGroup {
  const tops = [...new Set(table.children.map((c) => c.y))].sort((a, b) => a - b);
  const heights = tops.map((y, i) => (tops[i + 1] ?? table.y + table.h) - y);
  const upTo = (i: number) => heights.slice(0, i).reduce((sum, h) => sum + h, 0);
  /** The first row a cell is in, and the one after its last. */
  const rowsOf = (c: DeckElement) => {
    const from = tops.indexOf(c.y);
    const to = tops.findIndex((y, i) => i > from && y > c.y + c.h - 0.5);
    return [from, to < 0 ? tops.length : to];
  };
  const places = table.children.map((cell) => ({ cell, rows: rowsOf(cell) }));
  for (const { cell, rows } of [...places].sort((a, b) => a.rows[1] - a.rows[0] - (b.rows[1] - b.rows[0])))
    if (cell.kind === 'shape') heights[rows[1] - 1] += Math.max(0, needs(cell) - (upTo(rows[1]) - upTo(rows[0])));
  return {
    ...table,
    h: upTo(tops.length),
    children: places.map(({ cell, rows }) => ({ ...cell, y: table.y + upTo(rows[0]), h: upTo(rows[1]) - upTo(rows[0]) })),
  };
}

export const rotateElement = (e: DeckElement, degrees: number): DeckElement => ({ ...e, rotation: ((degrees % 360) + 360) % 360 });

export function updateElement(slide: DeckSlide, i: number, change: (e: DeckElement) => DeckElement): DeckSlide {
  const e = slide.elements[i];
  return e ? { ...slide, elements: replaceAt(slide.elements, i, change(e)) } : slide;
}

export function deleteElement(slide: DeckSlide, i: number): DeckSlide {
  return { ...slide, elements: slide.elements.filter((_, j) => j !== i) };
}

/** A copy just below and to the right of the original, in front of it. Returns the copy's place. */
export function duplicateElement(slide: DeckSlide, i: number): { slide: DeckSlide; index: number } {
  const e = slide.elements[i];
  if (!e) return { slide, index: i };
  const copy = moveElement(structuredClone(e), 30, 30);
  const elements = [...slide.elements];
  elements.splice(i + 1, 0, copy);
  return { slide: { ...slide, elements }, index: i + 1 };
}

/**
 * Moves an element forward (1) or back (-1) one, or to the front or back (±Infinity). It never
 * goes behind the slide's design. Returns its new place.
 */
export function restackElement(slide: DeckSlide, i: number, by: number): { slide: DeckSlide; index: number } {
  const floor = slide.elements.filter((e) => e.template).length;
  const last = slide.elements.length - 1;
  const to = Math.max(floor, Math.min(last, by === Infinity ? last : by === -Infinity ? floor : i + by));
  if (to === i || !slide.elements[i]) return { slide, index: i };
  const elements = [...slide.elements];
  const [e] = elements.splice(i, 1);
  elements.splice(to, 0, e);
  return { slide: { ...slide, elements }, index: to };
}

export function addElement(slide: DeckSlide, e: DeckElement): { slide: DeckSlide; index: number } {
  return { slide: { ...slide, elements: [...slide.elements, e] }, index: slide.elements.length };
}

// ---- Making new things --------------------------------------------------------------------------

/** The slide being changed: where new things go, and whether it's over something else or on white paper. */
type Within = Pick<EditableSlide, 'slide' | 'transparent'>;

/**
 * The text a new text box or shape starts with: the slide's own body text's look, or plain: black,
 * but white on a slide that's seen through, as those over a dark background or a video are.
 */
function textLook({ slide, transparent }: Within): DeckLook {
  const runs = slide.elements.flatMap(function all(e): DeckRun[] {
    if (e.kind === 'group') return e.children.flatMap(all);
    return e.kind === 'shape' && e.text && !e.template && e.placeholder !== 'title' && e.placeholder !== 'ctrTitle'
      ? e.text.paragraphs.flatMap((p) => p.runs.filter((r) => r.text.trim()))
      : [];
  });
  const r = runs[0];
  return {
    font: r?.font ?? '"Helvetica Neue", Arial, sans-serif',
    size: r?.size ?? 48,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    color: r?.color ?? (transparent ? 'rgba(255, 255, 255, 1)' : 'rgba(0, 0, 0, 1)'),
    caps: false,
    baseline: 0,
  };
}

function paragraphOf(text: string, look: DeckLook, align: DeckParagraph['align'] = 'left'): DeckParagraph {
  return {
    align,
    marginLeft: 0,
    indent: 0,
    lineSpacing: { factor: 1 },
    spaceBefore: 0,
    spaceAfter: 0,
    runs: text ? [{ ...look, text }] : [],
    emptySize: look.size,
    ...(text ? {} : { empty: look }),
  };
}

const plainBox = { rotation: 0, flipH: false, flipV: false };

export function newTextBox(on: EditableSlide, text = 'Text'): DeckShape {
  const { width, height } = on;
  const look = textLook(on);
  const h = look.size * 1.2 + 40;
  return {
    kind: 'shape',
    x: width * 0.2,
    y: (height - h) / 2,
    w: width * 0.6,
    h,
    ...plainBox,
    geometry: { preset: 'rect', adjust: {} },
    fill: null,
    stroke: null,
    text: {
      paragraphs: [paragraphOf(text, look, 'center')],
      insets: { l: 19, t: 10, r: 19, b: 10 },
      anchor: 'top',
      wrap: true,
      fontScale: 1,
      lineReduction: 0,
    },
  };
}

/** Text to type in a shape that has none: white on a dark one, as PowerPoint's, or else the slide's usual. */
export function newShapeText(within: Within, shape: DeckShape): DeckText {
  const look = textLook(within);
  const on = shape.fill?.kind === 'solid' ? hexOf(shape.fill.color) : null;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(on?.hex.slice(i, i + 2) ?? '', 16));
  const color = !on || on.alpha < 0.5 ? look.color : 0.3 * r + 0.59 * g + 0.11 * b < 160 ? 'rgba(255, 255, 255, 1)' : 'rgba(0, 0, 0, 1)';
  return {
    paragraphs: [paragraphOf('', { ...look, color }, 'center')],
    insets: { l: 19, t: 10, r: 19, b: 10 },
    anchor: 'middle',
    wrap: true,
    fontScale: 1,
    lineReduction: 0,
  };
}

export const SHAPE_PRESETS = [
  { preset: 'rect', label: 'Rectangle' },
  { preset: 'roundRect', label: 'Rounded Rectangle' },
  { preset: 'ellipse', label: 'Oval' },
  { preset: 'triangle', label: 'Triangle' },
  { preset: 'rtTriangle', label: 'Right Triangle' },
  { preset: 'line', label: 'Line' },
] as const;

export function newShape(preset: string, width: number, height: number, color = 'rgba(68, 114, 196, 1)'): DeckShape {
  const line = preset === 'line';
  const size = Math.min(width, height) * 0.3;
  return {
    kind: 'shape',
    x: (width - size) / 2,
    y: (height - (line ? 0 : size)) / 2,
    w: size,
    h: line ? 0 : size,
    ...plainBox,
    geometry: { preset, adjust: {} },
    fill: line ? null : { kind: 'solid', color },
    stroke: line ? { color, width: 6 } : null,
  };
}

/** A picture stored in Lumen (`media:<id>`), as large as fits in the middle of the slide. */
export function newPicture(mediaId: string, natural: { w: number; h: number }, width: number, height: number): DeckElement {
  const k = Math.min((width * 0.6) / natural.w, (height * 0.6) / natural.h, 1);
  const w = natural.w * k;
  const h = natural.h * k;
  return {
    kind: 'picture',
    x: (width - w) / 2,
    y: (height - h) / 2,
    w,
    h,
    ...plainBox,
    image: `media:${mediaId}`,
    geometry: { preset: 'rect', adjust: {} },
    stroke: null,
  };
}

/** A new slide with the same design (background, master and layout shapes) as `like`. */
export function blankSlideLike(like: DeckSlide): DeckSlide {
  return { background: like.background, elements: like.elements.filter((e) => e.template), text: '', notes: '', hidden: false };
}

// ---- Formatting ---------------------------------------------------------------------------------

export interface TextFormat {
  font: string;
  size: number;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: DeckParagraph['align'];
  anchor: DeckText['anchor'];
}

/** How a text box's text looks, from its first run (what the inspector shows). */
export function textFormat(t: DeckText): TextFormat {
  const p = t.paragraphs.find((x) => x.runs.some((r) => r.text)) ?? t.paragraphs[0];
  const r = p?.runs.find((x) => x.text) ?? p?.empty ?? p?.runs[0];
  return {
    font: r?.font ?? 'sans-serif',
    size: (r?.size ?? p?.emptySize ?? 48) * t.fontScale,
    color: r?.color ?? 'rgba(0, 0, 0, 1)',
    bold: !!r?.bold,
    italic: !!r?.italic,
    underline: !!r?.underline,
    align: p?.align ?? 'left',
    anchor: t.anchor,
  };
}

/** Changes the look of all of a text box's text. A size is as shown, so it settles PowerPoint's shrink-to-fit. */
export function formatText(t: DeckText, patch: Partial<TextFormat>): DeckText {
  const runPatch: Partial<DeckRun> = {};
  if (patch.font !== undefined) runPatch.font = patch.font;
  if (patch.color !== undefined) runPatch.color = patch.color;
  if (patch.bold !== undefined) runPatch.bold = patch.bold;
  if (patch.italic !== undefined) runPatch.italic = patch.italic;
  if (patch.underline !== undefined) runPatch.underline = patch.underline;
  // A new size: every run scales by the same amount, so sizes within the box keep their proportions.
  const current = textFormat(t).size;
  const k = patch.size !== undefined && current > 0 ? patch.size / current : 1;
  const scaled = patch.size !== undefined;
  const resize = scaled ? t.fontScale * k : 1;
  const restyle = <T extends DeckLook>(r: T): T => ({
    ...r,
    ...runPatch,
    size: r.size * resize,
    ...(r.spacing ? { spacing: r.spacing * resize } : {}),
  });
  return {
    ...t,
    anchor: patch.anchor ?? t.anchor,
    fontScale: scaled ? 1 : t.fontScale,
    lineReduction: scaled ? 0 : t.lineReduction,
    paragraphs: t.paragraphs.map((p) => ({
      ...p,
      align: patch.align ?? p.align,
      emptySize: p.emptySize * resize,
      // The space between paragraphs is of the size they're shown at, as their words are; lines of a fixed height aren't.
      spaceBefore: p.spaceBefore * resize,
      spaceAfter: p.spaceAfter * resize,
      lineSpacing: 'px' in p.lineSpacing ? { px: p.lineSpacing.px * k } : p.lineSpacing,
      runs: p.runs.map(restyle),
      ...(p.empty ? { empty: restyle(p.empty) } : {}),
    })),
  };
}

export const setFill = (e: DeckElement, fill: DeckFill | null): DeckElement => (e.kind === 'shape' ? { ...e, fill } : e);
export const setStroke = (e: DeckElement, stroke: DeckStroke | null): DeckElement =>
  e.kind === 'shape' || e.kind === 'picture' ? { ...e, stroke } : e;

// ---- Words --------------------------------------------------------------------------------------

const UNSPOKEN = new Set(['sldNum', 'dt', 'ftr']);

export const textOf = (t: DeckText) => t.paragraphs.map((p) => p.runs.map((r) => (r.br ? '\n' : r.text)).join('')).join('\n');

/** The slide's own shapes with words, from the top down (not the slide number, date or footer). */
function wordedShapes(slide: DeckSlide): (DeckShape & { text: DeckText })[] {
  const found: (DeckShape & { text: DeckText })[] = [];
  const walk = (e: DeckElement) => {
    if (e.template) return;
    if (e.kind === 'group') return e.children.forEach(walk);
    if (e.kind !== 'shape' || !e.text || UNSPOKEN.has(e.placeholder ?? '')) return;
    if (textOf(e.text).trim()) found.push(e as DeckShape & { text: DeckText });
  };
  slide.elements.forEach(walk);
  return found.sort((a, b) => (Math.abs(a.y - b.y) > 10 ? a.y - b.y : a.x - b.x));
}

/** A slide's words, its own shapes' text from the top down (not the slide number, date or footer). */
export function slideWordsOf(slide: DeckSlide): string {
  return wordedShapes(slide)
    .map((e) => textOf(e.text).trim())
    .join('\n\n');
}

/** A line of a text box: a paragraph, or the part of one between line breaks. */
interface BoxLine {
  runs: DeckRun[];
  text: string;
  gone?: boolean;
  /** Lines typed in after it, and (the first line only) before it. */
  after: string[];
  before: string[];
}

/**
 * The line's words as `text`: each letter kept keeps its formatting, and what's typed in takes
 * that of the letter before it (or of the one it replaces), as typing does.
 */
function retype(runs: DeckRun[], text: string): DeckRun[] {
  const old = runs.map((r) => r.text).join('');
  const owner = runs.flatMap((r, k) => Array.from({ length: r.text.length }, () => k));
  const parts = runs.map(() => '');
  const n = old.length;
  const m = text.length;
  if (n * m > 250_000) {
    // A very long line: what's the same at its start and end is kept, the rest is what was typed.
    let from = 0;
    while (from < n && from < m && old[from] === text[from]) from++;
    let tail = 0;
    while (tail < n - from && tail < m - from && old[n - 1 - tail] === text[m - 1 - tail]) tail++;
    for (let i = 0; i < from; i++) parts[owner[i]] += old[i];
    parts[from ? owner[from - 1] : 0] += text.slice(from, m - tail);
    for (let i = n - tail; i < n; i++) parts[owner[i]] += old[i];
  } else {
    // The most letters kept, in order.
    const common = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        common[i][j] = old[i] === text[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    let i = 0;
    let j = 0;
    let at = 0;
    while (i < n || j < m) {
      if (i < n && j < m && old[i] === text[j] && common[i][j] === common[i + 1][j + 1] + 1) {
        at = owner[i];
        parts[at] += old[i++];
        j++;
      } else if (i < n && (j === m || common[i + 1][j] >= common[i][j + 1])) at = owner[i++];
      else parts[at] += text[j++];
    }
  }
  const out = runs.map((r, k) => ({ ...r, text: parts[k] })).filter((r) => r.text);
  return out.length ? out : [{ ...runs[0], text: '' }];
}

/** A paragraph with none of its words left: those typed there later look like its first. */
const emptied = (p: DeckParagraph): DeckParagraph => {
  const first = p.runs.find((r) => r.text) ?? p.runs[0];
  if (!first) return p;
  const { text: _text, br: _br, ...empty } = first;
  return { ...p, runs: [], emptySize: empty.size, empty };
};

/** A run like `like` with `text`, for a line typed in. */
const runLike = (like: DeckRun, text: string): DeckRun => {
  const run: DeckRun = { ...like, text };
  delete run.br;
  return run;
};

/**
 * The slide with `words` (a line each, as Reflow shows a laid-out slide) in its text boxes, read
 * in the order slideWordsOf reads them. A changed line keeps the formatting of the words around
 * the change, a line typed in takes the line before it's (in its box), and one taken out goes.
 * Null when there's no text box to put words in.
 */
export function withWords(slide: DeckSlide, words: string): DeckSlide | null {
  const next = structuredClone(slide);
  const want = words
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const boxes = wordedShapes(next).map((shape) => ({
    shape,
    paragraphs: shape.text.paragraphs.map((para) => {
      // Its lines, split at its line breaks; the break itself, to join them again.
      const lines: BoxLine[] = [{ runs: [], text: '', after: [], before: [] }];
      for (const run of para.runs) {
        if (run.br) lines.push({ runs: [], text: '', after: [], before: [] });
        else lines[lines.length - 1].runs.push(run);
      }
      lines.forEach((l) => (l.text = l.runs.map((r) => r.text).join('')));
      return { para, lines, br: para.runs.find((r) => r.br) };
    }),
  }));
  const lines = boxes.flatMap((b) => b.paragraphs.flatMap((p) => p.lines)).filter((l) => l.text.trim());
  if (!lines.length) return want.length ? null : next;

  // The lines kept, in order (the longest run of unchanged ones); between them, changed ones in
  // place of old ones, then those typed in or taken out.
  const have = lines.map((l) => l.text.trim());
  const common = Array.from({ length: have.length + 1 }, () => new Array<number>(want.length + 1).fill(0));
  for (let i = have.length - 1; i >= 0; i--)
    for (let j = want.length - 1; j >= 0; j--)
      common[i][j] = have[i] === want[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  let last: BoxLine | null = null;
  let gone: number[] = [];
  let added: string[] = [];
  const settle = () => {
    added.forEach((text, k) => {
      if (k < gone.length) {
        const line = lines[gone[k]];
        // Its spaces at either end as they were.
        const lead = line.text.match(/^\s*/)![0];
        const trail = line.text.slice(lead.length).match(/\s*$/)![0];
        line.runs = retype(line.runs, lead + text + trail);
        last = line;
      } else if (last) last.after.push(text);
      else lines[0].before.push(text);
    });
    gone.slice(added.length).forEach((i) => (lines[i].gone = true));
    gone = [];
    added = [];
  };
  let i = 0;
  let j = 0;
  while (i < have.length && j < want.length) {
    if (have[i] === want[j]) {
      settle();
      last = lines[i++];
      j++;
    } else if (common[i + 1][j] >= common[i][j + 1]) gone.push(i++);
    else added.push(want[j++]);
  }
  while (i < have.length) gone.push(i++);
  while (j < want.length) added.push(want[j++]);
  settle();

  for (const box of boxes) {
    const out: DeckParagraph[] = [];
    for (const { para, lines: parts, br } of box.paragraphs) {
      const split = parts.length > 1;
      const before: DeckParagraph[] = [];
      const after: DeckParagraph[] = [];
      const kept: DeckRun[][] = [];
      const own = (runs: DeckRun[]) => ({ ...para, runs });
      parts.forEach((line, k) => {
        const first = line.runs.find((r) => r.text) ?? line.runs[0];
        const final = [...line.runs].reverse().find((r) => r.text) ?? first;
        // Typed in: a line of this paragraph when it's split by line breaks, else a paragraph like it.
        if (line.before.length) {
          const runs = line.before.map((t) => [runLike(first, t)]);
          if (split) kept.push(...runs);
          else before.push(...runs.map(own));
        }
        if (!line.gone) kept.push(line.runs);
        if (line.after.length) {
          const runs = line.after.map((t) => [runLike(final, t)]);
          if (split && k < parts.length - 1) kept.push(...runs);
          else after.push(...runs.map(own));
        }
      });
      out.push(...before);
      // A paragraph whose words were all taken out goes (an empty one, a gap between lines, stays).
      const worded = parts.some((l) => l.text.trim());
      const left = kept.some((runs) => runs.some((r) => r.text.trim()));
      if (kept.length && (left || !worded)) out.push(own(kept.flatMap((runs, k) => (k && br ? [br, ...runs] : runs))));
      out.push(...after);
    }
    box.shape.text.paragraphs = numbered(out.length ? out : [emptied(box.paragraphs[0].para)]);
  }
  next.text = slideWordsOf(next);
  return next;
}

/** The colour as #rrggbb (for colour pickers) and its opacity. */
export function hexOf(color: string): { hex: string; alpha: number } {
  const m = color.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/);
  if (m) {
    const hex = `#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`;
    return { hex, alpha: m[4] === undefined ? 1 : Number(m[4]) };
  }
  if (/^#[0-9a-f]{6}$/i.test(color)) return { hex: color.toLowerCase(), alpha: 1 };
  return { hex: '#000000', alpha: 1 };
}

export function rgba(hex: string, alpha = 1): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
