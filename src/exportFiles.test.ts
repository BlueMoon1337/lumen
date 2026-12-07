import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportPresentation, importLibraryCommand } from './components/fileCommands';
import { readLumenFile } from './fileFormats';
import { useStore } from './store';

// The stored files, in memory (there's no IndexedDB here).
const stored = new Map<string, Blob>();
vi.mock('./media', async (original) => ({
  ...(await original<typeof import('./media')>()),
  getMediaBlob: async (id: string) => stored.get(id),
}));

describe('Export ▸ Presentation… of slides that are pictures', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('saves a bundle with the pictures, so they look the same on another computer', async () => {
    const saved: { name: string; data: Uint8Array }[] = [];
    vi.stubGlobal('window', {
      lumenDesktop: {
        saveFile: async (o: { name: string; data: Uint8Array }) => {
          saved.push(o);
          return `/Exports/${o.name}`;
        },
      },
    });
    stored.set('boxed-picture', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }));
    // A ProPresenter slide kept as boxes: a picture on the slide, with no PowerPoint file behind the presentation.
    const id = useStore.getState().createPresentation({
      title: 'Boxed Song',
      groups: [
        {
          id: 'boxed',
          name: 'Verse 1',
          color: '#5f6368',
          slides: [{ id: 'b1', text: '', source: { picture: 'boxed-picture', text: 'Words', number: 1 } }],
        },
      ],
      arrangement: ['boxed'],
    });
    await exportPresentation(id);
    expect(saved.map((f) => f.name)).toEqual(['Boxed Song.lumenbundle']);
    expect(readLumenFile(saved[0].data).blobs.has('boxed-picture')).toBe(true);
  });
});

describe('Import ▸ Library…', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('leaves no empty library behind when nothing in the folder came in', async () => {
    vi.stubGlobal('window', {
      lumenDesktop: { openFiles: async () => ({ folder: 'Hymns', files: [new File(['not a song'], 'Broken.pro')] }) },
    });
    const before = useStore.getState().libraries.map((l) => l.name);
    await importLibraryCommand();
    expect(useStore.getState().libraries.map((l) => l.name)).toEqual(before);
  });
});
