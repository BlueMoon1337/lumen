import { describe, expect, it } from 'vitest';
import { clipboardMedia, pastedImageName, type ClipboardSource } from './clipboardMedia';

const PNG = new Uint8Array([137, 80, 78, 71]).buffer;
const source = (over: Partial<ClipboardSource>): ClipboardSource => ({
  files: async () => [],
  text: async () => '',
  image: async () => null,
  ...over,
});

describe('pasting from other apps', () => {
  it('takes a picture copied in a browser, Preview or a screenshot', async () => {
    const [file] = await clipboardMedia(source({ image: async () => PNG }));
    expect(file.type).toBe('image/png');
    expect(file.name).toMatch(/^Pasted Image \d{4}-\d\d-\d\d at \d\d\.\d\d\.\d\d\.png$/);
    // A browser's Copy Image may put the picture's address beside it.
    expect(await clipboardMedia(source({ text: async () => 'https://example.com/a.jpg', image: async () => PNG }))).toHaveLength(1);
  });

  it('takes files copied in Finder, not their icons', async () => {
    const photo = new File(['x'], 'sunrise.jpg', { type: 'image/jpeg' });
    const files = await clipboardMedia(source({ files: async () => [photo], text: async () => 'sunrise.jpg', image: async () => PNG }));
    expect(files).toEqual([photo]);
  });

  it('leaves words alone, even with a picture of them (Word, PowerPoint)', async () => {
    expect(await clipboardMedia(source({ text: async () => 'Amazing grace', image: async () => PNG }))).toEqual([]);
    expect(await clipboardMedia(source({}))).toEqual([]);
    expect(await clipboardMedia(source({ files: async () => Promise.reject(new Error('busy')) }))).toEqual([]);
    expect(await clipboardMedia(null)).toEqual([]);
  });

  it('names a pasted picture as a screenshot is named', () => {
    expect(pastedImageName(new Date(2026, 11, 14, 9, 41, 5))).toBe('Pasted Image 2026-12-14 at 09.41.05.png');
  });
});
