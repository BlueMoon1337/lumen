import { describe, expect, it } from 'vitest';
import { ONLY_SOUND, pictureWords, songWords, videoFormat, videoWords } from './playable';

const text = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const number = (n: number, bytes = 4) => Uint8Array.from({ length: bytes }, (_, i) => Math.floor(n / 256 ** (bytes - 1 - i)) % 256);
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
/** A box of an MP4 file: its length, its name and what's in it. */
const box = (name: string, ...inside: Uint8Array[]) => {
  const body = join(...inside);
  return join(number(body.length + 8), text(name), body);
};
/** A track: what kind it is, and its format. */
const track = (kind: string, format: string) =>
  box(
    'trak',
    box(
      'mdia',
      box('hdlr', number(0), number(0), text(kind), new Uint8Array(13)),
      box('minf', box('stbl', box('stsd', number(0), number(1), box(format, new Uint8Array(70))))),
    ),
  );
const mp4 = (...parts: Uint8Array[]) => new Blob([join(box('ftyp', text('qt  '), number(0)), ...parts) as BlobPart]);

describe('videoFormat', () => {
  it('names a format some computers can’t show', async () => {
    expect(await videoFormat(mp4(box('moov', track('soun', 'mp4a'), track('vide', 'hvc1')), box('mdat', new Uint8Array(99))))).toBe('HEVC');
    expect(await videoFormat(mp4(box('moov', track('vide', 'apcn'), track('soun', 'sowt'))))).toBe('ProRes');
    expect(await videoFormat(mp4(box('moov', track('vide', 'avc1'), track('soun', 'mp4a'))))).toBe('H.264');
    expect(await videoFormat(mp4(box('moov', track('vide', 'mjpa'))))).toBe(null);
  });

  it('finds the list of tracks after the pictures, where phones put it', async () => {
    const pictures = new Uint8Array(70000);
    expect(await videoFormat(mp4(box('wide'), box('mdat', pictures), box('moov', track('vide', 'hev1'))))).toBe('HEVC');
    // A file over 4 GB gives the length of its pictures in eight bytes.
    const long = join(number(1), text('mdat'), number(16 + pictures.length, 8), pictures);
    expect(await videoFormat(mp4(long, box('moov', track('vide', 'hvc1'))))).toBe('HEVC');
  });

  it('knows a file with only sound', async () => {
    expect(await videoFormat(mp4(box('moov', track('soun', 'mp4a'))))).toBe(ONLY_SOUND);
    expect(await videoFormat(new Blob([join(text('\x1aE\xdf\xa3'), text('webm A_OPUS')) as BlobPart]))).toBe(ONLY_SOUND);
  });

  it('reads Matroska files, and gives up on others', async () => {
    const mkv = (codecs: string) => new Blob([join(text('\x1aE\xdf\xa3'), text(codecs)) as BlobPart]);
    expect(await videoFormat(mkv('V_MPEGH/ISO/HEVC A_AAC'))).toBe('HEVC');
    expect(await videoFormat(mkv('V_VP9 A_OPUS'))).toBe(null);
    for (const other of ['', 'short', 'a text file that is long enough to have boxes, but has none'])
      expect(await videoFormat(new Blob([other]))).toBe(null);
    // A box that says it has no length at all would be read forever.
    expect(await videoFormat(mp4(join(number(4), text('free'))))).toBe(null);
  });
});

describe('what’s said of files this computer can’t show or play', () => {
  it('says what to do about an iPhone’s video', () => {
    const one = videoWords(['IMG_1'], 'heard', 'HEVC');
    expect(one).toContain('“IMG_1” would play as sound over a black screen: it’s in HEVC');
    expect(one).toContain('Most Compatible');
    expect(videoWords(['A', 'B'], 'no', 'HEVC')).toContain('“A” and “B” can’t be played: they’re in HEVC');
  });

  it('says it of several at once', () => {
    expect(pictureWords(['A', 'B', 'C', 'D'])).toContain('“A”, “B” and 2 more can’t be shown');
    expect(songWords(['A'])).toContain('“A” can’t be played: its sound format');
    expect(songWords(['A', 'B'])).toContain('“A” and “B” can’t be played: their sound formats');
  });

  it('tells a video that can’t be read from one without a picture', () => {
    expect(videoWords(['A'], 'no', null)).toContain('or its file is damaged');
    expect(videoWords(['A'], 'heard', 'ProRes')).toContain('can’t show its video format, ProRes.');
    expect(videoWords(['A'], 'heard', ONLY_SOUND)).toContain('no picture, only sound');
  });
});
