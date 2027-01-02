import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteSlides } from './components/deleting';
import { editContext, enabledCommands, runIn } from './components/editCommands';
import { runPresentationCommand } from './components/presentationCommands';
import {
  clickSlide,
  enterEditMode,
  highlightAt,
  highlighted,
  highlightKept,
  placeInShow,
  selectedSlides,
  selectForMenu,
} from './components/slideSelection';
import { getSequence } from './lyrics';
import { useNotices } from './notices';
import { putSlides } from './slideOps';
import { useStore } from './store';
import type { Presentation } from './types';

const s = () => useStore.getState();
const PLAIN = { metaKey: false, ctrlKey: false, shiftKey: false };
const SHIFT = { ...PLAIN, shiftKey: true };
const CTRL = { ...PLAIN, ctrlKey: true };

/** A song of groups of two slides ("V1-1", "V1-2"…), sung in the order given. */
function song(title: string, names: string, order = names): string {
  const id = s().createPresentation(
    { title },
    names
      .split(' ')
      .map((n) => `[${n}]\n${n}-1\n\n${n}-2`)
      .join('\n\n'),
  );
  const { groups } = s().presentations[id];
  s().updatePresentation(id, { arrangement: order.split(' ').map((n) => groups[names.split(' ').indexOf(n)].id) });
  return id;
}
const of = (id: string) => s().presentations[id];
const shown = (p: Presentation) => getSequence(p).map((e) => e.slide.text);
const text = (p: Presentation, slideId: string) => p.groups.flatMap((g) => g.slides).find((sl) => sl.id === slideId)?.text;
/** The highlighted slides of a presentation, by their words. */
const chosen = (id: string) => s().selectedSlideIds.map((x) => text(of(id), x) ?? '?');
/** A click in Show on the slide at a place, counted from 1 as its label does. Whether it goes on screen. */
const click = (id: string, number: number, keys = PLAIN, item: string | null = null) =>
  clickSlide(keys, id, getSequence(of(id))[number - 1].slide.id, { index: number - 1, item });
const inShow = (id: string, item: string | null = null) => {
  s().setUI({ mode: 'show', selectedSlideIds: [] });
  s().select(id, item);
};

beforeEach(() => {
  s().clearAll();
  useStore.setState((x) => ({ live: { ...x.live, lastSlide: null, lastAnnouncement: null }, slideClipboard: null }));
  s().setUI({ sidebar: 'library', mode: 'show', editSlideId: null });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  for (const name of ['HTMLTextAreaElement', 'HTMLInputElement', 'HTMLElement', 'Element']) vi.stubGlobal(name, class {});
});

describe('⇧-click in Show', () => {
  it('selects by the order the slides are shown in, with groups that come again or are left out', () => {
    const id = song('Cinco', 'V1 C V2 B', 'V1 C V2 C B C');
    inShow(id);
    click(id, 9);
    expect(click(id, 12, SHIFT)).toBe(false);
    expect(chosen(id)).toEqual(['B-1', 'B-2', 'C-1', 'C-2']);
    // Again from the same one, the other way.
    click(id, 7, SHIFT);
    expect(chosen(id)).toEqual(['C-1', 'C-2', 'B-1']);
    click(id, 7);
    click(id, 10, SHIFT);
    expect(chosen(id)).toEqual(['C-1', 'C-2', 'B-1', 'B-2']);
  });

  it('goes from the slide the highlight went along to with the arrow keys', () => {
    const id = song('Seis', 'V1 C V2 B', 'V1 C V2 C B C');
    inShow(id);
    click(id, 3);
    // As Show does when → brings the second chorus up.
    s().setUI({ selectedSlideIds: [getSequence(of(id))[6].slide.id] });
    highlightAt(id, getSequence(of(id))[6].slide.id, { index: 6 });
    click(id, 9, SHIFT);
    expect(chosen(id)).toEqual(['C-1', 'C-2', 'B-1']);
  });

  it('never puts a slide on the screens: it selects it, or from the slide that’s there', () => {
    const [a, b] = [song('Siete', 'V1 V2'), song('Ocho', 'V1 V2 V3')];
    inShow(a);
    click(a, 2);
    inShow(b);
    expect(click(b, 3, SHIFT)).toBe(false);
    expect(chosen(b)).toEqual(['V2-1']);
    s().goLive(b, 1);
    s().setUI({ selectedSlideIds: [] });
    expect(click(b, 4, SHIFT)).toBe(false);
    expect(chosen(b)).toEqual(['V1-2', 'V2-1', 'V2-2']);
  });

  it('in Edit’s list goes by the order of the groups there, from the slide being edited', () => {
    const id = song('Nueve', 'V1 C V2', 'V1 V2 C');
    const slides = of(id).groups.flatMap((g) => g.slides);
    s().select(id);
    s().openEditor(slides[1].id);
    s().setUI({ selectedSlideIds: [] });
    expect(clickSlide(SHIFT, id, slides[4].id)).toBe(false);
    expect(chosen(id)).toEqual(['V1-2', 'C-1', 'C-2', 'V2-1']);
  });
});

describe('the highlight, as slides advance by themselves', () => {
  it('stays on slides chosen to work on, and goes along with one that was shown', () => {
    const id = song('Anuncios', 'A B C');
    const slide = (n: number) => getSequence(of(id))[n - 1].slide.id;
    inShow(id);
    click(id, 3, CTRL);
    expect([chosen(id), highlightKept()]).toEqual([['B-1'], true]);
    click(id, 5, SHIFT);
    expect([chosen(id), highlightKept()]).toEqual([['B-1', 'B-2', 'C-1'], true]);
    click(id, 2);
    expect([chosen(id), highlightKept()]).toEqual([['A-2'], false]);
    // A right-click on the one that's on screen chooses it too.
    selectForMenu(id, slide(2), { index: 1 });
    expect([chosen(id), highlightKept()]).toEqual([['A-2'], true]);
    // Until the operator goes on…
    highlightAt(id, slide(2), { index: 1 });
    expect(highlightKept()).toBe(false);
    // …or opens a presentation, which is at the slide that's on screen.
    selectForMenu(id, slide(4), { index: 3 });
    s().select(id);
    expect([chosen(id), highlightKept()]).toEqual([['B-2'], true]);
    s().goLive(id, 2);
    s().select(song('Otro canto', 'V1'));
    s().select(id);
    expect([chosen(id), highlightKept()]).toEqual([['B-1'], false]);
  });
});

describe('a slide right-clicked in another presentation of a playlist listed whole', () => {
  const setUp = () => {
    const ids = [song('Uno', 'V1 V2'), song('Dos', 'V1 V2'), song('Tres', 'V1')];
    s().createPlaylist('Domingo');
    const playlist = s().playlists.at(-1)!.id;
    for (const id of [...ids, ids[1]]) s().addToPlaylist(id, undefined, playlist);
    const items = s()
      .playlists.at(-1)!
      .items.map((it) => it.id);
    s().updateSettings({ continuousPlaylist: true });
    s().setActivePlaylist(playlist);
    s().setUI({ sidebar: 'playlist' });
    inShow(ids[0], items[0]);
    s().goLive(ids[0], 1, items[0]);
    const menu = (id: string, number: number, item: string) =>
      selectForMenu(id, getSequence(of(id))[number - 1].slide.id, { index: number - 1, item });
    return { ids, items, menu };
  };

  it('is what Copy, Paste, Duplicate and Delete work on, and the arrow keys stay where they were', async () => {
    const { ids, items, menu } = setUp();
    menu(ids[1], 2, items[1]);
    const ctx = editContext(null);
    expect(ctx).toMatchObject({ kind: 'slides', presentation: { id: ids[1] } });
    expect([...enabledCommands(ctx)]).toEqual(expect.arrayContaining(['copy', 'cut', 'delete', 'duplicate']));
    s().copySlides(ids[1], s().selectedSlideIds);
    // Paste and Match Style, which doesn't look for a picture on the computer's clipboard first.
    runIn('paste-plain', editContext(null));
    await vi.waitFor(() => expect(shown(of(ids[1]))).toEqual(['V1-1', 'V1-2', 'V1-2', 'V2-1', 'V2-2']));
    expect(shown(of(ids[0]))).toEqual(['V1-1', 'V1-2', 'V2-1', 'V2-2']);
    runIn('delete', editContext(null));
    expect(shown(of(ids[1]))).toEqual(['V1-1', 'V1-2', 'V2-1', 'V2-2']);
    expect(s().selectedPresentationId).toBe(ids[0]);
    s().next();
    expect(s().live.slide).toMatchObject({ presentationId: ids[0], index: 2 });
  });

  it('opens in Edit mode, from the entry it was clicked in, as the slide on the stage screens only does', () => {
    const { ids, items, menu } = setUp();
    menu(ids[1], 3, items[3]);
    runPresentationCommand('stage-only');
    expect(s().live.stageSlide).toMatchObject({ presentationId: ids[1], index: 2 });
    enterEditMode();
    expect(s()).toMatchObject({ mode: 'edit', selectedPresentationId: ids[1], selectedPlaylistItemId: items[3] });
    expect(text(of(ids[1]), s().editSlideId!)).toBe('V2-1');
  });

  it('isn’t mixed with slides of the presentation that’s open', () => {
    const { ids, items, menu } = setUp();
    menu(ids[1], 1, items[1]);
    click(ids[0], 3, CTRL, items[0]);
    expect(chosen(ids[0])).toEqual(['V2-1']);
    expect(highlighted(s())?.presentation.id).toBe(ids[0]);
  });

  it('leaves a presentation that isn’t on view alone', () => {
    const { ids } = setUp();
    const outside = song('Fuera', 'V1');
    inShow(outside);
    s().setUI({ selectedSlideIds: [of(outside).groups[0].slides[0].id] });
    expect(editContext(null)).toEqual({ kind: 'none' });
    inShow(ids[2]);
    expect(editContext(null)).toMatchObject({ kind: 'slides', presentation: { id: ids[2] }, ids: [] });
  });
});

describe('a song whose arrangement leaves a group out', () => {
  it('has the slides that can be seen selected by Select All, and not one chosen in Edit that can’t', () => {
    const id = song('Diez', 'V1 C Tag', 'V1 C V1');
    inShow(id);
    runIn('select-all', editContext(null));
    expect(chosen(id)).toEqual(['V1-1', 'V1-2', 'C-1', 'C-2']);
    s().openEditor(of(id).groups[2].slides[0].id);
    expect(selectedSlides(s(), of(id))).toHaveLength(1);
    runIn('select-all', editContext(null));
    expect(chosen(id)).toHaveLength(6);
    s().openEditor(of(id).groups[2].slides[0].id);
    s().setUI({ mode: 'show' });
    expect(selectedSlides(s(), of(id))).toEqual([]);
  });

  it('gets slides added at the end where they’re shown: after the last one', () => {
    const id = song('Once', 'V1 C Tag', 'V1 C');
    const added = s().addSlide(id)!;
    s().updateSlide(id, added, { text: 'nueva' });
    expect(shown(of(id))).toEqual(['V1-1', 'V1-2', 'C-1', 'C-2', 'nueva']);
    expect(of(id).groups.map((g) => g.slides.length)).toEqual([2, 3, 2]);
    s().copySlides(id, [added]);
    s().pasteSlides(id, null);
    expect(shown(of(id)).slice(-2)).toEqual(['nueva', 'nueva']);
  });

  it('gets them in a group of their own if it ends with a group it has sung before', () => {
    const id = song('Doce', 'V1 C Tag', 'V1 C V1');
    s().updateSlide(id, of(id).groups[0].slides[1].id, { style: { fontSize: 77 } });
    const added = s().addSlide(id)!;
    s().updateSlide(id, added, { text: 'nueva' });
    expect(shown(of(id))).toEqual(['V1-1', 'V1-2', 'C-1', 'C-2', 'V1-1', 'V1-2', 'nueva']);
    expect(of(id).groups.at(-1)).toMatchObject({ name: '', slides: [{ text: 'nueva', style: { fontSize: 77 } }] });
    // After a slide that's chosen, they're in its group, as often as that comes.
    const { groups } = putSlides(of(id), of(id).groups[0].slides[0].id, [{ id: 'x', text: 'x' }]);
    expect(groups[0].slides.map((sl) => sl.text)).toEqual(['V1-1', 'x', 'V1-2']);
  });
});

describe('deleting in Show', () => {
  it('says the slide’s number there, and goes on to the one after it', () => {
    const id = song('Trece', 'V1 C V2 B', 'V1 C V2 C B C');
    inShow(id);
    click(id, 9, CTRL);
    expect(placeInShow(of(id), s().selectedSlideIds[0])).toBe(8);
    deleteSlides(id, selectedSlides(s(), of(id)));
    expect(useNotices.getState().notices.at(-1)?.text).toContain('Deleted slide 9.');
    expect(chosen(id)).toEqual(['B-2']);
    // The second chorus's last slide: verse 2's first comes after the first one, B after this one.
    click(id, 8, CTRL);
    s().setUI({ selectedSlideIds: [getSequence(of(id))[7].slide.id] });
    deleteSlides(id, selectedSlides(s(), of(id)));
    expect(chosen(id)).toEqual(['B-2']);
  });
});
