import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { findBook, formatRange, parseReference, RV1909, STANDARD_BOOKS, type BibleBookMeta } from '../bible';
import { importFiles, importPlaylistFile } from '../commands';
import { useStore } from '../store';
import { parseProPlaylist } from './proplaylist';
import { parseProPresenter7, type ImportedSlide } from './propresenter';
import { rtfToParagraphs, rtfToText } from './rtf';
import { parseRvBible } from './rvbible';
import { parseUsx } from './usx';
import { readZip } from './zip';

// ---- A tiny protobuf writer for building test .pro files ----

const enc = new TextEncoder();
const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  return out;
};
const varint = (n: number) => {
  const out: number[] = [];
  while (n > 127) {
    out.push((n & 127) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return new Uint8Array(out);
};
const bytesField = (field: number, data: Uint8Array) => concat([varint(field * 8 + 2), varint(data.length), data]);
const str = (field: number, s: string) => bytesField(field, enc.encode(s));
const msg = (field: number, ...parts: Uint8Array[]) => bytesField(field, concat(parts));
const num = (field: number, n: number) => concat([varint(field * 8), varint(n)]);
const float = (field: number, n: number) => {
  const b = new Uint8Array(5);
  b[0] = field * 8 + 5;
  new DataView(b.buffer).setFloat32(1, n, true);
  return b;
};
const double = (field: number, n: number) => {
  const b = new Uint8Array(9);
  b[0] = field * 8 + 1;
  new DataView(b.buffer).setFloat64(1, n, true);
  return b;
};
const uuid = (field: number, id: string) => msg(field, str(1, id));

const rtf = (text: string) =>
  `{\\rtf1\\ansi\\ansicpg1252\\cocoartf2706{\\fonttbl\\f0\\fnil Helvetica;}{\\colortbl;\\red255\\green255\\blue255;}\\pard\\qc\\f0\\fs190 \\cf2 ${text}}`;

/** A cue whose slide has one text element per entry in `texts`. */
const cue = (id: string, texts: string[], notes?: string) =>
  msg(
    13,
    uuid(1, id),
    msg(
      10,
      uuid(1, `${id}-action`),
      num(9, 11),
      msg(
        23,
        msg(
          2,
          msg(1, ...texts.map((t) => msg(1, msg(1, str(2, 'Text'), msg(13, str(5, rtf(t))))))),
          ...(notes ? [msg(2, str(1, rtf(notes)))] : []),
        ),
      ),
    ),
  );

const group = (id: string, name: string, rgb: [number, number, number], cueIds: string[]) =>
  msg(
    12,
    msg(1, uuid(1, id), str(2, name), msg(3, float(1, rgb[0]), float(2, rgb[1]), float(3, rgb[2]), float(4, 1))),
    ...cueIds.map((c) => uuid(2, c)),
  );

describe('ProPresenter 7 import', () => {
  const file = concat([
    uuid(2, 'P'),
    str(3, 'Cancion de Prueba'),
    uuid(10, 'A2'),
    msg(11, uuid(1, 'A1'), str(2, 'Default'), uuid(3, 'G1')),
    msg(11, uuid(1, 'A2'), str(2, 'Sunday'), uuid(3, 'G1'), uuid(3, 'G2'), uuid(3, 'G1')),
    group('G1', 'Verse 1', [0, 0, 1], ['C1', 'C2']),
    group('G2', 'Chorus', [1, 0, 0], ['C3']),
    group('G3', 'Chorus', [0, 1, 0], ['C4']),
    cue('C1', ["Primera l\\'ednea\\\nsegunda"], 'Entra la banda'),
    cue('C2', ['Line one', 'Line two in a second box']),
    cue('C3', ['Coro \\u233 ?final']),
    cue('C4', ['Otro coro']),
    msg(14, str(1, 'Autor'), str(4, 'Editorial'), num(5, 2019), num(6, 1234567), num(7, 1)),
    msg(18, double(1, 0.5)),
  ]);
  const p = parseProPresenter7(file);

  it('reads the title, groups, colors and slide text', () => {
    expect(p.title).toBe('Cancion de Prueba');
    expect(p.groups.map((g) => [g.name, g.color])).toEqual([
      ['Verse 1', '#0000ff'],
      ['Chorus', '#ff0000'],
      ['Chorus 2', '#00ff00'],
    ]);
    expect(p.groups[0].slides[0]).toEqual({ text: 'Primera línea\nsegunda', notes: 'Entra la banda' });
    expect(p.groups[0].slides[1].text).toBe('Line one\nLine two in a second box');
    expect(p.groups[1].slides[0].text).toBe('Coro éfinal');
  });

  it('reads a soft return, as ProPresenter saves one typed on a Mac, as a new line', () => {
    const soft = 'Lanterns low\\uc0\\u8232 harbor lights\\uc0\\u8232 \\u8220 home\\u8221 ';
    const song = parseProPresenter7(
      concat([str(3, 'Song'), group('G1', 'Verse 1', [0, 0, 1], ['C1', 'C2']), cue('C1', [soft], soft), cue('C2', [soft, 'Second box'])]),
    );
    const [one, two] = song.groups[0].slides;
    expect(one).toMatchObject({ text: 'Lanterns low\nharbor lights\n“home”', notes: 'Lanterns low\nharbor lights\n“home”' });
    expect(two.text).toBe('Lanterns low\nharbor lights\n“home”\nSecond box');
    expect(rtfToText(rtf(soft))).toBe('Lanterns low\nharbor lights\n“home”');
    expect(rtfToParagraphs(rtf(soft)).map((p) => p.runs.map((r) => r.text))).toEqual([['Lanterns low'], ['harbor lights'], ['“home”']]);
  });

  it('uses the selected arrangement', () => {
    expect(p.arrangement).toEqual([0, 1, 0]);
  });

  it('reads CCLI details and the transition', () => {
    expect(p).toMatchObject({
      author: 'Autor',
      publisher: 'Editorial',
      year: '2019',
      ccli: '1234567',
      showCopyright: true,
      transition: { kind: 'dissolve', ms: 500 },
    });
  });

  it('reads the transition effect and its direction', () => {
    // As ProPresenter saves a 0.78s Wipe moving down: effect name (3), and a Direction variable (7) with direction 8.
    const wipe = msg(18, double(1, 0.78), msg(3, str(3, 'Wipe'), msg(7, str(1, 'Direction'), msg(6, num(1, 8), num(2, 2), num(3, 495)))));
    const withWipe = parseProPresenter7(concat([str(3, 'Song'), group('G1', 'Verse 1', [0, 0, 1], ['C1']), cue('C1', ['a']), wipe]));
    expect(withWipe.transition).toEqual({ kind: 'wipe', ms: 780, direction: 'down' });
    const withCut = (...t: Uint8Array[]) =>
      parseProPresenter7(concat([str(3, 'Song'), group('G1', 'Verse 1', [0, 0, 1], ['C1']), cue('C1', ['a']), msg(18, ...t)])).transition;
    expect(withCut(double(1, 0))).toEqual({ kind: 'cut', ms: 0 });
    // As ProPresenter saves it: with no length at all.
    expect(withCut(msg(3, str(3, 'Cut')))).toEqual({ kind: 'cut', ms: 0 });
    expect(withCut()).toBeUndefined();
  });

  it('rejects other files with a clear message', () => {
    expect(() => parseProPresenter7(enc.encode('<?xml version="1.0"?><RVPresentationDocument/>'))).toThrow(/ProPresenter 6/);
    expect(() => parseProPresenter7(enc.encode('hello world'))).toThrow(/isn’t a ProPresenter 7 presentation/);
  });

  it('says a file is damaged in plain words, wherever in it that is', () => {
    const said = (bytes: Uint8Array) => {
      try {
        parseProPresenter7(bytes);
        return 'read';
      } catch (e) {
        return (e as Error).message;
      }
    };
    expect(said(file.subarray(0, file.length - 200))).toMatch(/damaged or incomplete/);
    // The song reads, but not a slide in it.
    const bad = concat([
      str(3, 'Song'),
      group('G1', 'Verse 1', [0, 0, 1], ['C1']),
      msg(13, uuid(1, 'C1'), bytesField(10, new Uint8Array([0x0b, 1, 2]))),
    ]);
    expect(said(bad)).toBe('The file is damaged or incomplete.');
  });

  it('names a song as its file is, not as it was when it was made or before it was copied', () => {
    const title = (inside: string, fileName?: string) =>
      parseProPresenter7(
        concat([...(inside ? [str(3, inside)] : []), group('G1', 'Verse 1', [0, 0, 1], ['C1']), cue('C1', ['a'])]),
        fileName,
      ).title;
    expect(title('Psalm 39', 'Psalm 36')).toBe('Psalm 36');
    expect(title('Untitled', 'Firm Foundation')).toBe('Firm Foundation');
    expect(title('', 'Firm Foundation')).toBe('Firm Foundation');
    // What a file's name can't have is only in the name inside.
    expect(title('Who Am I?', 'Who Am I_')).toBe('Who Am I?');
    expect(title('Psalm 23:1', 'Psalm 23_1')).toBe('Psalm 23:1');
    expect(title('Who Am I?', 'Who Am I (Spanish)')).toBe('Who Am I (Spanish)');
    expect(title('Inside')).toBe('Inside');
  });
});

describe('ProPresenter fonts', () => {
  const styledCue = (id: string, text: string, font: string, size: number) =>
    msg(
      13,
      uuid(1, id),
      msg(
        10,
        msg(
          23,
          msg(
            2,
            msg(
              1,
              msg(
                1,
                msg(
                  1,
                  msg(
                    13,
                    msg(
                      3,
                      msg(1, str(1, font), double(2, size), str(9, font.replace(/-.*$/, ''))),
                      msg(3, float(1, 1), float(2, 1), float(3, 1), float(4, 1)),
                      msg(6, num(1, 2)),
                    ),
                    // As ProPresenter writes it: the text in the box's font and size (RTF sizes are half-points).
                    str(
                      5,
                      `{\\rtf1\\ansi{\\fonttbl\\f0\\fnil ${font};}{\\colortbl;\\red255\\green255\\blue255;}\\pard\\qc\\f0\\fs${size * 2} \\cf1 ${text}}`,
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );

  it('takes the font, size, color and alignment most slides use', () => {
    const p = parseProPresenter7(
      concat([
        str(3, 'Con fuente'),
        group('G1', 'Verse 1', [0, 0, 1], ['S1', 'S2', 'S3']),
        styledCue('S1', 'uno', 'Copperplate-Light', 140),
        styledCue('S2', 'dos', 'Copperplate-Light', 140),
        styledCue('S3', 'tres', 'Helvetica-Bold', 90),
      ]),
    );
    expect(p.style).toEqual({
      fontFamily: 'Copperplate, "Copperplate Gothic Light", "Copperplate Gothic", Cinzel, serif',
      fontWeight: 300,
      fontSize: 140,
      color: '#ffffff',
      textAlign: 'center',
      verticalAlign: 'top',
    });
  });
});

describe('RTF', () => {
  it('keeps text and line breaks, drops tables and formatting', () => {
    const text = rtfToText(
      "{\\rtf1\\ansi\\ansicpg1252{\\fonttbl\\f0 Arial;}{\\colortbl;\\red0;}{\\*\\expandedcolortbl;;}\\f0\\fs48 \\cf1 Hola\\par mam\\'e1 \\{ok\\} \\u8217?s\\line  fin \\\\ }",
    );
    expect(text).toBe('Hola\nmamá {ok} ’s\nfin \\');
  });

  it('keeps each run’s font, size, color and weight, and each paragraph’s alignment', () => {
    const paragraphs = rtfToParagraphs(
      '{\\rtf1\\ansi{\\fonttbl\\f0\\fnil Helvetica;\\f1\\fnil Helvetica-Bold;}{\\colortbl;\\red255\\green255\\blue255;\\red255\\green0\\blue7;}' +
        '\\pard\\qc\\f0\\fs138 \\cf1 Domingo\\\n\\\n\\pard\\qr\\f1\\b\\fs198 \\cf2 No faltes}',
    );
    expect(paragraphs).toEqual([
      { align: 'center', runs: [{ text: 'Domingo', font: 'Helvetica', size: 69, color: '#ffffff', bold: false, italic: false }] },
      { align: 'center', runs: [] },
      { align: 'right', runs: [{ text: 'No faltes', font: 'Helvetica-Bold', size: 99, color: '#ff0007', bold: true, italic: false }] },
    ]);
  });

  it('takes colors as they are on screen from a Mac’s second table of them', () => {
    const colors = (table: string, exact: string) =>
      rtfToParagraphs(
        `{\\rtf1\\ansi{\\fonttbl\\f0\\fnil Arial;}{\\colortbl;${table}}{\\*\\expandedcolortbl;${exact}}\\f0\\fs48 \\cf1 one \\cf2 two}`,
      )[0].runs.map((r) => r.color);
    expect(colors('\\red128\\green64\\blue3;\\red51\\green51\\blue51;', '\\cssrgb\\c58039\\c32157\\c0;\\csgray\\c25882\\c50000;')).toEqual([
      '#945200',
      '#424242',
    ]);
    expect(
      colors(
        '\\red189\\green183\\blue107;\\red0\\green0\\blue0;',
        '\\csgenericrgb\\c74118\\c71765\\c41961;\\cssrgb\\c0\\c0\\c0\\c84706\\cname labelColor;',
      ),
    ).toEqual(['#bdb76b', '#000000']);
  });

  it('tells raised and lowered letters, and capitals', () => {
    const [p] = rtfToParagraphs(
      '{\\rtf1\\ansi\\super 4\\nosupersub Hear H\\sub 2\\nosupersub O {\\caps Lord} {\\scaps God}\\super\\super0  one}',
    );
    expect(p.runs.map((r) => [r.text, r.baseline, r.caps])).toEqual([
      ['4', 0.3, undefined],
      ['Hear H', undefined, undefined],
      ['2', -0.25, undefined],
      ['O ', undefined, undefined],
      ['Lord', undefined, 'upper'],
      [' ', undefined, undefined],
      ['God', undefined, 'smallCaps'],
      [' one', undefined, undefined],
    ]);
  });

  it('reads letters written as bytes in their font’s character set, or the document’s', () => {
    // Windows writes Russian, Greek, Japanese… as bytes, in fonts marked with their character set.
    const cyrillic = "{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fcharset204 Arial;}}\\f0 \\'cf\\'f0\\'e8\\'e2\\'e5\\'f2}";
    expect(rtfToText(cyrillic)).toBe('Привет');
    expect(rtfToParagraphs(cyrillic)[0].runs[0].text).toBe('Привет');
    expect(rtfToText("{\\rtf1\\ansi\\ansicpg1251{\\fonttbl{\\f0\\fcharset0 Arial;}}\\f0 \\'cf\\'f0\\'e8\\'e2\\'e5\\'f2}")).toBe('Привет');
    const mixed =
      "{\\rtf1\\ansi\\ansicpg1252{\\fonttbl{\\f0\\fcharset0 Arial;}{\\f1\\fcharset161 Arial Greek;}}\\f0 Caf\\'e9 \\f1 \\'c8\\'e5\\'fc\\'f2}";
    expect(rtfToText(mixed)).toBe('Café Θεός');
    // Two bytes to a character, kept together.
    expect(rtfToText("{\\rtf1\\ansi\\ansicpg932{\\fonttbl{\\f0\\fcharset128 MS Gothic;}}\\f0 \\'93\\'fa\\'96\\'7b}")).toBe('日本');
    expect(rtfToText("{\\rtf1\\mac{\\fonttbl{\\f0\\fcharset77 Helvetica;}}\\f0 caf\\'8e}")).toBe('café');
    // A byte standing in for the Unicode letter before it is still left out.
    expect(rtfToText("{\\rtf1\\ansi\\ansicpg1252{\\fonttbl\\f0\\fnil\\fcharset0 Helvetica;}\\f0\\uc1\\u1055\\'3f\\u1088\\'3f \\'e9}")).toBe(
      'Пр é',
    );
  });
});

describe('ProPresenter text boxes', () => {
  const boxRtf = (text: string, size: number, color = '\\red255\\green255\\blue255') =>
    `{\\rtf1\\ansi{\\fonttbl\\f0\\fnil Copperplate;}{\\colortbl;${color};}\\pard\\qc\\f0\\fs${size * 2} \\cf1 ${text}}`;
  /** A text box at x, y, w × h on a 1920 × 1080 slide, vertically centred. */
  const box = (rtf: string, [x, y, w, h]: number[]) =>
    msg(1, msg(1, msg(3, msg(1, double(1, x), double(2, y)), msg(2, double(1, w), double(2, h))), msg(13, str(5, rtf), num(6, 1))));
  const slide = (id: string, boxes: Uint8Array[], label?: string) =>
    msg(
      13,
      uuid(1, id),
      msg(10, ...(label ? [msg(3, str(2, label), msg(3, float(1, 1), float(4, 1)))] : []), msg(23, msg(2, msg(1, ...boxes)))),
    );
  const p = parseProPresenter7(
    concat([
      str(3, 'Titles'),
      group('G', 'Titles', [0, 0, 0], ['A', 'B', 'C']),
      slide('A', [box(boxRtf('Parque', 114), [40, 94, 1840, 937])], 'Anuncios'),
      slide('B', [box(boxRtf('Parque dos', 114), [40, 94, 1840, 937])]),
      slide('C', [
        box(boxRtf('Chosen', 104), [240, 529, 1440, 306]),
        box(boxRtf('Pastor', 67, '\\red255\\green255\\blue84'), [240, 835, 1592, 213]),
      ]),
    ]),
  );
  const [a, b, c] = p.groups[0].slides;

  it('puts a slide’s one box where it was, in its font and size', () => {
    expect(p.style).toMatchObject({ fontSize: 114, verticalAlign: 'middle', inset: { top: 8.7, left: 2.1, bottom: 4.5, right: 2.1 } });
    expect(a).toMatchObject({ text: 'Parque', label: { name: 'Anuncios', color: '#ff0000' } });
    expect(a.style).toBeUndefined();
    expect(b.label).toBeUndefined();
  });

  it('keeps a slide with several boxes laid out as it was', () => {
    expect(c.text).toBe('Chosen\nPastor');
    expect(c.deck).toMatchObject({ width: 1920, height: 1080, transparent: true, slide: { background: null, text: 'Chosen\nPastor' } });
    const [chosen, pastor] = c.deck!.slide.elements;
    expect(chosen).toMatchObject({ kind: 'shape', x: 240, y: 529, w: 1440, h: 306, fill: null, text: { anchor: 'middle' } });
    expect(pastor).toMatchObject({ x: 240, y: 835 });
    if (pastor.kind !== 'shape') throw new Error('not a shape');
    expect(pastor.text!.paragraphs[0]).toMatchObject({ align: 'center', runs: [{ text: 'Pastor', size: 67, color: '#ffff54' }] });
    expect(pastor.text!.paragraphs[0].runs[0].font).toMatch(/^Copperplate/);
  });
});

describe('ProPresenter’s look of a box', () => {
  interface Box {
    words: string;
    at?: number[];
    /** 0 top, 1 middle, 2 bottom: as ProPresenter does, 0 isn't written. */
    valign?: number;
    size?: number;
    /** Its words' attributes, beside the font: capitals (2), and stretches (13) from (1) to (2) in capitals (2). */
    attributes?: Uint8Array[];
  }
  const box = ({ words, at = [0, 0, 1920, 1080], valign = 0, size = 100, attributes = [] }: Box) =>
    msg(
      1,
      msg(
        1,
        msg(3, msg(1, double(1, at[0]), double(2, at[1])), msg(2, double(1, at[2]), double(2, at[3]))),
        msg(
          13,
          msg(3, msg(1, str(1, 'Arial'), double(2, size), str(9, 'Arial')), ...attributes),
          str(
            5,
            `{\\rtf1\\ansi{\\fonttbl\\f0\\fnil Arial;}{\\colortbl;\\red255\\green255\\blue255;}\\pard\\qc\\f0\\fs${size * 2} \\cf1 ${words}}`,
          ),
          ...(valign ? [num(6, valign)] : []),
        ),
      ),
    );
  const song = (slides: Box[][], size?: [number, number]) => {
    const ids = slides.map((_, i) => `S${i}`);
    const cues = slides.map((boxes, i) =>
      msg(
        13,
        uuid(1, ids[i]),
        msg(10, msg(23, msg(2, msg(1, ...boxes.map(box), ...(size ? [msg(6, double(1, size[0]), double(2, size[1]))] : []))))),
      ),
    );
    const p = parseProPresenter7(concat([str(3, 'Song'), group('G', 'Verse 1', [0, 0, 1], ids), ...cues]));
    return { p, slides: p.groups[0].slides };
  };
  const range = (from: number, to: number, capitals: number) =>
    msg(13, msg(1, ...(from ? [num(1, from)] : []), num(2, to)), num(2, capitals));
  const looks = (slide: ImportedSlide) => {
    const [shape] = slide.deck!.slide.elements;
    if (shape.kind !== 'shape') throw new Error('not a shape');
    return shape.text!;
  };

  it('keeps the empty lines between words, as between two languages, but not before or after them', () => {
    const { slides } = song([
      [{ words: '\\\nSanto, santo\\\nes el Se\\u241 ?or\\\n  \\\n\\\nHoly, holy\\\n\\\n' }],
      [{ words: 'Digno eres\\par\\pard\\qc\\par\\pard\\qc You are worthy' }],
      [{ words: 'Santo\\\n\\\n\\cf0\\fs60 Holy' }],
      [{ words: '\\\n \\\n' }],
    ]);
    expect(slides.map((sl) => sl.text)).toEqual([
      'Santo, santo\nes el Señor\n\n\nHoly, holy',
      'Digno eres\n\nYou are worthy',
      'Santo\n\nHoly',
      '',
    ]);
    // In two sizes, it's kept laid out, the empty line in its place.
    expect(slides.map((sl) => !!sl.deck)).toEqual([false, false, true, false]);
    expect(looks(slides[2]).paragraphs.map((p) => p.runs.map((r) => r.text).join(''))).toEqual(['Santo', '', 'Holy']);
    expect(rtfToText('{\\rtf1 \\\nFirst\\\n\\\nThen \\\n}')).toBe('First\n\nThen');
  });

  it('keeps words where they are in their box: at the top, which the file leaves out, in the middle or at the bottom', () => {
    const { p, slides } = song([
      [{ words: 'Top' }],
      [{ words: 'Top too' }],
      [{ words: 'Low', valign: 2 }],
      [{ words: 'A' }, { words: 'B', valign: 1 }],
    ]);
    expect(p.style?.verticalAlign).toBe('top');
    expect(slides[2].style?.verticalAlign).toBe('bottom');
    expect(slides[3].deck!.slide.elements.map((e) => e.kind === 'shape' && e.text!.anchor)).toEqual(['top', 'middle']);
  });

  it('shows All Caps as such, for all the words or for a stretch of them', () => {
    const upper = [num(2, 1), range(0, 11, 1)];
    const { p, slides } = song([
      [{ words: 'Holy is he\\\nforever', attributes: [num(2, 1), range(0, 11, 1), range(11, 18, 1)] }],
      [{ words: 'Holy is he', attributes: upper }],
      [{ words: 'In small letters' }],
      // "Holy" alone, and then the second line alone (a line break counts as a character, as spaces at the end do).
      [{ words: 'Holy is he', attributes: [num(2, 1), range(0, 4, 1)] }],
      [{ words: 'Holy is he  \\\nforever', attributes: [range(13, 20, 1)] }],
      [
        { words: 'the lord\\u8217 ?s day', attributes: [num(2, 3), range(0, 14, 3)] },
        { words: 'small', attributes: [num(2, 2)] },
      ],
    ]);
    expect(p.style?.capitalization).toBe('upper');
    expect(slides.slice(0, 2).map((s) => [s.text, s.style])).toEqual([
      ['Holy is he\nforever', undefined],
      ['Holy is he', undefined],
    ]);
    // The presentation's would apply to a slide that says nothing.
    expect(slides[2].style).toMatchObject({ capitalization: 'none' });
    const caps = (slide: ImportedSlide) => looks(slide).paragraphs.map((q) => q.runs.map((r) => [r.text, r.caps]));
    expect(caps(slides[3])).toEqual([
      [
        ['Holy', true],
        [' is he', false],
      ],
    ]);
    expect(caps(slides[4])).toEqual([[['Holy is he', false]], [['forever', true]]]);
    expect(slides[4].text).toBe('Holy is he\nforever');
    expect(caps(slides[5])).toEqual([[['The Lord’s Day', false]]]);
    expect(slides[5].deck!.slide.elements[1]).toMatchObject({ text: { paragraphs: [{ runs: [{ text: 'small', smallCaps: true }] }] } });
  });

  it('keeps words as big on the screen as they were, whatever the slide’s size', () => {
    const words = (size: [number, number]) => song([[{ words: 'One', size: 60, at: [0, 0, ...size] }]], size).p.style;
    expect(words([1280, 720])).toMatchObject({ fontSize: 90, inset: { top: 0, left: 0, bottom: 0, right: 0 } });
    expect(words([3840, 2160])?.fontSize).toBe(30);
    expect(words([1024, 768])?.fontSize).toBe(84);
    expect(words([1920, 1080])?.fontSize).toBe(60);
  });

  it('raises verse numbers as Lumen’s own are, and other raised letters as a picture of them', () => {
    const { slides } = song([
      [{ words: '\\super 14\\nosupersub For God so loved' }],
      [{ words: '\\super 6-7\\u160 ?\\nosupersub And God' }],
      [{ words: 'The 2\\super nd\\nosupersub  day' }],
      [{ words: '\\super 3\\nosupersub Every place' }, { words: 'Joshua 1:3' }],
    ]);
    expect(slides.map((s) => s.text)).toEqual(['¹⁴For God so loved', '⁶⁻⁷ And God', 'The 2nd day', '³Every place\nJoshua 1:3']);
    expect(slides.map((s) => !!s.deck)).toEqual([false, false, true, true]);
    expect(looks(slides[2]).paragraphs[0].runs.map((r) => [r.text, r.baseline])).toEqual([
      ['The 2', 0],
      ['nd', 0.3],
      [' day', 0],
    ]);
    expect(looks(slides[3]).paragraphs[0].runs.map((r) => [r.text, r.baseline])).toEqual([
      ['3', 0.3],
      ['Every place', 0],
    ]);
  });

  it('reads the boxes’ words from the top down, and columns from the left', () => {
    const text = (...boxes: Box[]) => song([boxes]).slides[0].text;
    // In the file, the box added last is last.
    expect(text({ words: 'Body', at: [100, 300, 1700, 700] }, { words: 'Title', at: [100, 50, 1700, 200] })).toBe('Title\nBody');
    // A box over the whole slide, with its words at the bottom of it.
    expect(text({ words: 'Words', valign: 2 }, { words: 'Title', at: [100, 50, 1700, 200] })).toBe('Title\nWords');
    const right = { words: 'One\\\nTwo\\\nThree', valign: 1, at: [980, 0, 900, 1080] };
    expect(text(right, { words: 'Left', valign: 1, at: [20, 4, 900, 1080] })).toBe('Left\nOne\nTwo\nThree');
  });
});

describe('USX', () => {
  it('reads verses, skips headings and notes, handles USX 3 milestones', () => {
    const book = parseUsx(
      `<usx version="3.0"><book code="PSA" style="id">Salmos</book>
       <chapter number="1" style="c" sid="PSA 1"/>
       <para style="s1">Heading</para>
       <para style="q1"><verse number="1" style="v" sid="PSA 1:1"/>Line one<note caller="+" style="f"><char style="ft">footnote</char></note>
       </para><para style="q2">line two<verse eid="PSA 1:1"/></para>
       <para style="p"><verse number="2" style="v" sid="PSA 1:2"/>Two &amp; <char style="wj">three</char><verse eid="PSA 1:2"/> <verse number="3" style="v"/>Three</para>
       <chapter eid="PSA 1"/><chapter number="2" style="c"/><para style="p"><verse number="1" style="v"/>Next chapter</para></usx>`,
    );
    expect(book.code).toBe('PSA');
    expect(book.chapters).toEqual([['Line one line two', 'Two & three', 'Three'], ['Next chapter']]);
  });

  it('leaves acrostic headings out of the verses before them', () => {
    const book = parseUsx(
      `<usx version="2.0"><book code="PSA" style="id"/><chapter number="119" style="c"/>
       <para style="qa">ALEPH.</para><para style="q1"><verse number="1" style="v"/>Blessed are the undefiled</para>
       <para style="qa">BETH.</para><para style="q1"><verse number="2" style="v"/>Wherewithal shall</para></usx>`,
    );
    expect(book.chapters[118]).toEqual(['Blessed are the undefiled', 'Wherewithal shall']);
  });

  it('keeps which verses are joined in one, the chapter as long as the last one’s number', () => {
    const book = parseUsx(
      `<usx version="3.0"><book code="GEN" style="id"/><chapter number="1" style="c"/><para style="p">
       <verse number="1" style="v"/>One <verse number="2-3a" style="v"/>Two and three <verse number="3b" style="v"/>more of three
       <verse number="4–6" style="v"/>Four to six</para><chapter number="2" style="c"/><para style="p"><verse number="1" style="v"/>Next</para></usx>`,
    );
    expect(book.chapters).toEqual([['One', 'Two and three', 'more of three', 'Four to six', '', ''], ['Next']]);
    expect(book.joined).toEqual({ '1:2': 3, '1:4': 6 });
  });

  it('takes a verse marked with nothing in it for one joined with the one before, unless a note says it’s left out', () => {
    const verse = (n: number, text = '') => `<verse number="${n}" style="v"/>${text}`;
    const book = parseUsx(
      `<usx version="2.5"><book code="MAT" style="id"/><chapter number="17" style="c"/><para style="p">
       ${verse(1, 'One and two')} ${verse(2)} ${verse(3, 'Three')} ${verse(4, '<note caller="+" style="f">Not in some</note>')} ${verse(5)}
       ${verse(6, 'Six')} ${verse(8)} ${verse(20, 'Twenty')} ${verse(21)} ${verse(22, 'More')}</para></usx>`,
    );
    expect(book.joined).toEqual({ '17:1': 2 });
  });
});

describe('rvbible', () => {
  const zip = zipSync({
    'rvmetadata.xml': strToU8('<RVBibleMetdata><name>Biblia de Prueba</name><abbreviation>BDP</abbreviation></RVBibleMetdata>'),
    'metadata.xml': strToU8(
      '<DBLMetadata><language><iso>spa</iso></language><bookNames><book code="JHN"><long>EL EVANGELIO SEGÚN SAN JUAN</long><short>SAN JUAN</short><abbr>Jn.</abbr></book><book code="1JN"><long>1 JUAN</long><short>1 JUAN</short><abbr>1 Jn.</abbr></book></bookNames></DBLMetadata>',
    ),
    'USX_1/1JN.usx': strToU8(
      '<usx><book code="1JN"/><chapter number="1"/><para style="p"><verse number="1"/>Lo que era desde el principio</para></usx>',
    ),
    'USX_1/JHN.usx': strToU8(
      '<usx><book code="JHN"/><chapter number="1"/><para style="p"><verse number="1"/>En el principio</para><para style="p"><verse number="2"/>Este era</para></usx>',
    ),
  });
  const bible = parseRvBible(zip);

  it('reads metadata, book names and verses in canonical order', () => {
    expect(bible).toMatchObject({ name: 'Biblia de Prueba', abbreviation: 'BDP', language: 'spa' });
    expect(bible.books.map((b) => [b.code, b.short, b.abbr])).toEqual([
      ['JHN', 'SAN JUAN', 'Jn.'],
      ['1JN', '1 JUAN', '1 Jn.'],
    ]);
    expect(bible.books[0].chapters).toEqual([['En el principio', 'Este era']]);
  });

  it('rejects files that are not Bibles', () => {
    expect(() => parseRvBible(enc.encode('not a zip'))).toThrow(/Not a Bible/);
  });
});

describe('Bible references', () => {
  const books: BibleBookMeta[] = [
    { code: 'PSA', name: 'SALMOS', short: 'SALMOS', abbr: 'Sal.', verses: [6, 12, 8, ...Array(19).fill(10), 6] },
    { code: 'JHN', name: 'EL SANTO EVANGELIO SEGÚN SAN JUAN', short: 'SAN JUAN', abbr: 'Jn.', verses: [51, 25, 36, 54] },
    { code: '1CO', name: '1 CORINTIOS', short: '1 CORINTIOS', abbr: '1 Co.', verses: Array(16).fill(20) },
    { code: '1JN', name: '1 JUAN', short: '1 JUAN', abbr: '1 Jn.', verses: [10, 29, 24, 21, 21] },
  ];
  const ref = (s: string) => {
    const r = parseReference(s, books);
    return 'error' in r ? r.error : formatRange(r);
  };

  it('finds books by local, abbreviated and English names', () => {
    for (const [query, code] of [
      ['Juan', 'JHN'],
      ['San Juan', 'JHN'],
      ['jn', 'JHN'],
      ['John', 'JHN'],
      ['1 Juan', '1JN'],
      ['I Juan', '1JN'],
      ['1jn', '1JN'],
      ['Salmo', 'PSA'],
      ['psalms', 'PSA'],
      ['1 Co', '1CO'],
      ['Primera de Juan', '1JN'],
      ['1ra Juan', '1JN'],
      ['1a. Juan', '1JN'],
      ['1º Juan', '1JN'],
      ['First John', '1JN'],
      ['1st John', '1JN'],
      ['Primera Corintios', '1CO'],
      ['1era de Juan', '1JN'],
      ['S. Juan', 'JHN'],
      ['St. John', 'JHN'],
      ['Slm', 'PSA'],
      // No space after the period, and the number with a period, a degree sign or nothing but "de".
      ['S.Juan', 'JHN'],
      ['1.ª de Juan', '1JN'],
      ['1° de Juan', '1JN'],
      ['1 de Corintios', '1CO'],
      // With what it is before the name, or after it.
      ['Evangelio de Juan', 'JHN'],
      ['El Evangelio según San Juan', 'JHN'],
      ['The Gospel of John', 'JHN'],
      ['Libro de los Salmos', 'PSA'],
      ['Primera a los Corintios', '1CO'],
      ['Primera carta del apóstol San Pablo a los Corintios', '1CO'],
      ['Primera epístola universal de San Juan', '1JN'],
      ['First Letter of John', '1JN'],
      ['Salmos de David', 'PSA'],
    ])
      expect(findBook(query, books)?.code, query).toBe(code);
  });

  it('finds a book by its Bible’s own name before another’s English one, in any alphabet', () => {
    const named = (names: Record<string, string>): BibleBookMeta[] =>
      Object.entries(names).map(([code, name]) => ({ code, name, short: name, abbr: '', verses: Array(50).fill(20) }));
    // Judas is Jude, though "Jud" starts Judges too; Ezequiel comes after Ezra.
    const spanish = named({ JDG: 'Jueces', EZR: 'Esdras', EZK: 'Ezequiel', PHP: 'Filipenses', JAS: 'Santiago', JUD: 'Judas' });
    expect(['Jud', 'Judg', 'Ez', 'Flp', 'Stg', 'Sant'].map((q) => findBook(q, spanish)?.code)).toEqual([
      ...['JUD', 'JDG', 'EZK', 'PHP', 'JAS', 'JAS'],
    ]);
    const others = named({ PSA: 'Псалтирь', JHN: '요한복음', ACT: 'Πράξεις', ROM: 'रोमियों' });
    expect(['Псал', '요한복음', '요한', 'πραξεις', 'रोमियों', 'John'].map((q) => findBook(q, others)?.code)).toEqual([
      ...['PSA', 'JHN', 'JHN', 'ACT', 'ROM', 'JHN'],
    ]);
    expect(parseReference('रोमियों 8:18', others)).toMatchObject({ book: { code: 'ROM' }, chapter: 8, verse: 18 });
  });

  it('finds a book by its Spanish name in an English Bible, and by its English one in a Spanish one', () => {
    const english = (q: string) => findBook(q, STANDARD_BOOKS)?.code;
    const spanish = (q: string) => findBook(q, RV1909.books)?.code;
    STANDARD_BOOKS.forEach((b, i) => {
      for (const name of [RV1909.books[i].name, RV1909.books[i].short, RV1909.books[i].abbr]) expect(english(name), name).toBe(b.code);
      for (const name of [b.name, b.abbr].filter(Boolean)) expect(spanish(name), name).toBe(b.code);
    });
    expect(english('Evangelio de Tomás')).toBeUndefined();
    // Its own names go first, whole or as they're being typed.
    expect(['Jud', 'Ma', 'Ju', 'Est', 'Hechos de los Apóstoles', 'Apocalipsis de San Juan', 'Cántico'].map(english)).toEqual([
      ...['JUD', 'MAL', 'JDG', 'EST', 'ACT', 'REV', 'SNG'],
    ]);
  });

  it('reads references as they’re copied: in quotes or parentheses, with the period after them, other dashes and unseen characters', () => {
    const copied = [
      'Juan 3:16.',
      'Juan 3:16,',
      '“Juan 3:16”',
      '(Juan 3:16)',
      '«Juan 3:16».',
      '\u200bJuan 3:16',
      'Juan 3:\u200b16',
      'Juan 3:16-',
      'Juan 3∶16',
    ];
    for (const written of copied) expect(ref(written), written).toBe('San Juan 3:16');
    for (const dash of ['\u2010', '\u2011', '\u2012', '\u2013', '\u2014', '\u2212'])
      expect(ref(`Juan 3:16${dash}18`)).toBe('San Juan 3:16-18');
    expect(ref('Juan 3:')).toBe('San Juan 3');
  });

  it('gives an example in the Bible’s language when it can’t read one', () => {
    expect(ref('Juan')).toBe('Type a reference like “San Juan 3:16-18” or “Salmos 23”.');
    expect(parseReference('John', STANDARD_BOOKS)).toEqual({ error: 'Type a reference like “John 3:16-18” or “Psalms 23”.' });
  });

  it('reads references written out, with verses listed, or typed on a Chinese keyboard', () => {
    for (const written of ['Juan capítulo 3 versículo 16', 'Juan cap. 3, v. 16', 'John chapter 3 verse 16', 'John 3v16', 'Juan ３：１６'])
      expect(ref(written), written).toBe('San Juan 3:16');
    for (const written of ['Juan 3:16 al 18', 'Juan 3:16 a 18', 'John 3:16 to 18', 'Juan 3 versículos 16 al 18', 'Juan 3:16-17, 18'])
      expect(ref(written), written).toBe('San Juan 3:16-18');
    expect(ref('Juan 3:16, 17')).toBe('San Juan 3:16-17');
    expect(ref('Juan 3:16 y 17')).toBe('San Juan 3:16-17');
    expect(ref('Juan 2 y 3')).toBe('San Juan 2-3');
    // A comma after the chapter is a colon, as Germans write it; verses apart aren't a range.
    expect(ref('Juan 3, 4')).toBe('San Juan 3:4');
    expect(ref('Juan 3:16, 18')).toMatch(/Type a reference/);
    // What's wrong with one that says more than there is, is what's said.
    expect(ref('Juan 9')).toBe('San Juan has 4 chapters.');
  });

  it('parses verses, ranges and whole chapters', () => {
    expect(ref('Juan 3:16')).toBe('San Juan 3:16');
    expect(ref('Juan 3:16-18')).toBe('San Juan 3:16-18');
    expect(ref('Jn 3:35-4:2')).toBe('San Juan 3:35-4:2');
    expect(ref('Salmos 23')).toBe('Salmos 23');
    expect(ref('juan 2-3')).toBe('San Juan 2-3');
    expect(ref('Jn. 3.16')).toBe('San Juan 3:16');
    // A space for the colon, and a verse's part (16a), as references are often written.
    expect(ref('Juan 3 16')).toBe('San Juan 3:16');
    expect(ref('1 Juan 1 9')).toBe('1 Juan 1:9');
    expect(ref('Juan 3 16-18')).toBe('San Juan 3:16-18');
    expect(ref('Juan 3:16a')).toBe('San Juan 3:16');
    expect(ref('Juan 3:16b-18a')).toBe('San Juan 3:16-18');
    expect(ref('Primera de Juan 1:9')).toBe('1 Juan 1:9');
    expect(ref('juan 2 - 3')).toBe('San Juan 2-3');
  });

  it('explains bad references', () => {
    expect(ref('Juan 9:1')).toMatch(/4 chapters/);
    expect(ref('Juan 3:99')).toMatch(/36 verses/);
    expect(ref('Hechos 2:1')).toMatch(/No book/);
    expect(ref('hola')).toMatch(/reference like/);
  });
});

/** Stored entries with Zip64 sizes in the extra field and a plain end record, as ProPresenter writes them. */
function proPresenterZip(entries: [string, Uint8Array][]): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBytes = enc.encode(name);
    const extra = new Uint8Array(28);
    const x = new DataView(extra.buffer);
    x.setUint16(0, 1, true);
    x.setUint16(2, 24, true);
    x.setBigUint64(4, BigInt(data.length), true);
    x.setBigUint64(12, BigInt(data.length), true);
    x.setBigUint64(20, BigInt(offset), true);
    const local = new Uint8Array(30);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 45, true);
    l.setUint32(18, 0xffffffff, true);
    l.setUint32(22, 0xffffffff, true);
    l.setUint16(26, nameBytes.length, true);
    l.setUint16(28, extra.length, true);
    parts.push(local, nameBytes, extra, data);
    const header = new Uint8Array(46);
    const c = new DataView(header.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(6, 45, true);
    c.setUint32(20, 0xffffffff, true);
    c.setUint32(24, 0xffffffff, true);
    c.setUint16(28, nameBytes.length, true);
    c.setUint16(30, extra.length, true);
    c.setUint32(42, offset, true);
    central.push(header, nameBytes, extra);
    offset += 30 + nameBytes.length + extra.length + data.length;
  }
  const cd = concat(central);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, entries.length, true);
  e.setUint16(10, entries.length, true);
  e.setUint32(12, cd.length, true);
  e.setUint32(16, offset, true);
  return concat([...parts, cd, end]);
}

describe('importing a song already in the library', () => {
  it('shows it in the library it is in', async () => {
    const song = concat([str(3, 'Kept Song'), group('G1', 'Verse 1', [0, 0, 1], ['C1']), cue('C1', ['Only words'])]);
    await importFiles([new File([song], 'Kept Song.pro')], 'song');
    const id = Object.values(useStore.getState().presentations).find((p) => p.title === 'Kept Song')!.id;
    useStore.getState().setUI({ libraryCategory: 'other' });
    await importFiles([new File([song], 'Kept Song.pro')], 'other');
    expect(Object.values(useStore.getState().presentations).filter((p) => p.title === 'Kept Song')).toHaveLength(1);
    expect(useStore.getState()).toMatchObject({ selectedPresentationId: id, libraryCategory: 'song' });
  });
});

describe('files dropped on a playlist', () => {
  it('go in the playlist where they were dropped, and it stays open', async () => {
    const kept = concat([str(3, 'Dropped Kept'), group('G1', 'Verse 1', [0, 0, 1], ['C1']), cue('C1', ['Kept words'])]);
    await importFiles([new File([kept], 'Dropped Kept.pro')], 'song');
    const s = useStore.getState();
    s.createPlaylist('Drop Service');
    const pl = useStore.getState().playlists.find((p) => p.name === 'Drop Service')!;
    s.addPlaylistHeader('Welcome');
    s.setUI({ sidebar: 'playlist' });
    await importFiles([new File([kept], 'Dropped Kept.pro'), new File(['Dropped New\n\nNew words'], 'Dropped New.txt')], 'song', {
      playlistId: pl.id,
      index: 0,
    });
    const st = useStore.getState();
    const byTitle = (t: string) => Object.values(st.presentations).filter((p) => p.title === t);
    expect(byTitle('Dropped Kept')).toHaveLength(1);
    const items = st.playlists.find((p) => p.id === pl.id)!.items;
    expect(items.map((it) => (it.type === 'header' ? it.label : st.presentations[it.presentationId].title))).toEqual([
      'Dropped Kept',
      'Dropped New',
      'Welcome',
    ]);
    expect(st).toMatchObject({ sidebar: 'playlist', activePlaylistId: pl.id, selectedPlaylistItemId: items[0].id });
  });
});

describe('ProPresenter playlists', () => {
  const song = concat([
    str(3, 'Alabanza Uno'),
    msg(11, uuid(1, 'ARR-SHORT'), uuid(3, 'G2')),
    group('G1', 'Verse 1', [0, 0, 1], ['C1']),
    group('G2', 'Chorus', [1, 0, 0], ['C2']),
    cue('C1', ['Verso']),
    cue('C2', ['Coro']),
  ]);
  const item = (...parts: Uint8Array[]) => msg(1, ...parts);
  const presentationItem = (name: string, path: string, arrangement?: string) =>
    item(
      str(2, name),
      msg(
        4,
        msg(1, str(1, `file:///Users/x/${encodeURI(path)}`), msg(4, num(1, 10), str(2, path))),
        ...(arrangement ? [uuid(2, arrangement)] : []),
      ),
    );
  const data = msg(
    3,
    str(2, 'PLAYLIST'),
    msg(
      12,
      msg(
        1,
        str(2, 'Domingo'),
        msg(
          13,
          item(str(2, 'Alabanza'), msg(3)),
          presentationItem('Alabanza Uno', 'Libraries/Songs/Alabanza Uno.pro'),
          presentationItem('Alabanza Uno', 'Libraries/Songs/Alabanza Uno.pro', 'ARR-SHORT'),
          presentationItem('Perdida', 'Libraries/Songs/Perdida.pro'),
          item(str(2, 'Video de bienvenida'), msg(5)),
        ),
      ),
      msg(
        1,
        str(2, 'Carpeta'),
        msg(12, msg(1, str(2, 'Miércoles'), msg(13, presentationItem('Alabanza Uno', 'Libraries/Songs/Alabanza Uno.pro')))),
      ),
    ),
  );
  const zip = proPresenterZip([
    ['Alabanza Uno.pro', song],
    ['data', data],
  ]);

  it('reads zips with ProPresenter’s Zip64 layout', () => {
    expect([...readZip(zip).keys()]).toEqual(['Alabanza Uno.pro', 'data']);
  });

  it('says when a zipped file is damaged, wherever it is', () => {
    const whole = zipSync({ 'words.txt': strToU8('Lanterns low, harbor lights. '.repeat(40)) });
    const text = (z: Uint8Array) => new TextDecoder().decode(readZip(z).get('words.txt'));
    expect(text(whole)).toContain('harbor lights');
    const said = new Set<string>();
    for (let at = 0; at < whole.length; at++) {
      const bad = whole.slice();
      bad[at] ^= 0xff;
      try {
        readZip(bad);
      } catch (e) {
        said.add((e as Error).message.replace(/\(.*\)| in .*/, ''));
      }
    }
    expect([...said].sort()).toEqual([
      'It’s damaged, only partly downloaded, or not the kind of file its name says.',
      'The file is damaged .',
      'Unsupported compression',
    ]);
  });

  it('reads playlists, folders, headers and arrangement choices', () => {
    const bundle = parseProPlaylist(zip);
    expect(bundle.playlists.map((p) => p.name)).toEqual(['Domingo', 'Miércoles']);
    expect(bundle.playlists[0].items).toEqual([
      { type: 'header', label: 'Alabanza' },
      { type: 'presentation', name: 'Alabanza Uno', file: 'Alabanza Uno.pro', arrangementId: undefined },
      { type: 'presentation', name: 'Alabanza Uno', file: 'Alabanza Uno.pro', arrangementId: 'ARR-SHORT' },
      { type: 'presentation', name: 'Perdida', file: undefined, arrangementId: undefined },
    ]);
  });

  it('imports each song once, builds the playlists, and reuses songs on re-import', async () => {
    const file = new File([zip.slice()], 'Domingo.proplaylist');
    const before = Object.keys(useStore.getState().presentations).length;
    const first = await importPlaylistFile(file);
    const s = useStore.getState();
    // The full arrangement and the chorus-only arrangement are different presentations.
    expect(first).toMatchObject({ names: ['Domingo', 'Miércoles'], added: 2, reused: 0, missing: ['Perdida'] });
    expect(Object.keys(s.presentations).length).toBe(before + 2);
    const domingo = s.playlists.find((p) => p.id === first.playlistIds[0])!;
    expect(domingo.items.map((i) => (i.type === 'header' ? `# ${i.label}` : s.presentations[i.presentationId].arrangement.length))).toEqual(
      ['# Alabanza', 2, 1],
    );

    const again = await importPlaylistFile(file);
    expect(again).toMatchObject({ added: 0, reused: 2 });
    expect(useStore.getState().playlists.find((p) => p.id === again.playlistIds[0])!.name).toBe('Domingo 2');
  });

  it('rejects other files', () => {
    expect(() => parseProPlaylist(enc.encode('nope'))).toThrow(/Not a ProPresenter playlist/);
  });
});

describe('a SongSelect lyrics file', () => {
  it('comes in with its title, groups and details, and no footer on the slides', async () => {
    const lyrics = [
      'Example Hymn Of Light',
      '',
      'Verse 1',
      'Light of morning',
      '',
      'Coro',
      'Gloria, gloria',
      '',
      'CCLI Song # 7000001',
      'Ann Example',
      '© 2021 Example Music',
      'CCLI License # 1111',
    ].join('\r\n');
    await importFiles([new File([lyrics], 'example-hymn-of-light-lyrics.txt')], 'song');
    const p = Object.values(useStore.getState().presentations).find((x) => x.ccli === '7000001')!;
    expect(p).toMatchObject({ title: 'Example Hymn Of Light', author: 'Ann Example', copyright: '© 2021 Example Music' });
    expect(p.groups.map((g) => [g.name, g.slides.map((sl) => sl.text)])).toEqual([
      ['Verse 1', ['Light of morning']],
      ['Coro', ['Gloria, gloria']],
    ]);
  });
});
