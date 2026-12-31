import { afterEach, describe, expect, it, vi } from 'vitest';
import { confirmDialog } from './components/Ask';
import {
  exportApp,
  exportBundle,
  exportPresentation,
  exportSlideImages,
  exportText,
  importLibraryCommand,
} from './components/fileCommands';
import type { MediaFile } from './media';
import { useNotices } from './notices';
import type { DesktopBridge } from './outputs';
import { drawSlideImages } from './slideImages';
import { useStore } from './store';
import { savesTyping } from './typing';

// The stored files, in memory (there's no IndexedDB here).
const stored = new Map<string, Blob | MediaFile>();
vi.mock('./media', async (original) => ({
  ...(await original<typeof import('./media')>()),
  mediaSource: async (id: string) => stored.get(id),
}));
// There's no canvas here either.
vi.mock('./slideImages', async (original) => ({
  ...(await original<typeof import('./slideImages')>()),
  drawSlideImages: vi.fn(async (_s, p, _options, made) => {
    for (let i = 0; i < p.arrangement.length; i++) await made(i, new Uint8Array([i]));
  }),
}));

vi.mock('./components/Ask', async (original) => ({
  ...(await original<typeof import('./components/Ask')>()),
  confirmDialog: vi.fn(),
}));

type Entry = Parameters<DesktopBridge['saveZip']>[1][number];
const said = () => useNotices.getState().notices.map((n) => `${n.kind}: ${n.text}`);

/** The desktop app, where the Save panel answers with a file in /Exports. */
function desktop(more: Partial<DesktopBridge> = {}) {
  const saved: { path: string; entries: Entry[] }[] = [];
  vi.stubGlobal('document', { activeElement: null });
  vi.stubGlobal('window', {
    lumenDesktop: {
      chooseSavePlace: async ({ name }: { name: string }) => `/Exports/${name}`,
      saveZip: async (path: string, entries: Entry[]) => void saved.push({ path, entries }),
      ...more,
    },
  });
  useNotices.setState({ notices: [] });
  return saved;
}

/** A song whose first slide starts a video, in a theme over a picture. */
function song(title: string) {
  useStore.setState((s) => ({
    media: [
      { id: 'clouds', name: 'Clouds', kind: 'video', mime: 'video/mp4' },
      { id: 'cross', name: 'Cross', kind: 'image', mime: 'image/png' },
    ],
    themes: s.themes.map((t, i) => (i ? t : { ...t, background: { ...t.background, type: 'media', mediaId: 'cross' } })),
  }));
  const s = useStore.getState();
  const id = s.createPresentation({ title, themeId: s.themes[0].id }, '[Verse 1]\nLanterns low\n\n[Chorus]\nHarbor lights');
  s.updateSlide(id, useStore.getState().presentations[id].groups[0].slides[0].id, { media: 'clouds' });
  return id;
}

describe('Export ▸ Presentation Bundle…', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    stored.clear();
  });

  it('has the app pack the media, from Lumen’s folders', async () => {
    const saved = desktop();
    const video = { folder: 'Media/Assets', name: 'Clouds.mp4', type: 'video/mp4' } as const;
    const picture = new Blob([new Uint8Array([1, 2, 3])]);
    stored.set('clouds', video).set('cross', picture);
    await exportBundle(song('Lanterns'));
    expect(saved.map((f) => f.path)).toEqual(['/Exports/Lanterns.lumenbundle']);
    expect(saved[0].entries.map((e) => e.name)).toEqual(['lumen.json', 'media/clouds', 'media/cross']);
    expect(saved[0].entries.slice(1).map((e) => e.contents)).toEqual([video, picture]);
    expect(said()).toEqual(['success: Saved /Exports/Lanterns.lumenbundle']);
  });

  it('says what it was saved without', async () => {
    const saved = desktop();
    await exportBundle(song('Lanterns'));
    expect(saved[0].entries.map((e) => e.name)).toEqual(['lumen.json']);
    expect(said()).toEqual(['error: Saved /Exports/Lanterns.lumenbundle, but without “Clouds” and “Cross”: their files are missing.']);
    stored.set('cross', new Blob());
    useNotices.setState({ notices: [] });
    await exportBundle(song('Lanterns'));
    expect(said()).toEqual(['error: Saved /Exports/Lanterns.lumenbundle, but without “Clouds”: its file is missing.']);
  });

  it('says why when it can’t be saved, and does nothing when it’s cancelled', async () => {
    const id = song('Lanterns');
    desktop({
      saveZip: async () => {
        throw 'The disk is full.';
      },
    });
    await exportBundle(id);
    expect(said()).toEqual(['error: Couldn’t export “Lanterns”: The disk is full.']);
    const saved = desktop({ chooseSavePlace: async () => null });
    await exportBundle(id);
    expect([saved, said()]).toEqual([[], []]);
  });
});

describe('Export ▸ Text…', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('has the words that are still being typed', async () => {
    const files: { name: string; text: string }[] = [];
    desktop({
      saveFile: async ({ name, data }) => {
        files.push({ name, text: new TextDecoder().decode(data) });
        return `/Exports/${name}`;
      },
    });
    const id = song('Lanterns');
    const { groups } = useStore.getState().presentations[id];
    // Chosen in the Mac's menu bar, with the text editor open.
    const close = savesTyping(null, () => useStore.getState().updateSlide(id, groups[0].slides[0].id, { text: 'Lanterns high' }));
    await exportText(id);
    close();
    expect(files.map((f) => f.name)).toEqual(['Lanterns.txt']);
    expect(files[0].text).toContain('[Verse 1]\nLanterns high\n');
  });
});

describe('Export ▸ Slide Images…', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('go to the folder chosen for them, also with another export going, and ask before replacing any', async () => {
    const written: string[] = [];
    const folders = ['/A', '/B'];
    const there: Record<string, string[]> = { '/A': [], '/B': ['Harbor 01.jpg'] };
    desktop({
      chooseExportFolder: async () => folders.shift() ?? null,
      exportFilesThere: async (folder, names) => names.filter((n) => there[folder].includes(n)),
      writeExportFile: async (folder, name) => void written.push(`${folder}/${name}`),
    });
    let answer = (_: boolean) => {};
    vi.mocked(confirmDialog).mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const [a, b] = [song('Lanterns'), song('Harbor')];
    const both = Promise.all([exportSlideImages(a, { format: 'png', width: 1920 }), exportSlideImages(b, { format: 'jpeg', width: 1920 })]);
    await vi.waitFor(() => expect(said()).toEqual(['success: Saved 2 slide images to /A']));
    expect(written).toEqual(['/A/Lanterns 01.png', '/A/Lanterns 02.png']);
    expect(vi.mocked(confirmDialog).mock.calls.map(([q]) => q.title)).toEqual(['Replace “Harbor 01.jpg”?']);
    answer(true);
    await both;
    expect(written.slice(2)).toEqual(['/B/Harbor 01.jpg', '/B/Harbor 02.jpg']);
    expect(said().slice(1)).toEqual(['success: Saved 2 slide images to /B']);
    // No: nothing is drawn, or replaced.
    vi.mocked(drawSlideImages).mockClear();
    vi.mocked(confirmDialog).mockResolvedValue(false);
    folders.push('/B');
    await exportSlideImages(b, { format: 'jpeg', width: 1920 });
    expect(drawSlideImages).not.toHaveBeenCalled();
    expect(written).toHaveLength(4);
  });
});

describe('Export ▸ Lumen App', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says it’s making it once the Save panel has closed, and why when it can’t', async () => {
    let choose = (_: string | null) => {};
    let fail = (_: string) => {};
    const panel = vi.fn(() => new Promise<string | null>((resolve) => (choose = resolve)));
    desktop({
      chooseAppPlace: panel,
      exportApp: () => new Promise((_, reject) => (fail = reject)),
    });
    const done = exportApp('dmg');
    await vi.waitFor(() => expect(panel).toHaveBeenCalled());
    expect(said()).toEqual([]);
    choose('/Exports/Lumen 1.0.99.dmg');
    await vi.waitFor(() => expect(said()).toEqual(['info: Making a disk image of Lumen…']));
    fail('There’s no room on the disk.');
    await done;
    expect(said()).toEqual(['error: Couldn’t export Lumen: There’s no room on the disk.']);
  });
});

describe('Export ▸ Presentation… of slides that are pictures', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('saves a bundle with the pictures, so they look the same on another computer', async () => {
    const saved = desktop();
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
    expect(saved.map((f) => f.path)).toEqual(['/Exports/Boxed Song.lumenbundle']);
    expect(saved[0].entries.map((e) => e.name)).toEqual(['lumen.json', 'media/boxed-picture']);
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
