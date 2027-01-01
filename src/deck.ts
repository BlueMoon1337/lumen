/**
 * Slides from PowerPoint (and, where it can be read, Keynote) as Lumen keeps them: each slide's
 * shapes, pictures and text with their positions, fills and formatting, resolved from the file's
 * masters, layouts and theme. Lumen draws them into pictures to show (src/deckRender.ts), and
 * keeps the model with the presentation, so they can be redrawn, searched and edited.
 *
 * Positions and sizes are pixels of a slide 1920 wide (its height follows the file's shape);
 * font sizes are pixels at that size too.
 */

export const DECK_WIDTH = 1920;

/** A CSS color, e.g. "rgba(38, 50, 72, 1)". */
export type DeckColor = string;

export type DeckFill =
  | { kind: 'solid'; color: DeckColor }
  | {
      kind: 'gradient';
      angle: number;
      /** That's its angle in a square, which is then stretched to the box. */
      scaled?: boolean;
      radial: boolean;
      /** Where a radial one starts, as fractions of the box; its middle if not given. */
      center?: { x: number; y: number };
      stops: { pos: number; color: DeckColor }[];
    }
  | { kind: 'image'; image: string; crop?: DeckCrop; alpha?: number; tile?: boolean | DeckTile; recolor?: DeckRecolor }
  /** The slide's background, as if looking through what's behind the shape. */
  | { kind: 'background' };

/** How much of a picture is cut off each side, as fractions of it; less than 0 leaves space there. */
export interface DeckCrop {
  l: number;
  t: number;
  r: number;
  b: number;
}

/** A picture repeated over a box: slide pixels to one of its own, and how far it's moved from the corner or side it starts at. */
export interface DeckTile {
  scaleX: number;
  scaleY: number;
  x: number;
  y: number;
  /** 0 (left, top) to 1 (right, bottom). */
  alignX: number;
  alignY: number;
}

/** PowerPoint's Color changes to a picture. */
export interface DeckRecolor {
  /** What black and white become, and the grays between them. */
  duotone?: [DeckColor, DeckColor];
  /** -1 to 1. */
  bright?: number;
  contrast?: number;
  /** A color made see-through. */
  clear?: DeckColor;
}

export interface DeckShadow {
  color: DeckColor;
  /** As a canvas and CSS count it. */
  blur: number;
  dx: number;
  dy: number;
  /** How large it is beside what casts it, and the spot where the two meet, as fractions of its box. */
  size?: { x: number; y: number; at: { x: number; y: number } };
}

/** Light around something: nearly solid beside it, and gone at its radius. */
export interface DeckGlow {
  color: DeckColor;
  radius: number;
}

export interface DeckArrow {
  type: 'triangle' | 'stealth' | 'arrow' | 'diamond' | 'oval';
  /** Its width and length, as multiples of the line's width. */
  w: number;
  l: number;
}

export interface DeckStroke {
  color: DeckColor;
  width: number;
  dash?: number[];
  cap?: 'round' | 'square';
  /** Corners are round if not given. */
  join?: 'miter' | 'bevel';
  /** The arrowheads at its ends. */
  start?: DeckArrow;
  end?: DeckArrow;
}

export interface DeckRun {
  text: string;
  /** A CSS font family list. */
  font: string;
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: DeckColor;
  caps: boolean;
  /** Raised or lowered, as a fraction of the size (superscript 0.3, subscript -0.25), and smaller. */
  baseline: number;
  smallCaps?: boolean;
  /** Extra space after each letter, in px. */
  spacing?: number;
  outline?: Pick<DeckStroke, 'color' | 'width'>;
  highlight?: DeckColor;
  shadow?: DeckShadow;
  glow?: DeckGlow;
  /** A line break (<a:br/>), rather than text. */
  br?: boolean;
}

/** How words look. */
export type DeckLook = Omit<DeckRun, 'text' | 'br'>;

export interface DeckBullet {
  /** The bullet's text: a character, or the number ("3."). */
  text: string;
  font?: string;
  color?: DeckColor;
  /** Size as a fraction of the text's. */
  scale: number;
  /** A number that follows from those before it: how it's written (PowerPoint's name for it), and its list's first. */
  auto?: { type: string; start: number };
}

export interface DeckParagraph {
  align: 'left' | 'center' | 'right' | 'justify';
  /** Where the text starts, and where its first line starts (relative to that), in px. */
  marginLeft: number;
  indent: number;
  /** Line spacing: a multiple of the font's line (1 = single), or an exact height in px. */
  lineSpacing: { factor: number } | { px: number };
  spaceBefore: number;
  spaceAfter: number;
  /** Not drawn while there are no words. */
  bullet?: DeckBullet;
  /** How deep in a list it is, from 0. */
  level?: number;
  runs: DeckRun[];
  /** The size of an empty paragraph's line, and how words typed there look. */
  emptySize: number;
  empty?: DeckLook;
  /** Tab stops from the text area's left edge, and how far apart those after them are. */
  tabs?: { x: number; align: 'left' | 'center' | 'right' }[];
  tabSize?: number;
}

export interface DeckText {
  paragraphs: DeckParagraph[];
  insets: { l: number; t: number; r: number; b: number };
  anchor: 'top' | 'middle' | 'bottom';
  wrap: boolean;
  /** PowerPoint's "shrink text on overflow", as it saved it. */
  fontScale: number;
  lineReduction: number;
  /** Vertical text: turned a quarter clockwise, or the other way. */
  turn?: 90 | 270;
  /** Turned this much (degrees) more than its shape. */
  rotation?: number;
  /** The text as a block in the middle, its lines aligned within it. */
  centered?: boolean;
  columns?: number;
  columnGap?: number;
}

/** A path in its own w × h box, scaled to the shape's. */
export interface DeckPath {
  w: number;
  h: number;
  fill: boolean;
  stroke: boolean;
  /** Lighter (up to 1) or darker (down to -1) than the shape's fill. */
  shade?: number;
  commands: (
    | { op: 'M' | 'L'; x: number; y: number }
    | { op: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
    | { op: 'Q'; x1: number; y1: number; x: number; y: number }
    | { op: 'A'; wR: number; hR: number; stAng: number; swAng: number }
    | { op: 'Z' }
  )[];
}

export type DeckGeometry =
  | { preset: string; adjust: Record<string, number> }
  /** `area` is where text goes, as fractions of the box; all of it if not given. */
  | { paths: DeckPath[]; area?: { l: number; t: number; r: number; b: number } };

interface DeckBox {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Degrees clockwise. */
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  /** From the slide master or layout (the slide's design), rather than the slide itself. */
  template?: boolean;
  /** The placeholder it fills: title, body, sldNum (slide number)… */
  placeholder?: string;
}

interface DeckEffects {
  shadow?: DeckShadow;
  glow?: DeckGlow;
  /** The shadow that what's around it casts on it, as on something cut out. */
  innerShadow?: DeckShadow;
}

export interface DeckShape extends DeckBox, DeckEffects {
  kind: 'shape';
  geometry: DeckGeometry;
  fill: DeckFill | null;
  /** Another fill, mixed with that one. */
  overlay?: { fill: DeckFill; blend: GlobalCompositeOperation };
  stroke: DeckStroke | null;
  /** A table cell's own lines at its sides (left, top, right, bottom). */
  borders?: { l?: DeckStroke; t?: DeckStroke; r?: DeckStroke; b?: DeckStroke };
  text?: DeckText;
}

export interface DeckPicture extends DeckBox, DeckEffects {
  kind: 'picture';
  /** The picture's path in the file (ppt/media/image3.png), or "media:<id>" for one stored in Lumen. */
  image: string;
  crop?: DeckCrop;
  alpha?: number;
  recolor?: DeckRecolor;
  geometry: DeckGeometry;
  /** What shows behind a picture that's partly see-through. */
  fill?: DeckFill;
  stroke: DeckStroke | null;
}

export interface DeckGroup extends DeckBox {
  kind: 'group';
  children: DeckElement[];
  /** A table: its children are its cells, whose rows grow with their words. */
  table?: boolean;
}

export type DeckElement = DeckShape | DeckPicture | DeckGroup;

export interface DeckSlide {
  background: DeckFill | null;
  /** The master's and layout's own shapes first, then the slide's. */
  elements: DeckElement[];
  /** The slide's words, top to bottom, for search and the stage display. */
  text: string;
  /** The speaker notes. */
  notes: string;
  hidden: boolean;
  /** How many charts and other objects it has that Lumen can't draw. */
  undrawn?: number;
}

/** One slide of a deck as Lumen keeps it for editing: the slide, and the deck's size. */
export interface EditableSlide {
  width: number;
  height: number;
  /** Drawn with nothing behind it, so it shows over what's behind (a ProPresenter slide's text boxes). */
  transparent?: boolean;
  slide: DeckSlide;
}

export interface Deck {
  width: number;
  height: number;
  slides: DeckSlide[];
  /** Fonts the file names, for knowing what to have installed. */
  fonts: string[];
  /** PowerPoint's sections: named runs of slides, by number (from 1). */
  sections?: { name: string; slides: number[] }[];
}
