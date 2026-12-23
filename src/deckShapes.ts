/**
 * PowerPoint's shapes: outlines of lines and arcs between points worked out by formulas from the
 * shape's size and its adjustments (how round a corner is, how long an arrow's head), and the area
 * its text goes in. The built-in ones are those of the Office Open XML standard (ECMA-376, Part 1,
 * presetShapeDefinitions.xml, © Ecma International), in presetShapes.json: a line each, as
 * "adjustments|formulas|text area|path|path…". A shape drawn in PowerPoint is worked out the same way.
 */
import type { DeckGeometry, DeckPath, DeckShape } from './deck';
import type { Box } from './deckEdit';
import presets from './presetShapes.json';

export interface ShapeDef {
  /** Its adjustments, then its formulas: a name each, and a number, another's name or a formula. */
  guides: [name: string, formula: string][];
  /** The left, top, right and bottom of its text area; the whole box if none. */
  area: string[];
  /** Each path's own box (0: the shape's), fill, and steps: "M x y L x y A wR hR start sweep Z". */
  paths: { w: number; h: number; fill?: string; stroke: boolean; steps: string[] }[];
}

/** Angles are in 60,000ths of a degree. */
const toAngle = (radians: number) => (radians / Math.PI) * 10800000;
const toRadians = (angle: number) => (angle / 10800000) * Math.PI;

const FORMULAS: Record<string, (a: number, b: number, c: number) => number> = {
  val: (a) => a,
  '*/': (a, b, c) => (a * b) / c,
  '+-': (a, b, c) => a + b - c,
  '+/': (a, b, c) => (a + b) / c,
  '?:': (a, b, c) => (a > 0 ? b : c),
  abs: (a) => Math.abs(a),
  at2: (a, b) => toAngle(Math.atan2(b, a)),
  cat2: (a, b, c) => a * Math.cos(Math.atan2(c, b)),
  cos: (a, b) => a * Math.cos(toRadians(b)),
  max: (a, b) => Math.max(a, b),
  min: (a, b) => Math.min(a, b),
  mod: (a, b, c) => Math.hypot(a, b, c),
  pin: (a, b, c) => Math.max(a, Math.min(b, c)),
  sat2: (a, b, c) => a * Math.sin(Math.atan2(c, b)),
  sin: (a, b) => a * Math.sin(toRadians(b)),
  sqrt: (a) => Math.sqrt(a),
  tan: (a, b) => a * Math.tan(toRadians(b)),
};

const ANGLES = {
  cd2: 10800000,
  cd4: 5400000,
  cd8: 2700000,
  '3cd4': 16200000,
  '3cd8': 8100000,
  '5cd8': 13500000,
  '7cd8': 18900000,
};

/** What the names and numbers of a shape come to in a w × h box, once its formulas are worked out. */
function valuesOf(def: ShapeDef, w: number, h: number, adjust: Record<string, number>) {
  const known: Record<string, number> = {
    ...{ w, h, l: 0, t: 0, r: w, b: h, hc: w / 2, vc: h / 2, ss: Math.min(w, h), ls: Math.max(w, h) },
    ...ANGLES,
  };
  const value = (name: string): number => {
    if (Object.hasOwn(known, name)) return known[name];
    // A part of a side ("wd2" is half the width), or a plain number.
    const part = /^(w|h|ss|ls)d(\d+)$/.exec(name);
    return part ? known[part[1]] / Number(part[2]) : Number(name) || 0;
  };
  for (const [name, formula] of def.guides) {
    const [op, a = '0', b = '0', c = '0'] = formula.split(/\s+/);
    const v = adjust[name] ?? (FORMULAS[op] ? FORMULAS[op](value(a), value(b), value(c)) : value(op));
    known[name] = Number.isFinite(v) ? v : 0;
  }
  return value;
}

function commandsOf(steps: string[], value: (name: string) => number): DeckPath['commands'] {
  const out: DeckPath['commands'] = [];
  let i = 0;
  const next = () => value(steps[i++]);
  while (i < steps.length) {
    const op = steps[i++];
    if (op === 'M' || op === 'L') out.push({ op, x: next(), y: next() });
    else if (op === 'Q') out.push({ op, x1: next(), y1: next(), x: next(), y: next() });
    else if (op === 'C') out.push({ op, x1: next(), y1: next(), x2: next(), y2: next(), x: next(), y: next() });
    else if (op === 'A') out.push({ op, wR: next(), hR: next(), stAng: next() / 60000, swAng: next() / 60000 });
    else if (op === 'Z') out.push({ op });
  }
  return out;
}

/** The parts of a shape drawn lighter or darker than its fill (a cube's sides, a can's top). */
const SHADES: Record<string, number> = { lighten: 0.4, lightenLess: 0.2, darken: -0.4, darkenLess: -0.2 };

/** A shape in a w × h box: its paths, and the area its text goes in. */
export function shapeIn(def: ShapeDef, w: number, h: number, adjust: Record<string, number> = {}): Worked {
  const value = valuesOf(def, w, h, adjust);
  const [l, t, r, b] = def.area.length ? def.area.map(value) : [0, 0, w, h];
  return {
    paths: def.paths.map((p) => ({
      w: p.w || w,
      h: p.h || h,
      fill: p.fill !== 'none',
      stroke: p.stroke,
      ...(p.fill && SHADES[p.fill] ? { shade: SHADES[p.fill] } : {}),
      commands: commandsOf(p.steps, value),
    })),
    area: { l, t, r, b },
  };
}

interface Worked {
  paths: DeckPath[];
  area: { l: number; t: number; r: number; b: number };
}

const parsed = new Map<string, ShapeDef>();

/** A built-in shape's definition; a rectangle's for a name that isn't one. */
function presetOf(name: string): ShapeDef {
  const text = Object.hasOwn(presets, name) ? (presets as Record<string, string>)[name] : presets.rect;
  let def = parsed.get(name);
  if (!def) {
    const [adjustments, formulas, area, ...paths] = text.split('|');
    const list = [adjustments, formulas].flatMap((s) => (s ? s.split(',') : []));
    def = {
      guides: list.map((g) => [g.slice(0, g.indexOf(' ')), g.slice(g.indexOf(' ') + 1)]),
      area: area ? area.split(' ') : [],
      paths: paths.map((p) => {
        const steps = p.split(' ');
        const flags = Object.fromEntries(steps.filter((s) => s.includes('=')).map((s) => s.split('=')));
        return {
          w: Number(flags.w) || 0,
          h: Number(flags.h) || 0,
          fill: flags.fill,
          stroke: flags.stroke !== 'no',
          steps: steps.filter((s) => !s.includes('=')),
        };
      }),
    };
    parsed.set(name, def);
  }
  return def;
}

/** An element's outline in a w × h box, and the area its text goes in. */
export function geometryIn(g: DeckGeometry, w: number, h: number): Worked {
  if ('preset' in g) return shapeIn(presetOf(g.preset), w, h, g.adjust);
  const a = g.area ?? { l: 0, t: 0, r: 1, b: 1 };
  return { paths: g.paths, area: { l: a.l * w, t: a.t * h, r: a.r * w, b: a.b * h } };
}

/** Whether an element is just its box, so nothing has to be cut to its shape. */
export const isBox = (g: DeckGeometry) => 'preset' in g && g.preset === 'rect';

/** The box a shape's words are set in: its text area, turned as they are, about its own middle. */
export function textFrame(e: DeckShape): Box {
  const { area } = geometryIn(e.geometry, e.w, e.h);
  // A flip moves the area over with the shape. One top to bottom turns the words upside down.
  const across = ((area.l + area.r) / 2 - e.w / 2) * (e.flipH === e.flipV ? 1 : -1);
  const down = (area.t + area.b) / 2 - e.h / 2;
  const rotation = e.rotation + (e.flipV ? 180 : 0);
  const [cos, sin] = [Math.cos((rotation * Math.PI) / 180), Math.sin((rotation * Math.PI) / 180)];
  const { turn = 0, rotation: more = 0 } = e.text ?? {};
  const [aw, ah] = [Math.max(0, area.r - area.l), Math.max(0, area.b - area.t)];
  const [w, h] = turn ? [ah, aw] : [aw, ah];
  return {
    x: e.x + e.w / 2 + across * cos - down * sin - w / 2,
    y: e.y + e.h / 2 + across * sin + down * cos - h / 2,
    w,
    h,
    rotation: rotation + more + turn,
  };
}
