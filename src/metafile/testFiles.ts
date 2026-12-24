/** Makes small WMF and EMF files for tests, command by command. */

/** Numbers as a Windows file has them, lowest byte first: of two bytes, four, and fractions. */
export const i16 = (...n: number[]) => n.flatMap((v) => [v & 255, (v >> 8) & 255]);
export const i32 = (...n: number[]) => n.flatMap((v) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255]);
export const f32 = (...n: number[]) => [...new Uint8Array(Float32Array.from(n).buffer)];
export const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
/** Letters of two bytes. */
export const wide = (text: string) => i16(...ascii(text));

const command16 = (what: number, ...data: number[]) => [...i32(3 + data.length / 2), ...i16(what), ...data];
/** A command of a WMF file, by its number. Most take their numbers in the opposite order: y, then x. */
export const old = command16;

/** A WMF file, with the extra header that says where the drawing is and how many units make an inch if there's a `box`. */
export function wmf(commands: number[][], box?: [l: number, t: number, r: number, b: number, inch: number]): Uint8Array {
  const all = [...commands.flat(), ...command16(0)];
  const header = [...i16(1, 9, 0x300), ...i32(9 + all.length / 2), ...i16(10), ...i32(1000), ...i16(0)];
  const placeable = box ? [...i32(0x9ac6cdd7), ...i16(0, ...box), ...i32(0), ...i16(0)] : [];
  return Uint8Array.from([...placeable, ...header, ...all]);
}

/** A command of an EMF file, by its number. */
export const cmd = (what: number, ...data: number[]) => [...i32(what, 8 + data.length), ...data];

/** An EMF file, made on a screen with a dot to a millimeter: `frame` and `drawn` (what its commands cover) are in dots. */
export function emf(commands: number[][], frame = [0, 0, 100, 100], drawn = frame): Uint8Array {
  const all = [...commands.flat(), ...cmd(14, ...i32(0, 0, 20))];
  const header = [
    ...i32(1, 88, ...drawn, ...frame.map((n) => n * 100)),
    ...i32(0x464d4520, 0x10000, 88 + all.length, commands.length + 2),
    ...i16(10, 0),
    ...i32(0, 0, 0, 1000, 1000, 1000, 1000),
  ];
  return Uint8Array.from([...header, ...all]);
}

/** A command of EMF+, by its number. */
export const plus = (what: number, flags: number, ...data: number[]) => [
  ...i16(what, flags),
  ...i32(12 + data.length, data.length),
  ...data,
];
/** The first one, which says how many dots its screen had to an inch. */
export const PLUS_START = plus(0x4001, 1, ...i32(0, 0, 96, 96));
/** EMF+ commands as a comment, which is where an EMF file has them. */
export const comment = (...commands: number[][]) => {
  const data = [...ascii('EMF+'), ...commands.flat()];
  return cmd(70, ...i32(data.length), ...data);
};

/** A bitmap of `rows` of dots (as bytes, from the bottom row up): its header, with `colors`, and then them. */
export function dib(width: number, height: number, bits: number, rows: number[], colors: number[] = [], packed = 0): number[] {
  return [...i32(40, width, height), ...i16(1, bits), ...i32(packed, rows.length, 0, 0, colors.length / 4, 0), ...colors, ...rows];
}
