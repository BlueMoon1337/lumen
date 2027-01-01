/**
 * Opens PowerPoint files without holding them whole: with photos and videos in them they can take
 * hundreds of megabytes. What the slides say is little of that, and a picture is only read when a
 * slide with it is drawn.
 */
import type { Deck } from './deck';
import { fitWords } from './deckRender';
import { parsePptx } from './import/pptx';
import { withoutTurn } from './pictures';
import { bytesOf, filePart, readZip } from './zip';

export interface DeckFile {
  /** Its slides, ready to draw. */
  deck: Deck;
  /** One of its pictures, by its path in the file; null if it isn't there, or of a kind that can't be drawn. */
  picture: (path: string) => Promise<Blob | null>;
}

const TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  // A Mac's web view shows these.
  tif: 'image/tiff',
  tiff: 'image/tiff',
  // Lumen draws these itself (src/metafile).
  wmf: 'image/x-wmf',
  emf: 'image/x-emf',
  wmz: 'image/x-wmz',
  emz: 'image/x-emz',
};

export async function openDeckFile(file: Blob): Promise<DeckFile> {
  // One with a password, and PowerPoint's old kind, are no zip archive but files of Microsoft's own.
  const start = await bytesOf(filePart(file, 0, Math.min(2, file.size)));
  if (start[0] === 0xd0 && start[1] === 0xcf)
    throw new Error(
      'It has a password, or is in PowerPoint’s old format. Open it in PowerPoint, save it without a password as .pptx, and import that.',
    );
  const zip = await readZip(file).catch(() => {
    throw new Error('It’s damaged, only partly downloaded, or not the kind of file its name says.');
  });

  /** What's been read of it: a part that couldn't be is only missed if the slides use it. */
  const parts = new Map<string, Uint8Array | null>();
  const read = (names: string[]) =>
    Promise.all(
      names.map(async (name) => {
        parts.set(name, await zip.get(name)!().then(bytesOf, () => null));
      }),
    );
  await read([...zip.keys()].filter((name) => /\.(xml|rels)$/i.test(name)));
  for (;;) {
    const missed: string[] = [];
    const get = (name: string) => {
      const part = parts.get(name);
      if (part === null) throw new Error(`The file is damaged (${name}).`);
      if (!part && zip.has(name)) missed.push(name);
      return part;
    };
    const deck = parsePptx({ get });
    // A picture that's laid out in tiles is as large as its own file says: those are read too, and then it's known.
    if (!missed.length)
      return {
        deck: { ...deck, slides: await Promise.all(deck.slides.map(async (s) => ({ ...s, elements: await fitWords(s.elements) }))) },
        picture: async (path) => {
          const type = TYPES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()];
          const picture = type && (await zip.get(path)?.());
          return picture ? new Blob([withoutTurn(await bytesOf(picture)) as BlobPart], { type }) : null;
        },
      };
    await read([...new Set(missed)]);
  }
}
