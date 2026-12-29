/**
 * Small pictures of the media bin's images and videos. A tile drawing the file itself has a 4K
 * image or video to decode, so scrolling through the bin quickly stuttered and left tiles blank;
 * a thumbnail is a small JPEG, made once (a few at a time, in the background), kept in this
 * browser's storage, and drawn at once after that.
 */
import { useEffect, useState } from 'react';
import { fileStampOf, loadMedia, mediaChangeListeners } from './media';
import { canvasBlob } from './pictures';

export interface Thumbnail {
  url: string;
  /** A video's length in seconds. */
  duration?: number;
}

interface Saved {
  blob: Blob;
  duration?: number;
  /** The file it was made from, as it was then (see fileStampOf). */
  stamp?: string;
}

/** How wide each is: for a tile in the media bin, and for a video behind a slide's thumbnail (those go up to 420, twice that on a sharp screen). */
const WIDTHS = { tile: 384, slide: 960 };
export type ThumbnailSize = keyof typeof WIDTHS;
const SIZES = Object.keys(WIDTHS) as ThumbnailSize[];
const keyOf = (id: string, size: ThumbnailSize) => (size === 'tile' ? id : `${id}@${size}`);

const DB = 'lumen-thumbnails';
const STORE = 'thumbs';

let db: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return db;
}
async function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const d = await open();
  return new Promise((resolve, reject) => {
    const req = run(d.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}

/** By keyOf. */
const ready = new Map<string, Thumbnail>();
const making = new Map<string, Promise<Thumbnail | null>>();
/** How many times each item's file has changed: a thumbnail begun before a change is thrown away. */
const generation = new Map<string, number>();

// A reconnected file gets a new thumbnail. (One that's back in its folder is the same.)
mediaChangeListeners.add((id, change) => {
  if (change === 'back') return;
  generation.set(id, (generation.get(id) ?? 0) + 1);
  for (const key of SIZES.map((size) => keyOf(id, size))) {
    const t = ready.get(key);
    if (t) URL.revokeObjectURL(t.url);
    ready.delete(key);
    making.delete(key);
    void idb('readwrite', (s) => s.delete(key)).catch(() => {});
  }
});

/** Draws a picture into a small JPEG, keeping its shape. */
async function shrink(source: CanvasImageSource, w: number, h: number, width: number): Promise<Blob> {
  const scale = Math.min(1, width / w);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height);
  const blob = await canvasBlob(canvas, 'image/jpeg', 0.8);
  if (!blob) throw new Error('No thumbnail');
  return blob;
}

function fromImage(url: string, width: number): Promise<Saved> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => shrink(img, img.naturalWidth, img.naturalHeight, width).then((blob) => resolve({ blob }), reject);
    img.onerror = () => reject(new Error('Image didn’t load'));
    img.src = url;
  });
}

/** A frame half a second in (past a fade from black), and the video's length. */
function fromVideo(url: string, width: number): Promise<Saved> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.crossOrigin = 'anonymous';
    v.muted = true;
    v.preload = 'auto';
    const done = () => {
      v.removeAttribute('src');
      v.load();
    };
    const timer = window.setTimeout(() => (done(), reject(new Error('Video took too long'))), 20000);
    v.onloadedmetadata = () => {
      v.currentTime = Math.min(0.5, Number.isFinite(v.duration) ? v.duration / 2 : 0.5);
    };
    v.onseeked = () => {
      window.clearTimeout(timer);
      const duration = Number.isFinite(v.duration) ? v.duration : undefined;
      shrink(v, v.videoWidth, v.videoHeight, width)
        .then((blob) => resolve({ blob, duration }), reject)
        .finally(done);
    };
    v.onerror = () => (window.clearTimeout(timer), done(), reject(new Error('Video didn’t load')));
    v.src = url;
  });
}

// Two at a time, so making them doesn't hold up the rest of Lumen.
let running = 0;
const queue: (() => void)[] = [];
async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  // A slot is handed straight to the next in line, so a newcomer can't slip in between.
  if (running >= 2) await new Promise<void>((go) => queue.push(go));
  else running++;
  try {
    return await run();
  } finally {
    const next = queue.shift();
    if (next) next();
    else running--;
  }
}

function thumbnail(id: string, size: ThumbnailSize): Promise<Thumbnail | null> {
  const key = keyOf(id, size);
  const have = ready.get(key);
  if (have) return Promise.resolve(have);
  let p = making.get(key);
  if (p) return p;
  const gen = generation.get(id) ?? 0;
  const current = () => (generation.get(id) ?? 0) === gen;
  p = (async () => {
    let saved = await idb<Saved | undefined>('readonly', (s) => s.get(key)).catch(() => undefined);
    if (saved) {
      // Made from the file as it was: another file put in its place since (in Finder, while
      // Lumen was closed) gets a new one. One made before files were told apart takes this file's.
      await loadMedia(id);
      const stamp = fileStampOf(id);
      if (stamp && saved.stamp && saved.stamp !== stamp) saved = undefined;
      else if (stamp && !saved.stamp) {
        const adopted: Saved = { ...saved, stamp };
        saved = adopted;
        void idb('readwrite', (s) => s.put(adopted, key)).catch(() => {});
      }
    }
    if (!saved) {
      const media = await loadMedia(id);
      if (!media) return null;
      const make = media.isVideo ? fromVideo : fromImage;
      const made: Saved = { ...(await inTurn(() => make(media.url, WIDTHS[size]))), stamp: fileStampOf(id) };
      if (!current()) return null;
      saved = made;
      void idb('readwrite', (s) => s.put(made, key)).catch(() => {});
    }
    if (!current()) return null;
    const t = { url: URL.createObjectURL(saved.blob), duration: saved.duration };
    ready.set(key, t);
    return t;
  })().catch(() => null);
  making.set(key, p);
  // Only a made thumbnail is kept: one that couldn't be made (a video too slow to open, say) is
  // tried again the next time it's asked for.
  void p.then((t) => {
    if (!t && making.get(key) === p) making.delete(key);
  });
  return p;
}

/**
 * An item's thumbnail: undefined while it's being found or made, null if it can't be made
 * (then show the file itself).
 */
export function useThumbnail(id: string, version: unknown, size: ThumbnailSize = 'tile'): Thumbnail | null | undefined {
  const [t, setT] = useState<Thumbnail | null | undefined>(() => ready.get(keyOf(id, size)));
  useEffect(() => {
    let alive = true;
    setT(ready.get(keyOf(id, size)));
    void thumbnail(id, size).then((x) => alive && setT(x));
    return () => {
      alive = false;
    };
  }, [id, version, size]);
  return t;
}
