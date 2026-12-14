/**
 * Edit ▸ Paste of pictures and media from other apps: a photo copied in a web browser, Preview or
 * Photos, a screenshot, or image and video files copied in Finder or Explorer.
 */

/** Where the clipboard is read from: the desktop app (a browser can't read it for a menu command). */
export interface ClipboardSource {
  files(): Promise<File[]>;
  text(): Promise<string>;
  image(): Promise<ArrayBuffer | null>;
}

const desktopClipboard = (): ClipboardSource | null => {
  const bridge = window.lumenDesktop;
  if (!bridge?.clipboardFiles || !bridge.clipboardImage) return null;
  return {
    files: () => bridge.clipboardFiles!(),
    text: async () => (await bridge.readClipboardText()) ?? '',
    image: () => bridge.clipboardImage!(),
  };
};

/** Whether Edit ▸ Paste can bring in pictures from other apps here (the desktop app). */
export const canPasteMedia = () => typeof window !== 'undefined' && !!desktopClipboard();

/** Text that's only a web address: what a browser's Copy Image may put beside the picture. */
const isLink = (text: string) => /^(https?|file|data):\S*$/i.test(text);

/** "Pasted Image 2026-12-14 at 09.41.05.png", as a screenshot is named. */
export function pastedImageName(at = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  return `Pasted Image ${day} at ${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())}.png`;
}

/**
 * The media on the clipboard to paste, if any. Files copied in Finder come first (the clipboard
 * also has their icons as a picture, which isn't wanted); then a picture, unless there are words
 * beside it: Word and PowerPoint put a picture of copied words there too, and those are words.
 */
export async function clipboardMedia(source: ClipboardSource | null = desktopClipboard()): Promise<File[]> {
  if (!source) return [];
  try {
    const files = await source.files();
    if (files.length) return files;
    const text = (await source.text()).trim();
    if (text && !isLink(text)) return [];
    const png = await source.image();
    return png ? [new File([png], pastedImageName(), { type: 'image/png' })] : [];
  } catch {
    return [];
  }
}
