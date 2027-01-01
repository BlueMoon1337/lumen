import { strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { DeckElement, DeckFill, DeckGroup, DeckPicture, DeckShape } from '../deck';
import { parsePptx } from './pptx';

// One slide with the shapes a test is about, and a theme for them: 960 pt across, so a pixel is half a point (6350 EMU).
const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const px = (n: number) => n * 6350;
const solid = (color: string, changes = '') =>
  `<a:solidFill>${/^[0-9A-F]{6}$/.test(color) ? `<a:srgbClr val="${color}">${changes}</a:srgbClr>` : `<a:schemeClr val="${color}">${changes}</a:schemeClr>`}</a:solidFill>`;
const xfrm = (x: number, y: number, w: number, h: number, attrs = '', inner = '') =>
  `<a:xfrm ${attrs}><a:off x="${px(x)}" y="${px(y)}"/><a:ext cx="${px(w)}" cy="${px(h)}"/>${inner}</a:xfrm>`;
const words = (text: string, rPr = '', attrs = '') => `<a:r><a:rPr lang="en" ${attrs}>${rPr}</a:rPr><a:t>${text}</a:t></a:r>`;
const para = (runs: string, pPr = '') => `<a:p>${pPr}${runs}</a:p>`;
const body = (paras: string, bodyPr = '<a:bodyPr/>') => `<p:txBody>${bodyPr}${paras}</p:txBody>`;
const shape = (spPr: string, rest = '', name = 'Shape') =>
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${spPr}</p:spPr>${rest}</p:sp>`;
const styled = (fill: number, line: number, effect: number, color = 'accent1') =>
  `<p:style>${(['ln', 'fill', 'effect'] as const)
    .map((n) => `<a:${n}Ref idx="${{ ln: line, fill, effect }[n]}"><a:schemeClr val="${color}"/></a:${n}Ref>`)
    .join('')}<a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></p:style>`;
const box = xfrm(100, 100, 400, 200);

const theme = `<a:theme ${NS}><a:themeElements><a:clrScheme name="C">
  <a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F2937"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2>
  <a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:hlink><a:srgbClr val="0563C1"/></a:hlink>
</a:clrScheme><a:fontScheme name="F"><a:majorFont><a:latin typeface="Arvo"/></a:majorFont><a:minorFont><a:latin typeface="Roboto"/></a:minorFont></a:fontScheme>
<a:fmtScheme name="S"><a:fillStyleLst>${solid('phClr')}<a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"/></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:lumMod val="50000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill></a:fillStyleLst>
<a:lnStyleLst><a:ln w="${px(4)}">${solid('phClr')}</a:ln></a:lnStyleLst>
<a:effectStyleLst><a:effectStyle><a:effectLst><a:outerShdw blurRad="${px(10)}" dist="${px(5)}" dir="5400000"><a:srgbClr val="000000"><a:alpha val="40000"/></a:srgbClr></a:outerShdw></a:effectLst></a:effectStyle></a:effectStyleLst>
</a:fmtScheme></a:themeElements></a:theme>`;

/** The slide's own elements, and what else Lumen reads of it. `files`: others in the file, by name; `rels`: what the slide calls them. */
function slideOf(
  shapes: string,
  { files = {}, rels = [] }: { files?: Record<string, string | Uint8Array>; rels?: [string, string, string][] } = {},
) {
  const relsOf = (list: [string, string, string][]) =>
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
      .map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`)
      .join('')}</Relationships>`;
  const tree = (inner: string) => `<p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${inner}</p:spTree></p:cSld>`;
  const all: Record<string, string | Uint8Array> = {
    'ppt/presentation.xml': `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': relsOf([['rId1', 'slide', 'slides/slide1.xml']]),
    'ppt/slides/slide1.xml': `<p:sld ${NS}>${tree(shapes)}</p:sld>`,
    'ppt/slides/_rels/slide1.xml.rels': relsOf([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ...rels]),
    'ppt/slideLayouts/slideLayout1.xml': `<p:sldLayout ${NS}>${tree('')}</p:sldLayout>`,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': relsOf([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
    'ppt/slideMasters/slideMaster1.xml': `<p:sldMaster ${NS}>${tree('')}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" hlink="hlink"/></p:sldMaster>`,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': relsOf([['rId1', 'theme', '../theme/theme1.xml']]),
    'ppt/theme/theme1.xml': theme,
    ...files,
  };
  return parsePptx(new Map(Object.entries(all).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v]))).slides[0];
}

const only = <T extends DeckElement = DeckShape>(shapes: string, more?: Parameters<typeof slideOf>[1]) =>
  slideOf(shapes, more).elements[0] as T;
const run = (rPr: string, attrs = '') => only(shape(box, body(para(words('Lanterns', rPr, attrs))))).text!.paragraphs[0].runs[0];

describe('PowerPoint’s lists', () => {
  const item = (text: string, type: string, attrs = '', lvl = '') =>
    para(text && words(text), `<a:pPr ${lvl}><a:buAutoNum type="${type}" ${attrs}/></a:pPr>`);
  const bullets = (paras: string) =>
    only(shape(box, body(paras))).text!.paragraphs.map((p) => (p.runs.length ? (p.bullet?.text ?? '') : '-'));

  it('are numbered as PowerPoint numbers them, past blank lines and lists within', () => {
    const list = [
      item('Welcome', 'arabicPeriod'),
      item('', 'arabicPeriod'),
      item('Prayer', 'arabicPeriod'),
      item('Bread', 'alphaLcParenR', '', 'lvl="1"'),
      item('Cup', 'alphaLcParenR', '', 'lvl="1"'),
      item('Sermon', 'arabicPeriod'),
      item('Text', 'alphaLcParenR', '', 'lvl="1"'),
      para(words('A plain line')),
      item('Again', 'arabicPeriod'),
    ];
    expect(bullets(list.join(''))).toEqual(['1.', '-', '2.', 'a)', 'b)', '3.', 'a)', '', '1.']);
  });

  it('are written in each of its styles, from any number', () => {
    const at = (type: string, start: number) => bullets(item('x', type, `startAt="${start}"`))[0];
    expect(
      ['arabicParenBoth', 'arabicPlain', 'romanUcPeriod', 'romanLcParenBoth', 'alphaUcParenR', 'circleNumDbPlain'].map((t) => at(t, 4)),
    ).toEqual(['(4)', '4', 'IV.', '(iv)', 'D)', '④']);
    expect([at('alphaLcPeriod', 28), at('romanUcPeriod', 1949)]).toEqual(['ab.', 'MCMXLIX.']);
    expect(
      bullets(item('a', 'arabicPeriod', 'startAt="3"') + item('b', 'arabicPeriod', 'startAt="3"') + item('c', 'romanLcPeriod')),
    ).toEqual(['3.', '4.', 'i.']);
  });

  it('have a line’s own look kept for one with no words yet', () => {
    const empty = para('', '<a:pPr><a:buChar char="•"/></a:pPr>').replace(
      '</a:p>',
      `<a:endParaRPr sz="2400" b="1">${solid('FF0000')}</a:endParaRPr></a:p>`,
    );
    const [, second] = only(shape(box, body(para(words('One')) + empty))).text!.paragraphs;
    expect(second).toMatchObject({
      runs: [],
      bullet: { text: '•' },
      emptySize: 48,
      empty: { size: 48, bold: true, color: 'rgba(255, 0, 0, 1)' },
    });
  });
});

describe('PowerPoint’s words', () => {
  it('have their spacing, small capitals, highlight, outline, shadow and lines', () => {
    expect(run('', 'spc="300" cap="small" strike="sngStrike" baseline="30000"')).toMatchObject({
      spacing: 6,
      smallCaps: true,
      strike: true,
      baseline: 0.3,
    });
    expect(run(`<a:ln w="${px(3)}">${solid('C00000')}</a:ln><a:highlight><a:srgbClr val="FFFF00"/></a:highlight>`)).toMatchObject({
      outline: { color: 'rgba(192, 0, 0, 1)', width: 3 },
      highlight: 'rgba(255, 255, 0, 1)',
    });
    const cast = `<a:effectLst><a:outerShdw blurRad="${px(4)}" dist="${px(3)}" dir="0"><a:srgbClr val="000000"/></a:outerShdw></a:effectLst>`;
    expect(run(cast).shadow).toEqual({ color: 'rgba(0, 0, 0, 1)', blur: expect.closeTo(4 / 1.5), dx: 3, dy: 0 });
    // No fill leaves only the outline; a gradient is shown as its middle.
    expect(run('<a:noFill/>').color).toBe('rgba(0, 0, 0, 0)');
    const stops = '<a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs>';
    expect(run(`<a:gradFill><a:gsLst>${stops}</a:gsLst></a:gradFill>`).color).toBe('rgba(188, 0, 188, 1)');
  });

  it('that are links are the theme’s color for them, underlined', () => {
    expect(run('<a:hlinkClick r:id="rId9"/>')).toMatchObject({ color: 'rgba(5, 99, 193, 1)', underline: true });
  });

  it('that stand for the slide’s number are that, in the design too', () => {
    const number = '<a:fld id="{1}" type="slidenum"><a:rPr lang="en"/><a:t>‹#›</a:t></a:fld>';
    const date = '<a:fld id="{2}" type="datetime1"><a:rPr lang="en"/><a:t>1/2/2003</a:t></a:fld>';
    const design = shape(box, body(para(words('Page ') + number)));
    const numbered = (first: string) => {
      const files = {
        'ppt/presentation.xml': `<p:presentation ${NS} ${first}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
        'ppt/slideMasters/slideMaster1.xml': `<p:sldMaster ${NS}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${design}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2"/></p:sldMaster>`,
      };
      const all = slideOf(shape(box, body(para(number + words(' ') + date))), { files }).elements as DeckShape[];
      return all.map((e) => e.text!.paragraphs[0].runs.map((r) => r.text).join(''));
    };
    expect(numbered('')).toEqual(['Page 1', '1 1/2/2003']);
    expect(numbered('firstSlideNum="7"')).toEqual(['Page 7', '7 1/2/2003']);
    // Some count from 0, so a title comes before the first.
    expect(numbered('firstSlideNum="0"')).toEqual(['Page 0', '0 1/2/2003']);
  });

  it('in symbol fonts are ordinary characters that look the same', () => {
    const text = (inner: string) => slideOf(shape(box, body(inner))).text;
    // The arrow PowerPoint makes of -->, a smiley, and Greek letters in the Symbol font.
    expect(text(para(words('Luz', '<a:sym typeface="Wingdings"/>') + words('\uf0e0', '<a:sym typeface="Wingdings"/>')))).toBe('Luz→');
    expect(text(para(words('Paz \uf04a')))).toBe('Paz ☺');
    expect(text(para(words('ab', '<a:latin typeface="Symbol"/>')))).toBe('αβ');
    const bullet = (pPr: string) => only(shape(box, body(para(words('x'), `<a:pPr>${pPr}</a:pPr>`)))).text!.paragraphs[0].bullet!.text;
    expect(bullet('<a:buFont typeface="Wingdings"/><a:buChar char="ü"/>')).toBe('✓');
    expect(bullet('<a:buFont typeface="Wingdings"/><a:buChar char="§"/>')).toBe('▪');
    // Old PowerPoint's own, and the one of its formulas.
    expect(bullet('<a:buFont typeface="Monotype Sorts"/><a:buChar char="n"/>')).toBe('■');
    expect(bullet('<a:buFont typeface="ZapfDingbats"/><a:buChar char="4"/>')).toBe('✔');
    expect(text(para(words('K', '<a:latin typeface="MT Extra"/>')))).toBe('…');
    expect(bullet('<a:buFont typeface="Arial"/><a:buChar char="–"/>')).toBe('–');
    // Characters that aren't in the font are themselves.
    expect(['✭', '•', '🎵'].map((char) => bullet(`<a:buFont typeface="Wingdings"/><a:buChar char="${char}"/>`))).toEqual(['✭', '•', '🎵']);
    expect(text(para(words('Luz – paz', '<a:latin typeface="Symbol"/>')))).toBe('Λυζ – παζ');
  });

  it('stand on their side with the box’s own margins, in columns, in the middle or turned back upright', () => {
    const text = (attrs: string, rot = '') =>
      only(
        shape(
          xfrm(100, 100, 400, 200, rot),
          body(para(words('x')), `<a:bodyPr lIns="${px(1)}" tIns="${px(2)}" rIns="${px(3)}" bIns="${px(4)}" ${attrs}/>`),
        ),
      ).text!;
    expect(text('').insets).toEqual({ l: 1, t: 2, r: 3, b: 4 });
    // Turned clockwise, words start at the box's top, and their first line is by its right side.
    expect(text('vert="vert"')).toMatchObject({ turn: 90, insets: { l: 2, t: 3, r: 4, b: 1 } });
    expect(text('vert="vert270"')).toMatchObject({ turn: 270, insets: { l: 4, t: 1, r: 2, b: 3 } });
    expect(text(`numCol="2" spcCol="${px(30)}"`)).toMatchObject({ columns: 2, columnGap: 30 });
    expect(text('anchorCtr="1"')).toMatchObject({ centered: true });
    expect(text('upright="1"', 'rot="5400000"').rotation).toBe(-90);
  });
});

describe('PowerPoint’s shapes', () => {
  it('are filled and lined by the theme’s styles, but for what they say themselves', () => {
    const look = (spPr: string, style: string) => only(shape(box + spPr, style));
    const blue = 'rgba(68, 114, 196, 1)';
    expect(look('', styled(1, 1, 1))).toMatchObject({
      fill: { kind: 'solid', color: blue },
      stroke: { color: blue, width: 4 },
      shadow: { color: 'rgba(0, 0, 0, 0.4)', blur: expect.closeTo(10 / 1.5), dx: expect.closeTo(0), dy: 5 },
    });
    const shaded = look('', styled(2, 0, 0)).fill as DeckFill & { kind: 'gradient' };
    expect(shaded).toMatchObject({ kind: 'gradient', angle: 90 });
    expect([shaded.stops[0].color, shaded.stops.at(-1)!.color]).toEqual([blue, 'rgba(32, 56, 100, 1)']);
    expect(look('', styled(2, 0, 0)).stroke).toBeNull();
    // Its own line has another color, and the style's width; its own nothing is nothing.
    expect(look(`<a:ln>${solid('FF0000')}</a:ln>`, styled(1, 1, 0)).stroke).toEqual({ color: 'rgba(255, 0, 0, 1)', width: 4 });
    expect(look('<a:noFill/><a:ln><a:noFill/></a:ln><a:effectLst/>', styled(1, 1, 1) + body(para(words('x'))))).toMatchObject({
      fill: null,
      stroke: null,
    });
    expect(look('<a:effectLst/>', styled(1, 1, 1)).shadow).toBeUndefined();
  });

  it('have glows, shadows cast on them, and fills mixed with theirs', () => {
    const black = '<a:srgbClr val="000000"><a:alpha val="40000"/></a:srgbClr>';
    const look = (effects: string) => only(shape(`${box}${solid('FFFFFF')}<a:effectLst>${effects}</a:effectLst>`));
    const glow = `<a:glow rad="${px(20)}"><a:schemeClr val="accent2"/></a:glow>`;
    expect(look(glow)).toMatchObject({ glow: { color: 'rgba(237, 125, 49, 1)', radius: 20 } });
    expect(look(glow)).not.toHaveProperty('shadow');
    // With a glow, a shadow's there too, unless it lies on the ground.
    const cast = (attrs = '') => `<a:outerShdw blurRad="${px(10)}" dist="${px(5)}" dir="0" ${attrs}>${black}</a:outerShdw>`;
    expect(look(glow + cast())).toMatchObject({ glow: { radius: 20 }, shadow: { blur: expect.closeTo(10 / 1.5), dx: 5, dy: 0 } });
    expect(look(cast()).shadow).not.toHaveProperty('size');
    expect(look(cast('sx="102000" sy="110000" algn="tr"')).shadow).toMatchObject({ size: { x: 1.02, y: 1.1, at: { x: 1, y: 0 } } });
    expect(look(cast('sx="102000" algn="ctr"')).shadow).toMatchObject({ size: { x: 1.02, y: 1, at: { x: 0.5, y: 0.5 } } });
    expect(look(glow + cast('sy="23000" kx="1200000"'))).not.toHaveProperty('shadow');
    // "Inside Top" falls down from the top side.
    expect(look(`<a:innerShdw blurRad="${px(8)}" dist="${px(4)}" dir="16200000">${black}</a:innerShdw>`).innerShadow).toEqual({
      color: 'rgba(0, 0, 0, 0.4)',
      blur: expect.closeTo(8 / 1.5),
      dx: expect.closeTo(0),
      dy: 4,
    });
    expect(look(`<a:fillOverlay blend="mult">${solid('FFFF00')}</a:fillOverlay>`).overlay).toEqual({
      fill: { kind: 'solid', color: 'rgba(255, 255, 0, 1)' },
      blend: 'multiply',
    });
    // Words have a glow of their own.
    expect(run(`<a:effectLst>${glow}</a:effectLst>`).glow).toEqual({ color: 'rgba(237, 125, 49, 1)', radius: 20 });
  });

  it('have gradients mixed as PowerPoint mixes them', () => {
    const fill = (colors: [pos: number, color: string, alpha?: number][], lin = '<a:lin ang="2700000"/>') =>
      only(
        shape(
          `${box}<a:gradFill><a:gsLst>${colors
            .map(
              ([pos, color, alpha = 100]) =>
                `<a:gs pos="${pos * 1000}"><a:srgbClr val="${color}"><a:alpha val="${alpha * 1000}"/></a:srgbClr></a:gs>`,
            )
            .join('')}</a:gsLst>${lin}</a:gradFill>`,
        ),
      ).fill as DeckFill & { kind: 'gradient' };
    const at = ({ stops }: { stops: { pos: number; color: string }[] }, pos: number) => stops.find((s) => s.pos === pos)?.color;
    // Two colors are mixed as light: between red and green is yellow. It starts and ends slowly.
    const two = fill([
      [0, 'FF0000'],
      [100, '00FF00', 50],
    ]);
    expect([0, 0.5, 1].map((pos) => at(two, pos))).toEqual(['rgba(255, 0, 0, 1)', 'rgba(188, 188, 0, 0.75)', 'rgba(0, 255, 0, 0.5)']);
    expect(at(two, 0.125)).toBe('rgba(250, 58, 0, 0.979)');
    // So is one color that goes over into another and back again, wherever that is.
    const there = fill([
      [0, 'FF0000'],
      [25, '00FF00'],
      [100, 'FF0000'],
    ]);
    expect([0.125, 0.25, 0.625].map((pos) => at(there, pos))).toEqual([
      'rgba(188, 188, 0, 1)',
      'rgba(0, 255, 0, 1)',
      'rgba(188, 188, 0, 1)',
    ]);
    // Others are as they are.
    const colors: [number, string][] = [
      [0, 'FF0000'],
      [50, '00FF00'],
      [100, '0000FF'],
    ];
    expect(fill(colors).stops.map((s) => s.pos)).toEqual([0, 0.5, 1]);
    expect(
      fill([
        [50, 'FF0000'],
        [50, '00FF00'],
      ]).stops,
    ).toHaveLength(2);
    // Its direction may be meant for a square that's stretched to the shape.
    expect(fill(colors)).not.toHaveProperty('scaled');
    expect(fill(colors, '<a:lin ang="2700000" scaled="1"/>')).toMatchObject({ angle: 45, scaled: true });
  });

  it('have colors as light or dark as PowerPoint makes them', () => {
    const color = (name: string, changes: string) => (only(shape(box + solid(name, changes))).fill as { color: string }).color;
    expect(color('FFFFFF', '<a:shade val="50000"/>')).toBe('rgba(188, 188, 188, 1)');
    expect(color('000000', '<a:tint val="50000"/>')).toBe('rgba(188, 188, 188, 1)');
    expect(color('FF0000', '<a:hueOff val="7200000"/>')).toBe('rgba(0, 255, 0, 1)');
    expect(color('4472C4', '<a:alpha val="50000"/>')).toBe('rgba(68, 114, 196, 0.5)');
    expect(color('accent1', '<a:lumMod val="75000"/>')).toBe('rgba(47, 85, 151, 1)');
    // More saturated than can be, as in its own themes: these are what Office itself says they come to.
    expect(color('F79646', '<a:tint val="50000"/><a:satMod val="300000"/>')).toBe('rgba(255, 190, 134, 1)');
    expect(color('FFC000', '<a:lumMod val="99000"/><a:satMod val="120000"/><a:shade val="78000"/>')).toBe('rgba(229, 182, 0, 1)');
  });

  it('that are lines have their dashes, ends and arrowheads', () => {
    const line = `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="3" name="L"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${xfrm(0, 0, 300, 0)}<a:prstGeom prst="line"/>
      <a:ln w="${px(4)}" cap="rnd">${solid('000000')}<a:prstDash val="sysDash"/><a:miter/><a:headEnd type="oval"/><a:tailEnd type="triangle" w="lg" len="sm"/></a:ln></p:spPr></p:cxnSp>`;
    expect(only(line).stroke).toEqual({
      ...{ color: 'rgba(0, 0, 0, 1)', width: 4, dash: [12, 4], cap: 'round', join: 'miter' },
      start: { type: 'oval', w: 3, l: 3 },
      end: { type: 'triangle', w: 5, l: 2 },
    });
  });

  it('drawn by hand are worked out from their formulas', () => {
    const drawn = `<a:custGeom><a:avLst><a:gd name="adj" fmla="val 25000"/></a:avLst><a:gdLst><a:gd name="x1" fmla="*/ w adj 100000"/></a:gdLst>
      <a:rect l="x1" t="t" r="r" b="vc"/><a:pathLst><a:path><a:moveTo><a:pt x="x1" y="t"/></a:moveTo><a:lnTo><a:pt x="r" y="b"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>`;
    const g = only(shape(box + drawn + solid('000000'))).geometry;
    if (!('paths' in g)) throw new Error('not drawn by hand');
    expect(g.area).toEqual({ l: 0.25, t: 0, r: 1, b: 0.5 });
    expect(g.paths[0]).toMatchObject({ w: px(400), h: px(200), fill: true, stroke: true });
    expect(g.paths[0].commands).toEqual([{ op: 'M', x: px(100), y: 0 }, { op: 'L', x: px(400), y: px(200) }, { op: 'Z' }]);
  });

  it('in a group that’s stretched keep to their places, also lying on their side', () => {
    const inner = `<a:chOff x="0" y="0"/><a:chExt cx="${px(100)}" cy="${px(100)}"/>`;
    const kids = shape(xfrm(10, 20, 40, 20) + solid('000000')) + shape(xfrm(40, 40, 40, 20, 'rot="5400000"') + solid('000000'));
    const group = only<DeckGroup>(`<p:grpSp><p:nvGrpSpPr/><p:grpSpPr>${xfrm(500, 100, 200, 100, '', inner)}</p:grpSpPr>${kids}</p:grpSp>`);
    expect(group.children[0]).toMatchObject({ x: 520, y: 120, w: 80, h: 20 });
    // Twice as wide, one on its side gets thicker, about the same middle.
    expect(group.children[1]).toMatchObject({ x: 600, y: 130, w: 40, h: 40, rotation: 90 });
  });
});

describe('PowerPoint’s pictures', () => {
  // A PNG's start: 100 × 50, 144 dots to the inch.
  const png = new Uint8Array(64);
  const view = new DataView(png.buffer);
  png.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
  view.setUint32(8, 13);
  png.set(strToU8('IHDR'), 12);
  view.setUint32(33, 9);
  png.set(strToU8('pHYs'), 37);
  view.setUint32(41, 5669);
  view.setUint32(45, 5669);
  png[49] = 1;
  const image = { files: { 'ppt/media/image1.png': png }, rels: [['rId5', 'image', '../media/image1.png']] as [string, string, string][] };
  const fill = (inner: string, blip = '') =>
    only(shape(`${box}<a:blipFill><a:blip r:embed="rId5">${blip}</a:blip>${inner}</a:blipFill>`), image).fill;

  it('filling a shape are cut, stretched past it or repeated in their own size', () => {
    expect(fill('<a:srcRect l="10000" b="20000"/><a:stretch/>')).toEqual({
      kind: 'image',
      image: 'ppt/media/image1.png',
      crop: { l: 0.1, t: 0, r: 0, b: 0.2 },
      alpha: undefined,
    });
    // Reaching over by half its width on the left, a third of it is out of sight.
    expect(fill('<a:stretch><a:fillRect l="-50000"/></a:stretch>')).toMatchObject({ crop: { l: expect.closeTo(1 / 3), t: 0, r: 0, b: 0 } });
    // An inch is 144 px of the slide, and of the picture.
    expect(fill('<a:tile sx="50000" sy="100000" algn="br"/>')).toMatchObject({
      tile: { scaleX: expect.closeTo(0.5, 3), scaleY: expect.closeTo(1, 3), x: 0, y: 0, alignX: 1, alignY: 1 },
    });
    expect(fill('')).toMatchObject({ tile: { alignX: 0, alignY: 0 } });
  });

  it('keep their color changes', () => {
    expect(fill('<a:stretch/>', '<a:grayscl/><a:alphaModFix amt="40000"/>')).toMatchObject({
      alpha: 0.4,
      recolor: { duotone: ['rgba(0, 0, 0, 1)', 'rgba(255, 255, 255, 1)'] },
    });
    expect(fill('<a:stretch/>', '<a:lum bright="20000" contrast="-40000"/>')).toMatchObject({ recolor: { bright: 0.2, contrast: -0.4 } });
  });

  it('and charts that can’t be drawn are counted, to say so', () => {
    const frame = (inner: string) =>
      `<p:graphicFrame><p:nvGraphicFramePr/><p:xfrm><a:off x="0" y="0"/><a:ext cx="${px(400)}" cy="${px(300)}"/></p:xfrm><a:graphic><a:graphicData>${inner}</a:graphicData></a:graphic></p:graphicFrame>`;
    const chart = frame('<c:chart xmlns:c="c" r:id="rId8"/>');
    const lost = '<p:pic><p:nvPicPr/><p:blipFill><a:blip r:embed="gone"/></p:blipFill><p:spPr/></p:pic>';
    const slide = slideOf(chart + lost + shape(box + solid('000000')));
    expect(slide.elements).toHaveLength(1);
    expect(slide.undrawn).toBe(2);
    expect(slideOf(shape(box + solid('000000')))).not.toHaveProperty('undrawn');
    // An object of another program's keeps a picture of itself.
    const sheet = frame(
      `<p:oleObj><p:embed/><p:pic><p:nvPicPr/><p:blipFill><a:blip r:embed="rId5"/></p:blipFill><p:spPr/></p:pic></p:oleObj>`,
    );
    expect(only<DeckPicture>(sheet, image)).toMatchObject({ kind: 'picture', image: 'ppt/media/image1.png', w: 400, h: 300 });
  });

  it('of objects from PowerPoint 2007 are in a drawing of their own', () => {
    const object = (spid: string) =>
      `<p:graphicFrame><p:nvGraphicFramePr/><p:xfrm><a:off x="0" y="0"/><a:ext cx="${px(400)}" cy="${px(300)}"/></p:xfrm><a:graphic><a:graphicData><p:oleObj spid="${spid}" name="Equation" r:id="rId7"><p:embed/></p:oleObj></a:graphicData></a:graphic></p:graphicFrame>`;
    const VML = 'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"';
    const files = {
      'ppt/drawings/vmlDrawing1.vml': `<xml ${VML}><v:shape id="_x0000_s1026"><v:imagedata o:relid="rId1" o:title=""/></v:shape><v:shape id="Object 3" o:spid="_x0000_s1027"><v:imagedata o:relid="rId2" croptop="6554f" cropright=".25"/></v:shape></xml>`,
      'ppt/drawings/_rels/vmlDrawing1.vml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${[
        1, 2,
      ]
        .map((n) => `<Relationship Id="rId${n}" Type="${REL}/image" Target="../media/image${n}.wmf"/>`)
        .join('')}</Relationships>`,
      'ppt/media/image1.wmf': 'one',
      'ppt/media/image2.wmf': 'two',
    };
    const rels: [string, string, string][] = [['rId9', 'vmlDrawing', '../drawings/vmlDrawing1.vml']];
    const slide = slideOf(object('_x0000_s1026') + object('_x0000_s1027') + object('_x0000_s9999'), { files, rels });
    expect(slide.elements).toHaveLength(2);
    expect(slide.elements[0]).toMatchObject({ kind: 'picture', image: 'ppt/media/image1.wmf', w: 400, h: 300 });
    expect(slide.elements[0]).not.toHaveProperty('crop');
    const { image: other, crop } = slide.elements[1] as DeckPicture;
    expect(other).toBe('ppt/media/image2.wmf');
    expect([crop!.l, Math.round(crop!.t * 1000) / 1000, crop!.r, crop!.b]).toEqual([0, 0.1, 0.25, 0]);
    // The one that has none is one that can't be drawn.
    expect(slide.undrawn).toBe(1);
  });
});

describe('PowerPoint’s tables', () => {
  const cell = (text: string, attrs = '', tcPr = '') =>
    `<a:tc ${attrs}><a:txBody><a:bodyPr/><a:lstStyle/>${para(text && words(text))}</a:txBody><a:tcPr ${tcPr}/></a:tc>`;
  const table = (rows: string[][], { style = '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}', flags = 'firstRow="1" bandRow="1"', h = 50 } = {}) =>
    `<p:graphicFrame><p:nvGraphicFramePr/><p:xfrm><a:off x="${px(100)}" y="${px(200)}"/><a:ext cx="${px(600)}" cy="${px(150)}"/></p:xfrm><a:graphic><a:graphicData><a:tbl>
      <a:tblPr ${flags}><a:tableStyleId>${style}</a:tableStyleId></a:tblPr><a:tblGrid>${'x'
        .repeat(3)
        .split('')
        .map(() => `<a:gridCol w="${px(200)}"/>`)
        .join(
          '',
        )}</a:tblGrid>${rows.map((r) => `<a:tr h="${px(h)}">${r.join('')}</a:tr>`).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
  const cells = (e: DeckGroup) => e.children as DeckShape[];

  it('are cells in the look of their style: a header, and every other row shaded', () => {
    const t = only<DeckGroup>(
      table([
        ['Día', 'Hora', 'Lugar'].map((x) => cell(x)),
        ['Domingo', '10:00', 'Templo'].map((x) => cell(x)),
        ['Lunes', '', ''].map((x) => cell(x)),
      ]),
    );
    expect(t).toMatchObject({ kind: 'group', table: true, x: 100, y: 200, w: 600, h: 150 });
    expect(cells(t)).toHaveLength(9);
    expect(cells(t)[4]).toMatchObject({ x: 300, y: 250, w: 200, h: 50, stroke: null });
    const fills = [0, 3, 6].map((i) => (cells(t)[i].fill as { color: string }).color);
    expect(fills[0]).toBe('rgba(68, 114, 196, 1)');
    expect(new Set(fills).size).toBe(3);
    expect(cells(t)[0].text!.paragraphs[0].runs[0]).toMatchObject({ text: 'Día', bold: true, color: 'rgba(255, 255, 255, 1)' });
    expect(cells(t)[3].text!.paragraphs[0].runs[0]).toMatchObject({ bold: false, color: 'rgba(0, 0, 0, 1)' });
    // The header's thick white line is drawn by the cells on both sides of it.
    expect(cells(t)[0].borders!.b).toEqual(cells(t)[3].borders!.t);
    expect(cells(t)[0].borders!.b).toMatchObject({ color: 'rgba(255, 255, 255, 1)', width: 6 });
    // One without words still has the look of those that could be typed in it.
    expect(cells(t)[7].text!.paragraphs[0]).toMatchObject({ runs: [], empty: { color: 'rgba(0, 0, 0, 1)' } });
    expect(slideOf(table([['Día', '', 'Lugar'].map((x) => cell(x))])).text).toBe('Día\n\nLugar');
  });

  it('have cells merged across rows and columns', () => {
    const rows = [
      [cell('Wide', 'gridSpan="2"'), cell('', 'hMerge="1"'), cell('Tall', 'rowSpan="2"')],
      [cell('a'), cell('b'), cell('', 'vMerge="1"')],
    ];
    const t = only<DeckGroup>(table(rows, { flags: '', style: '{5940675A-B579-460E-94D1-54222C63F5DA}' }));
    expect(cells(t).map((c) => [c.x, c.y, c.w, c.h])).toEqual([
      [100, 200, 400, 50],
      [500, 200, 200, 100],
      [100, 250, 200, 50],
      [300, 250, 200, 50],
    ]);
    // A plain grid, in the theme's text color.
    expect(cells(t)[2]).toMatchObject({ fill: null, borders: { l: { color: 'rgba(0, 0, 0, 1)' }, b: { color: 'rgba(0, 0, 0, 1)' } } });
  });

  it('whose rows say no height keep them all', () => {
    const t = only<DeckGroup>(table([[cell('a')], [cell('b')], [cell('c')]], { h: 0 }));
    expect(cells(t).map((c) => c.y)).toEqual([200, 201, 202]);
  });
});

describe('SmartArt', () => {
  const frame = `<p:graphicFrame><p:nvGraphicFramePr/><p:xfrm><a:off x="${px(100)}" y="${px(200)}"/><a:ext cx="${px(600)}" cy="${px(300)}"/></p:xfrm><a:graphic><a:graphicData><dgm:relIds xmlns:dgm="d" r:dm="rId6" r:cs="rId8"/></a:graphicData></a:graphic></p:graphicFrame>`;
  const data = (rel: string, points = '') =>
    `<dgm:dataModel xmlns:dgm="d" ${NS}><dgm:ptLst>${points}</dgm:ptLst><dgm:extLst><a:ext><dsp:dataModelExt xmlns:dsp="s" relId="${rel}"/></a:ext></dgm:extLst></dgm:dataModel>`;
  const picture = (shapes: string) =>
    `<dsp:drawing xmlns:dsp="s" ${NS}><dsp:spTree>${shapes.replace(/<p:/g, '<dsp:').replace(/<\/p:/g, '</dsp:')}</dsp:spTree></dsp:drawing>`;
  const drawing = picture(shape(xfrm(10, 20, 200, 100) + solid('4472C4'), body(para(words('Paso uno')))));
  const rels: [string, string, string][] = [
    ['rId6', 'diagramData', '../diagrams/data1.xml'],
    ['rId7', 'diagramDrawing', '../diagrams/drawing1.xml'],
    ['rId8', 'diagramColors', '../diagrams/colors1.xml'],
  ];

  it('is drawn from the picture of it in the file, its words among the slide’s', () => {
    const slide = slideOf(frame, { files: { 'ppt/diagrams/data1.xml': data('rId7'), 'ppt/diagrams/drawing1.xml': drawing }, rels });
    expect(slide.elements[0]).toMatchObject({ kind: 'group', children: [{ x: 110, y: 220, w: 200, h: 100 }] });
    expect(slide.text).toBe('Paso uno');
    expect(slide.undrawn).toBeUndefined();
  });

  it('has the words’ colors its own colors say, not its style’s white', () => {
    /** One shape of it, with what it is there for and its words. */
    const one = (id: string, rPr = '') =>
      shape(xfrm(0, 0, 200, 100) + solid('FFFFFF'), styled(1, 1, 0) + body(para(words(id, rPr)))).replace(
        '<p:sp>',
        `<p:sp modelId="{${id}}">`,
      );
    const point = (id: string, label: string, n = 0) =>
      `<dgm:pt modelId="{${id}}"><dgm:prSet presStyleLbl="${label}" presStyleIdx="${n}"/></dgm:pt>`;
    const colors = `<dgm:colorsDef xmlns:dgm="d" ${NS}>${Object.entries({
      box: '<a:schemeClr val="dk1"/>',
      turns: '<a:schemeClr val="dk2"/><a:schemeClr val="accent2"/>',
      filled: '',
    })
      .map(
        ([name, list]) =>
          `<dgm:styleLbl name="${name}"><dgm:fillClrLst><a:srgbClr val="00FF00"/></dgm:fillClrLst><dgm:txFillClrLst>${list}</dgm:txFillClrLst></dgm:styleLbl>`,
      )
      .join('')}</dgm:colorsDef>`;
    const points = [
      point('a', 'box'),
      point('b', 'box'),
      point('c', 'turns', 1),
      point('d', 'turns', 2),
      point('e', 'filled'),
      point('f', 'other'),
    ].join('');
    const look = (files: Record<string, string>) => {
      const slide = slideOf(frame, { files: { 'ppt/diagrams/data1.xml': data('rId7', points), ...files }, rels });
      const made = (slide.elements[0] as DeckGroup).children as DeckShape[];
      return made.map((s) => [s.text!.paragraphs[0].runs[0].text, s.text!.paragraphs[0].runs[0].color]);
    };
    const drawn = {
      'ppt/diagrams/drawing1.xml': picture([one('a'), one('b', solid('FF0000')), one('c'), one('d'), one('e'), one('f')].join('')),
    };
    const white = 'rgba(255, 255, 255, 1)';
    expect(look({ ...drawn, 'ppt/diagrams/colors1.xml': colors })).toEqual([
      ['a', 'rgba(0, 0, 0, 1)'],
      ['b', 'rgba(255, 0, 0, 1)'],
      ['c', 'rgba(237, 125, 49, 1)'],
      ['d', 'rgba(31, 41, 55, 1)'],
      ['e', white],
      ['f', white],
    ]);
    // A file without that part goes by the style.
    expect(look(drawn).map(([, color]) => color)).toEqual([white, 'rgba(255, 0, 0, 1)', white, white, white, white]);
  });

  it('turns its words with their shape, and back as they say', () => {
    const turned = (shapeRot: string, wordsRot: string) => {
      const s = shape(
        xfrm(0, 0, 100, 300, shapeRot) + solid('4472C4'),
        `${body(para(words('Paso')))}<p:txXfrm ${wordsRot}><a:off x="0" y="0"/><a:ext cx="${px(300)}" cy="${px(100)}"/></p:txXfrm>`,
      );
      const slide = slideOf(frame, { files: { 'ppt/diagrams/data1.xml': data('rId7'), 'ppt/diagrams/drawing1.xml': picture(s) }, rels });
      return (slide.elements[0] as DeckGroup).children.map((e) => [e.w, e.rotation]);
    };
    expect(turned('rot="5400000"', 'rot="-5400000"')).toEqual([
      [100, 90],
      [300, 0],
    ]);
    expect(turned('rot="10800000"', 'rot="10800000"')).toEqual([
      [100, 180],
      [300, 0],
    ]);
    expect(turned('rot="5400000"', '')).toEqual([
      [100, 90],
      [300, 90],
    ]);
    expect(turned('', 'rot="16200000"')).toEqual([
      [100, 0],
      [300, 270],
    ]);
  });

  it('with two characters for a bullet shows one', () => {
    const bullets = (char: string, font: string) => {
      const s = shape(
        box,
        body(para(words('Paso'), `<a:pPr marL="0" indent="0"><a:buFont typeface="${font}"/><a:buChar char="${char}"/></a:pPr>`)),
      );
      return only(s).text!.paragraphs[0].bullet!.text;
    };
    expect([
      bullets('••', 'Arial'),
      bullets('•', 'Arial'),
      bullets('ll', 'Wingdings'),
      bullets('😀😀', 'Arial'),
      bullets('', 'Arial'),
    ]).toEqual(['•', '•', '●', '😀', '•']);
  });

  it('without one is counted as not drawn', () => {
    expect(slideOf(frame, { files: { 'ppt/diagrams/data1.xml': data('rId9') }, rels }).undrawn).toBe(1);
  });
});
