/**
 * Tables in a PowerPoint file, as a group of cells: each is a shape with its words, its fill and a
 * line on each side, from the cell itself or from the table's style (the look of its header row, of
 * every other row, of its last column…). See src/import/pptx.ts.
 */
import type { DeckFill, DeckGroup, DeckShape, DeckStroke } from '../deck';
import { type Ctx, fillOf, isOn, type LineSource, loadPart, type Part, strokeOf, styleFill, styleLine } from './pptxStyle';
import { textOf } from './pptxText';
import { child, children, element, local, numAttr, parseXml, path, type XmlElement } from './xml';

interface Cell {
  tc: XmlElement;
  /** Its first and last row and column. */
  r: number;
  r2: number;
  c: number;
  c2: number;
}

const SIDES = {
  l: { ln: 'lnL', outer: 'left', inner: 'insideV', across: 'r', next: [0, -1] },
  t: { ln: 'lnT', outer: 'top', inner: 'insideH', across: 'b', next: [-1, 0] },
  r: { ln: 'lnR', outer: 'right', inner: 'insideV', across: 'l', next: [0, 1] },
  b: { ln: 'lnB', outer: 'bottom', inner: 'insideH', across: 't', next: [1, 0] },
} as const;
type Side = keyof typeof SIDES;

export function tableOf(
  ctx: Ctx,
  part: Part,
  table: XmlElement,
  box: Omit<DeckGroup, 'kind' | 'children'>,
  textStyles: (XmlElement | undefined)[],
): DeckGroup | undefined {
  const props = child(table, 'tblPr');
  const sizes = (els: XmlElement[], name: string) => els.map((el) => (numAttr(el, name) ?? 0) * ctx.scale);
  const rows = children(table, 'tr');
  const widths = sizes(children(child(table, 'tblGrid'), 'gridCol'), 'w');
  // Some programs leave a row's height out: its words make it as tall as they need (fitTables).
  const heights = sizes(rows, 'h').map((h) => Math.max(1, h));
  const upTo = (list: number[], i: number) => list.slice(0, i).reduce((sum, v) => sum + v, 0);

  const cells: Cell[] = [];
  /** The cell at each row and column, also where a merged one reaches. */
  const at: Cell[][] = rows.map(() => []);
  rows.forEach((row, r) =>
    children(row, 'tc').forEach((tc, c) => {
      if (at[r][c] || c >= widths.length) return;
      const span = (name: string, room: number) => Math.max(1, Math.min(room, numAttr(tc, name) ?? 1));
      const cell = { tc, r, c, r2: r + span('rowSpan', rows.length - r) - 1, c2: c + span('gridSpan', widths.length - c) - 1 };
      cells.push(cell);
      for (let y = r; y <= cell.r2; y++) for (let x = c; x <= cell.c2; x++) at[y][x] ??= cell;
    }),
  );
  if (!cells.length) return undefined;

  const style = styleOf(ctx, path(props, 'tableStyleId')?.text.trim());
  const has = (name: string) => isOn(props?.attrs[name]);
  /** The parts of the table a cell is in that its style may have a look for, the last winning, with the rows and columns of each. */
  const partsOf = ({ r, c, r2, c2 }: Cell) => {
    const [lastRow, lastCol] = [rows.length - 1, widths.length - 1];
    const [head, foot, first, last] = [
      has('firstRow') && r === 0,
      has('lastRow') && r2 === lastRow,
      has('firstCol') && c === 0,
      has('lastCol') && c2 === lastCol,
    ];
    const band = (i: number) => (i % 2 ? 2 : 1);
    const parts: [string | false, number, number, number, number][] = [
      ['wholeTbl', 0, lastRow, 0, lastCol],
      [has('bandRow') && !head && !foot && `band${band(r - (has('firstRow') ? 1 : 0))}H`, r, r2, 0, lastCol],
      [has('bandCol') && !first && !last && `band${band(c - (has('firstCol') ? 1 : 0))}V`, 0, lastRow, c, c2],
      [last && 'lastCol', 0, lastRow, lastCol, lastCol],
      [first && 'firstCol', 0, lastRow, 0, 0],
      [foot && 'lastRow', lastRow, lastRow, 0, lastCol],
      [head && 'firstRow', 0, 0, 0, lastCol],
      [(head || foot) && (first || last) && `${foot ? 's' : 'n'}${last ? 'e' : 'w'}Cell`, r, r2, c, c2],
    ];
    return parts.flatMap(([name, r0, r1, c0, c1]) => {
      const look = name ? child(style, name) : undefined;
      return look ? [{ look, r0, r1, c0, c1 }] : [];
    });
  };

  /** The line a cell wants on one side, and how much: more if it's the cell's own, or its header's rather than the table's. */
  const lineOf = (cell: Cell, side: Side): { rank: number; from: (LineSource | undefined)[] } => {
    const { ln, outer, inner } = SIDES[side];
    let found: { rank: number; from: (LineSource | undefined)[] } = { rank: -1, from: [] };
    partsOf(cell).forEach(({ look, r0, r1, c0, c1 }, rank) => {
      const edge = { l: cell.c === c0, t: cell.r === r0, r: cell.c2 === c1, b: cell.r2 === r1 }[side];
      const line = path(look, 'tcStyle', 'tcBdr', edge ? outer : inner);
      const drawn = child(line, 'ln');
      const from = drawn ? { part, ln: drawn } : styleLine(ctx, child(line, 'lnRef'));
      if (from) found = { rank, from: [from] };
    });
    const own = path(cell.tc, 'tcPr', ln);
    return own ? { rank: 99, from: [{ part, ln: own }, ...found.from] } : found;
  };
  /** The line between two cells is the one that's wanted more. */
  const borderOf = (cell: Cell, side: Side): DeckStroke | null => {
    const { across, next } = SIDES[side];
    const other = at[side === 'b' ? cell.r2 + 1 : cell.r + next[0]]?.[side === 'r' ? cell.c2 + 1 : cell.c + next[1]];
    const [mine, theirs] = [lineOf(cell, side), other && lineOf(other, across)];
    // The same for both: the one on the left or above, so both cells draw the same.
    const wins = theirs && (theirs.rank > mine.rank || (theirs.rank === mine.rank && (side === 'l' || side === 't')));
    return strokeOf(ctx, (wins ? theirs : mine).from);
  };

  const shapes = cells.map((cell): DeckShape => {
    const { tc, r, c, r2, c2 } = cell;
    const tcPr = child(tc, 'tcPr');
    const looks = partsOf(cell).map((p) => p.look);
    let fill: DeckFill | null | undefined;
    for (const look of looks) {
      const from = child(look, 'tcStyle');
      fill = fillOf(ctx, part, child(from, 'fill')) ?? styleFill(ctx, child(from, 'fillRef')) ?? fill;
    }
    const own = fillOf(ctx, part, tcPr);
    const txBody = child(tc, 'txBody');
    const margin = (name: string, usual: number) => String(numAttr(tcPr, name) ?? usual);
    const edges = {
      lIns: margin('marL', 91440),
      rIns: margin('marR', 91440),
      tIns: margin('marT', 45720),
      bIns: margin('marB', 45720),
      anchor: tcPr?.attrs.anchor ?? 't',
      anchorCtr: tcPr?.attrs.anchorCtr ?? '0',
      vert: tcPr?.attrs.vert ?? 'horz',
    };
    const borders = Object.fromEntries((['l', 't', 'r', 'b'] as const).flatMap((s) => [[s, borderOf(cell, s)]]).filter(([, v]) => v));
    return {
      kind: 'shape',
      x: box.x + upTo(widths, c),
      y: box.y + upTo(heights, r),
      w: upTo(widths, c2 + 1) - upTo(widths, c),
      h: upTo(heights, r2 + 1) - upTo(heights, r),
      rotation: 0,
      flipH: false,
      flipV: false,
      geometry: { preset: 'rect', adjust: {} },
      fill: (own === undefined ? fill : own) ?? null,
      stroke: null,
      ...(Object.keys(borders).length ? { borders } : {}),
      // Also with no words in it, a line of them has to fit.
      ...(txBody
        ? { text: textOf(ctx, txBody, { part, chain: [...textStyles, ...looks.map(wordStyle)], bodyPrs: [element('a:bodyPr', edges)] }) }
        : {}),
    };
  });
  const [w, h] = [upTo(widths, widths.length), upTo(heights, heights.length)];
  // Some tables or their styles have a background, which cells without a fill let through.
  const behind = child(style, 'tblBg');
  const back = fillOf(ctx, part, props) ?? fillOf(ctx, part, child(behind, 'fill')) ?? styleFill(ctx, child(behind, 'fillRef'));
  if (back)
    shapes.unshift({
      ...{ kind: 'shape', x: box.x, y: box.y, w, h, rotation: 0, flipH: false, flipV: false },
      ...{ geometry: { preset: 'rect', adjust: {} }, fill: back, stroke: null },
    });
  return { kind: 'group', ...box, w, h, table: true, children: shapes };
}

/** What a part of a style says of its words, as a text style. */
function wordStyle(look: XmlElement): XmlElement | undefined {
  const words = child(look, 'tcTxStyle');
  if (!words) return undefined;
  const flag = (name: string) => (words.attrs[name] === 'on' ? { [name]: '1' } : words.attrs[name] === 'off' ? { [name]: '0' } : {});
  const color = [...words.children, ...(child(words, 'fontRef')?.children ?? [])].find((c) => /Clr$/.test(local(c.name)));
  const font = child(words, 'fontRef')?.attrs.idx;
  const run = element('a:defRPr', { ...flag('b'), ...flag('i') }, [
    ...(color ? [element('a:solidFill', {}, [color])] : []),
    ...(font === 'major' || font === 'minor' ? [element('a:latin', { typeface: font === 'major' ? '+mj-lt' : '+mn-lt' })] : []),
  ]);
  return element('a:lstStyle', {}, [element('a:defPPr', {}, [run])]);
}

/** A table's style, by its id: the file's, or PowerPoint's own for the usual ones a file names without describing. */
function styleOf(ctx: Ctx, id: string | undefined): XmlElement | undefined {
  if (!id) return undefined;
  const listed = children(loadPart(ctx, 'ppt/tableStyles.xml')?.xml, 'tblStyle').find((s) => s.attrs.styleId === id);
  if (listed) return listed;
  if (id === '{5940675A-B579-460E-94D1-54222C63F5DA}') return parseXml(`<a:s><a:wholeTbl>${look('', '', lines('tx1'))}</a:wholeTbl></a:s>`);
  const accent = MEDIUM_STYLES[id];
  if (!accent) return undefined;
  const strong = (side = '') => look(solid(accent), words('lt1', ' b="on"'), side && lines('lt1', 38100, [side]));
  return parseXml(
    `<a:s><a:wholeTbl>${look(solid(accent, 20000), words('dk1'), lines('lt1'))}</a:wholeTbl>` +
      ['band1H', 'band1V'].map((name) => `<a:${name}>${look(solid(accent, 40000))}</a:${name}>`).join('') +
      `<a:lastCol>${strong()}</a:lastCol><a:firstCol>${strong()}</a:firstCol>` +
      `<a:lastRow>${strong('top')}</a:lastRow><a:firstRow>${strong('bottom')}</a:firstRow></a:s>`,
  );
}

/** "Medium Style 2", what PowerPoint gives a new table, in each of the theme's accent colors. */
const MEDIUM_STYLES: Record<string, string> = {
  '{073A0DAA-6AF3-43AB-8588-CEC1D06C72B9}': 'dk1',
  '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}': 'accent1',
  '{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}': 'accent2',
  '{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}': 'accent3',
  '{00A15C55-8517-42AA-B614-E9B94910E393}': 'accent4',
  '{7DF18680-E054-41AD-8BC1-D1AEF772440D}': 'accent5',
  '{93296810-A885-4BE3-A3E7-6D5BEEA58F35}': 'accent6',
};
const EDGES = ['left', 'right', 'top', 'bottom', 'insideH', 'insideV'];
const solid = (color: string, tint?: number) =>
  `<a:solidFill><a:schemeClr val="${color}">${tint ? `<a:tint val="${tint}"/>` : ''}</a:schemeClr></a:solidFill>`;
const words = (color: string, attrs = '') => `<a:tcTxStyle${attrs}><a:fontRef idx="minor"/><a:schemeClr val="${color}"/></a:tcTxStyle>`;
const lines = (color: string, width = 12700, sides = EDGES) =>
  sides.map((s) => `<a:${s}><a:ln w="${width}">${solid(color)}</a:ln></a:${s}>`).join('');
const look = (fill: string, text = '', borders = '') =>
  `${text}<a:tcStyle><a:tcBdr>${borders}</a:tcBdr>${fill && `<a:fill>${fill}</a:fill>`}</a:tcStyle>`;
