/** For tests: a file the desktop app left on the disk (see desktop.ts), which has no bytes to read in the page. */
import { vi } from 'vitest';

export function leftOnDisk(bytes: Uint8Array<ArrayBuffer>, type = '') {
  const places = new WeakMap<Blob, [number, number]>();
  let read = 0;
  const left = (at: number, size: number, type = '') => {
    const file = new File([], '', { type });
    Object.defineProperty(file, 'size', { value: size });
    places.set(file, [at, size]);
    return file;
  };
  vi.stubGlobal('window', {
    lumenDesktop: {
      filePart: (file: Blob, at: number, size: number) => (places.has(file) ? left(places.get(file)![0] + at, size) : null),
      readFile: (file: Blob) => {
        const place = places.get(file);
        if (!place) return null;
        read += place[1];
        return Promise.resolve(bytes.slice(place[0], place[0] + place[1]).buffer);
      },
    },
  });
  return {
    file: left(0, bytes.length, type),
    /** How many bytes have been read of it. */
    read: () => read,
    /** Where a part of it is that's still on the disk: at which byte, and how many. */
    placeOf: (part: Blob) => places.get(part),
  };
}
