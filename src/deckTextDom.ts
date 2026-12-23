/**
 * Text boxes of PowerPoint slides, edited in place: a box's paragraphs and runs as elements in a
 * contenteditable one, and back again. Each keeps what it was made from, so what isn't changed comes
 * back as it was, also what a browser has no formatting for. Formatting the browser applies while
 * editing (bold, italic, a color on the selection) comes back as runs with that formatting.
 */
import type { DeckLook, DeckParagraph, DeckRun, DeckShadow, DeckText } from './deck';
import { hasText, numbered } from './deckNumbers';

type Css = Record<string, string | number | false | undefined>;

/** Sets styles one by one: a font name or color from a file can't bring others with it. */
function style(el: HTMLElement, css: Css) {
  for (const [name, value] of Object.entries(css)) if (value) el.style.setProperty(name, String(value));
}

const shadowCss = (s: DeckShadow | undefined, scale = 1) => s && `${s.dx * scale}px ${s.dy * scale}px ${s.blur * scale}px ${s.color}`;

/** CSS for words, at the box's shrink-to-fit scale. */
const lookCss = (r: DeckLook, scale: number): Css => ({
  'font-family': r.font,
  'font-size': `${r.size * scale * (r.baseline ? 2 / 3 : 1)}px`,
  'font-weight': r.bold ? 700 : 400,
  'font-style': r.italic ? 'italic' : 'normal',
  color: r.color,
  'text-decoration-line': [r.underline && 'underline', r.strike && 'line-through'].filter(Boolean).join(' '),
  'text-transform': r.caps && 'uppercase',
  'font-variant-caps': r.smallCaps && 'small-caps',
  'letter-spacing': r.spacing && `${r.spacing * scale}px`,
  'vertical-align': r.baseline && `${r.baseline * r.size * scale}px`,
  // Raised and lowered words leave their line as high as it was.
  'line-height': r.baseline && '0',
  'background-color': r.highlight,
  '-webkit-text-stroke': r.outline && `${r.outline.width}px ${r.outline.color}`,
  'text-shadow': shadowCss(r.shadow),
});

/** A paragraph's own look as CSS: alignment, indents, bullet and spacing, as src/deckRender.ts sets them. */
function paragraphCss(p: DeckParagraph, t: DeckText, above: DeckParagraph | undefined): Css {
  const { fontScale: scale } = t;
  const sizes = p.runs.flatMap((r) => (r.text ? [r.size] : []));
  const words = p.runs.find((r) => r.text) ?? p.empty;
  const [smallest, largest] = sizes.length ? [Math.min(...sizes), Math.max(...sizes)] : [p.emptySize, p.emptySize];
  const [left, first] = [Math.max(0, p.marginLeft), Math.max(0, p.marginLeft + p.indent)];
  const factor = 'px' in p.lineSpacing ? 0 : 1.2 * p.lineSpacing.factor * (1 - t.lineReduction);
  const height = 'px' in p.lineSpacing ? p.lineSpacing.px : factor * largest * scale;
  const { bullet } = p;
  return {
    'text-align': p.align,
    'unicode-bidi': 'plaintext',
    'padding-left': `${left}px`,
    'text-indent': `${first - left}px`,
    'margin-top': above && `${(above.spaceAfter + p.spaceBefore) * scale}px`,
    // No line is lower than one of its smallest words, which is what the paragraph's own size makes them.
    'font-size': `${smallest * scale}px`,
    'line-height': factor || `${height}px`,
    // Words sit at the bottom of their line there, and in its middle here.
    position: 'relative',
    top: `${(height - 1.2 * largest * scale) / 2}px`,
    'tab-size': p.tabSize && `${p.tabSize}px`,
    ...(bullet && {
      '--bullet-room': `${left - first}px`,
      '--bullet-size': `${(words?.size ?? p.emptySize) * scale * bullet.scale}px`,
      '--bullet-font': bullet.font ?? words?.font,
      '--bullet-weight': words?.bold ? 700 : 400,
      '--bullet-color': bullet.color ?? words?.color,
    }),
  };
}

/** What the browser can change about words, as it shows them. */
const shownLook = (el: Element, root: Element) => {
  const css = getComputedStyle(el);
  // Lines under and through words are those of every element they're in, not only the closest.
  const lines: string[] = [];
  for (let at: Element | null = el; at && root.contains(at); at = at.parentElement) lines.push(getComputedStyle(at).textDecorationLine);
  return {
    font: css.fontFamily,
    size: parseFloat(css.fontSize),
    bold: css.fontWeight === 'bold' || Number(css.fontWeight) >= 600,
    italic: css.fontStyle !== 'normal',
    underline: lines.some((l) => l?.includes('underline')),
    strike: lines.some((l) => l?.includes('line-through')),
    color: css.color,
    caps: css.textTransform === 'uppercase',
  };
};

/** What an element was made from: the look of its words, and how the browser showed that. */
interface Made {
  look: DeckLook;
  shown: ReturnType<typeof shownLook>;
}

/** How words look now: as they were made, but for what the browser shows otherwise since. */
function lookOf(el: Element, root: Element): DeckLook {
  const { look, shown } = JSON.parse(el.closest<HTMLElement>('[data-look]')!.dataset.look!) as Made;
  const now = shownLook(el, root);
  const changed = Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== shown[k as keyof typeof shown])) as Partial<typeof now>;
  return { ...look, ...changed, ...(changed.size ? { size: (look.size * changed.size) / shown.size } : {}) };
}

export const PLAIN_LOOK: DeckLook = {
  font: 'sans-serif',
  size: 40,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  color: 'rgba(0, 0, 0, 1)',
  caps: false,
  baseline: 0,
};

/** A run's look, without its words. */
const lookIn = ({ text: _text, br: _br, ...look }: DeckRun): DeckLook => look;

/** How words typed in a paragraph without any look: as it says, or else as the closest ones above it or below. */
function emptyLook(t: DeckText, i: number): DeckLook {
  const { empty, runs, emptySize } = t.paragraphs[i];
  const above = t.paragraphs.slice(0, i).flatMap((p) => p.runs);
  const run = empty ?? runs[0] ?? above.at(-1) ?? t.paragraphs.slice(i).flatMap((p) => p.runs)[0] ?? PLAIN_LOOK;
  return { ...lookIn({ text: '', ...run }), size: emptySize };
}

/** Puts a box's text in the element it's edited in: a <div> for each paragraph, a <span> for each run. */
export function showText(root: HTMLElement, t: DeckText, shadow?: DeckShadow) {
  const made: [HTMLElement, DeckLook][] = [];
  const words = (look: DeckLook, content: string | Node) => {
    const el = document.createElement('span');
    style(el, lookCss(look, t.fontScale));
    el.append(content);
    made.push([el, look]);
    return el;
  };
  const lines = t.paragraphs.map((p, i) => {
    const line = document.createElement('div');
    line.dataset.paragraph = JSON.stringify({ ...p, runs: [] });
    style(line, paragraphCss(p, t, t.paragraphs[i - 1]));
    const runs = p.runs.filter((r) => r.br || r.text);
    for (const r of runs) line.append(words(lookIn(r), r.br ? document.createElement('br') : r.text));
    // A line with nothing on it needs a <br> to have a height, and a place for the caret.
    if (!runs.length || runs.at(-1)!.br) line.append(words(emptyLook(t, i), document.createElement('br')));
    return line;
  });
  root.replaceChildren(...lines);
  // Words that end up outside of any line (typed after deleting them all, say) look like the first ones.
  const first = made[0]?.[1] ?? PLAIN_LOOK;
  const { font, size, bold, italic, color } = first;
  style(root, { ...lookCss({ ...PLAIN_LOOK, font, size, bold, italic, color }, t.fontScale), 'text-shadow': shadowCss(shadow) });
  made.push([root, first]);
  for (const [el, look] of made) el.dataset.look = JSON.stringify({ look, shown: shownLook(el, root) } satisfies Made);
  showBullets(root);
}

const paragraphMade = (el: HTMLElement) => JSON.parse(el.dataset.paragraph!) as DeckParagraph;

/** Gives the paragraphs with words their bullets, and numbers them again. */
export function showBullets(root: HTMLElement) {
  const lines = [...root.querySelectorAll<HTMLElement>('[data-paragraph]')];
  const now = numbered(lines.map((el) => ({ ...paragraphMade(el), runs: [{ ...PLAIN_LOOK, text: el.textContent ?? '' }] })));
  now.forEach((p, i) => p.bullet && (lines[i].dataset.bullet = hasText(p) ? p.bullet.text : ''));
}

const sameLook = (a: DeckRun, b: DeckRun) => !a.br && !b.br && JSON.stringify(lookIn(a)) === JSON.stringify(lookIn(b));

const BLOCKS = new Set(['DIV', 'P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE']);
const ALIGNED = ['left', 'center', 'right', 'justify'] as const;

/** The text an edited box now has. A paragraph typed in looks like the one it was split from, or else the one above. */
export function readText(root: HTMLElement, before: DeckText): DeckText {
  const lines: { block?: HTMLElement; runs: DeckRun[] }[] = [];
  let line: (typeof lines)[number] | null = null;
  const start = (block?: HTMLElement) => {
    line = { block, runs: [] };
    lines.push(line);
    return line;
  };
  const add = (el: Element, run: Pick<DeckRun, 'text' | 'br'>) => {
    const { text, ...br } = run;
    (line ?? start()).runs.push({ text, ...lookOf(el, root), ...br });
  };
  const walk = (el: HTMLElement) => {
    for (const child of [...el.childNodes]) {
      if (child instanceof HTMLElement && BLOCKS.has(child.tagName)) {
        start(child);
        walk(child);
        line = null;
      } else if (child instanceof HTMLElement && child.tagName === 'BR') add(el, { text: '', br: true });
      else if (child instanceof HTMLElement) walk(child);
      else if (child.nodeType === Node.TEXT_NODE) {
        const text = (child.textContent ?? '').replace(/\u200b/g, '');
        if (text) add(el, { text });
      }
    }
  };
  walk(root);
  if (!lines.length) add(root, { text: '', br: true });

  let like = before.paragraphs[0];
  const paragraphs = lines.map(({ block, runs: all }): DeckParagraph => {
    const own = block?.closest<HTMLElement>('[data-paragraph]');
    if (own) like = paragraphMade(own);
    const { empty: _empty, ...made } = like;
    const align = ALIGNED.find((a) => block && a === getComputedStyle(block).textAlign) ?? made.align;
    // The <br> that ends a paragraph is only there to give its last line a height.
    const last = all.at(-1);
    const runs: DeckRun[] = [];
    for (const r of last?.br ? all.slice(0, -1) : all) {
      const prev = runs.at(-1);
      if (prev && sameLook(prev, r)) prev.text += r.text;
      else runs.push(r);
    }
    const empty = last && !hasText({ runs }) && lookIn(last);
    return { ...made, align, runs, ...(empty ? { emptySize: empty.size, empty } : {}) };
  });
  return { ...before, paragraphs: numbered(paragraphs) };
}
