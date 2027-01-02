/**
 * Whether this computer can show a picture and play a video or a song, and what to say when it can't. Each
 * web view reads its own kinds: HEVC, which iPhones film in, shows on a Mac but not on every Windows PC.
 */
import { loadMedia } from './media';
import { mimeFromName } from './mime';
import { notify } from './notices';
import type { MediaItem } from './types';
import { fileTitle } from './util';

/** How long a file can take to answer (ms); one that takes longer is taken to be fine. */
const PATIENCE = 8000;
/** How long a video's picture can take to come up after its sound (ms): a web view with a few videos to open can be late with it. */
const PICTURE_LATE = 3000;

/** Whether a picture shows here. */
export function pictureShows(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    const done = (shows: boolean) => (clearTimeout(timer), resolve(shows));
    const timer = setTimeout(() => done(true), PATIENCE);
    img.onload = () => done(true);
    img.onerror = () => done(false);
    img.src = url;
  });
}

/** What a video does here. `heard`: its sound plays over a black screen, as a web view leaves out a picture it can't read and goes on. */
export type VideoPlays = 'shown' | 'heard' | 'no';

/** What videos do here, by their files' addresses: asked as they're added, by their tiles and as they go live. */
const known = new Map<string, Promise<VideoPlays>>();

/** What a video does here. */
export function videoPlays(url: string): Promise<VideoPlays> {
  let plays = known.get(url);
  if (!plays) {
    known.set(url, (plays = tryVideo(url)));
    // One that didn't play is tried again: its file may be back by then.
    void plays.then((p) => p === 'no' && known.delete(url));
  }
  return plays;
}

/** Opens a video to see what it does. With `decoded`, its first picture has to come up, not just be announced. */
export function tryVideo(url: string, { decoded = false, patience = PATIENCE } = {}): Promise<VideoPlays> {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    const done = (plays: VideoPlays) => {
      clearTimeout(timer);
      clearTimeout(grace);
      v.onloadedmetadata = v.onloadeddata = v.onresize = v.onerror = null;
      // Let go of its file: a web view opens only so many connections to Lumen's media server.
      v.removeAttribute('src');
      v.load();
      resolve(plays);
    };
    const answer = () => done(v.readyState > 0 && !v.videoWidth ? 'heard' : 'shown');
    const timer = setTimeout(answer, patience);
    let grace: ReturnType<typeof setTimeout> | undefined;
    v.muted = true;
    v.preload = decoded ? 'auto' : 'metadata';
    v.onloadedmetadata = () => {
      if (v.videoWidth && !decoded) return done('shown');
      // No picture in sight: it's sure once the first moment is there.
      v.preload = 'auto';
    };
    v.onloadeddata = () => (v.videoWidth ? done('shown') : (grace = setTimeout(answer, PICTURE_LATE)));
    v.onresize = () => v.videoWidth && v.readyState > 1 && done('shown');
    v.onerror = () => done('no');
    v.src = url;
  });
}

/** Whether a song plays here. */
export function songPlays(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const a = new Audio();
    const done = (plays: boolean) => {
      clearTimeout(timer);
      a.onloadedmetadata = a.onerror = null;
      a.removeAttribute('src');
      a.load();
      resolve(plays);
    };
    const timer = setTimeout(() => done(true), PATIENCE);
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(true);
    a.onerror = () => done(false);
    a.src = url;
  });
}

/** The one every computer shows. */
const EVERYWHERE = 'H.264';
/** The formats there's something to say of, by the name an MP4 or QuickTime file has for them. */
const FORMATS: Record<string, string> = {
  avc1: EVERYWHERE,
  avc3: EVERYWHERE,
  hvc1: 'HEVC',
  hev1: 'HEVC',
  dvh1: 'HEVC',
  dvhe: 'HEVC',
  apch: 'ProRes',
  apcn: 'ProRes',
  apcs: 'ProRes',
  apco: 'ProRes',
  ap4h: 'ProRes',
  ap4x: 'ProRes',
  av01: 'AV1',
};
/** …and a Matroska file. */
const MATROSKA: [string, string][] = [
  ['V_MPEG4/ISO/AVC', EVERYWHERE],
  ['V_MPEGH/ISO/HEVC', 'HEVC'],
  ['V_PRORES', 'ProRes'],
  ['V_AV1', 'AV1'],
];

const textOf = (bytes: Uint8Array) => {
  let text = '';
  // A piece at a time: a call takes only so many arguments.
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return text;
};
/** The most of a file that's read for it: a long video's list of moments comes with the list of tracks. */
const MOST = 32e6;

/** What videoFormat says of a file without a picture: a song saved as an MP4, say. */
export const ONLY_SOUND = 'only sound';

/** The format of a video file's picture, if it's one of those, from the file itself. */
export async function videoFormat(file: Blob): Promise<string | null> {
  const read = async (at: number, size: number) => new Uint8Array(await file.slice(at, at + size).arrayBuffer());
  const start = textOf(await read(0, 65536));
  if (start.startsWith('\x1aE\xdf\xa3'))
    return MATROSKA.find(([name]) => start.includes(name))?.[1] ?? (/A_[A-Z]/.test(start) && !/V_[A-Z]/.test(start) ? ONLY_SOUND : null);
  // An MP4 or QuickTime file is boxes, each with its length and its name before it. One of them, at the
  // start or (from a phone) at the end, lists the tracks.
  for (let at = 0; at + 8 <= file.size;) {
    const head = new DataView((await read(at, 16)).buffer);
    const name = textOf(new Uint8Array(head.buffer, 4, 4));
    let size = head.getUint32(0);
    if (size === 1 && head.byteLength >= 16) size = head.getUint32(8) * 2 ** 32 + head.getUint32(12);
    else if (size === 0) size = file.size - at;
    if (size < 8) return null;
    if (name === 'moov') {
      const tracks = textOf(await read(at, Math.min(size, MOST)));
      for (let i = tracks.indexOf('stsd'); i >= 0; i = tracks.indexOf('stsd', i + 4)) {
        const format = FORMATS[tracks.slice(i + 16, i + 20)];
        if (format) return format;
      }
      // What kind each track is: “soun”, “vide”…
      let kinds = '';
      for (let i = tracks.indexOf('hdlr'); i >= 0; i = tracks.indexOf('hdlr', i + 4)) kinds += `${tracks.slice(i + 12, i + 16)} `;
      return kinds.includes('soun') && !kinds.includes('vide') ? ONLY_SOUND : null;
    }
    at += size;
  }
  return null;
}

/** “One”, “One” and “Two”, or “One”, “Two” and 3 more. */
function namesOf(names: string[]): string {
  const quoted = names.map((n) => `“${n}”`);
  if (names.length < 3) return quoted.join(' and ');
  return `${quoted[0]}, ${quoted[1]} and ${names.length - 2} more`;
}

/** What to say of videos this computer can't show, all of one format (if that's known). */
export function videoWords(names: string[], plays: Exclude<VideoPlays, 'shown'>, format: string | null): string {
  const one = names.length === 1;
  if (format === ONLY_SOUND && plays === 'heard')
    return `${namesOf(names)} ${one ? 'has' : 'have'} no picture, only sound, which would play over a black screen. Saved as ${one ? 'an MP3' : 'MP3s'}, ${one ? 'it goes' : 'they go'} in the Audio tab.`;
  const what = `${namesOf(names)} ${plays === 'heard' ? 'would play as sound over a black screen' : 'can’t be played'}`;
  if (format === 'HEVC')
    return `${what}: ${one ? 'it’s' : 'they’re'} in HEVC, the format iPhones film in, which this computer can’t show. Make ${one ? 'an H.264 MP4' : 'H.264 MP4s'} of ${one ? 'it' : 'them'}, or get “HEVC Video Extensions” from the Microsoft Store. To film in a format that plays everywhere: iPhone Settings ▸ Camera ▸ Formats ▸ Most Compatible.`;
  if (plays === 'no' && (!format || format === ONLY_SOUND))
    return `${what}: ${one ? 'its video format isn’t' : 'their video formats aren’t'} supported on this computer, or ${one ? 'its file is' : 'their files are'} damaged. An H.264 MP4 plays everywhere.`;
  return `${what}: this computer can’t show ${one ? 'its' : 'their'} video format${format && format !== ONLY_SOUND ? `, ${format}` : ''}. An H.264 MP4 plays everywhere.`;
}

export const pictureWords = (names: string[]) =>
  names.length === 1
    ? `${namesOf(names)} can’t be shown: its picture format isn’t supported on this computer, or its file is damaged. A PNG or JPEG shows everywhere.`
    : `${namesOf(names)} can’t be shown: their picture formats aren’t supported on this computer, or their files are damaged. A PNG or JPEG shows everywhere.`;

export const songWords = (names: string[]) =>
  names.length === 1
    ? `${namesOf(names)} can’t be played: its sound format isn’t supported on this computer, or its file is damaged. An MP3 plays everywhere.`
    : `${namesOf(names)} can’t be played: their sound formats aren’t supported on this computer, or their files are damaged. An MP3 plays everywhere.`;

/** Says which of the files just added can't be shown or played here: now, rather than as they go on the screens. */
export async function tellUnplayable(added: MediaItem[], files: File[]) {
  const pictures: string[] = [];
  const songs: string[] = [];
  const videos = new Map<string, { names: string[]; plays: Exclude<VideoPlays, 'shown'>; format: string | null }>();
  for (const m of added) {
    const url = (await loadMedia(m.id).catch(() => null))?.url;
    if (m.kind === 'image') {
      if (!url || !(await pictureShows(url))) pictures.push(m.name);
    } else if (m.kind === 'audio') {
      if (!url || !(await songPlays(url))) songs.push(m.name);
    } else {
      const plays = url ? await videoPlays(url) : 'no';
      if (plays === 'shown') continue;
      const file = files.find((f) => fileTitle(f.name) === m.name && (f.type || mimeFromName(f.name)) === m.mime);
      let format = file ? await videoFormat(file).catch(() => null) : null;
      if (format === EVERYWHERE) {
        // One whose picture starts after its sound looks like one without.
        if (plays === 'heard') continue;
        format = null;
      }
      const key = `${plays} ${format}`;
      if (!videos.has(key)) videos.set(key, { names: [], plays, format });
      videos.get(key)!.names.push(m.name);
    }
  }
  if (pictures.length) notify(pictureWords(pictures), 'error', 12000);
  for (const { names, plays, format } of videos.values())
    notify(videoWords(names, plays, format), 'error', format === 'HEVC' ? 20000 : 12000);
  if (songs.length) notify(songWords(songs), 'error', 12000);
}
