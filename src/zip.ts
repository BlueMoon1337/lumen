/**
 * Reads zipped files (a Lumen bundle, a playlist, themes, a PowerPoint) without holding them whole: with
 * videos in them, they can be more than the page can hold. The list of what's in a zip is at its end, and
 * each file in it is only read when it's wanted.
 */
import { inflateSync } from 'fflate';

const desktop = () => (typeof window === 'undefined' ? undefined : window.lumenDesktop);

/** Part of a file. Of one the desktop app left on the disk (chosen in an Open panel), it's left there too. */
export const filePart = (file: Blob, at: number, size: number): Blob => desktop()?.filePart?.(file, at, size) ?? file.slice(at, at + size);

/** A file's bytes, also of one (or part of one) left on the disk. */
export const bytesOf = async (file: Blob): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await (desktop()?.readFile?.(file) ?? file.arrayBuffer()));

/** How much is read at a time of a file that's wanted whole. */
const PIECE = 16 * 1024 * 1024;

/** A file to keep: one left on the disk is read now, a piece at a time. */
export async function fileToKeep(file: Blob): Promise<Blob> {
  if (!desktop()?.filePart?.(file, 0, 0)) return file;
  const pieces: Blob[] = [];
  for (let at = 0; at < file.size; at += PIECE) pieces.push(new Blob([await bytesOf(filePart(file, at, Math.min(PIECE, file.size - at)))]));
  return new Blob(pieces, { type: file.type });
}

interface ZipEntry {
  name: string;
  /** How it's packed: 0 for as it is, 8 for deflated. */
  method: number;
  /** Its size in the zip, and unpacked. */
  packed: number;
  size: number;
  /** Where it is in the zip: what says so again comes first, then the file. */
  at: number;
}

/** Numbers too big for their place are written as this, and given in another. */
const [ELSEWHERE_16, ELSEWHERE] = [0xffff, 0xffffffff];

/** What's in a zip. Throws when it can't be read (it's cut short, say). */
async function zipEntries(file: Blob): Promise<ZipEntry[]> {
  const read = async (at: number, size: number) => new DataView((await bytesOf(filePart(file, at, size))).buffer);
  const u16 = (view: DataView, at: number) => view.getUint16(at, true);
  const u32 = (view: DataView, at: number) => view.getUint32(at, true);
  const u64 = (view: DataView, at: number) => u32(view, at) + u32(view, at + 4) * 2 ** 32;

  // The end says where the list is. Only a comment of up to 64 KB can come after it.
  const last = Math.min(file.size, 22 + ELSEWHERE_16);
  const tail = await read(file.size - last, last);
  let end = last - 22;
  while (end >= 0 && u32(tail, end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This zip has no end.');
  let count = u16(tail, end + 10);
  let listSize = u32(tail, end + 12);
  let listAt = u32(tail, end + 16);
  // One over 4 GB has the real numbers further up, where the part just before the end says.
  if ((count === ELSEWHERE_16 || listSize === ELSEWHERE || listAt === ELSEWHERE) && u32(tail, end - 20) === 0x07064b50) {
    const far = await read(u64(tail, end - 12), 56);
    count = u64(far, 32);
    listSize = u64(far, 40);
    listAt = u64(far, 48);
  }

  const list = await read(listAt, listSize);
  const entries: ZipEntry[] = [];
  for (let at = 0; entries.length < count;) {
    if (u32(list, at) !== 0x02014b50) throw new Error('This zip’s list is damaged.');
    const nameEnd = at + 46 + u16(list, at + 28);
    const extraEnd = nameEnd + u16(list, at + 30);
    const entry: ZipEntry = {
      name: new TextDecoder().decode(new Uint8Array(list.buffer, at + 46, nameEnd - at - 46)),
      method: u16(list, at + 10),
      packed: u32(list, at + 20),
      size: u32(list, at + 24),
      at: u32(list, at + 42),
    };
    for (let extra = nameEnd; extra + 4 <= extraEnd; extra += 4 + u16(list, extra + 2)) {
      if (u16(list, extra) !== 1) continue;
      let next = extra + 4;
      for (const key of ['size', 'packed', 'at'] as const)
        if (entry[key] === ELSEWHERE) {
          entry[key] = u64(list, next);
          next += 8;
        }
    }
    entries.push(entry);
    at = extraEnd + u16(list, at + 32);
  }
  return entries;
}

/** One file in a zip. Media is stored as it is, so it needn't be read here: a deflated one (the bundle was unzipped and zipped again) is. */
async function unpack(file: Blob, entry: ZipEntry): Promise<Blob> {
  // What comes before it has its name again, and more.
  const before = new DataView((await bytesOf(filePart(file, entry.at, 30))).buffer);
  const at = entry.at + 30 + before.getUint16(26, true) + before.getUint16(28, true);
  if (at + entry.packed > file.size) throw new Error('part of it is missing');
  const packed = filePart(file, at, entry.packed);
  if (entry.method === 0) return packed;
  if (entry.method !== 8) throw new Error('it’s packed in a way Lumen can’t read');
  return new Blob([inflateSync(await bytesOf(packed), { out: new Uint8Array(entry.size) })]);
}

/** The files in a zip, by name, each read when it's asked for. */
export async function readZip(file: Blob): Promise<Map<string, () => Promise<Blob>>> {
  return new Map((await zipEntries(file)).map((entry) => [entry.name, () => unpack(file, entry)]));
}
