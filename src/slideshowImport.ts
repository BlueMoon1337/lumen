/** Importing PowerPoint and Keynote files: see src/slideshows.ts. */
import type { Deck } from './deck';
import { openDeckFile } from './deckFile';
import { deckImagePaths, releasePicture, renderDeckSlide } from './deckRender';
import { putMediaBlob } from './media';
import { decodePicture, picturesInTurn } from './pictures';
import { SLIDESHOW_LIBRARY_ID, SLIDESHOW_LIBRARY_NAME } from './slideshows';
import { useStore } from './store';
import { putSlidePicture, slidePicture, type SlidePicture } from './thumbnails';
import type { Category, Group, PresentationSource, Slide } from './types';
import { fileTitle, newlines, uid } from './util';
import { fileToKeep } from './zip';

/** The PowerPoint & Keynote library, made if it isn't there (or was deleted). */
export function slideshowLibrary(): Category {
  const s = useStore.getState();
  if (!s.libraries.some((l) => l.id === SLIDESHOW_LIBRARY_ID))
    useStore.setState({ libraries: [...s.libraries, { id: SLIDESHOW_LIBRARY_ID, name: SLIDESHOW_LIBRARY_NAME }] });
  return SLIDESHOW_LIBRARY_ID;
}

/** A slide of an imported presentation, before it is stored. */
export interface ImportedSlide extends SlidePicture {
  text: string;
  notes: string;
  /** Its number in the file, from 1. */
  number: number;
}

export interface ImportedSlideshow {
  title: string;
  source: Omit<PresentationSource, 'fileId' | 'modelId'>;
  /** Sections (PowerPoint's groups of slides), as names and slide numbers; none puts them all in one group. */
  sections: { name: string; slides: number[] }[];
  slides: ImportedSlide[];
  /** The original file, and Lumen's model of it, to keep. */
  file?: Blob;
  model?: Deck;
  /** Keynote: its PowerPoint export, which the slides are edited from. */
  pptx?: Blob;
  /** What couldn't be drawn on its slides: how many charts and other objects, and pictures. */
  undrawn?: { objects: number; pictures: number };
}

const SLIDE_GROUP_COLOR = '#5f6368';

/** Stores an imported presentation's pictures and files, and adds it to the PowerPoint & Keynote library. */
export async function createSlideshow(data: ImportedSlideshow): Promise<string> {
  const pictures = new Map<number, string>();
  for (const sl of data.slides) {
    const id = uid();
    await putSlidePicture(id, sl);
    pictures.set(sl.number, id);
  }
  const source: PresentationSource = { ...data.source };
  if (data.file) {
    source.fileId = uid();
    await putMediaBlob(source.fileId, await fileToKeep(data.file));
  }
  if (data.model) {
    source.modelId = uid();
    await putMediaBlob(source.modelId, new Blob([JSON.stringify(data.model)], { type: 'application/json' }));
  }
  if (data.pptx) {
    source.pptxId = uid();
    await putMediaBlob(source.pptxId, data.pptx);
  }
  // The PowerPoint file each slide is edited from.
  const file = source.kind === 'keynote' ? source.pptxId : source.fileId;
  const slideOf = (sl: ImportedSlide): Slide => ({
    id: uid(),
    text: '',
    // Keynote's words have its soft returns.
    notes: newlines(sl.notes) || undefined,
    source: { picture: pictures.get(sl.number)!, text: newlines(sl.text), number: sl.number, ...(file ? { file } : {}) },
  });
  const byNumber = new Map(data.slides.map((sl) => [sl.number, sl]));
  const used = new Set<number>();
  const groups: Group[] = [];
  for (const section of data.sections) {
    const slides = section.slides.flatMap((n) => {
      const sl = byNumber.get(n);
      if (!sl || used.has(n)) return [];
      used.add(n);
      return [slideOf(sl)];
    });
    if (slides.length) groups.push({ id: uid(), name: section.name || 'Slides', color: SLIDE_GROUP_COLOR, slides });
  }
  const rest = data.slides.filter((sl) => !used.has(sl.number));
  if (rest.length)
    groups.push({ id: uid(), name: groups.length ? 'More Slides' : 'Slides', color: SLIDE_GROUP_COLOR, slides: rest.map(slideOf) });

  const category = slideshowLibrary();
  return useStore.getState().createPresentation({
    title: data.title,
    category,
    groups,
    arrangement: groups.map((g) => g.id),
    // No background of its own: the pictures fill the screen, and black bars show behind other shapes.
    background: { type: 'none', color: '#000000', color2: '#000000' },
    source,
  });
}

/** Lumen's pictures are 1920 wide; a slide that isn't 16:9 sits in the middle, on black. */
const PICTURE_W = 1920;
const PICTURE_H = 1080;

/** Reads a PowerPoint file and draws its slides. `progress` hears how many are done. */
export async function readPowerPoint(file: File, progress?: (done: number, total: number) => void): Promise<ImportedSlideshow> {
  const { deck, picture } = await openDeckFile(file);
  const shown = deck.slides.map((s, i) => ({ s, number: i + 1 })).filter(({ s }) => !s.hidden);
  if (!shown.length) throw new Error('it has no slides to show');
  const unread = new Set<string>();
  const pictures = picturesInTurn(
    shown.map(({ s }) => [...deckImagePaths([s])]),
    async (path) => {
      const blob = await picture(path).catch(() => null);
      const image = blob && (await decodePicture(blob));
      if (!image) unread.add(path);
      return image;
    },
    releasePicture,
  );
  const slides: ImportedSlide[] = [];
  for (const [i, { s, number }] of shown.entries()) {
    await pictures.ready(i);
    slides.push({ ...(await renderDeckSlide(deck, s, pictures.images, PICTURE_W, PICTURE_H)), text: s.text, notes: s.notes, number });
    pictures.done(i);
    progress?.(slides.length, shown.length);
  }
  return {
    title: fileTitle(file.name),
    source: { kind: 'powerpoint', fileName: file.name, width: deck.width, height: deck.height, importedAt: Date.now() },
    sections: deck.sections ?? [],
    slides,
    file,
    model: deck,
    undrawn: { objects: shown.reduce((sum, { s }) => sum + (s.undrawn ?? 0), 0), pictures: unread.size },
  };
}

/** Has Keynote (on a Mac) export a Keynote file's slides. */
export async function readKeynote(file: File, progress?: (done: number, total: number) => void): Promise<ImportedSlideshow> {
  const desktop = window.lumenDesktop;
  if (!desktop?.keynoteExport)
    throw new Error(
      'Keynote files can only be imported in Lumen’s Mac app, with Keynote installed. In Keynote, choose File ▸ Export To ▸ PowerPoint, and import that.',
    );
  const deck = await desktop.keynoteExport(file.name, new Uint8Array(await file.arrayBuffer()));
  try {
    const shown = deck.slides.map((s, i) => ({ s, number: i + 1 })).filter(({ s }) => !s.skipped);
    if (!shown.length || !deck.images) throw new Error('it has no slides to show');
    const slides: ImportedSlide[] = [];
    for (const [i, { s, number }] of shown.slice(0, deck.images).entries()) {
      const bytes = await desktop.keynoteImage(deck.id, i);
      slides.push({ ...(await fitPicture(new Blob([bytes], { type: 'image/jpeg' }))), text: s.text, notes: s.notes, number });
      progress?.(slides.length, shown.length);
    }
    return {
      title: fileTitle(file.name),
      source: {
        kind: 'keynote',
        fileName: file.name,
        width: PICTURE_W,
        height: Math.round((deck.height / deck.width) * PICTURE_W) || PICTURE_H,
        importedAt: Date.now(),
      },
      sections: [],
      slides,
      file,
      pptx: deck.pptx ? await keynotePptx(deck.id) : undefined,
    };
  } finally {
    void desktop.keynoteDone(deck.id);
  }
}

/** Keynote's PowerPoint export, if it could be read. */
async function keynotePptx(id: string): Promise<Blob | undefined> {
  try {
    const bytes = await window.lumenDesktop!.keynotePptx(id);
    return new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
  } catch {
    return undefined;
  }
}

/** A picture redrawn at 1920 × 1080, in the middle on black if it's another shape. */
async function fitPicture(blob: Blob): Promise<SlidePicture> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = PICTURE_W;
  canvas.height = PICTURE_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    return { picture: blob };
  }
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, PICTURE_W, PICTURE_H);
  const k = Math.min(PICTURE_W / bitmap.width, PICTURE_H / bitmap.height);
  const w = bitmap.width * k;
  const h = bitmap.height * k;
  ctx.drawImage(bitmap, (PICTURE_W - w) / 2, (PICTURE_H - h) / 2, w, h);
  bitmap.close();
  return (await slidePicture(canvas, 'image/jpeg', 0.9)) ?? { picture: blob };
}
