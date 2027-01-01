import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDeckFile } from './deckFile';
import { leftOnDisk } from './testDisk';

const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const RELS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';
const TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** A PowerPoint file of one slide, its background a picture (laid out as the test says) of `size` bytes, stored as it is. */
function powerPoint({ fill = '<a:stretch/>', image = new Uint8Array(100), more = {} as Record<string, Uint8Array> } = {}) {
  const xml = (s: string) => strToU8(s);
  return zipSync({
    'ppt/presentation.xml': xml(
      `<p:presentation ${P} ${R}><p:sldSz cx="12192000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`,
    ),
    'ppt/_rels/presentation.xml.rels': xml(
      `<Relationships ${RELS}><Relationship Id="r1" Type="${TYPE}/slide" Target="slides/slide1.xml"/></Relationships>`,
    ),
    'ppt/slides/slide1.xml': xml(
      `<p:sld ${P} ${A} ${R}><p:cSld><p:bg><p:bgPr><a:blipFill><a:blip r:embed="r2"/>${fill}</a:blipFill></p:bgPr></p:bg><p:spTree/></p:cSld></p:sld>`,
    ),
    'ppt/slides/_rels/slide1.xml.rels': xml(
      `<Relationships ${RELS}><Relationship Id="r2" Type="${TYPE}/image" Target="../media/image1.png"/></Relationships>`,
    ),
    'ppt/media/image1.png': [image, { level: 0 }],
    ...more,
  });
}

/** A PNG's beginning, which says it has 300 dots to the inch. */
function pngOf300Dpi() {
  const png = new Uint8Array(60);
  const view = new DataView(png.buffer);
  view.setUint32(0, 0x89504e47);
  view.setUint32(8, 9);
  view.setUint32(12, 0x70485973);
  view.setUint32(16, 11811);
  png[24] = 1;
  return png;
}

const fileOf = (bytes: Uint8Array) => new Blob([bytes as BlobPart]);

describe('opening a PowerPoint file', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads what its slides say, and leaves its pictures and videos in the file', async () => {
    const image = new Uint8Array(5_000_000).fill(7);
    const { file, read } = leftOnDisk(powerPoint({ image, more: { 'ppt/media/video.mp4': new Uint8Array(8_000_000) } }));
    const { deck, picture } = await openDeckFile(file);
    expect(deck.slides[0].background).toEqual({ kind: 'image', image: 'ppt/media/image1.png' });
    // The end of the file, where the list of what's in it is, takes 64 KB.
    const before = read();
    expect(before).toBeLessThan(80_000);
    const got = (await picture('ppt/media/image1.png'))!;
    expect([got.type, got.size]).toEqual(['image/png', 5_000_000]);
    expect(new Uint8Array(await got.slice(0, 3).arrayBuffer())).toEqual(new Uint8Array([7, 7, 7]));
    expect(read() - before).toBeLessThan(5_000_100);
    expect(await picture('ppt/media/none.png')).toBeNull();
  });

  it('tells its pictures by their names, clip art too', async () => {
    const more = Object.fromEntries(['JFIF', 'wmf', 'emz', 'pict'].map((kind) => [`ppt/media/a.${kind}`, new Uint8Array(1)]));
    const { picture } = await openDeckFile(fileOf(powerPoint({ more })));
    const types = await Promise.all(['JFIF', 'wmf', 'emz', 'pict'].map(async (kind) => (await picture(`ppt/media/a.${kind}`))?.type));
    expect(types).toEqual(['image/jpeg', 'image/x-wmf', 'image/x-emz', undefined]);
  });

  it('hands a phone’s photo over without its note to turn it, which PowerPoint doesn’t go by', async () => {
    // FF D8, then EXIF data with one note: Orientation (0x112), 6.
    const photo = (turn: number) =>
      new Uint8Array([
        ...[0xff, 0xd8, 0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8],
        ...[0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0, 0xff, 0xda, 0, 2],
      ]);
    const { picture } = await openDeckFile(fileOf(powerPoint({ more: { 'ppt/media/photo.jpeg': photo(6) } })));
    expect(new Uint8Array(await (await picture('ppt/media/photo.jpeg'))!.arrayBuffer())).toEqual(photo(1));
  });

  it('lays a picture out in tiles as large as its own file says', async () => {
    const scale = async (image: Uint8Array<ArrayBuffer>) => {
      const { deck } = await openDeckFile(fileOf(powerPoint({ fill: '<a:tile sx="100000" sy="100000"/>', image })));
      const { background } = deck.slides[0];
      return background?.kind === 'image' && typeof background.tile === 'object' ? background.tile.scaleX : undefined;
    };
    // The slide is 1920 dots wide for 13⅓ inches: 144 to the inch.
    expect(await scale(new Uint8Array(100))).toBeCloseTo(144 / 96, 3);
    expect(await scale(pngOf300Dpi())).toBeCloseTo(144 / 300, 3);
  });

  it('with a password, or from before 2007, says what to do', async () => {
    await expect(openDeckFile(new Blob([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])]))).rejects.toThrow(
      /It has a password, or is in PowerPoint’s old format/,
    );
  });

  it('that’s damaged says so, unless what’s damaged isn’t on its slides', async () => {
    for (const wrong of ['<html>Sign in to download</html>', '', 'PK'])
      await expect(openDeckFile(new Blob([wrong]))).rejects.toThrow(/damaged, only partly downloaded, or not the kind of file/);
    const whole = powerPoint({ more: { 'customXml/item1.xml': strToU8('<notes/>'.repeat(200)) } });
    await expect(openDeckFile(fileOf(whole.slice(0, whole.length - 200)))).rejects.toThrow(/damaged, only partly downloaded/);
    /** The file with one of its parts overwritten. */
    const spoiled = (name: string) => {
      const bytes = whole.slice();
      const at = [...bytes.keys()].find((i) => new TextDecoder().decode(bytes.subarray(i, i + name.length)) === name)! + name.length;
      return fileOf(bytes.fill(0xff, at, at + 20));
    };
    await expect(openDeckFile(spoiled('ppt/slides/slide1.xml'))).rejects.toThrow('The file is damaged (ppt/slides/slide1.xml).');
    expect((await openDeckFile(spoiled('customXml/item1.xml'))).deck.slides).toHaveLength(1);
  });
});
