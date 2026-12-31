import { zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bytesOf, readZip } from './zip';

const words = new TextEncoder().encode('Lanterns low, harbor lights. '.repeat(40));
const video = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) % 251);
const read = async (zip: Blob, name: string) => bytesOf(await (await readZip(zip)).get(name)!());

/** A zip of these files as one over 4 GB is written: their sizes and places are in longer numbers, and in extra fields. */
function longZip(files: Record<string, Uint8Array>): Blob {
  const parts: BlobPart[] = [];
  let at = 0;
  const add = (...bytes: Uint8Array[]) => bytes.forEach((b) => ((at += b.length), parts.push(b.slice())));
  const numbers = (...fields: [size: 2 | 4 | 8, value: number][]) => {
    const view = new DataView(new ArrayBuffer(fields.reduce((sum, [size]) => sum + size, 0)));
    let to = 0;
    for (const [size, value] of fields) {
      if (size === 2) view.setUint16(to, value, true);
      else if (size === 4) view.setUint32(to, value, true);
      else view.setBigUint64(to, BigInt(value), true);
      to += size;
    }
    return new Uint8Array(view.buffer);
  };
  const [far, version] = [0xffffffff, 45];
  const short = (...values: number[]): [2, number][] => values.map((value) => [2, value]);
  const listed: Uint8Array[] = [];
  for (const [name, data] of Object.entries(files)) {
    const called = new TextEncoder().encode(name);
    const start = at;
    const long = numbers([2, 1], [2, 16], [8, data.length], [8, data.length]);
    // No flags, stored, no time or checksum; the sizes are in the extra field.
    const same = [...short(0, 0, 0, 0), [4, 0], [4, far], [4, far], [2, called.length]] as [2 | 4, number][];
    add(numbers([4, 0x04034b50], [2, version], ...same, [2, long.length]), called, long, data);
    // Another program's extra field comes before the one with the sizes.
    const extra = numbers(...short(0x5455, 5, 1, 2, 3)).slice(0, 9);
    const all = numbers([2, 1], [2, 24], [8, data.length], [8, data.length], [8, start]);
    const rest = short(extra.length + all.length, 0, 0, 0);
    listed.push(numbers([4, 0x02014b50], ...short(version, version), ...same, ...rest, [4, 0], [4, far]), called, extra, all);
  }
  const list = at;
  add(...listed);
  const [end, size, count] = [at, at - list, Object.keys(files).length];
  add(numbers([4, 0x06064b50], [8, 44], [2, version], [2, version], [4, 0], [4, 0], [8, count], [8, count], [8, size], [8, list]));
  add(numbers([4, 0x07064b50], [4, 0], [8, end], [4, 1]));
  add(numbers([4, 0x06054b50], [2, 0], [2, 0], [2, 0xffff], [2, 0xffff], [4, far], [4, far], [2, 0]));
  return new Blob(parts);
}

describe('a zip', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('gives its files, packed or not', async () => {
    const zip = new Blob([zipSync({ 'lumen.json': words, 'media/clouds': [video, { level: 0 }], 'media/none': new Uint8Array() }).slice()]);
    expect([...(await readZip(zip)).keys()]).toEqual(['lumen.json', 'media/clouds', 'media/none']);
    expect(zip.size).toBeLessThan(words.length + video.length);
    expect(await read(zip, 'lumen.json')).toEqual(words);
    expect(await read(zip, 'media/clouds')).toEqual(video);
    expect(await read(zip, 'media/none')).toEqual(new Uint8Array());
  });

  it('can have a comment at its end, and names in any language', async () => {
    const zip = zipSync({ 'media/Señor, 主': video }).slice();
    const comment = new TextEncoder().encode('made by something else');
    // The comment's length is the last thing before it.
    zip[zip.length - 2] = comment.length;
    expect(await read(new Blob([zip, comment]), 'media/Señor, 主')).toEqual(video);
  });

  it('can be over 4 GB', async () => {
    const zip = longZip({ 'lumen.json': words, 'media/clouds': video });
    expect(await read(zip, 'lumen.json')).toEqual(words);
    expect(await read(zip, 'media/clouds')).toEqual(video);
  });

  it('that’s cut short, or isn’t one, can’t be read', async () => {
    const zip = zipSync({ 'media/clouds': [video, { level: 0 }] }).slice();
    await expect(readZip(new Blob([zip.slice(0, 3000)]))).rejects.toThrow();
    await expect(readZip(new Blob(['PK']))).rejects.toThrow();
    await expect(readZip(new Blob([]))).rejects.toThrow();
    // Its end is there, but not all that comes before.
    await expect(read(new Blob([zip.slice(2000)]), 'media/clouds')).rejects.toThrow();
  });

  it('left on the disk is read only where something’s wanted, and what’s in it stays there too', async () => {
    const video = new Uint8Array(500_000).fill(7);
    const disk = longZip({ 'lumen.json': words, 'media/clouds': video });
    const bytes = new Uint8Array(await disk.arrayBuffer());
    const where = new WeakMap<Blob, [number, number]>();
    let taken = 0;
    const left = (at: number, size: number) => {
      const file = new File([], '');
      Object.defineProperty(file, 'size', { value: size });
      where.set(file, [at, size]);
      return file;
    };
    vi.stubGlobal('window', {
      lumenDesktop: {
        filePart: (file: Blob, at: number, size: number) => (where.has(file) ? left(where.get(file)![0] + at, size) : null),
        readFile: (file: Blob) => {
          const [at, size] = where.get(file) ?? [];
          if (at === undefined) return null;
          taken += size!;
          return Promise.resolve(bytes.slice(at, at + size!).buffer);
        },
      },
    });
    const files = await readZip(left(0, bytes.length));
    expect(await bytesOf(await files.get('lumen.json')!())).toEqual(words);
    const clouds = await files.get('media/clouds')!();
    expect(taken).toBeLessThan(70_000);
    const [at, size] = where.get(clouds)!;
    expect(bytes.slice(at, at + size)).toEqual(video);
  });
});
