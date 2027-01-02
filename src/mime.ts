/** The types of the media files Lumen takes, by their extensions. */
const MIME_BY_EXTENSION: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  // What some programs on Windows save a JPEG as (Chrome and Edge, for pictures from the web).
  jfif: 'image/jpeg',
  jpe: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  avif: 'image/avif',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  opus: 'audio/ogg',
  caf: 'audio/x-caf',
};

/** The usual extension for a type ("video/mp4" → "mp4"), or "" for one Lumen doesn't know. */
export const extensionForMime = (mime: string) =>
  Object.keys(MIME_BY_EXTENSION).find((ext) => MIME_BY_EXTENSION[ext] === mime.toLowerCase()) ?? '';

/** A file's type from its name, for files the system gave no type. */
export const mimeFromName = (name: string) => MIME_BY_EXTENSION[name.split('.').pop()?.toLowerCase() ?? ''] ?? '';
