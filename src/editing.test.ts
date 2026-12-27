import { beforeEach, describe, expect, it } from 'vitest';
import { adjustInset, centerInset, RULER, rulerTicks } from './components/EditView';
import { transitionState } from './components/TransitionPicker';
import { buildFrame } from './frame';
import { colorForGroup, getSequence, presentationToText, renamedGroups, renameRepeats } from './lyrics';
import { useStore } from './store';
import { applyStyles, copyrightLine, resolveTheme } from './theme';
import { defaultThemes } from './seed';

const make = (text: string) => {
  const s = useStore.getState();
  const id = s.createPresentation({ title: 'Test' }, text);
  return () => useStore.getState().presentations[id];
};

describe('slide editing', () => {
  beforeEach(() => useStore.getState().clearAll());

  it('keeps per-slide formatting, backgrounds and ids through a reflow', () => {
    const get = make('[Verse 1]\na\n\nb\n\n[Chorus]\nc');
    const s = useStore.getState();
    const target = get().groups[0].slides[1];
    s.updateSlide(get().id, target.id, {
      style: { color: '#ff0000' },
      background: { type: 'color', color: '#123456', color2: '#123456' },
    });
    s.updateGroup(get().id, get().groups[1].id, { color: '#00ff00' });

    s.setPresentationText(get().id, presentationToText(get()).replace('b', 'b changed'));
    const after = get().groups[0].slides[1];
    expect(after.text).toBe('b changed');
    expect(after.id).toBe(target.id);
    expect(after.style).toEqual({ color: '#ff0000' });
    expect(after.background?.color).toBe('#123456');
    expect(get().groups[1].color).toBe('#00ff00');
  });

  it('keeps groups the arrangement leaves out of it through a reflow, under a line that says so', () => {
    const get = make('[Verse 1]\nOne\n\n[Chorus]\nTwo\n\n[Verse 2]\nThree\n\n[Tag]\nFour');
    const s = useStore.getState();
    const [v1, ch, v2, tag] = get().groups;
    // As a ProPresenter arrangement can: Verse 2 and the Tag left out.
    s.updatePresentation(get().id, { arrangement: [v1.id, ch.id, ch.id] });
    const order = () => getSequence(get()).map((e) => e.group.name);
    const text = presentationToText(get());
    expect(text).toBe('[Verse 1]\nOne\n\n[Chorus]\nTwo\n\n[Chorus]\n\n--- Not in the arrangement ---\n\n[Verse 2]\nThree\n\n[Tag]\nFour');

    // A word fixed: the order is as it was, and every group is kept.
    s.setPresentationText(get().id, text.replace('One', 'One!'));
    expect(order()).toEqual(['Verse 1', 'Chorus', 'Chorus']);
    expect(get().groups.map((g) => g.id)).toEqual([v1.id, ch.id, v2.id, tag.id]);

    // A group typed in above the line plays, and typing on still leaves the others out.
    s.setPresentationText(get().id, presentationToText(get()).replace('\n\n---', '\n\n[Bridge]\nFive\n\n---'));
    s.setPresentationText(get().id, presentationToText(get()).replace('Five', 'Five!'));
    expect(order()).toEqual(['Verse 1', 'Chorus', 'Chorus', 'Bridge']);

    // Moved above the line, Verse 2 plays there.
    s.setPresentationText(
      get().id,
      presentationToText(get()).replace('[Verse 2]\nThree\n\n', '').replace('[Bridge]', '[Verse 2]\nThree\n\n[Bridge]'),
    );
    expect(order()).toEqual(['Verse 1', 'Chorus', 'Chorus', 'Verse 2', 'Bridge']);
    expect(get().groups.find((g) => g.name === 'Verse 2')?.id).toBe(v2.id);

    // With the line taken out, every group plays.
    s.setPresentationText(get().id, presentationToText(get()).replace('--- Not in the arrangement ---\n\n', ''));
    expect(order()).toEqual(['Verse 1', 'Chorus', 'Chorus', 'Verse 2', 'Bridge', 'Tag']);

    // The line typed with a Mac's Smart Dashes on, its "--" made dashes, still reads as the line.
    for (const line of ['— Not in the arrangement —', '—- Not in the arrangement —-', '–– not in the arrangement']) {
      const typed = make(`[Verse 1]\nOne\n\n${line}\n\n[Tag]\nFour`);
      expect(getSequence(typed()).map((e) => e.slide.text)).toEqual(['One']);
      expect(presentationToText(typed())).toBe('[Verse 1]\nOne\n\n--- Not in the arrangement ---\n\n[Tag]\nFour');
    }

    // Words that read like the line stay words.
    const words = make('[Verse 1]\n\\--- Not in the arrangement ---\nLine');
    expect(words().groups[0].slides[0].text).toBe('--- Not in the arrangement ---\nLine');
    expect(presentationToText(words())).toBe('[Verse 1]\n\\--- Not in the arrangement ---\nLine');
  });

  it('keeps each slide’s look, and the slide on screen, with its words when slides are added or removed in a reflow', () => {
    const get = make('[Verse 1]\na\n\nb\n\nc');
    const s = useStore.getState();
    const [a, b, c] = get().groups[0].slides;
    s.updateSlide(get().id, c.id, { style: { color: '#ff0000' } });
    s.goLive(get().id, 2);

    // A slide typed in above: the others keep theirs, and the screen stays on “c”.
    s.setPresentationText(get().id, '[Verse 1]\nnew\n\na\n\nb\n\nc');
    expect(get().groups[0].slides.map((sl) => sl.id)).toEqual([expect.any(String), a.id, b.id, c.id]);
    expect(get().groups[0].slides[0].id).not.toBe(a.id);
    expect(get().groups[0].slides[3].style).toEqual({ color: '#ff0000' });
    expect(buildFrame(useStore.getState()).slide?.text).toBe('c');

    // One taken out, and the slide on screen changed: it's still the same slide.
    s.setPresentationText(get().id, '[Verse 1]\nnew\n\nb\n\nc!');
    expect(
      get()
        .groups[0].slides.slice(1)
        .map((sl) => sl.id),
    ).toEqual([b.id, c.id]);
    expect(buildFrame(useStore.getState()).slide?.text).toBe('c!');
  });

  it('keeps a renamed group’s slides as they were, and its color if it was given one', () => {
    const get = make('[Verse 1]\na\n\nb\n\n[Chorus]\nc\n\n[Bridge]\nd');
    const s = useStore.getState();
    const [verse, chorus, bridge] = get().groups;
    const look = { style: { color: '#ff0000' }, background: { type: 'color' as const, color: '#123456', color2: '#123456' } };
    s.updateSlide(get().id, verse.slides[1].id, { ...look, label: { name: 'Lanterns', color: '#3b82f6' } });
    s.updateSlide(get().id, chorus.slides[0].id, look);
    s.updateGroup(get().id, bridge.id, { color: '#00ff00' });
    s.goLive(get().id, 1);

    s.setPresentationText(get().id, '[Verso 1]\na\n\nb\n\n[Coro]\nc\n\n[Puente]\nd');
    const [v, c, b] = get().groups;
    expect(v).toMatchObject({ id: verse.id, name: 'Verso 1', color: colorForGroup('Verse 1') });
    expect(v.slides.map((sl) => sl.id)).toEqual(verse.slides.map((sl) => sl.id));
    expect(v.slides[1]).toMatchObject({ ...look, label: { name: 'Lanterns' } });
    expect(c).toMatchObject({ id: chorus.id, name: 'Coro', color: colorForGroup('Chorus') });
    expect(c.slides[0]).toMatchObject({ id: chorus.slides[0].id, ...look });
    // Its own color stays.
    expect(b).toMatchObject({ id: bridge.id, name: 'Puente', color: '#00ff00' });
    // The slide on screen is still the one on screen.
    expect(buildFrame(useStore.getState()).slide?.text).toBe('b');
    expect(get().arrangement).toEqual([verse.id, chorus.id, bridge.id]);
  });

  it('keeps a slide’s look when it moves to another group, or its header is taken out and typed again', () => {
    const get = make('[Verse 1]\na\n\n[Chorus]\nc\n\nd');
    const s = useStore.getState();
    const d = get().groups[1].slides[1];
    s.updateSlide(get().id, d.id, { style: { color: '#ff0000' } });

    // Moved up into the verse.
    s.setPresentationText(get().id, '[Verse 1]\na\n\nd\n\n[Chorus]\nc');
    expect(get().groups[0].slides[1]).toMatchObject({ id: d.id, text: 'd', style: { color: '#ff0000' } });

    // The chorus header taken out (its slide joins the verse), then typed in again as a new name.
    s.setPresentationText(get().id, '[Verse 1]\na\n\nd\n\nc');
    const c = get().groups[0].slides[2];
    s.updateSlide(get().id, c.id, { style: { color: '#00ff00' } });
    s.setPresentationText(get().id, '[Verse 1]\na\n\nd\n\n[Tag]\nc');
    expect(get().groups.map((g) => g.name)).toEqual(['Verse 1', 'Tag']);
    expect(get().groups[1].slides[0]).toMatchObject({ id: c.id, style: { color: '#00ff00' } });
    expect(get().groups[0].slides[1]).toMatchObject({ id: d.id, style: { color: '#ff0000' } });
  });

  it('keeps the repeats of a group renamed in only its first header', () => {
    const get = make('[Verse 1]\na\n\n[Chorus]\nc\n\n[Verse 2]\nb\n\n[Chorus]');
    const [verse, chorus, verse2] = get().groups;
    useStore.getState().setPresentationText(get().id, '[Verse 1]\na\n\n[Coro]\nc\n\n[Verse 2]\nb\n\n[Chorus] (2x)');
    expect(get().groups.map((g) => g.name)).toEqual(['Verse 1', 'Coro', 'Verse 2']);
    expect(get().arrangement).toEqual([verse.id, chorus.id, verse2.id, chorus.id]);
    expect(presentationToText(get())).toBe('[Verse 1]\na\n\n[Coro]\nc\n\n[Verse 2]\nb\n\n[Coro]');
    // A header naming no group, renamed or not, is still left out.
    useStore.getState().setPresentationText(get().id, '[Verse 1]\na\n\n[Coro]\nc\n\n[Verse 2]\nb\n\n[Bridge]');
    expect(get().arrangement).toEqual([verse.id, chorus.id, verse2.id]);
  });

  it('keeps a group whose name has brackets of its own through a reflow', () => {
    for (const name of ['Chorus [Final]', '[Instrumental]', 'Coro] (2x']) {
      useStore.getState().clearAll();
      const get = make('[Verse 1]\na\n\n[Chorus]\nc');
      const chorus = get().groups[1];
      useStore.getState().updateGroup(get().id, chorus.id, { name });
      useStore.getState().setPresentationText(get().id, presentationToText(get()).replace('a', 'a changed'));
      expect(get().groups.map((g) => [g.id, g.name, g.slides.map((sl) => sl.text)])).toEqual([
        [get().groups[0].id, 'Verse 1', ['a changed']],
        [chorus.id, name, ['c']],
      ]);
    }
  });

  it('renames a group’s repeat above the groups left out, so the next reflow keeps it', () => {
    const get = make('[Verse 1]\nOne\n\n[Chorus]\nTwo\n\n[Tag]\nFour');
    const s = useStore.getState();
    const [v1, ch] = get().groups;
    s.updatePresentation(get().id, { arrangement: [v1.id, ch.id, v1.id, ch.id] });
    const before = get();
    const typed = presentationToText(before).replace('[Chorus]\nTwo', '[Coro]\nTwo');
    s.setPresentationText(get().id, typed);
    const next = renameRepeats(typed, renamedGroups(before, get())).text;
    s.setPresentationText(get().id, next.replace('One', 'One!'));
    expect(getSequence(get()).map((e) => e.group.name)).toEqual(['Verse 1', 'Coro', 'Verse 1', 'Coro']);
  });

  it('shows a laid-out slide’s words in Reflow, and keeps the slide through a reflow, moved or not', () => {
    // A ProPresenter slide kept as its boxes (several, or mixed formatting): its words are its picture's.
    const get = make('[Verse 1]\na\n\nb\n\n[Chorus]\nc');
    const s = useStore.getState();
    const boxed = get().groups[0].slides[1];
    const source = { picture: 'pic-1', text: 'Santo, santo\n\nHoly, holy', number: 2, model: 'model-1' };
    s.updateSlide(get().id, boxed.id, { text: '', source });
    const text = presentationToText(get());
    expect(text).toBe('[Verse 1]\na\n\nSanto, santo\nHoly, holy\n\n[Chorus]\nc');

    // Another slide changed: it's left as it was.
    s.setPresentationText(get().id, text.replace('a', 'a!'));
    expect(get().groups[0].slides[1]).toEqual({ ...boxed, text: '', source });

    // Its words changed: they wait in its text until its boxes have them (layOutWords).
    s.setPresentationText(get().id, presentationToText(get()).replace('Holy, holy', 'Holy, holy, holy'));
    expect(get().groups[0].slides[1]).toMatchObject({ id: boxed.id, text: 'Santo, santo\nHoly, holy, holy', source });
    expect(presentationToText(get())).toContain('Santo, santo\nHoly, holy, holy');
    // Put back as they were, they're its own again.
    s.setPresentationText(get().id, presentationToText(get()).replace('holy, holy', 'holy'));
    expect(get().groups[0].slides[1]).toMatchObject({ text: '', source });
    // Taken out, they stay: the slide isn't made blank.
    s.setPresentationText(get().id, presentationToText(get()).replace('Santo, santo\nHoly, holy', '(blank)'));
    expect(get().groups[0].slides[1]).toMatchObject({ id: boxed.id, text: '', source });

    // Moved into another group, and into a group typed in, it's the same slide.
    s.setPresentationText(get().id, '[Verse 1]\na!\n\n[Chorus]\nc\n\nSanto, santo\nHoly, holy');
    expect(get().groups[1].slides[1]).toMatchObject({ id: boxed.id, text: '', source });
    s.setPresentationText(get().id, '[Verse 1]\na!\n\n[Chorus]\nc\n\n[Bridge]\nSanto, santo\nHoly, holy');
    expect(get().groups[2].slides[0]).toMatchObject({ id: boxed.id, text: '', source });
  });

  it('keeps a blank slide’s media, or the slide it shows, when it’s moved to another group', () => {
    const get = make('[Verse 1]\na\n\n(blank)\n\n[Chorus]\nc\n\n(blank)');
    const s = useStore.getState();
    const [video, picture] = [get().groups[0].slides[1], get().groups[1].slides[1]];
    s.updateSlide(get().id, video.id, { media: 'video-1' });
    s.updateSlide(get().id, picture.id, { text: '', source: { picture: 'pic-2', text: '', number: 1, file: 'deck-1' } });
    s.setPresentationText(get().id, '[Verse 1]\na\n\n(blank)\n\n[Chorus]\nc\n\n[Bridge]\n(blank)');
    // The chorus's picture moved to a bridge typed in: it's the same slide there.
    expect(get().groups.map((g) => g.slides.map((sl) => sl.id))).toEqual([
      [get().groups[0].slides[0].id, video.id],
      [get().groups[1].slides[0].id],
      [picture.id],
    ]);
    expect(get().groups[2].slides[0].source?.picture).toBe('pic-2');
    // And the video, moved down to it.
    s.setPresentationText(get().id, '[Verse 1]\na\n\n[Chorus]\nc\n\n[Bridge]\n(blank)\n\n(blank)');
    expect(get().groups[2].slides.map((sl) => sl.id)).toEqual([picture.id, video.id]);
    expect(get().groups[2].slides[1].media).toBe('video-1');
  });

  it('keeps a PowerPoint slide pasted into a song through a reflow', () => {
    const get = make('[Verse 1]\na\n\nb');
    const s = useStore.getState();
    const target = get().groups[0].slides[1];
    s.updateSlide(get().id, target.id, { text: '', source: { picture: 'pic-1', text: 'Welcome', number: 3, file: 'deck-1' } });

    s.setPresentationText(get().id, presentationToText(get()).replace('a', 'a changed'));
    expect(get().groups[0].slides[0].text).toBe('a changed');
    expect(get().groups[0].slides[1]).toMatchObject({ id: target.id, source: { picture: 'pic-1', file: 'deck-1' } });
  });

  it('keeps two groups of the same name apart through a reflow', () => {
    const get = make('[Chorus]\na\n\n[Bridge]\nb');
    const s = useStore.getState();
    const [first, second] = get().groups;
    s.updateGroup(get().id, second.id, { name: 'Chorus' });
    s.updateSlide(get().id, second.slides[0].id, { background: { type: 'color', color: '#123456', color2: '#123456' } });
    const text = presentationToText(get());
    expect(text).toBe('[Chorus]\na\n\n[Chorus 2]\nb');

    s.setPresentationText(get().id, text.replace('\nb', '\nb changed'));
    const [a, b] = get().groups;
    expect(a).toMatchObject({ id: first.id, name: 'Chorus' });
    expect(a.slides[0].background).toBeUndefined();
    expect(b).toMatchObject({ id: second.id, name: 'Chorus' });
    expect(b.slides[0]).toMatchObject({ id: second.slides[0].id, text: 'b changed', background: { color: '#123456' } });
  });

  it('keeps an ungrouped slide’s group (no name) through a reflow', () => {
    const get = make('[Verse 1]\na\n\nb\n\nc');
    const s = useStore.getState();
    s.ungroup(get().id, get().groups[0].slides[1].id);
    const before = get().groups.map((g) => [g.id, g.name, g.slides.map((sl) => sl.text)]);
    expect(presentationToText(get())).toContain('[No Group]');
    s.setPresentationText(get().id, presentationToText(get()));
    expect(get().groups.map((g) => [g.id, g.name, g.slides.map((sl) => sl.text)])).toEqual(before);
  });

  it('says when the slides chosen (or a group) have different transitions', () => {
    const get = make('[Verse 1]\na\n\nb\n\nc');
    const s = useStore.getState();
    const [a, b, c] = get().groups[0].slides;
    const push = { kind: 'push', ms: 500, direction: 'left' } as const;
    s.setTransition(get().id, { slideIds: [a.id, b.id] }, push);
    expect(get().groups[0].slides.map((sl) => !!sl.transition)).toEqual([true, true, false]);
    const state = (scope: Parameters<typeof s.setTransition>[1]) =>
      transitionState(useStore.getState(), { presentationId: get().id, scope });
    expect(state({ slideIds: [a.id, b.id] })).toMatchObject({ value: push, mixed: false, title: 'Transition · 2 Slides' });
    expect(state({ slideIds: [b.id, c.id] })).toMatchObject({ value: undefined, mixed: true });
    expect(state({ groupId: get().groups[0].id })).toMatchObject({ value: undefined, mixed: true });
  });

  it('adds, duplicates and deletes slides', () => {
    const get = make('[Verse 1]\na\n\n[Chorus]\nc');
    const s = useStore.getState();
    const first = get().groups[0].slides[0];
    const added = s.addSlide(get().id, first.id)!;
    expect(get().groups[0].slides.map((sl) => sl.id)).toEqual([first.id, added]);
    // A new slide opens with its text box selected (its eight handles showing); one with words doesn't.
    s.openEditor(added);
    expect(useStore.getState().editTextSelected).toBe(true);
    s.openEditor(first.id);
    expect(useStore.getState().editTextSelected).toBe(false);
    const copy = s.duplicateSlide(get().id, first.id)!;
    expect(get().groups[0].slides[1]).toMatchObject({ id: copy, text: 'a' });

    // Deleting a group's last slide removes the group from the arrangement too.
    s.deleteSlide(get().id, get().groups[1].slides[0].id);
    expect(get().groups.map((g) => g.name)).toEqual(['Verse 1']);
    expect(get().arrangement).toHaveLength(1);
  });

  it('gives a new slide the Text Style of the slide it follows', () => {
    const get = make('[Verse 1]\na\n\nb\n\n[Chorus]\nc');
    const s = useStore.getState();
    const [a, b] = get().groups[0].slides;
    const chorus = get().groups[1].slides[0];
    s.updateSlide(get().id, a.id, { style: { fontFamily: 'Impact', fontSize: 120 } });
    s.updateSlide(get().id, chorus.id, { style: { fontFamily: 'Copperplate', color: '#ffcc00' } });
    const afterA = s.addSlide(get().id, a.id)!;
    const afterB = s.addSlide(get().id, b.id)!;
    // The bottom + adds after the last slide.
    const atEnd = s.addSlide(get().id, chorus.id)!;
    const styleOf = (id: string) =>
      get()
        .groups.flatMap((g) => g.slides)
        .find((sl) => sl.id === id)?.style;
    expect(styleOf(afterA)).toEqual({ fontFamily: 'Impact', fontSize: 120 });
    expect(styleOf(afterB)).toBeUndefined();
    expect(styleOf(atEnd)).toEqual({ fontFamily: 'Copperplate', color: '#ffcc00' });
    // Its own copy: changing one doesn't change the other.
    expect(styleOf(atEnd)).not.toBe(styleOf(chorus.id));
  });

  it('applies the active slide’s Text Style to all slides, and resets a slide to the theme', () => {
    const get = make('[Verse 1]\na\n\nb\n\n[Chorus]\nc');
    const s = useStore.getState();
    const [a, b] = get().groups[0].slides;
    const c = get().groups[1].slides[0];
    s.updatePresentation(get().id, { style: { fontFamily: 'Impact', color: '#ff0000' } });
    s.updateSlide(get().id, a.id, { style: { fontSize: 140 } });
    s.updateSlide(get().id, c.id, { style: { fontFamily: 'Copperplate', color: '#ffffff' } });
    // From the chorus: every slide now looks like it.
    s.applyStyleToAll(get().id, c.id);
    expect(get().style).toEqual({ fontFamily: 'Copperplate', color: '#ffffff' });
    expect(
      get()
        .groups.flatMap((g) => g.slides)
        .map((sl) => sl.style),
    ).toEqual([undefined, undefined, undefined]);
    // A slide with no style of its own applies the presentation's (still clickable, nothing lost).
    s.applyStyleToAll(get().id, b.id);
    expect(get().style).toEqual({ fontFamily: 'Copperplate', color: '#ffffff' });
    // Reset to Theme: this slide looks as the theme does, the others keep the presentation's style.
    const theme = resolveTheme(useStore.getState(), get());
    s.resetSlideStyle(get().id, b.id, theme);
    const look = applyStyles(theme, get().style, get().groups[0].slides[1].style);
    expect([look.fontFamily, look.color]).toEqual([theme.fontFamily, theme.color]);
    expect(applyStyles(theme, get().style, get().groups[0].slides[0].style).fontFamily).toBe('Copperplate');
    // With no presentation style, it just drops the slide's own.
    s.updatePresentation(get().id, { style: undefined });
    s.resetSlideStyle(get().id, b.id, theme);
    expect(get().groups[0].slides[1].style).toBeUndefined();
  });

  it('starts a group when adding to an empty presentation', () => {
    const get = make('');
    const id = useStore.getState().addSlide(get().id);
    expect(get().groups[0].slides[0].id).toBe(id);
    expect(getSequence(get())).toHaveLength(1);
  });
});

describe('output frame', () => {
  beforeEach(() => useStore.getState().clearAll());

  it('applies presentation then slide formatting, and slide backgrounds', () => {
    const get = make('[V]\na\n\nb');
    const s = useStore.getState();
    s.updatePresentation(get().id, { style: { color: '#111111', fontSize: 50 }, transition: { kind: 'cut', ms: 0 } });
    s.updateSlide(get().id, get().groups[0].slides[1].id, {
      style: { color: '#222222' },
      background: { type: 'color', color: '#333333', color2: '#333333' },
    });
    s.goLive(get().id, 1);
    const frame = buildFrame(useStore.getState());
    expect(frame.slide?.theme).toMatchObject({ color: '#222222', fontSize: 50 });
    expect(frame.background).toMatchObject({ kind: 'color', color: '#333333' });
    expect(frame.transition).toEqual({ kind: 'cut', ms: 0 });
  });

  it('shows the copyright line on the first and last slides only', () => {
    const get = make('[V]\na\n\nb\n\nc');
    const s = useStore.getState();
    s.updatePresentation(get().id, { showCopyright: true, author: 'Writer', ccli: '123' });
    s.goLive(get().id, 0);
    expect(buildFrame(useStore.getState()).slide?.footer).toContain('CCLI Song # 123');
    s.goLive(get().id, 1);
    expect(buildFrame(useStore.getState()).slide?.footer).toBeUndefined();
    s.goLive(get().id, 2);
    expect(buildFrame(useStore.getState()).slide?.footer).toBeDefined();
  });

  it('restarts and pauses live video through the frame', () => {
    const s = useStore.getState();
    s.setLiveMedia('vid');
    const before = buildFrame(useStore.getState()).background!;
    s.setMediaPaused(true);
    expect(buildFrame(useStore.getState()).background).toMatchObject({ paused: true, key: before.key });
    s.restartMedia();
    const after = buildFrame(useStore.getState()).background!;
    expect(after.key).not.toBe(before.key);
    expect(after).toMatchObject({ paused: false });
  });
});

describe('the editors’ rulers', () => {
  it('count from the slide’s edge, in 50s, saying the 500s', () => {
    // The slide starts 236 px along the ruler, at half its size: 8 marks before it, from just past the ruler's own corner.
    const ticks = rulerTicks(RULER + 216, 1000, 0.5, 50, 500);
    expect(ticks[0]).toEqual({ pos: RULER + 16, v: -400, label: false });
    expect(ticks.find((t) => t.v === 0)).toEqual({ pos: RULER + 216, v: 0, label: true });
    expect(ticks.filter((t) => t.label).map((t) => t.v)).toEqual([0, 500, 1000, 1500]);
  });

  it('say 0, never -0, in a window so large that they start there', () => {
    // Just less than one mark before the slide: rounding up gives -0.
    const [first] = rulerTicks(RULER + 36, 2000, 0.725, 50, 500);
    expect(first).toEqual({ pos: RULER + 36, v: 0, label: true });
    expect(first.v.toLocaleString()).toBe('0');
  });
});

describe('helpers', () => {
  it('leaves the theme object alone when nothing overrides it', () => {
    const t = defaultThemes[0];
    expect(applyStyles(t, undefined, {})).toBe(t);
    expect(applyStyles(t, { color: '#000000' })).not.toBe(t);
  });

  it('builds a copyright line', () => {
    const line = copyrightLine(
      {
        id: 'p',
        title: 'Song',
        author: 'A',
        year: '2020',
        publisher: 'Pub',
        ccli: '9',
        category: 'song',
        groups: [],
        arrangement: [],
        updatedAt: 0,
      },
      {
        transition: { kind: 'cut', ms: 0 },
        advanceAcrossItems: true,
        defaultThemeId: '',
        gridSize: 0,
        slideView: 'grid',
        ccliLicense: '42',
      },
    );
    expect(line).toBe('Song — A · © 2020 Pub · CCLI Song # 9 · CCLI License # 42');
  });

  it('moves and resizes text boxes within the canvas', () => {
    const start = { top: 10, right: 10, bottom: 10, left: 10 };
    expect(adjustInset(start, 'move', 5, -20)).toEqual({ top: 0, right: 5, bottom: 20, left: 15 });
    expect(adjustInset(start, 'se', -30, 200)).toEqual({ top: 10, right: 40, bottom: 0, left: 10 });
    // Center: the same size, in the middle of the slide.
    expect(centerInset({ top: 10, right: 30, bottom: 50, left: 10 })).toEqual({ top: 30, right: 20, bottom: 30, left: 20 });
    expect(centerInset({ top: 10, right: 30, bottom: 50, left: 10 }, 'x')).toEqual({ top: 10, right: 20, bottom: 50, left: 20 });
    // Never collapses below the minimum size.
    expect(adjustInset(start, 'w', 500, 0).left).toBe(87);
    // 1 px nudges add up to whole pixels (192 px from the left, then 100 nudges right).
    let nudged = start;
    for (let i = 0; i < 100; i++) nudged = adjustInset(nudged, 'move', 100 / 1920, 0);
    expect(Math.round((nudged.left / 100) * 1920)).toBe(292);
    // A box past the right edge (set with Position) nudges either way without jumping back in, but no further out.
    const over = { top: 10, right: -15, bottom: 10, left: 50 };
    expect(adjustInset(over, 'move', 0.05, 0)).toEqual({ top: 10, right: -15, bottom: 10, left: 50 });
    expect(adjustInset(over, 'move', -1, 0)).toEqual({ top: 10, right: -14, bottom: 10, left: 49 });
    expect(adjustInset(over, 'e', -1, 0).right).toBe(-14);
    expect(adjustInset(over, 'e', 1, 0).right).toBe(-15);
    expect(adjustInset(over, 'e', -2, 0).right).toBe(-13);
  });
});
