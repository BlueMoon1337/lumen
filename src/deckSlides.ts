/**
 * Editing PowerPoint and Keynote slides, the stored side: a slide's model (src/deck.ts) comes
 * from what was saved when it was last edited, or else from the PowerPoint file it was made from;
 * saving keeps the model and redraws the slide's picture. Models and pictures are stored files
 * that never change (each save makes new ones), so Undo just goes back to the slide's old ones.
 */
import type { DeckElement, DeckSlide, EditableSlide } from './deck';
import { blankSlideLike, slideWordsOf, withWords } from './deckEdit';
import { openDeckFile, type DeckFile } from './deckFile';
import { deckImagePaths, fitWords, releasePicture, renderDeckSlide, type Images } from './deckRender';
import { editComing, joinStep, lastStep, undoBatch, type Step } from './history';
import { getMediaBlob, putMediaBlob } from './media';
import { notify } from './notices';
import { decodePicture, pictureShelf, releaseImage } from './pictures';
import * as ops from './slideOps';
import { deckFileOf, isSlideshow } from './slideshows';
import { useStore } from './store';
import { putSlidePicture } from './thumbnails';
import type { Presentation, Slide, SlideSource } from './types';
import { uid } from './util';

const decks = new Map<string, Promise<DeckFile>>();

/** The most that decoded pictures may take between them: a few photos, or some thirty as large as a slide. */
const shelf = pictureShelf(200_000_000, releasePicture);

/** How many slides are being edited or kept, with the files and pictures they need. */
let using = 0;
let idle: ReturnType<typeof setTimeout> | undefined;

/** Keeps the files and pictures read so far until what this gives is called, and a while after, for the next slide. */
function keepOpen(): () => void {
  using++;
  clearTimeout(idle);
  let over = false;
  return () => {
    if (over) return;
    over = true;
    if (--using) return;
    idle = setTimeout(() => {
      shelf.clear();
      decks.clear();
    }, 15_000);
  };
}

/** A stored PowerPoint file, read once. */
function openDeck(fileId: string): Promise<DeckFile> {
  let open = decks.get(fileId);
  if (!open) {
    open = (async () => {
      const blob = await getMediaBlob(fileId);
      if (!blob) throw new Error('The PowerPoint file this slide came from is missing, so it can’t be edited.');
      return openDeckFile(blob);
    })();
    open.catch(() => decks.delete(fileId));
    decks.set(fileId, open);
  }
  return open;
}

export class NeedsKeynote extends Error {}

/** A slide's model to edit: as saved when last edited, or from its PowerPoint file. */
export async function loadEditable(p: Presentation, slide: Slide): Promise<EditableSlide> {
  const done = keepOpen();
  try {
    return await readEditable(p, slide);
  } finally {
    done();
  }
}

async function readEditable(p: Presentation, slide: Slide): Promise<EditableSlide> {
  const src = slide.source;
  if (!src) throw new Error('This isn’t a PowerPoint or Keynote slide.');
  if (src.model) {
    const blob = await getMediaBlob(src.model);
    if (blob) return JSON.parse(await blob.text()) as EditableSlide;
  }
  const file = deckFileOf(p, slide);
  if (!file) {
    if (p.source?.kind === 'keynote')
      throw new NeedsKeynote('Keynote slides are edited from Keynote’s PowerPoint export, which this presentation doesn’t have yet.');
    throw new Error('The PowerPoint file this slide came from is missing, so it can’t be edited.');
  }
  const { deck } = await openDeck(file);
  const found = deck.slides[src.number - 1];
  if (!found) throw new Error('This slide isn’t in its PowerPoint file any more.');
  return { width: deck.width, height: deck.height, slide: structuredClone(found) };
}

/** A picture in a slide's model, as a file: from its PowerPoint file, or stored in Lumen ("media:<id>"). */
async function pictureFile(path: string, fileId: string | undefined): Promise<Blob | null> {
  if (path.startsWith('media:')) return (await getMediaBlob(path.slice(6))) ?? null;
  return fileId ? (await openDeck(fileId)).picture(path) : null;
}

/** The pictures a slide's model uses, decoded to draw it with. */
export interface SlidePictures {
  images: Images;
  /** Says it won't be drawn with them any more. */
  done: () => void;
}

/** Decodes the pictures a slide's model uses. They stay until they're `done` with. */
export async function picturesFor(fileId: string | undefined, slide: DeckSlide): Promise<SlidePictures> {
  const over = keepOpen();
  const images: Images = new Map();
  const taken = [...deckImagePaths([slide])].map((path) => {
    const { image, done } = shelf.take(path.startsWith('media:') ? path : `${fileId}|${path}`, async () => {
      const blob = await pictureFile(path, fileId);
      return blob && decodePicture(blob);
    });
    return { path, image, done };
  });
  for (const { path, image } of taken) images.set(path, await image.catch(() => null));
  let drawing = true;
  return {
    images,
    done: () => {
      if (!drawing) return;
      drawing = false;
      for (const { done } of taken) done();
      over();
    },
  };
}

/** Stores a picture added on a slide, for the model to use as "media:<id>". */
export async function storeSlideImage(blob: Blob): Promise<{ id: string; w: number; h: number }> {
  const image = await decodePicture(blob);
  if (!image) throw new Error('its format isn’t supported here, or its file is damaged. A PNG or JPEG works everywhere.');
  // An SVG that doesn't say its size takes a square one.
  const size = { w: image.width || 1000, h: image.height || 1000 };
  releaseImage(image);
  const id = uid();
  await putMediaBlob(id, blob);
  return { id, ...size };
}

/** The stored pictures ("media:<id>") a slide's model uses. */
function addedImages(slide: DeckSlide): string[] {
  return [...deckImagePaths([slide])].filter((p) => p.startsWith('media:')).map((p) => p.slice(6));
}

/** A slide's model and picture, stored: what a slide's `source` says after an edit. */
async function storeSlide(editable: EditableSlide, file: string | undefined, number: number): Promise<SlideSource> {
  const slide: DeckSlide = { ...editable.slide, text: slideWordsOf(editable.slide) };
  const kept: EditableSlide = { ...editable, slide };
  const model = uid();
  await putMediaBlob(model, new Blob([JSON.stringify(kept)], { type: 'application/json' }));
  const picture = uid();
  const { images: pictures, done } = await picturesFor(file, slide);
  try {
    await putSlidePicture(picture, await renderDeckSlide(editable, slide, pictures));
  } finally {
    done();
  }
  const images = addedImages(slide);
  return { picture, text: slide.text, number, model, ...(file ? { file } : {}), ...(images.length ? { images } : {}) };
}

const queues = new Map<string, Promise<unknown>>();

/** Runs the changes of one slide one after another, in the order they're asked for. */
function inTurn(slideId: string, run: () => Promise<void>): Promise<void> {
  const next = (queues.get(slideId) ?? Promise.resolve()).then(run, run);
  queues.set(slideId, next);
  return next;
}

/** Waits until the changes asked for so far are on their slides (or have failed, which was said). */
export const slidesDone = () => Promise.allSettled(queues.values());

const slideIn = (presentationId: string, slideId: string) => {
  const p = useStore.getState().presentations[presentationId];
  return { p, slide: p?.groups.flatMap((g) => g.slides).find((sl) => sl.id === slideId) };
};

/** The newest state of each slide being changed little by little (a color being picked), by what's changing it. */
const newest = new Map<string, EditableSlide>();

/**
 * Keeps an edited slide: its model, a new picture, and its words. Saves of one slide happen in
 * the order they're made. Each is one step to undo, except the small changes of one `control`
 * (a color being picked, an arrow key tapped): they join, and only the newest gets a picture.
 */
export function saveEditable(presentationId: string, slideId: string, editable: EditableSlide, control?: string): Promise<void> {
  const key = control ? `${slideId}|${control}` : null;
  if (key) newest.set(key, editable);
  const saved = inTurn(slideId, async () => {
    if (key) {
      if (newest.get(key) !== editable) return;
      newest.delete(key);
    }
    const { p, slide } = slideIn(presentationId, slideId);
    if (!p || !slide?.source) return;
    const source = await storeSlide(editable, deckFileOf(p, slide), slide.source.number);
    undoBatch('Edit Slide', () => useStore.getState().updateSlide(presentationId, slideId, { source }), key);
  });
  return editComing('Edit Slide', saved);
}

/** Slides told once that their words couldn't be laid out, so typing on doesn't repeat it. */
const told = new Set<string>();

/**
 * Laid-out slides (a ProPresenter slide kept as its boxes, a PowerPoint slide) given new words
 * in Reflow, which are their text until then: the words put in their boxes, formatting kept,
 * and a new picture. Part of `step` on the undo list (the reflow that typed them), while it's the
 * last. Words that can't go in (no text box, its file missing) are taken back, and it's said why.
 */
export function layOutWords(presentationId: string, step: Step = null): Promise<void> {
  const p = useStore.getState().presentations[presentationId];
  const waiting = p?.groups.flatMap((g) => g.slides).filter((sl) => sl.source && sl.text.trim()) ?? [];
  return Promise.all(waiting.map((sl) => inTurn(sl.id, () => layOut(presentationId, sl.id, step)))).then(() => undefined);
}

/**
 * Reflows a presentation as `words`, then puts those typed into laid-out slides on them (they wait
 * in their text until then): undone with the reflow that typed them.
 */
export function reflowWords(presentationId: string, words: string) {
  useStore.getState().setPresentationText(presentationId, words);
  void layOutWords(presentationId, lastStep());
}

async function layOut(presentationId: string, slideId: string, step: Step) {
  const { p, slide } = slideIn(presentationId, slideId);
  if (!p || !slide?.source || !slide.text.trim()) return;
  const { text, source } = slide;
  let laid: SlideSource | null = null;
  let why = '';
  try {
    const editable = await loadEditable(p, slide);
    const next = withWords(editable.slide, text);
    if (next) {
      next.elements = await fitWords(next.elements);
      laid = await storeSlide({ ...editable, slide: next }, deckFileOf(p, slide), source.number);
    } else why = 'It has no text box: add one in Edit mode, and type its words there.';
  } catch (e) {
    why = e instanceof Error ? e.message : String(e);
  }
  // Typed on meanwhile: the newer words are laid out next.
  const now = slideIn(presentationId, slideId).slide;
  if (!now?.source || now.text !== text || now.source.picture !== source.picture) return;
  joinStep(step, 'Reflow', () =>
    useStore.getState().updateSlide(presentationId, slideId, laid ? { text: '', source: laid } : { text: '' }),
  );
  if (laid) told.delete(slideId);
  else if (!told.has(slideId)) {
    told.add(slideId);
    notify(`A slide’s new words (“${text.split('\n')[0]}”) couldn’t be put on it, so it keeps its own. ${why}`, 'error', 9000);
  }
}

/** A new slide after `afterSlideId` with the same design as it (or the first slide). Returns its id. */
export const insertBlankSlide = (presentationId: string, afterSlideId: string | null): Promise<string | null> =>
  editComing('New Slide', addBlankSlide(presentationId, afterSlideId));

async function addBlankSlide(presentationId: string, afterSlideId: string | null): Promise<string | null> {
  const p = useStore.getState().presentations[presentationId];
  const slides = p?.groups.flatMap((g) => g.slides) ?? [];
  const like = slides.find((sl) => sl.id === afterSlideId && sl.source) ?? slides.find((sl) => sl.source);
  if (!p || !like?.source) return null;
  const base = await loadEditable(p, like);
  const blank: EditableSlide = { ...base, slide: blankSlideLike(base.slide) };
  const slide: Slide = { id: uid(), text: '', source: await storeSlide(blank, deckFileOf(p, like), 0) };
  const now = useStore.getState().presentations[presentationId];
  if (!now) return null;
  const before = new Set(now.groups.flatMap((g) => g.slides.map((sl) => sl.id)));
  undoBatch('New Slide', () =>
    useStore.getState().updatePresentation(presentationId, ops.insertSlides(now, afterSlideId ?? like.id, [slide])),
  );
  const after = useStore.getState().presentations[presentationId]?.groups.flatMap((g) => g.slides) ?? [];
  return after.find((sl) => !before.has(sl.id))?.id ?? null;
}

/**
 * A new slide after `afterSlideId` (or at the end), as New Slide and the + buttons add: in a
 * PowerPoint or Keynote presentation, a blank slide in its design. Returns its id.
 */
export async function newSlideAfter(presentationId: string, afterSlideId: string | null): Promise<string | null> {
  const p = useStore.getState().presentations[presentationId];
  if (!p) return null;
  return isSlideshow(p) ? insertBlankSlide(presentationId, afterSlideId) : useStore.getState().addSlide(presentationId, afterSlideId);
}

/**
 * Keynote presentations imported before editing came in have no PowerPoint export to edit from:
 * Keynote (on a Mac) makes one from the stored Keynote file.
 */
export async function makeKeynoteEditable(presentationId: string): Promise<void> {
  const p = useStore.getState().presentations[presentationId];
  const desktop = window.lumenDesktop;
  if (!p?.source || p.source.kind !== 'keynote') return;
  if (!desktop?.keynoteExport) throw new Error('Keynote slides can be made editable in Lumen’s Mac app, with Keynote installed.');
  const original = p.source.fileId ? await getMediaBlob(p.source.fileId) : undefined;
  if (!original) throw new Error('The Keynote file this presentation came from is missing.');
  const exported = await desktop.keynoteExport(p.source.fileName, new Uint8Array(await original.arrayBuffer()));
  try {
    if (!exported.pptx) throw new Error('Keynote couldn’t export this presentation as PowerPoint.');
    const bytes = await desktop.keynotePptx(exported.id);
    const pptxId = uid();
    await putMediaBlob(pptxId, new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }));
    const now = useStore.getState().presentations[presentationId];
    if (now?.source) useStore.getState().updatePresentation(presentationId, { source: { ...now.source, pptxId } });
  } finally {
    void desktop.keynoteDone(exported.id);
  }
}

/** The slide's own elements (for the editor's list), with their places in `slide.elements`. */
export const ownElements = (slide: DeckSlide): { e: DeckElement; i: number }[] =>
  slide.elements.flatMap((e, i) => (e.template ? [] : [{ e, i }]));
