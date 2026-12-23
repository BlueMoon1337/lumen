/**
 * HEIC (and HEIF) photos, the format iPhones take pictures in, become plain JPEGs when they're
 * added to the media bin, so every screen and browser can show them. Safari and the Mac app
 * decode HEIC themselves; elsewhere a HEIC decoder (libheif, via heic-to) is loaded the first
 * time one is needed. TIFF pictures become JPEGs too, or PNGs if they're see-through (a logo),
 * where the web view can read them: on a Mac.
 */
import { decodeImage, releaseImage } from './pictures';

/** The longest side a converted photo keeps: plenty for a 4K screen, and much smaller files than a 48 MP original. */
export const MAX_SIDE = 3840;
const QUALITY = 0.9;

/** HEIF major brands that hold HEVC-coded images (AVIF, also HEIF, is left alone: browsers show it). */
const HEVC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx']);
const GENERIC_BRANDS = new Set(['mif1', 'msf1']);

/** Whether a file's first bytes are a HEIF "ftyp" box for an HEVC image. */
export function looksLikeHeic(head: Uint8Array): boolean {
  const text = (from: number) => String.fromCharCode(...head.subarray(from, from + 4));
  if (head.length < 16 || text(4) !== 'ftyp') return false;
  const major = text(8);
  if (HEVC_BRANDS.has(major)) return true;
  if (!GENERIC_BRANDS.has(major)) return false;
  // A generic HEIF file: HEIC if one of its compatible brands says so (and it isn't AVIF).
  const size = Math.min(head.length, new DataView(head.buffer, head.byteOffset).getUint32(0));
  const brands: string[] = [];
  for (let at = 16; at + 4 <= size; at += 4) brands.push(text(at));
  return brands.some((b) => HEVC_BRANDS.has(b)) && !brands.includes('avif');
}

/** Whether a file is a HEIC photo: by its type, its name, or (when neither says) its first bytes. */
export async function isHeic(file: Blob & { name?: string }): Promise<boolean> {
  if (/^image\/hei[cf]/i.test(file.type)) return true;
  if (/\.hei[cf]$/i.test(file.name ?? '')) return true;
  if (file.type && file.type !== 'application/octet-stream') return false;
  return looksLikeHeic(new Uint8Array(await file.slice(0, 64).arrayBuffer()));
}

/** Decodes a photo: natively where the browser can (Safari, the Mac app), else with libheif. */
async function decode(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file);
  } catch {
    const { heicTo } = await import('heic-to');
    return heicTo({ blob: file, type: 'bitmap' });
  }
}

/** Whether any of a picture is see-through, from a small copy of it. */
function seeThrough(image: ImageBitmap | HTMLImageElement): boolean {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(image, 0, 0, 256, 256);
  const { data } = ctx.getImageData(0, 0, 256, 256);
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) return true;
  return false;
}

/** A picture saved again as a JPEG (or PNG), under its own name, no larger than MAX_SIDE on its longest side. */
async function savedAs(type: 'image/jpeg' | 'image/png', file: File, image: ImageBitmap | HTMLImageElement): Promise<File> {
  const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas to draw on');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  releaseImage(image);
  const saved = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, QUALITY));
  if (!saved) throw new Error('The picture could not be saved');
  const name = `${file.name.replace(/\.(heic|heif|tiff?)$/i, '')}.${type === 'image/png' ? 'png' : 'jpg'}`;
  return new File([saved], name, { type, lastModified: file.lastModified });
}

/** A JPEG of a HEIC photo. */
export const heicToJpeg = async (file: File): Promise<File> => savedAs('image/jpeg', file, await decode(file));

/** TIFF pictures, from designers and scanners. */
export const isTiff = (file: Blob & { name?: string }): boolean =>
  /^image\/(x-)?tiff?$/i.test(file.type) || (!file.type && /\.tiff?$/i.test(file.name ?? ''));

/** A JPEG of a TIFF picture, or a PNG if some of it is see-through. */
async function convertTiff(file: File): Promise<File> {
  const image = await decodeImage(new Blob([file], { type: 'image/tiff' }));
  if (!image) throw new Error('This computer can’t read it');
  return savedAs(seeThrough(image) ? 'image/png' : 'image/jpeg', file, image);
}

/**
 * The files to add, with HEIC photos and TIFF pictures converted. Ones that can't be are left
 * out, each with what to say about it in `failed`. `converted` counts the HEIC photos.
 */
export async function convertPhotos(
  files: File[],
  onProgress?: (count: number) => void,
): Promise<{ files: File[]; converted: number; failed: string[] }> {
  const heic = await Promise.all(files.map((f) => isHeic(f)));
  const count = heic.filter(Boolean).length;
  if (count) onProgress?.(count);
  const out: File[] = [];
  const failed: string[] = [];
  let converted = 0;
  for (const [i, file] of files.entries()) {
    if (heic[i])
      try {
        out.push(await heicToJpeg(file));
        converted++;
      } catch {
        failed.push(`“${file.name}” couldn’t be converted from HEIC: the photo may be damaged.`);
      }
    else if (isTiff(file))
      try {
        out.push(await convertTiff(file));
      } catch {
        failed.push(`“${file.name}” is a TIFF picture, which can’t be read on this computer. Save it as a PNG or JPEG, and add that.`);
      }
    else out.push(file);
  }
  return { files: out, converted, failed };
}
