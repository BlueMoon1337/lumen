import { zipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  encodeJson,
  mediaUsedBy,
  planImport,
  playlistFile,
  presentationFile,
  presentationText,
  readLumenFile,
  safeFileName,
  themesFile,
  zipFile,
} from './fileFormats';
import { importFiles, importLumenFile } from './commands';
import { useNotices } from './notices';
import { clearHistory, installHistory, undo } from './history';
import {
  bracketHeadings,
  colorForGroup,
  getSequence,
  parseLyrics,
  presentationToText,
  readLyrics,
  slidesEvery,
  songSelectFooter,
  titleFromText,
} from './lyrics';
import { extensionsOf } from './components/ui';
import { answerLibraries, dropFiles, useLibraryChoice } from './components/fileCommands';
import { wrapLines } from './slideImages';
import { DEFAULT_LIBRARIES, librariesFor, useStore } from './store';
import type { Presentation, Theme } from './types';
import { bytesOf } from './zip';

installHistory();

const s = () => useStore.getState();
const startThemes = useStore.getState().themes;
const theme = (id: string, extra: Partial<Theme> = {}): Theme => ({ ...structuredClone(s().themes[0]), id, name: id, ...extra });

beforeEach(() => {
  s().clearAll();
  useStore.setState({ libraries: DEFAULT_LIBRARIES, themes: startThemes, media: [], mediaPlaylists: [] });
  clearHistory();
});

describe('libraries', () => {
  it('can be added, renamed, and deleted with their presentations, which Undo brings back', () => {
    const lib = s().createLibrary('Christmas');
    expect(s()).toMatchObject({ sidebar: 'library', libraryCategory: lib });
    s().renameLibrary(lib, 'Advent');
    const carol = s().createPresentation({ title: 'Silent Night', category: lib }, 'Silent night');
    s().addToPlaylist(carol);
    s().select(carol);
    s().goLive(carol, 0);
    clearHistory();

    s().deleteLibrary(lib);
    expect(s().libraries.map((l) => l.name)).toEqual(['Songs', 'Scripture', 'Announcements', 'Other', 'PowerPoint & Keynote']);
    expect(s().presentations[carol]).toBeUndefined();
    expect(s().playlists[0].items.some((it) => it.type === 'presentation' && it.presentationId === carol)).toBe(false);
    expect(s().live.slide).toBeNull();
    // The sidebar moves to a library that's still there.
    expect(s().libraryCategory).toBe('slideshows');

    expect(undo()).toBe('Delete Library (Silent Night)');
    expect(s().libraries.at(-1)).toEqual({ id: lib, name: 'Advent' });
    expect(s().presentations[carol].title).toBe('Silent Night');
  });

  it('always keep one', () => {
    useStore.setState({ libraries: [{ id: 'song', name: 'Songs' }] });
    s().deleteLibrary('song');
    expect(s().libraries).toHaveLength(1);
  });

  it('come back for presentations whose library is missing', () => {
    const p = { id: 'p', title: 'x', category: 'retreat', groups: [], arrangement: [] } as unknown as Presentation;
    expect(librariesFor(undefined, { p }).map((l) => l.id)).toEqual([
      'song',
      'scripture',
      'announcement',
      'other',
      'slideshows',
      'retreat',
    ]);
    expect(librariesFor([{ id: 'song', name: 'Hymns' }], { p: { ...p, category: 'scripture' } })).toEqual([
      { id: 'song', name: 'Hymns' },
      { id: 'scripture', name: 'Scripture' },
    ]);
  });
});

describe('deleting', () => {
  it('a presentation clears it from both slide layers', () => {
    const id = s().createPresentation({ title: 'Notices', destination: 'announcements' }, 'One\n\nTwo');
    s().goLive(id, 0);
    expect(s().live.announcement).not.toBeNull();
    s().deletePresentation(id);
    expect(s().live.announcement).toBeNull();
  });

  it('media takes it off slide backgrounds as well as media cues', () => {
    useStore.setState({ media: [{ id: 'm1', name: 'Clouds', kind: 'image', mime: 'image/jpeg' }] });
    const id = s().createPresentation({ title: 'Song' }, 'a\n\nb');
    const [a, b] = s().presentations[id].groups[0].slides;
    s().updateSlide(id, a.id, { background: { type: 'media', color: '#000', color2: '#000', mediaId: 'm1' } });
    s().updateSlide(id, b.id, { media: 'm1' });
    s().deleteMedia('m1');
    const slides = s().presentations[id].groups[0].slides;
    expect(slides[0].background).toBeUndefined();
    expect(slides[1].media).toBeUndefined();
  });

  it('media leaves a slide’s color and a theme’s gradient, which only name it from before', () => {
    const gradient = { type: 'gradient' as const, color: '#111111', color2: '#222222', mediaId: 'm1' };
    useStore.setState({
      media: [{ id: 'm1', name: 'Clouds', kind: 'image', mime: 'image/jpeg' }],
      themes: [...s().themes, theme('was', { background: gradient }), theme('is', { background: { ...gradient, type: 'media' } })],
    });
    const id = s().createPresentation({ title: 'Song' }, 'a\n\nb');
    const [a, b] = s().presentations[id].groups[0].slides;
    s().updateSlide(id, a.id, { background: { ...gradient, type: 'color' } });
    s().updateSlide(id, b.id, { background: { ...gradient, type: 'none' } });
    s().deleteMedia('m1');
    const slides = s().presentations[id].groups[0].slides;
    expect(slides[0].background).toEqual({ ...gradient, type: 'color', mediaId: undefined });
    expect(slides[1].background).toEqual({ ...gradient, type: 'none', mediaId: undefined });
    const behind = (themeId: string) => s().themes.find((t) => t.id === themeId)!.background;
    expect(behind('was')).toEqual({ ...gradient, mediaId: undefined });
    expect(behind('is')).toEqual({ ...gradient, type: 'color', mediaId: undefined });
  });

  it('media before copied slides are pasted leaves it off them', () => {
    useStore.setState({ media: [{ id: 'm1', name: 'Clouds', kind: 'image', mime: 'image/jpeg' }] });
    const id = s().createPresentation({ title: 'Song' }, 'a');
    const [a] = s().presentations[id].groups[0].slides;
    s().updateSlide(id, a.id, { media: 'm1' });
    s().copySlides(id, [a.id]);
    s().deleteMedia('m1');
    const pasted = s().pasteSlides(id, a.id);
    const copy = s()
      .presentations[id].groups.flatMap((g) => g.slides)
      .find((sl) => sl.id === pasted);
    expect(copy).toMatchObject({ text: 'a' });
    expect(copy!.media).toBeUndefined();
  });

  it('the logo while it shows turns the logo off, so a new one doesn’t go straight on air', () => {
    useStore.setState({
      media: [
        { id: 'logo1', name: 'Logo', kind: 'image', mime: 'image/png' },
        { id: 'logo2', name: 'New Logo', kind: 'image', mime: 'image/png' },
      ],
    });
    s().setActiveMedia('logo', 'logo1');
    s().pressLogo();
    expect(s().live.logo).toBe(true);
    s().deleteMedia('logo1');
    expect(s().live.logo).toBe(false);
    s().setActiveMedia('logo', 'logo2');
    expect(s().live.logo).toBe(false);
    // Choosing no logo while one shows turns it off too.
    s().pressLogo();
    s().setActiveMedia('logo', null);
    expect(s().live.logo).toBe(false);
  });
});

describe('Lumen files', () => {
  const song = () => {
    useStore.setState({
      themes: [...s().themes, theme('mine', { background: { type: 'media', color: '#000', color2: '#000', mediaId: 'bg' } })],
    });
    useStore.setState({
      media: [
        { id: 'bg', name: 'Background', kind: 'video', mime: 'video/mp4' },
        { id: 'cue', name: 'Countdown', kind: 'video', mime: 'video/mp4' },
        { id: 'other', name: 'Unused', kind: 'image', mime: 'image/png' },
      ],
    });
    const id = s().createPresentation(
      { title: 'Amazing Grace', themeId: 'mine' },
      '[Verse 1]\nAmazing grace\n\nHow sweet\n\n[Chorus]\nMy chains\n\n[Verse 1]',
    );
    s().updateSlide(id, s().presentations[id].groups[0].slides[0].id, { media: 'cue' });
    return id;
  };

  it('carry a presentation with the theme it chose and the media it uses', () => {
    const id = song();
    const file = presentationFile(s(), id);
    expect(file.kind).toBe('presentation');
    expect(file.themes.map((t) => t.id)).toEqual(['mine']);
    expect(file.media.map((m) => m.id).sort()).toEqual(['bg', 'cue']);
    expect(mediaUsedBy(file.presentations, file.themes).sort()).toEqual(['bg', 'cue']);
  });

  it('come back in as new presentations, sharing what the library already has', async () => {
    const id = song();
    const file = presentationFile(s(), id);
    const { file: read, blobs } = await readLumenFile(new Blob([encodeJson(file)]));
    const plan = planImport(s(), read, blobs, 'other');
    expect(plan.themes).toEqual([]);
    expect(plan.themeIds.get('mine')).toBe('mine');
    const [p] = plan.presentations;
    expect(p.id).not.toBe(id);
    expect(p).toMatchObject({ category: 'other', themeId: 'mine', title: 'Amazing Grace' });
    expect(getSequence(p).map((e) => e.slide.text)).toEqual(['Amazing grace', 'How sweet', 'My chains', 'Amazing grace', 'How sweet']);
    expect(p.groups[0].slides[0].media).toBe('cue');
  });

  it('bring their theme as a copy when the library’s differs, and leave out media they have no file for', () => {
    const id = song();
    const file = presentationFile(s(), id);
    useStore.setState({ themes: s().themes.map((t) => (t.id === 'mine' ? { ...t, fontSize: 10 } : t)), media: [] });
    const plan = planImport(s(), file, new Map([['cue', new Uint8Array([1])]]), 'song');
    expect(plan.themes).toHaveLength(1);
    expect(plan.themes[0].id).not.toBe('mine');
    // Named apart from the library's own.
    const mine = s().themes.find((t) => t.id === 'mine')!;
    expect(plan.themes[0].name).toBe(`${mine.name} 2`);
    expect(plan.themes[0].background.mediaId).toBeUndefined();
    expect(plan.presentations[0].themeId).toBe(plan.themes[0].id);
    expect(plan.media.map((m) => m.id)).toEqual(['cue']);
    expect(plan.presentations[0].groups[0].slides[0].media).toBe('cue');
  });

  it('keep a color chosen after a picture, without the picture', () => {
    const id = song();
    const color = { type: 'color' as const, color: '#123456', color2: '#654321', mediaId: 'other' };
    s().updateSlide(id, s().presentations[id].groups[0].slides[1].id, { background: color });
    const file = presentationFile(s(), id);
    // The picture from before isn't packed for it.
    expect(file.media.map((m) => m.id).sort()).toEqual(['bg', 'cue']);
    useStore.setState({ media: [] });
    const [p] = planImport(s(), file, new Map(), 'song').presentations;
    expect(p.groups[0].slides[1].background).toEqual({ ...color, mediaId: undefined });
  });

  it('zip with their media, and read back', async () => {
    const id = song();
    const file = presentationFile(s(), id);
    const zipped = zipFile(file, new Map([['cue', new Uint8Array([1, 2, 3])]]));
    const { file: read, blobs } = await readLumenFile(new Blob([zipped.slice()]));
    expect(read.presentations[0].title).toBe('Amazing Grace');
    expect([...blobs.keys()]).toEqual(['cue']);
    expect(await bytesOf(await blobs.get('cue')!())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('carry a playlist in order, with headers', () => {
    const id = song();
    const playlist = {
      id: 'pl',
      name: 'Sunday',
      items: [
        { id: 'h', type: 'header' as const, label: 'Worship' },
        { id: 'a', type: 'presentation' as const, presentationId: id },
        { id: 'b', type: 'presentation' as const, presentationId: id },
        { id: 'c', type: 'presentation' as const, presentationId: 'gone' },
      ],
    };
    const file = playlistFile(s(), playlist);
    expect(file.presentations).toHaveLength(1);
    const plan = planImport(s(), file, new Map(), 'song');
    const newId = plan.presentations[0].id;
    expect(plan.playlist).toMatchObject({
      name: 'Sunday',
      items: [
        { type: 'header', label: 'Worship' },
        { type: 'presentation', presentationId: newId },
        { type: 'presentation', presentationId: newId },
      ],
    });
  });

  it('carry themes', () => {
    const file = themesFile(s(), [theme('a'), theme('b')]);
    const plan = planImport(useStore.getState(), file, new Map(), 'song');
    expect(plan.themes.map((t) => t.id)).toEqual(['a', 'b']);
    expect(plan.presentations).toEqual([]);
  });

  it('turn away other files', async () => {
    const read = (...parts: BlobPart[]) => readLumenFile(new Blob(parts));
    await expect(read('{"hello":1}')).rejects.toThrow('This isn’t a Lumen file.');
    await expect(read('not json')).rejects.toThrow('This isn’t a Lumen file.');
    await expect(read()).rejects.toThrow('This isn’t a Lumen file.');
    await expect(read(zipSync({ 'words.txt': new Uint8Array([1]) }).slice())).rejects.toThrow('This isn’t a Lumen file.');
    const id = song();
    const newer = { ...presentationFile(s(), id), version: 2 };
    await expect(read(JSON.stringify(newer))).rejects.toThrow('newer Lumen');
    // A bundle that didn't copy whole.
    const zipped = zipFile(presentationFile(s(), id), new Map([['cue', new Uint8Array(500)]]));
    await expect(read(zipped.slice(0, 700))).rejects.toThrow('This Lumen file is damaged: part of it is missing.');
  });

  it('that’s damaged isn’t imported, and says so; one from before soft returns were lines has them made lines', async () => {
    const id = s().createPresentation({ title: 'Lanterns' }, '[Verse 1]\nLanterns low\n~ caption\n\nHarbor lights');
    const file = presentationFile(s(), id);
    s().deletePresentation(id);
    const read = (change: (f: typeof file) => void) => {
      const copy = structuredClone(file);
      change(copy);
      return readLumenFile(new Blob([encodeJson(copy)]));
    };
    expect((await read(() => {})).file.presentations[0].title).toBe('Lanterns');
    const none = undefined as never;
    for (const damage of [
      (f) => (f.presentations[0].title = none),
      (f) => (f.presentations[0].groups = none),
      (f) => (f.presentations[0].groups[0] = none),
      (f) => (f.presentations[0].groups[0].color = none),
      (f) => (f.presentations[0].groups[0].slides[1] = none),
      (f) => (f.presentations[0].groups[0].slides[1].text = none),
      (f) => (f.presentations[0].arrangement = 'x' as never),
      (f) => f.themes.push({ id: 't', name: 'T' } as never),
      (f) => (f.playlist = { name: 'P' } as never),
    ] as ((f: typeof file) => void)[])
      await expect(read(damage)).rejects.toThrow('This Lumen file is damaged.');
    // An older file may have no arrangement.
    await read((f) => (f.presentations[0].arrangement = none));

    file.presentations[0].groups[0].slides[0].text = 'Lanterns\u2028low';
    file.presentations[0].groups[0].slides[0].caption = 'Psalm\u000b27';
    const { presentationIds } = await importLumenFile(new File([encodeJson(file).slice()], 'Lanterns.lumen'), 'song');
    expect(s().presentations[presentationIds[0]].groups[0].slides[0]).toMatchObject({ text: 'Lanterns\nlow', caption: 'Psalm\n27' });
  });

  it('export text that imports back as the same slides', () => {
    const id = song();
    const p = s().presentations[id];
    const [title, ...rest] = presentationText(p).split('\n\n');
    expect(title).toBe('Amazing Grace');
    const again = parseLyrics(rest.join('\n\n'));
    expect(getSequence({ ...p, ...again }).map((e) => e.slide.text)).toEqual(getSequence(p).map((e) => e.slide.text));
  });

  it('export text without the words’ formatting', () => {
    const id = song();
    const p = s().presentations[id];
    const first = getSequence(p)[0].slide;
    const formatted = {
      ...p,
      groups: p.groups.map((g) => ({
        ...g,
        slides: g.slides.map((sl) => (sl.id === first.id ? { ...sl, text: 'Amazing <b>grace</b>, how <i>sweet</i>' } : sl)),
      })),
    };
    const text = presentationText(formatted);
    expect(text).toContain('Amazing grace, how sweet');
    expect(text).not.toMatch(/<\/?[biu]>/);
  });

  it('get names file systems accept', () => {
    expect(safeFileName('AC/DC: Live? "Best"')).toBe('AC DC Live Best');
    expect(safeFileName('...hidden')).toBe('hidden');
    expect(safeFileName('  ')).toBe('Untitled');
    expect(safeFileName('CON')).toBe('CON_');
    expect(safeFileName('Amazing Grace...')).toBe('Amazing Grace');
  });
});

describe('Lumen files dropped on Lumen', () => {
  /** A .lumen file of a new presentation, which then leaves the library. */
  const lumenFile = (title: string) => {
    const id = s().createPresentation({ title, category: 'song' }, '[Verse]\nLanterns');
    const file = new File([encodeJson(presentationFile(s(), id))], `${title}.lumen`);
    s().deletePresentation(id);
    return file;
  };
  const libraryOf = (title: string) => {
    const p = Object.values(s().presentations).find((x) => x.title === title && !x.hidden);
    return p && s().libraries.find((l) => l.id === p.category)?.name;
  };
  const asked = () => vi.waitFor(() => expect(useLibraryChoice.getState().files.length).toBeGreaterThan(0));

  it('ask which library: one for all, or each its own, a new one made once; one step to undo', async () => {
    const files = ['Lanterns A', 'Lanterns B', 'Lanterns C'].map(lumenFile);
    clearHistory();
    const dropped = dropFiles(files);
    await asked();
    expect(useLibraryChoice.getState().files).toEqual(['Lanterns A.lumen', 'Lanterns B.lumen', 'Lanterns C.lumen']);
    expect(s().dialog).toBe('importLibrary');
    answerLibraries(['other', { name: 'Youth' }, { name: 'youth' }]);
    await dropped;
    expect(s().dialog).toBeNull();
    expect([libraryOf('Lanterns A'), libraryOf('Lanterns B'), libraryOf('Lanterns C')]).toEqual(['Other', 'Youth', 'Youth']);
    expect(s().libraries.filter((l) => l.name === 'Youth')).toHaveLength(1);

    undo();
    expect(libraryOf('Lanterns A')).toBeUndefined();
    expect(libraryOf('Lanterns C')).toBeUndefined();
    expect(s().libraries.some((l) => l.name === 'Youth')).toBe(false);
  });

  it('bring nothing in when the question is cancelled, and go where asked dropped on a playlist', async () => {
    const file = lumenFile('Lanterns D');
    const cancelled = dropFiles([file]);
    await asked();
    answerLibraries(null);
    await cancelled;
    expect(libraryOf('Lanterns D')).toBeUndefined();
    expect(s().dialog).toBeNull();

    const playlist = s().playlists[0];
    const into = dropFiles([file], { playlistId: playlist.id, index: 0 });
    await asked();
    answerLibraries(['announcement']);
    await into;
    expect(libraryOf('Lanterns D')).toBe('Announcements');
    const first = s().playlists[0].items[0];
    expect(first.type === 'presentation' && s().presentations[first.presentationId].title).toBe('Lanterns D');
  });

  it('go in the playlist they’re dropped on, which stays open, also with a playlist file among them', async () => {
    const playlist = s().playlists[0];
    const names = () =>
      s()
        .playlists.find((p) => p.id === playlist.id)!
        .items.map((it) => (it.type === 'presentation' ? s().presentations[it.presentationId].title : it.label));
    const inOther = s().createPresentation({ title: 'Lanterns F' }, 'Lanterns');
    const other = zipFile(
      playlistFile(s(), { id: 'other', name: 'Evening', items: [{ id: 'x', type: 'presentation', presentationId: inOther }] }),
      new Map(),
    );
    const text = (title: string) => new File([`${title} words`], `${title}.txt`);
    await importFiles([text('Lanterns G'), new File([other as BlobPart], 'Evening.lumenplaylist'), text('Lanterns H')], 'song', {
      playlistId: playlist.id,
      index: 0,
    });
    expect(names().slice(0, 2)).toEqual(['Lanterns G', 'Lanterns H']);
    expect(s().playlists.map((p) => p.name)).toContain('Evening');
    // The playlist they were dropped on stays open, with the first of them selected.
    expect(s().activePlaylistId).toBe(playlist.id);
    expect(s().selectedPlaylistItemId).toBe(s().playlists.find((p) => p.id === playlist.id)!.items[0].id);
  });

  it('don’t ask for songs from elsewhere, or for themes', async () => {
    const themes = new File([encodeJson(themesFile(s(), [theme('extra')]))], 'Extra.lumenthemes');
    await dropFiles([new File(['Lanterns low\n\nLanterns high'], 'Lanterns E.txt'), themes]);
    expect(useLibraryChoice.getState().files).toEqual([]);
    expect(libraryOf('Lanterns E')).toBe(s().libraries.find((l) => l.id === s().libraryCategory)?.name);
    expect(s().themes.some((t) => t.name === 'extra')).toBe(true);
  });
});

describe('the desktop Open panel', () => {
  it('offers the extensions a file input would accept', () => {
    expect(extensionsOf('.pro,.proplaylist,text/plain')).toEqual(['pro', 'proplaylist', 'txt']);
    expect(extensionsOf('audio/*')).toContain('m4a');
    expect(extensionsOf('image/*,.HEIC')).toContain('heic');
  });
});

describe('text from the clipboard', () => {
  it('is titled by its first line, in whole characters', () => {
    expect(titleFromText('[Verse 1]\nMorning light, \nnew mercy')).toBe('Morning light');
    // The 60th character is an emoji, which is two in a string.
    expect(titleFromText(`${'a'.repeat(59)}🎵 and on`)).toBe(`${'a'.repeat(59)}🎵`);
  });

  it('can start a slide every few lines', () => {
    expect(slidesEvery('a\nb\nc\nd\ne', 2)).toBe('a\nb\n\nc\nd\n\ne');
    // Headers and blank lines still start a slide.
    expect(slidesEvery('[Verse]\na\nb\nc\n\n\nd\n[Chorus]\ne', 2)).toBe('[Verse]\na\nb\n\nc\n\nd\n\n[Chorus]\ne');
    expect(parseLyrics(slidesEvery('one\ntwo\nthree', 1)).groups[0].slides.map((sl) => sl.text)).toEqual(['one', 'two', 'three']);
  });

  it('reads section names on lines of their own as groups, in English, Spanish and German', () => {
    const parsed = parseLyrics(bracketHeadings('Verse 1\nMorning light\n\nCoro:\nCanta\n\n(Strophe 2)\nSinge\n\nChorus 2\nAgain'));
    expect(parsed.groups.map((g) => g.name)).toEqual(['Verse 1', 'Coro', 'Strophe 2', 'Chorus 2']);
    expect(parsed.groups.map((g) => g.slides.map((sl) => sl.text))).toEqual([['Morning light'], ['Canta'], ['Singe'], ['Again']]);
    // Only a name starting a block: in a verse, it's words.
    expect(bracketHeadings('We sing\nChorus\nof praise')).toBe('We sing\nChorus\nof praise');
    expect(colorForGroup('Coro')).toBe(colorForGroup('Chorus'));
    expect(colorForGroup('Verso 3')).toBe(colorForGroup('Verse 3'));
    expect(colorForGroup('Estrofa 2')).toBe(colorForGroup('Verse 2'));
    expect(colorForGroup('Puente')).toBe(colorForGroup('Bridge'));
    expect(colorForGroup('Precoro')).toBe(colorForGroup('PreChorus'));
  });

  it('take a group’s name with brackets of its own, and marks after it', () => {
    const { groups } = parseLyrics('[Chorus [Final]]\na\n\n[[Instrumental]] (2x)\nb\n\n[Coro] [Final]\nc');
    expect(groups.map((g) => g.name)).toEqual(['Chorus [Final]', '[Instrumental]', 'Coro']);
  });

  it('leave off the marks for the band after a group’s name', () => {
    const sheet = [
      '[Verso 1] ( 2x )',
      'No hay Dios tan grande como Tu',
      '[Coro 1] (2x)',
      'No hay Dios que pueda hacer las obras',
      '[Coro] [Final]',
      'Alabare a mi Señor',
      '[Puente] x3',
      'Gira',
      '[Tag]: 2 veces',
      'Amén',
      '[Verso 1] (2x)',
    ].join('\n');
    const { groups, arrangement } = parseLyrics(sheet);
    expect(groups.map((g) => [g.name, g.slides.map((sl) => sl.text)])).toEqual([
      ['Verso 1', ['No hay Dios tan grande como Tu']],
      ['Coro 1', ['No hay Dios que pueda hacer las obras']],
      ['Coro', ['Alabare a mi Señor']],
      ['Puente', ['Gira']],
      ['Tag', ['Amén']],
    ]);
    // Named again with marks after it, a group still repeats.
    expect(arrangement).toHaveLength(6);
    expect(groups.find((g) => g.name === 'Coro')!.color).toBe(colorForGroup('Chorus'));
    // Words after a [name] aren't marks: the line stays words.
    expect(parseLyrics('[Hombres] Cantamos\nY ellas responden').groups[0].slides[0].text).toBe('[Hombres] Cantamos\nY ellas responden');
    // Without brackets, in pasted lyrics, too.
    expect(bracketHeadings('Coro ( 2x )\nAlabare\n\nVerse 2 x2\nAgain')).toBe('[Coro]\nAlabare\n\n[Verse 2]\nAgain');
    // Words that look like a header with marks are kept as words through Reflow.
    const id = s().createPresentation({ title: 'Marks' }, '\\[Coro] (2x)');
    expect(s().presentations[id].groups[0].slides[0].text).toBe('[Coro] (2x)');
    expect(presentationToText(s().presentations[id])).toContain('\\[Coro] (2x)');
  });

  it('take Spanish section names as the English groups, numbers and all', () => {
    const spanish: [string, string][] = [
      ['Verso', 'Verse'],
      ['Verso 1', 'Verse 1'],
      ['verso 2', 'Verse 2'],
      ['Estrofa 3', 'Verse 3'],
      ['Coro', 'Chorus'],
      ['CORO 2', 'Chorus 2'],
      ['Estribillo', 'Chorus'],
      ['Pre-Coro', 'PreChorus'],
      ['Pre Coro', 'PreChorus'],
      ['Precoro', 'PreChorus'],
      ['Pre-Estribillo', 'PreChorus'],
      ['Puente', 'Bridge'],
      ['Puente 2', 'Bridge 2'],
      ['Etiqueta', 'Tag'],
      ['Intro', 'Intro'],
      ['Introducción', 'Intro'],
      ['Entrada', 'Intro'],
      ['Final', 'Ending'],
      ['Cierre', 'Ending'],
      ['Coda', 'Ending'],
      ['Salida', 'Outro'],
      ['Interludio', 'Interlude'],
      ['Intermedio', 'Interlude'],
      ['Instrumental', 'Interlude'],
      ['Vamp', 'Vamp'],
    ];
    for (const [name, english] of spanish) expect([name, colorForGroup(name)]).toEqual([name, colorForGroup(english)]);
    // Typed in Reflow: groups by those names, a repeated one repeating in the arrangement.
    const { groups, arrangement } = parseLyrics('[Verso 1]\nUno\n\n[Coro]\nDos\n\n[Verso 2]\nTres\n\n[coro]\n\n[Puente]\nCuatro');
    expect(groups.map((g) => [g.name, g.color])).toEqual([
      ['Verso 1', colorForGroup('Verse 1')],
      ['Coro', colorForGroup('Chorus')],
      ['Verso 2', colorForGroup('Verse 2')],
      ['Puente', colorForGroup('Bridge')],
    ]);
    expect(arrangement.map((id) => groups.find((g) => g.id === id)!.name)).toEqual(['Verso 1', 'Coro', 'Verso 2', 'Coro', 'Puente']);
    // On a line of their own in pasted lyrics, the new ones start groups too.
    expect(bracketHeadings('Pre-Estribillo\nYa viene\n\nSalida\nAmén')).toBe('[Pre-Estribillo]\nYa viene\n\n[Salida]\nAmén');
  });

  it('reads SongSelect lyrics: title, sections, and the footer as the song’s details', () => {
    const copied = [
      'Morning Light Song',
      '',
      'Verse 1',
      'Morning light is breaking',
      'Over every hill',
      '',
      'Chorus',
      'Sing, sing',
      '',
      'CCLI Song # 1234567',
      'Ann Example | Ben Sample',
      '© 2020 Example Music (Admin. by Example Publishing)',
      'For use solely with the SongSelect® Terms of Use. All rights reserved. www.ccli.com',
      'CCLI License # 7654321',
    ].join('\n');
    const read = readLyrics(copied);
    expect(read.title).toBe('Morning Light Song');
    expect(read.details).toEqual({
      ccli: '1234567',
      author: 'Ann Example, Ben Sample',
      copyright: '© 2020 Example Music (Admin. by Example Publishing)',
    });
    const parsed = parseLyrics(read.text);
    expect(parsed.groups.map((g) => g.name)).toEqual(['Verse 1', 'Chorus']);
    expect(parsed.groups.flatMap((g) => g.slides.map((sl) => sl.text))).toEqual([
      'Morning light is breaking\nOver every hill',
      'Sing, sing',
    ]);
    // Anything else is read as it is.
    expect(readLyrics('Just words\n\nMore words')).toEqual({ text: 'Just words\n\nMore words', title: undefined, details: {} });
  });

  it('keeps the words that come after a CCLI line further up', () => {
    const words = 'Morning light is breaking\nOver every hill\n\nSing, sing\nEvery hill';
    const after = (credits: string) => songSelectFooter(`Morning Light Song\n${credits}\n\n${words}`);
    // A title slide with the song's number on it, with and without the rest of its credits.
    expect(after('CCLI Song # 1234567')).toEqual({ text: `Morning Light Song\n\n${words}`, details: { ccli: '1234567' } });
    expect(after('CCLI Song # 1234567\nAnn Example | Ben Sample\n© 2020 Example Music')).toEqual({
      text: `Morning Light Song\n\n${words}`,
      details: { ccli: '1234567', author: 'Ann Example, Ben Sample', copyright: '© 2020 Example Music' },
    });
    // Its credits with blank lines between them.
    expect(after('CCLI Song # 1234567\n\nAnn Example\n\n© 2020 Example Music\n\nCCLI License # 7654321')).toEqual({
      text: `Morning Light Song\n\n${words}`,
      details: { ccli: '1234567', author: 'Ann Example', copyright: '© 2020 Example Music' },
    });
    // Words right under it aren't its writers, and a © at the end isn't theirs.
    expect(songSelectFooter(`CCLI Song # 1234567\n${words}\n© 2020 Example Music`).text).toBe(`${words}\n© 2020 Example Music`);
    // The next section's name ends them.
    expect(songSelectFooter('CCLI Song # 1234567\nAnn Example\n\nVerse 1\nSing, sing')).toEqual({
      text: 'Verse 1\nSing, sing',
      details: { ccli: '1234567', author: 'Ann Example' },
    });
  });

  it('takes a line of its own before the first section for the title, in a file or from the clipboard', () => {
    const read = readLyrics('Morning Light Song\n\nVerse 1\nMorning light', true);
    expect(read).toEqual({ text: '[Verse 1]\nMorning light', title: 'Morning Light Song', details: {} });
    // In Reflow, it can be a slide; so can a note, or a slide with no words.
    expect(readLyrics('Morning Light Song\n\nVerse 1\nMorning light').title).toBeUndefined();
    expect(readLyrics('> Slowly\n\n[Verse 1]\nMorning light', true).title).toBeUndefined();
    expect(readLyrics('(blank)\n\n[Verse 1]\nMorning light', true).title).toBeUndefined();
    expect(readLyrics('Morning light\n\nOver every hill', true).title).toBeUndefined();
  });

  it('writes words that are only a section’s name so a text file reads them back as words', () => {
    const p = { title: 'T', groups: [], arrangement: [] } as unknown as Presentation;
    p.groups = parseLyrics('[Verse 1]\nCoro\n\nChorus').groups;
    const text = presentationToText(p);
    expect(text).toContain('\\Coro');
    expect(parseLyrics(bracketHeadings(text)).groups[0].slides.map((sl) => sl.text)).toEqual(['Coro', 'Chorus']);
  });

  it('gets its title from the first line', () => {
    expect(titleFromText('\n[Verse 1]\nAmazing grace, how sweet the sound,\nThat saved')).toBe('Amazing grace, how sweet the sound');
    expect(titleFromText('')).toBe('');
  });
});

describe('slide images', () => {
  it('wrap lines between words, as the screens do', () => {
    const measure = (t: string) => t.length * 10;
    expect(wrapLines('Amazing grace how sweet the sound', 130, measure)).toEqual(['Amazing grace', 'how sweet the', 'sound']);
    expect(wrapLines('one\n\ntwo', 100, measure)).toEqual(['one', '', 'two']);
    // A word too long for the line stays whole (and the text shrinks to fit it).
    expect(wrapLines('Hallelujah', 50, measure)).toEqual(['Hallelujah']);
  });
});

describe('text files', () => {
  const lines = (id: string) => getSequence(s().presentations[id]).map((e) => e.slide.text);
  const titled = (title: string) => Object.values(s().presentations).find((p) => p.title === title)!.id;
  const newest = () => titled('Grace');

  it('import whether saved as UTF-8, UTF-16 or Windows ANSI', async () => {
    const words = '[Verse 1]\nCafé’s grace\n\nHow sweet';
    const utf16 = new Uint8Array([0xff, 0xfe, ...[...words].flatMap((c) => [c.charCodeAt(0) & 0xff, c.charCodeAt(0) >> 8])]);
    // "Café’s" in Windows-1252: é is 0xE9, ’ is 0x92.
    const ansi = new Uint8Array(
      [...'[Verse 1]\nCaf']
        .map((c) => c.charCodeAt(0))
        .concat(
          [0xe9, 0x92],
          [...'s grace'].map((c) => c.charCodeAt(0)),
        ),
    );
    for (const bytes of [new TextEncoder().encode(words), utf16, ansi]) {
      await importFiles([new File([bytes], 'Grace.txt')]);
      expect(lines(newest())[0]).toBe('Café’s grace');
      s().deletePresentation(newest());
    }
  });

  it('from a Mac, with the accents loose in their names and words, are read as if typed here', async () => {
    const loose = (text: string) => text.normalize('NFD');
    const file = new File([loose('Introducción\nLuz y canción\n\nPré-Refrão\nSeñor\n\n[Coro]\nAmén')], loose('Canción.txt'));
    await importFiles([file]);
    const p = Object.values(s().presentations).find((x) => x.title === 'Canción')!;
    expect(p.groups.map((g) => [g.name, ...g.slides.map((sl) => sl.text)])).toEqual([
      ['Introducción', 'Luz y canción'],
      ['Pré-Refrão', 'Señor'],
      ['Coro', 'Amén'],
    ]);
    // One Lumen exported has its title on the first line, as its name says.
    const back = new File([presentationText(p)], loose('Canción.txt'));
    s().deletePresentation(p.id);
    await importFiles([back]);
    const again = Object.values(s().presentations).find((x) => x.title === 'Canción')!;
    expect(getSequence(again).map((e) => e.slide.text)).toEqual(['Luz y canción', 'Señor', 'Amén']);
  });

  it('of ProPresenter’s with several songs make a song of each, under its own title', async () => {
    const before = Object.keys(s().presentations).length;
    await importFiles([
      new File(['Title: First of Two\nAuthor: A. Writer\n\nVerse 1\na\n\nTitle: Second of Two\n\nChorus\nb\n'], 'Export.txt'),
    ]);
    expect(Object.keys(s().presentations).length).toBe(before + 2);
    expect([lines(titled('First of Two')), lines(titled('Second of Two'))]).toEqual([['a'], ['b']]);
    expect(s().presentations[titled('First of Two')]).toMatchObject({ author: 'A. Writer' });
  });

  it('exported with Export ▸ Text… import back as they were, the title as the title', async () => {
    const id = s().createPresentation({ title: 'Grace' }, '[Verse 1]\nAmazing grace\n\n[Chorus]\nHow sweet');
    const before = getSequence(s().presentations[id]).map((e) => e.slide.text);
    const file = new File([presentationText(s().presentations[id])], `${safeFileName('Grace')}.txt`);
    s().deletePresentation(id);
    await importFiles([file]);
    expect(lines(newest())).toEqual(before);
    expect(s().presentations[newest()].groups.map((g) => g.name)).toEqual(['Verse 1', 'Chorus']);
  });

  it('exported with Export ▸ Text… have their title whatever the file is called', async () => {
    const id = s().createPresentation({ title: 'Named Song' }, '[Verse 1]\nAmazing grace\n\n[Chorus]\nHow sweet');
    const text = presentationText(s().presentations[id]);
    s().deletePresentation(id);
    for (const name of ['Named Song 2.txt', 'Named Song (1).txt', 'Named Song copy.txt', 'My Song.txt']) {
      await importFiles([new File([text], name)]);
      expect(lines(titled('Named Song'))).toEqual(['Amazing grace', 'How sweet']);
      expect(s().presentations[titled('Named Song')].groups.map((g) => g.name)).toEqual(['Verse 1', 'Chorus']);
      s().deletePresentation(titled('Named Song'));
    }
  });

  it('exported with Export ▸ Text… keep words that look like something else', async () => {
    const words = [
      'Grace\nCCLI Song # 1234567\nAnn Example',
      '<i>[Repeat 2x]</i>',
      '<b>Chorus</b>',
      '<b>~ softly</b>\n> louder',
      'Last words',
    ];
    const id = s().createPresentation({
      title: 'Look-Alikes',
      groups: [{ id: 'g', name: 'Verse 1', color: '#5f6368', slides: words.map((text, i) => ({ id: `w${i}`, text })) }],
      arrangement: ['g'],
    });
    const file = new File([presentationText(s().presentations[id])], 'Look-Alikes.txt');
    s().deletePresentation(id);
    await importFiles([file]);
    expect(lines(titled('Look-Alikes'))).toEqual(words.map((w) => w.replace(/<\/?[bi]>/g, '')));
    expect(s().presentations[titled('Look-Alikes')].groups.map((g) => g.name)).toEqual(['Verse 1']);
  });

  it('exported with Export ▸ Text… keep the words of slides that are pictures', async () => {
    const picture = (id: string, text: string, number: number) => ({ id, text: '', source: { picture: `pic-${id}`, text, number } });
    const id = s().createPresentation({
      title: 'Deck Words',
      groups: [
        {
          id: 'deck',
          name: 'Slides',
          color: '#5f6368',
          slides: [picture('a', 'Amazing grace\n\nHow sweet', 1), picture('b', 'Welcome', 2)],
        },
      ],
      arrangement: ['deck'],
    });
    const file = new File([presentationText(s().presentations[id])], 'Deck Words.txt');
    s().deletePresentation(id);
    await importFiles([file]);
    expect(lines(Object.values(s().presentations).find((p) => p.title === 'Deck Words')!.id)).toEqual([
      'Amazing grace\n\nHow sweet',
      'Welcome',
    ]);
  });
});

describe('importing themes already in Lumen', () => {
  it('says so, rather than nothing', async () => {
    const before = s().themes.length;
    const file = new File([encodeJson(themesFile(s(), [s().themes[0]]))], 'Themes.lumenthemes');
    await importFiles([file]);
    expect(s().themes).toHaveLength(before);
    expect(useNotices.getState().notices.at(-1)?.text).toBe('That theme is already in Lumen, so nothing was duplicated.');
  });
});

describe('importing a theme by a name already used', () => {
  const { name } = startThemes[0];

  it('gives it a name of its own', () => {
    const file = themesFile(s(), [theme('from-another-mac', { name, fontSize: 91 })]);
    expect(planImport(s(), file, new Map(), 'song').themes.map((t) => t.name)).toEqual([`${name} 2`]);
  });

  it('shares the copy an earlier import made, rather than adding “2”, “3” and so on', () => {
    // Another church's version of a theme every Lumen starts with, with a background that didn't come along.
    const background = { type: 'media' as const, color: '#000', color2: '#000', mediaId: 'not-here' };
    const file = structuredClone(themesFile(s(), [{ ...startThemes[0], fontSize: 91, background }]));
    const first = planImport(s(), file, new Map(), 'song');
    expect(first.themes.map((t) => t.name)).toEqual([`${name} 2`]);
    useStore.setState({ themes: [...s().themes, ...first.themes] });
    const second = planImport(s(), file, new Map(), 'song');
    expect(second.themes).toEqual([]);
    expect(second.themeIds.get(startThemes[0].id)).toBe(first.themes[0].id);
    // One changed here since is left alone, and the file's comes in beside it.
    s().updateTheme(first.themes[0].id, { fontSize: 92 });
    expect(planImport(s(), file, new Map(), 'song').themes.map((t) => t.name)).toEqual([`${name} 3`]);
  });
});

describe('copies of a presentation', () => {
  it('have slides and groups of their own, in the same order', () => {
    const id = s().createPresentation({ title: 'Song' }, '[V]\na\n\nb\n\n[C]\nc\n\n[V]');
    const p = s().presentations[id];
    const file = presentationFile(s(), id);
    const [imported] = planImport(s(), file, new Map(), 'song').presentations;
    const copyId = s().duplicatePresentation(id)!;
    const copy = s().presentations[copyId];
    const idsOf = (x: typeof p) => x.groups.flatMap((g) => [g.id, ...g.slides.map((sl) => sl.id)]);
    for (const other of [imported, copy]) {
      expect(idsOf(other).filter((x) => idsOf(p).includes(x))).toEqual([]);
      expect(getSequence(other).map((e) => e.slide.text)).toEqual(['a', 'b', 'c', 'a', 'b']);
    }
  });
});

describe('names for files', () => {
  it('fit on a disk in any alphabet, without cutting a character in half', () => {
    const bytes = (x: string) => new TextEncoder().encode(x).length;
    expect(safeFileName('Amazing Grace: the long version')).toBe('Amazing Grace the long version');
    expect(safeFileName('… . And Can It Be')).toBe('… . And Can It Be');
    expect(safeFileName('. . . And Can It Be')).toBe('And Can It Be');
    const chinese = safeFileName('奇异恩典'.repeat(60));
    expect(bytes(chinese)).toBeLessThanOrEqual(200);
    expect(chinese.length).toBeGreaterThan(60);
    // 119 letters, then an emoji that's two units long.
    expect(safeFileName(`${'a'.repeat(119)}🙏 more`)).toBe(`${'a'.repeat(119)}🙏`);
  });
});
