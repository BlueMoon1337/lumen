import { describe, expect, it } from 'vitest';
import { thumbnailScale } from './thumbnails';

describe('a small copy of a picture', () => {
  const sizeOf = (w: number, h: number, width = 960) => [w, h].map((n) => Math.round(n * thumbnailScale(w, h, width)));

  it('is large enough to fill a slide of its width, whatever the picture’s shape', () => {
    expect(sizeOf(1920, 1080)).toEqual([960, 540]);
    expect(sizeOf(4032, 3024)).toEqual([960, 720]);
    expect(sizeOf(3024, 4032)).toEqual([960, 1280]);
    // A slide shows the middle of a wide one, as high as the slide.
    expect(sizeOf(3840, 1080)).toEqual([1920, 540]);
    expect(sizeOf(4032, 3024, 384)).toEqual([384, 288]);
  });

  it('isn’t larger than the picture, nor endlessly wide', () => {
    expect(sizeOf(640, 360)).toEqual([640, 360]);
    expect(sizeOf(20000, 500)).toEqual([3840, 96]);
  });
});
