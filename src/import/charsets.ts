/** The encodings of text in files from before Unicode: RTF documents, and Windows clip art. */

export const cp1252 = new TextDecoder('windows-1252');

/** A font's character set (Windows numbers them), as the name of the encoding its text is in. */
export const CHARSETS: Record<number, string> = {
  77: 'macintosh',
  128: 'shift_jis',
  129: 'euc-kr',
  134: 'gbk',
  136: 'big5',
  161: 'windows-1253',
  162: 'windows-1254',
  163: 'windows-1258',
  177: 'windows-1255',
  178: 'windows-1256',
  186: 'windows-1257',
  204: 'windows-1251',
  222: 'windows-874',
  238: 'windows-1250',
};

const decoders = new Map<string, TextDecoder>([['windows-1252', cp1252]]);

/** Reads an encoding; one the web view doesn't know is read as Western European. */
export function decoderFor(encoding: string): TextDecoder {
  let d = decoders.get(encoding);
  if (!d) {
    try {
      d = new TextDecoder(encoding);
    } catch {
      d = cp1252;
    }
    decoders.set(encoding, d);
  }
  return d;
}
