import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bolder,
  editorHistoryState,
  editorStep,
  normalizeRich,
  oneStep,
  parseRich,
  plainText,
  recordStep,
  richToHtml,
  toTagged,
  trackEditor,
} from './richText';
import { wrapRuns } from './slideImages';
import { slideWords } from './slideshows';

describe('bold, italic and underlined words', () => {
  it('are runs of the text, by their tags', () => {
    expect(parseRich('Amazing <b>grace</b>, how <i>sweet</i> the <u>sound</u>')).toEqual([
      { text: 'Amazing ', b: false, i: false, u: false },
      { text: 'grace', b: true, i: false, u: false },
      { text: ', how ', b: false, i: false, u: false },
      { text: 'sweet', b: false, i: true, u: false },
      { text: ' the ', b: false, i: false, u: false },
      { text: 'sound', b: false, i: false, u: true },
    ]);
    expect(parseRich('<b><i>both</i></b>')).toEqual([{ text: 'both', b: true, i: true, u: false }]);
    // Left open, a tag runs to the end; a stray closing tag does nothing.
    expect(parseRich('a <B>b\nc')).toEqual([
      { text: 'a ', b: false, i: false, u: false },
      { text: 'b\nc', b: true, i: false, u: false },
    ]);
    expect(parseRich('x</u>y')).toEqual([{ text: 'xy', b: false, i: false, u: false }]);
    // Other angle brackets are words.
    expect(parseRich('1 < 2 <br>')).toEqual([{ text: '1 < 2 <br>', b: false, i: false, u: false }]);
  });

  it('come out of the text where it is shown plain', () => {
    expect(plainText('Amazing <b>grace</b>\n<i><u>how</u></i> sweet')).toBe('Amazing grace\nhow sweet');
    expect(slideWords({ text: 'He <b>is</b> risen' })).toBe('He is risen');
  });

  it('go back into tags, tidied, one line at a time', () => {
    const runs = parseRich('<b>one</b><b> two</b> three');
    expect(toTagged(runs)).toBe('<b>one two</b> three');
    expect(toTagged([{ text: 'a\nb', b: true, i: false, u: true }])).toBe('<b><u>a</u></b>\n<b><u>b</u></b>');
    expect(normalizeRich('<b>open')).toBe('<b>open</b>');
    expect(normalizeRich('plain <i></i>words')).toBe('plain words');
    expect(toTagged(parseRich(toTagged(parseRich('x <b>y <i>z</i></b>'))))).toBe('x <b>y </b><b><i>z</i></b>');
  });

  it('go into a text editor as elements, with the words escaped', () => {
    expect(richToHtml('a <b>&</b>\n<u>1 < 2</u>')).toBe('a <b>&amp;</b><br><u>1 &lt; 2</u>');
  });

  it('are made bolder as CSS does', () => {
    expect([bolder(300), bolder(400), bolder(600), bolder(900)]).toEqual([400, 700, 900, 900]);
  });

  it('wrap with the words, keeping each one’s formatting', () => {
    const measure = (r: { text: string; b: boolean }) => r.text.length * (r.b ? 12 : 10);
    const lines = wrapRuns(parseRich('Amazing <b>grace how</b> sweet'), 130, measure);
    expect(lines.map((l) => l.map((r) => `${r.b ? '*' : ''}${r.text}`).join('|'))).toEqual(['Amazing', '*grace|* |*how', 'sweet']);
    expect(wrapRuns(parseRich('one\n\n<u>two</u>'), 100, measure).map((l) => l.map((r) => r.text).join(''))).toEqual(['one', '', 'two']);
  });
});

describe('a slide text editor’s own Undo', () => {
  /** A stand-in for the editor, with what the browser tells it before each change it makes. */
  const editing = (html: string) => {
    let heard: (e: object) => void = () => {};
    class Editor {
      innerHTML = html;
      addEventListener(_type: string, fn: (e: object) => void) {
        heard = fn;
      }
      dispatchEvent() {}
    }
    vi.stubGlobal('HTMLElement', Editor);
    const el = new Editor() as unknown as HTMLElement;
    vi.stubGlobal('document', { activeElement: el });
    trackEditor(el, null);
    const tell = (inputType: string) => heard({ currentTarget: el, inputType, preventDefault() {} });
    const change = (inputType: string, html: string) => {
      tell(inputType);
      el.innerHTML = html;
    };
    const step = (command: 'undo' | 'redo') => {
      vi.advanceTimersByTime(5000);
      editorStep(el, command);
      return el.innerHTML;
    };
    return { el, tell, change, step };
  };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('Event', class {});
    vi.stubGlobal('window', { getSelection: () => null });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('takes back what Lumen does to the words in one step, whether or not the browser tells of it as typing', () => {
    for (const told of [true, false]) {
      const { el, tell, change, step } = editing('a');
      change('insertText', 'ab');
      oneStep(el, () => {
        if (told) tell('insertText');
        el.innerHTML = 'ab pasted';
      });
      change('insertText', 'ab pasted c');
      expect([step('undo'), step('undo'), step('undo')]).toEqual(['ab pasted', 'ab', 'a']);
      expect(editorHistoryState()).toEqual({ undo: null, redo: 'Typing' });
      expect([step('redo'), step('redo'), step('redo')]).toEqual(['ab', 'ab pasted', 'ab pasted c']);
    }
  });

  it('is one step for a size’s arrow held down, for words dragged elsewhere, and for letters with their accents', () => {
    const { el, change, step } = editing('a');
    for (const size of [41, 42, 43]) {
      recordStep(el, 'size');
      el.innerHTML = `a at ${size}`;
      vi.advanceTimersByTime(100);
    }
    change('deleteByDrag', '');
    change('insertFromDrop', 'moved');
    change('insertText', 'moved Se');
    change('insertCompositionText', 'moved Se˜');
    change('deleteCompositionText', 'moved Se');
    change('insertFromComposition', 'moved Señ');
    change('insertText', 'moved Señor');
    expect([step('undo'), step('undo'), step('undo')]).toEqual(['moved', 'a at 43', 'a']);
    expect(editorHistoryState()?.undo).toBeNull();
  });

  it('has no step for what changes nothing', () => {
    const { el, change, step } = editing('a');
    change('insertText', 'ab');
    step('undo');
    // Bold with nothing selected is for what's typed next: there's nothing to take back, and Redo still has its step.
    oneStep(el, () => {});
    expect(editorHistoryState()).toEqual({ undo: null, redo: 'Typing' });
  });

  it('takes the place of the browser’s, once for each press', () => {
    const { el, tell, change } = editing('a');
    change('insertText', 'ab');
    vi.advanceTimersByTime(5000);
    change('insertText', 'abc');
    vi.advanceTimersByTime(5000);
    // The key and the menu's item, from one press.
    editorStep(el, 'undo', 'key');
    tell('historyUndo');
    expect(el.innerHTML).toBe('ab');
    vi.advanceTimersByTime(5000);
    tell('historyUndo');
    expect(el.innerHTML).toBe('a');
  });
});
