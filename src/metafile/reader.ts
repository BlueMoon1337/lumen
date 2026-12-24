/**
 * Reads the numbers of a Windows file, lowest byte first. Past the end there are only zeros, so a
 * file that's cut short gives what it has.
 */
export class Reader {
  at = 0;
  readonly size: number;
  private readonly view: DataView;

  constructor(readonly bytes: Uint8Array) {
    this.size = bytes.length;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  }

  get left() {
    return Math.max(0, this.size - this.at);
  }

  /** Goes past `n` bytes: where they start, or -1 if they aren't all there. */
  private take(n: number): number {
    const from = this.at;
    this.at += n;
    return from >= 0 && from + n <= this.size ? from : -1;
  }

  u8(): number {
    const p = this.take(1);
    return p < 0 ? 0 : this.bytes[p];
  }
  u16(): number {
    const p = this.take(2);
    return p < 0 ? 0 : this.view.getUint16(p, true);
  }
  i16(): number {
    const p = this.take(2);
    return p < 0 ? 0 : this.view.getInt16(p, true);
  }
  u32(): number {
    const p = this.take(4);
    return p < 0 ? 0 : this.view.getUint32(p, true);
  }
  i32(): number {
    const p = this.take(4);
    return p < 0 ? 0 : this.view.getInt32(p, true);
  }
  /** A fraction; one that isn't a number at all (a damaged file's) is 0. */
  f32(): number {
    const p = this.take(4);
    const n = p < 0 ? 0 : this.view.getFloat32(p, true);
    return Number.isFinite(n) ? n : 0;
  }

  skip(n: number): this {
    this.at += n;
    return this;
  }

  /** `n` bytes from here on, or as many as there are. */
  take8(n: number): Uint8Array {
    const part = this.part(this.at, n);
    this.at += Math.max(0, n);
    return part;
  }

  /** The bytes from `from` on, wherever it's reading: none if they're outside the file. */
  part(from: number, length: number): Uint8Array {
    if (!(from >= 0) || !(length > 0) || from >= this.size) return new Uint8Array(0);
    return this.bytes.subarray(from, Math.min(this.size, from + length));
  }

  /** `n` things read one after another, as far as the file has them (each `bytes` long, at least). */
  list<T>(n: number, bytes: number, read: () => T): T[] {
    const count = Math.min(n, Math.floor(this.left / bytes));
    const out: T[] = [];
    for (let i = 0; i < count; i++) out.push(read());
    return out;
  }
}
