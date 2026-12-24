import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BIBLE_DRAFT_ID } from './bibleSlides';
import {
  besideWords,
  clearHistory,
  editComing,
  installHistory,
  joinStep,
  lastStep,
  redo,
  runHistoryCommand,
  undo,
  undoBatch,
  useHistory,
} from './history';
import { notify, useNotices } from './notices';
import { editorHistoryState, editorStep, recordStep, trackEditor } from './richText';
import { useStore, type LibraryData } from './store';

installHistory();

const s = () => useStore.getState();
const make = (text = '[Verse 1]\na\n\nb\n\nc') => {
  const id = s().createPresentation({ title: 'Song' }, text);
  return () => s().presentations[id];
};
const texts = (p: ReturnType<ReturnType<typeof make>>) => p.groups.flatMap((g) => g.slides.map((sl) => sl.text));

describe('undo and redo', () => {
  beforeEach(() => {
    vi.useRealTimers();
    clearHistory();
  });

  it('undoes what an edit finishes later with it, unless something was done or undone since', () => {
    const get = make('[Verse 1]\na\n\nb');
    const slide = get().groups[0].slides[1].id;
    clearHistory();
    // A reflow, then (as a laid-out slide's new picture does) its slide changed when that's ready.
    s().setPresentationText(get().id, '[Verse 1]\na!\n\nb');
    const step = lastStep();
    joinStep(step, 'Reflow', () => s().updateSlide(get().id, slide, { media: 'later' }));
    expect(useHistory.getState().undo).toBe('Reflow');
    undo();
    expect(texts(get())).toEqual(['a', 'b']);
    expect(get().groups[0].slides[1].media).toBeUndefined();
    expect(useHistory.getState().undo).toBeNull();
    redo();
    expect(get().groups[0].slides[1].media).toBe('later');

    // Something else done meanwhile: it's a step of its own.
    s().setPresentationText(get().id, '[Verse 1]\na!!\n\nb');
    const other = lastStep();
    s().updatePresentation(get().id, { title: 'Renamed' });
    joinStep(other, 'Reflow', () => s().updateSlide(get().id, slide, { media: 'later still' }));
    undo();
    expect(get().title).toBe('Renamed');
    expect(get().groups[0].slides[1].media).toBe('later');
  });

  it('says what the last step was, however many are taken at once', () => {
    vi.stubGlobal('HTMLElement', class {});
    vi.stubGlobal('document', { activeElement: null });
    const songs = ['One', 'Two', 'Three'].map(() => make());
    clearHistory();
    songs.forEach((get, i) => s().updatePresentation(get().id, { title: `Song ${i + 1}` }));
    useNotices.setState({ notices: [] });
    const said = () => useNotices.getState().notices.map((n) => n.text);
    // Something else that was said stays up.
    notify('Imported a song.', 'success');
    for (let i = 0; i < 3; i++) runHistoryCommand('undo');
    expect(said()).toEqual(['Imported a song.', 'Undo: Rename (Song)']);
    runHistoryCommand('redo');
    runHistoryCommand('redo');
    expect(said()).toEqual(['Imported a song.', 'Redo: Rename (Song 2)']);
    // With nothing left to undo, nothing's said.
    runHistoryCommand('undo');
    runHistoryCommand('undo');
    useNotices.setState({ notices: [] });
    runHistoryCommand('undo');
    expect(said()).toEqual([]);
    vi.unstubAllGlobals();
  });

  it('takes back a size changed while a slide’s words are edited, in its turn with the typing', () => {
    class Editor {
      innerHTML = 'a';
      addEventListener() {}
      dispatchEvent() {}
    }
    vi.stubGlobal('HTMLElement', Editor);
    vi.stubGlobal('Event', class {});
    vi.stubGlobal('window', { getSelection: () => null });
    vi.useFakeTimers();
    const get = make('[Verse 1]\na');
    const slide = get().groups[0].slides[0].id;
    clearHistory();
    const size = () => get().groups[0].slides[0].style?.fontSize;
    const resize = (fontSize: number) => besideWords(() => s().updateSlide(get().id, slide, { style: { fontSize } }));
    vi.stubGlobal('document', { activeElement: null });
    resize(50);
    vi.advanceTimersByTime(5000);
    const editor = new Editor() as unknown as HTMLElement;
    trackEditor(editor, { weight: 400, italic: false });
    vi.stubGlobal('document', { activeElement: editor });
    // The arrow held down: one step.
    for (const px of [51, 52, 53]) resize(px);
    recordStep(editor);
    editor.innerHTML = 'ab';
    vi.advanceTimersByTime(5000);
    resize(54);
    const now = () => [size(), editor.innerHTML];
    const step = (command: 'undo' | 'redo') => (vi.advanceTimersByTime(5000), editorStep(editor, command), now());
    expect(editorHistoryState()).toEqual({ undo: 'Text Style', redo: null });
    expect([step('undo'), step('undo'), step('undo')]).toEqual([
      [53, 'ab'],
      [53, 'a'],
      [50, 'a'],
    ]);
    // What was done before the words were edited isn't theirs to take back.
    expect(editorHistoryState()).toEqual({ undo: null, redo: 'Text Style' });
    expect(step('undo')).toEqual([50, 'a']);
    expect([step('redo'), step('redo'), step('redo')]).toEqual([
      [53, 'a'],
      [53, 'ab'],
      [54, 'ab'],
    ]);
    expect(step('undo')).toEqual([53, 'ab']);
    // Changed again by something else since, it's left alone.
    step('redo');
    s().updatePresentation(get().id, { title: 'Renamed' });
    expect(step('undo')).toEqual([54, 'ab']);
    expect(get().title).toBe('Renamed');
    vi.unstubAllGlobals();
  });

  it('waits for an edit that takes a moment, rather than undo the one before it', async () => {
    vi.stubGlobal('HTMLElement', class {});
    vi.stubGlobal('document', { activeElement: null });
    const get = make('[Verse 1]\na');
    const other = make('[Verse 1]\nb');
    clearHistory();
    s().updatePresentation(other().id, { title: 'Renamed' });
    // A PowerPoint slide's new picture is drawn and stored, and then the slide changes.
    const slide = get().groups[0].slides[0].id;
    const edit = new Promise<void>((done) => setTimeout(() => done(s().updateSlide(get().id, slide, { text: 'c' })), 20));
    void editComing('Edit Slide', edit);
    expect(useHistory.getState()).toEqual({ undo: 'Edit Slide', redo: null });
    runHistoryCommand('undo');
    expect(other().title).toBe('Renamed');
    await vi.waitFor(() => expect(useHistory.getState()).toEqual({ undo: 'Rename', redo: 'Edit Text' }));
    expect(texts(get())).toEqual(['a']);
    // Pressed again, it undoes the next, and one that failed leaves nothing to wait for.
    await editComing('Edit Slide', Promise.reject(new Error('no'))).catch(() => {});
    runHistoryCommand('undo');
    expect(other().title).toBe('Song');
    vi.unstubAllGlobals();
  });

  it('takes a stage-only slide off when undo takes its presentation away', () => {
    clearHistory();
    const get = make();
    s().showOnStage(get().id, 0);
    undo();
    expect(get()).toBeUndefined();
    expect(s().live.stageSlide).toBeNull();
  });

  it('puts back the Bibles, fonts, screens and settings a restored backup replaced', () => {
    const bible = { id: 'bible-x', name: 'Test Bible', abbreviation: 'TB', books: [] };
    const font = { id: 'font-x', family: 'Test Sans', weight: 400, italic: false, fileName: 'test.ttf' };
    useStore.setState({ bibles: [bible], fonts: [font] });
    s().updateSettings({ crossfadeSongs: true });
    const { presentations, themes, playlists, media, messages, activePlaylistId, screens } = s();
    const { mediaPlaylists, audioPlaylists, libraries, looks, liveLook, stageLayouts } = s();
    const backup: LibraryData = {
      ...{ presentations, themes, playlists, media, messages, activePlaylistId, bibles: [], fonts: [] },
      ...{ mediaPlaylists, audioPlaylists, libraries, looks, liveLook, stageLayouts },
      settings: { ...s().settings, crossfadeSongs: undefined },
      screens: { ...screens, audienceEnabled: !screens.audienceEnabled },
    };
    clearHistory();
    s().importLibrary(structuredClone(backup));
    expect(s().bibles).toEqual([]);
    undo();
    expect(s().bibles).toEqual([bible]);
    expect(s().fonts).toEqual([font]);
    expect(s().screens.audienceEnabled).toBe(screens.audienceEnabled);
    expect(s().settings.crossfadeSongs).toBe(true);
    redo();
    expect(s().bibles).toEqual([]);
    expect(s().settings.crossfadeSongs).toBeUndefined();
    expect(s().screens.audienceEnabled).toBe(!screens.audienceEnabled);
    undo();
  });

  it('undoes Apply Groups Globally in every presentation at once', () => {
    const a = make('[Chorus]\na');
    const b = make('[Coro]\nb');
    s().updateSettings({ groupPresets: [{ name: 'Chorus', color: '#123456' }] });
    clearHistory();
    s().applyGroupsGlobally();
    expect([a().groups[0].color, b().groups[0].color]).toEqual(['#123456', '#123456']);
    expect(useHistory.getState().undo).toBe('Apply Groups Globally');
    undo();
    expect([a().groups[0].color, b().groups[0].color]).not.toContain('#123456');
    redo();
    expect([a().groups[0].color, b().groups[0].color]).toEqual(['#123456', '#123456']);
    s().updateSettings({ groupPresets: undefined });
  });

  it('undoes and redoes a step, naming it', () => {
    const get = make();
    clearHistory();
    s().deleteSlide(get().id, get().groups[0].slides[1].id);
    expect(texts(get())).toEqual(['a', 'c']);
    expect(useHistory.getState().undo).toBe('Delete Slide');
    expect(undo()).toBe('Delete Slide (Song)');
    expect(texts(get())).toEqual(['a', 'b', 'c']);
    expect(useHistory.getState()).toEqual({ undo: null, redo: 'Delete Slide' });
    redo();
    expect(texts(get())).toEqual(['a', 'c']);
    expect(useHistory.getState()).toEqual({ undo: 'Delete Slide', redo: null });
  });

  it('makes one step of an action that calls others', () => {
    const get = make();
    clearHistory();
    const [a, b] = get().groups[0].slides;
    s().copyTextStyle(get().id, a.id);
    s().cutSlides(get().id, [b.id, a.id]);
    expect(texts(get())).toEqual(['c']);
    undo();
    expect(texts(get())).toEqual(['a', 'b', 'c']);
    expect(useHistory.getState()).toEqual({ undo: null, redo: 'Cut' });
  });

  it('joins typing in one field into one step, but not different fields', () => {
    const get = make();
    clearHistory();
    for (const title of ['A', 'Am', 'Ama', 'Amazing']) s().updatePresentation(get().id, { title });
    s().updatePresentation(get().id, { author: 'John Newton' });
    expect(get().title).toBe('Amazing');
    undo();
    expect(get().author).toBeUndefined();
    expect(get().title).toBe('Amazing');
    undo();
    expect(get().title).toBe('Song');
  });

  it('keeps edits more than a second apart as separate steps', () => {
    vi.useFakeTimers();
    const get = make();
    clearHistory();
    s().updatePresentation(get().id, { title: 'One' });
    vi.advanceTimersByTime(1500);
    s().updatePresentation(get().id, { title: 'Two' });
    undo();
    expect(get().title).toBe('One');
  });

  it('joins Reflow typing with short pauses into one step', () => {
    vi.useFakeTimers();
    const get = make('[Verse 1]\na');
    clearHistory();
    for (const text of ['[Verse 1]\na one', '[Verse 1]\na one two', '[Verse 1]\na one two three']) {
      vi.advanceTimersByTime(450);
      s().setPresentationText(get().id, text);
    }
    undo();
    expect(texts(get())).toEqual(['a']);
  });

  it('joins typing that goes on after Enter at the end of the words, which changes nothing yet', () => {
    vi.useFakeTimers();
    const get = make('[Verse 1]\na');
    clearHistory();
    for (const text of ['ab', 'ab\n\n', 'ab\n\nc']) {
      s().setPresentationText(get().id, `[Verse 1]\n${text}`);
      vi.advanceTimersByTime(700);
    }
    expect(texts(get())).toEqual(['ab', 'c']);
    undo();
    expect(texts(get())).toEqual(['a']);
    expect(useHistory.getState().undo).toBeNull();
  });

  it('batches several actions into one step', () => {
    const get = make();
    clearHistory();
    undoBatch('Apply to All Slides', () => {
      s().updatePresentation(get().id, { style: { color: '#ff0000' } });
      s().updateSlide(get().id, get().groups[0].slides[0].id, { style: { color: '#00ff00' } });
    });
    expect(useHistory.getState().undo).toBe('Apply to All Slides');
    undo();
    expect(get().style).toBeUndefined();
    expect(get().groups[0].slides[0].style).toBeUndefined();
    expect(useHistory.getState().undo).toBeNull();
  });

  it('forgets redo after a new edit', () => {
    const get = make();
    clearHistory();
    s().addSlide(get().id);
    undo();
    s().updatePresentation(get().id, { title: 'New' });
    expect(useHistory.getState().redo).toBeNull();
  });

  it('leaves showing slides, panes and Bible mode alone', () => {
    const get = make();
    clearHistory();
    s().goLive(get().id, 1);
    s().updateSettings({ panes: { side: 400 }, gridSize: 300 });
    s().setBibleDraft({ title: 'John 3:16', groups: [], arrangement: [] });
    expect(useHistory.getState().undo).toBeNull();
    s().deleteSlide(get().id, get().groups[0].slides[2].id);
    s().setBibleDraft({ title: 'John 3:17', groups: [], arrangement: [] });
    undo();
    expect(texts(get())).toEqual(['a', 'b', 'c']);
    expect(s().live.slide).toMatchObject({ presentationId: get().id, index: 1 });
    expect(s().settings.panes).toEqual({ side: 400 });
    expect(s().presentations[BIBLE_DRAFT_ID].title).toBe('John 3:17');
  });

  it('clears the selection and screen when undo removes what they show', () => {
    clearHistory();
    const get = make();
    s().select(get().id);
    s().goLive(get().id, 0);
    undo();
    expect(get()).toBeUndefined();
    expect(s().selectedPresentationId).toBeNull();
    expect(s().live.slide).toBeNull();
    redo();
    expect(get().title).toBe('Song');
  });

  it('brings back deleted media and settings', () => {
    clearHistory();
    useStore.setState({ media: [{ id: 'm1', name: 'Clouds', kind: 'image', mime: 'image/png' }] });
    clearHistory();
    s().updateSettings({ logoMediaId: 'm1' });
    s().deleteMedia('m1');
    expect(s().media).toEqual([]);
    expect(s().settings.logoMediaId).toBeUndefined();
    undo();
    expect(s().media.map((m) => m.name)).toEqual(['Clouds']);
    expect(s().settings.logoMediaId).toBe('m1');
    s().updateSettings({ transition: { kind: 'cut', ms: 0 } });
    expect(useHistory.getState().undo).toBe('Global Transition');
    undo();
    expect(s().settings.transition.kind).toBe('dissolve');
  });

  it('takes no step for media dropped where it already is, or added to a playlist it is in', () => {
    const image = (id: string) => ({ id, name: id, kind: 'image' as const, mime: 'image/png' });
    useStore.setState({ media: ['a', 'b', 'c'].map(image) });
    const pl = s().createMediaPlaylist('Walk-in');
    s().addToMediaPlaylist(pl, ['a', 'b', 'c']);
    clearHistory();
    const items = () => s().mediaPlaylists.find((x) => x.id === pl)!.items;
    s().addToMediaPlaylist(pl, ['c']);
    s().moveInMediaPlaylist(pl, ['b'], 'c');
    s().moveMedia(['a'], 'b');
    expect(useHistory.getState().undo).toBeNull();
    // Moved within the playlist (as a drop does it): one step, and undoing it is the whole drop.
    s().addToMediaPlaylist(pl, ['c']);
    s().moveInMediaPlaylist(pl, ['c'], 'a');
    expect(items()).toEqual(['c', 'a', 'b']);
    undo();
    expect(items()).toEqual(['a', 'b', 'c']);
    expect(useHistory.getState().undo).toBeNull();
  });
});
