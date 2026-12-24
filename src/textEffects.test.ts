import { describe, expect, it } from 'vitest';
import { rememberedFit, scaledSize } from './components/Canvas';
import { buildFrame } from './frame';
import { textStyleOf } from './slideOps';
import { useStore } from './store';
import { capitalizationOf, caseRuns, linkedText, listMarker, shadowOf, shapeText, textShadowCss, ticks, withOpacity } from './textEffects';
import { defaultThemes } from './seed';
import { applyStyles, resolveTheme } from './theme';

const run = (text: string) => ({ text, b: false, i: false, u: false });

describe('Text tab settings', () => {
  it('cases words as Capitalization says, across runs', () => {
    expect(caseRuns([run('amazing gr'), run('ace (how) sweet')], 'title').map((r) => r.text)).toEqual(['Amazing Gr', 'ace (How) Sweet']);
    // As the screens do: a word starts after a dash, a hyphen or an ellipsis too, but not after an apostrophe.
    const title = (text: string) => caseRuns([run(text)], 'title')[0].text;
    expect(title('well-known')).toBe('Well-Known');
    expect(title('santo…santo, dios—mi rey')).toBe('Santo…Santo, Dios—Mi Rey');
    expect(title('¿quién como tú? don’t “stop” 2nd')).toBe('¿Quién Como Tú? Don’t “Stop” 2nd');
    expect(caseRuns([run('po'), run('der, a'), run('mor')], 'title').map((r) => r.text)).toEqual(['Po', 'der, A', 'mor']);
    expect(caseRuns([run('Grace')], 'upper')[0].text).toBe('GRACE');
    expect(caseRuns([run('Grace')], 'lower')[0].text).toBe('grace');
    expect(caseRuns([run('Grace')], 'smallCaps')[0].text).toBe('Grace');
    // Themes from before Capitalization keep their All Caps.
    expect(capitalizationOf({ uppercase: true })).toBe('upper');
    expect(capitalizationOf({ uppercase: true, capitalization: 'title' })).toBe('title');
  });

  it('takes line returns out, or replaces them, and makes lists', () => {
    const text = 'Amazing grace\n  how <b>sweet</b>\n\nthe sound';
    expect(shapeText(text, {})).toBe(text);
    expect(shapeText(text, { lineTransform: 'remove' })).toBe('Amazing grace how <b>sweet</b> the sound');
    expect(shapeText(text, { lineTransform: 'replace', lineDelimiter: ' / ' })).toBe('Amazing grace / how <b>sweet</b> / the sound');
    expect(shapeText('a\n\nb\nc', { list: true, listStyle: 'number' })).toBe('1. a\n\n2. b\n3. c');
    expect(shapeText('a\nb', { list: true })).toBe('• a\n• b');
    expect([1, 4, 9, 14].map((n) => listMarker('roman', n))).toEqual(['I.', 'IV.', 'IX.', 'XIV.']);
    expect([1, 26, 27].map((n) => listMarker('upperLetter', n))).toEqual(['A.', 'Z.', 'AA.']);
  });

  it('casts the shadow at its angle, offset, blur and opacity', () => {
    expect(shadowOf({ shadow: false })).toBeNull();
    // 315°: down and to the right.
    expect(
      shadowOf({ shadow: true, shadowAngle: 315, shadowOffset: 10, shadowBlur: 20, shadowColor: '#ff0000', shadowOpacity: 0.5 }),
    ).toEqual({
      x: 7.07,
      y: 7.07,
      blur: 20,
      color: 'rgba(255, 0, 0, 0.5)',
    });
    // Unset: straight down, as Lumen's shadow always was.
    expect(textShadowCss({ shadow: true })).toBe('0px 4px 12px rgba(0, 0, 0, 0.75)');
    expect(withOpacity('#abc', 1)).toBe('rgba(170, 187, 204, 1)');
  });

  it('copies the new settings with Copy Style, as they look', () => {
    const style = textStyleOf({ ...defaultThemes[0], uppercase: true, shadowAngle: 315, linked: true, linkedTo: 'clock' });
    expect(style).toMatchObject({ capitalization: 'upper', shadowAngle: 315, shadowOffset: 4, scaling: 'down', list: false });
    // Linked Text is what the box shows, not how it looks.
    expect(style).not.toHaveProperty('linked');
    // Settings left at their defaults are copied as they look, so pasting doesn't keep the target's.
    expect(style).toMatchObject({
      linesColor: '#000000',
      linesOpacity: 0.6,
      scrollDirection: 'left',
      listStyle: 'bullet',
      lineDelimiter: ' • ',
    });
  });

  it("puts the Text tab settings back with Reset to Theme, over the presentation's", () => {
    const s = useStore.getState();
    const p = Object.values(s.presentations).find((x) => x.title === 'Amazing Grace')!;
    const slide = p.groups[0].slides[0];
    s.updatePresentation(p.id, { style: { underline: true, list: true, linked: true, shadowAngle: 45 } });
    const base = resolveTheme(useStore.getState(), p);
    s.resetSlideStyle(p.id, slide.id, base);
    const q = useStore.getState().presentations[p.id];
    const shown = applyStyles(base, q.style, q.groups[0].slides[0].style);
    expect(shown).toMatchObject({ underline: false, list: false, linked: false, shadowAngle: 270 });
    s.updatePresentation(p.id, { style: undefined });
    s.updateSlide(p.id, slide.id, { style: undefined });
  });

  it('shows what a linked text box is linked to on the screens', () => {
    expect(linkedText('clock', { title: 'T', group: 'G', next: 'N' })).toBe('{clock}');
    expect(linkedText('group', { title: 'T', group: 'Chorus', next: 'N' })).toBe('Chorus');
    expect(ticks({ linked: true }, '{countdown}')).toBe(true);
    // A slide's own words that look like a token don't tick unless the box is linked.
    expect(ticks({}, '{clock}')).toBe(false);

    const s = useStore.getState();
    const p = Object.values(s.presentations).find((x) => x.title === 'Amazing Grace')!;
    const [first, second] = p.groups[0].slides;
    s.updateSlide(p.id, first.id, { style: { linked: true, linkedTo: 'next' } });
    s.goLive(p.id, 0);
    expect(buildFrame(useStore.getState()).slide?.text).toBe(second.text);
    s.updateSlide(p.id, first.id, { style: { linked: true, linkedTo: 'title' } });
    expect(buildFrame(useStore.getState()).slide?.text).toBe('Amazing Grace');
    // The stage's Current Slide shows it as the audience sees it.
    expect(buildFrame(useStore.getState()).stage.currentSlide?.text).toBe('Amazing Grace');
    s.updateSlide(p.id, first.id, { style: undefined });
    expect(buildFrame(useStore.getState()).slide?.text).toBe(first.text);
    s.clearAll();
  });
});

describe('the text box', () => {
  it('cuts off only text that scrolls or is kept at its size', async () => {
    const { slideBoxStyle } = await import('./components/Canvas');
    const theme = { ...defaultThemes[0], lineHeight: 0.9, verticalAlign: 'bottom' as const };
    // Fitted text's descenders reach past its lines, and stay whole.
    expect(slideBoxStyle(theme).overflow).toBe('visible');
    expect(slideBoxStyle({ ...theme, scaling: 'fit' }).overflow).toBe('visible');
    expect(slideBoxStyle({ ...theme, scaling: 'none' }).overflow).toBe('hidden');
    expect(slideBoxStyle({ ...theme, scaling: 'up' }).overflow).toBe('hidden');
    expect(slideBoxStyle({ ...theme, scrolling: true }, true).overflow).toBe('hidden');
  });
});

describe('fitting text to its box', () => {
  /** A text with room up to a size, counting how often it's measured. */
  const text = (key: string, most: number) => {
    const asked: number[] = [];
    const fits = () => rememberedFit(key, (px) => (asked.push(px), px <= most));
    return { asked, size: (set: number, scaling: Parameters<typeof scaledSize>[1] = 'down') => scaledSize(set, scaling, fits()) };
  };

  it('shows text at its size, or the largest that fits as its Scaling has it', () => {
    const { size } = text('scaling', 126);
    expect([60, 126, 127, 300].map((px) => size(px))).toEqual([60, 126, 126, 126]);
    expect([60, 126, 300].map((px) => size(px, 'up'))).toEqual([126, 126, 300]);
    expect([60, 126, 300].map((px) => size(px, 'fit'))).toEqual([126, 126, 126]);
    expect([60, 300].map((px) => size(px, 'none'))).toEqual([60, 300]);
  });

  it('measures a text once at each new size, and not again past what fits or on the way back', () => {
    const { asked, size } = text('steps', 126);
    size(96);
    for (let px = 97; px <= 200; px++) expect(size(px)).toBe(Math.min(px, 126));
    expect(asked).toEqual(Array.from({ length: 32 }, (_, i) => 96 + i));
    for (let px = 199; px >= 40; px--) expect(size(px)).toBe(Math.min(px, 126));
    expect(asked).toHaveLength(32);
  });

  it('forgets a measurement that couldn’t be made: the text is hidden', () => {
    expect(rememberedFit('hidden', () => null)(300)).toBe(false);
    const { asked, size } = text('hidden', 500);
    expect(size(300)).toBe(300);
    expect(asked).toEqual([300]);
  });
});
