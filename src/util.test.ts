import { describe, expect, it } from 'vitest';
import {
  byName,
  composed,
  count,
  diskFileName,
  fileTitle,
  foldText,
  isComposing,
  localDay,
  newlines,
  shortcutKey,
  typesCharacter,
  windowsSafeName,
  typedNumber,
} from './util';

describe('text as a search sees it', () => {
  it('is its words, without capitals, accents or punctuation', () => {
    expect(foldText('¡Santo, santo,\n “SANTO” — es el Señor!')).toBe('santo santo\nsanto es el senor');
    expect(foldText('  Here’s my heart… (x2)  ')).toBe('heres my heart x2');
    expect(foldText('10,000 – 3:16, 17')).toBe('1000031617');
    expect(foldText('Ale\u00adlu\u200bya')).toBe('aleluya');
    expect(foldText('…')).toBe('');
  });

  it('keeps each line, empty or not', () => {
    expect(foldText('Uno,\n\n—\n dos.').split('\n')).toEqual(['uno', '', '', 'dos']);
  });

  it('keeps the letters of other alphabets', () => {
    expect(foldText('Свят, свят!')).toBe('свят свят');
    expect(foldText('거룩, 거룩').normalize('NFC')).toBe('거룩 거룩');
    expect(foldText('「聖なる」、聖なる')).toBe('聖なる 聖なる');
  });
});

describe('names and counts', () => {
  it('lists names as a person would: numbers by value, letter case aside', () => {
    expect(['Psalm 100', 'psalm 23', 'John 10:10', 'John 3:16', 'Amazing Grace'].sort(byName)).toEqual([
      'Amazing Grace',
      'John 3:16',
      'John 10:10',
      'psalm 23',
      'Psalm 100',
    ]);
  });
  it('counts one or several', () => {
    expect([count(1, 'slide'), count(0, 'slide'), count(3, 'slide')]).toEqual(['1 slide', '0 slides', '3 slides']);
  });
});

describe('accents', () => {
  it('are one character with their letter, however a Mac or a PDF wrote them', () => {
    const loose = 'Cancio\u0301n del nin\u0303o, A\u030angstro\u0308m; \u1112\u1161\u11ab\u1100\u1173\u11af; \u304b\u3099';
    expect(composed(loose)).toBe('Canción del niño, Ångström; 한글; が');
    expect(newlines('Dios\u2028Sen\u0303or')).toBe('Dios\nSeñor');
    expect(fileTitle('Alabare\u0301.v2.txt')).toBe('Alabaré.v2');
    // With no letter of its own (Guaraní's g̃), it stays with it; so do old forms of Chinese characters, and an accent alone.
    for (const same of ['g\u0303uahe\u0303'.replace('e\u0303', 'ẽ'), '\ufa19', ' \u0301', '🎵']) expect(composed(same)).toBe(same);
  });
});

describe('characters that show nothing', () => {
  it('don’t keep an empty line from being empty, nor a heading from being one', () => {
    for (const unseen of ['\u200b', '\ufeff', '\u2800', '\u3164', ' \u200b ', '\u200b\u200b', '\u200d', '\u2060', '\u200e'])
      expect(newlines(`Verse 1\nWords\n${unseen}\nChorus`), JSON.stringify(unseen)).toBe('Verse 1\nWords\n\nChorus');
    expect(newlines('\u200bChorus\u200b\nAma\u200bzing')).toBe('Chorus\nAmazing');
  });
  it('stay where they mean something', () => {
    // A family emoji, a heart drawn as an emoji, Persian, and Khmer's places for a line to break.
    for (const same of ['👨\u200d👩\u200d👧', '❤\ufe0f', 'می\u200cخواهم', 'ខ្ញុំ\u200bស្រឡាញ់', 'a  \n b'])
      expect(newlines(same)).toBe(same);
  });
});

describe('numbers typed in a field', () => {
  it('take a comma for the decimal point, as a Spanish keyboard has it', () => {
    expect(['1,5', '1.5', '0,8', ',9', '96 px', '75%', '-2,25'].map(typedNumber)).toEqual([1.5, 1.5, 0.8, 0.9, 96, 75, -2.25]);
    expect(typedNumber('')).toBeNaN();
  });
});

describe('dates', () => {
  it('names the day as it is here, not in London', () => {
    // Late in the evening here: London may already be on the next day.
    expect(localDay(new Date(2026, 11, 16, 23, 30))).toBe('2026-12-16');
    expect(localDay(new Date(2026, 0, 5, 0, 15))).toBe('2026-01-05');
  });
});

describe('AltGr', () => {
  const press = (key: string, mods: { meta?: boolean } = {}) =>
    typesCharacter({ key, ctrlKey: !mods.meta, altKey: true, metaKey: !!mods.meta });

  it('is typing when Ctrl+Alt makes a character other than a plain letter or digit', () => {
    expect(press('|')).toBe(true);
    expect(press('@')).toBe(true);
    expect(press('€')).toBe(true);
    expect(press('ł')).toBe(true);
    expect(press('Dead')).toBe(true);
  });

  it('is a shortcut when the key is a plain letter or digit, or with ⌘ on a Mac', () => {
    expect(press('c')).toBe(false);
    expect(press('V')).toBe(false);
    expect(press('1')).toBe(false);
    expect(press('¡', { meta: true })).toBe(false);
    expect(typesCharacter({ key: '|', ctrlKey: true, altKey: false, metaKey: false })).toBe(false);
  });
});

describe('shortcut keys', () => {
  it('go by the letter typed, not by where the key is', () => {
    // German: Z and Y have changed places. French: Q is at A, W at Z.
    expect(shortcutKey({ key: 'z', code: 'KeyY' })).toBe('KeyZ');
    expect(shortcutKey({ key: 'Y', code: 'KeyZ' })).toBe('KeyY');
    expect(shortcutKey({ key: 'q', code: 'KeyA' })).toBe('KeyQ');
    expect(shortcutKey({ key: 'm', code: 'Semicolon' })).toBe('KeyM');
    // Dvorak: "," is where an American keyboard has W, and S is at its semicolon.
    expect(shortcutKey({ key: ',', code: 'KeyW' })).toBe('');
    expect(shortcutKey({ key: 's', code: 'Semicolon' })).toBe('KeyS');
  });

  it('go by the place when the key types no Latin letter', () => {
    expect(shortcutKey({ key: 'я', code: 'KeyZ' })).toBe('KeyZ');
    expect(shortcutKey({ key: 'ζ', code: 'KeyZ' })).toBe('KeyZ');
    expect(shortcutKey({ key: 'ç', code: 'KeyC', altKey: true })).toBe('KeyC');
    expect(shortcutKey({ key: '@', code: 'KeyL', altKey: true })).toBe('KeyL');
    expect(shortcutKey({ key: 'Dead', code: 'KeyE', altKey: true })).toBe('KeyE');
    // Digits (typed with Shift on a French keyboard) and the other keys.
    expect(shortcutKey({ key: '&', code: 'Digit1' })).toBe('Digit1');
    expect(shortcutKey({ key: 'ArrowLeft', code: 'ArrowLeft' })).toBe('ArrowLeft');
    expect(shortcutKey({ code: 'KeyS' })).toBe('KeyS');
  });
});

describe('typing with an input method', () => {
  it('keeps the keys that choose a word, on Windows and in the Mac’s web view', () => {
    expect(isComposing({ isComposing: true, keyCode: 13 })).toBe(true);
    // WebKit has already ended the word by then: only the key code says the Return was for it.
    expect(isComposing({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(isComposing({ isComposing: false, keyCode: 13 })).toBe(false);
  });
});

describe('names media files are saved under', () => {
  it('are their own, without what a disk refuses', () => {
    expect(diskFileName('Walk In.mp4')).toBe('Walk In.mp4');
    expect(diskFileName(' .Intro: part 1/2 .mov')).toBe('Intro- part 1-2 .mov');
    expect(diskFileName('nul.mp4')).toBe('nul_.mp4');
    expect(diskFileName('...')).toBe('Untitled');
  });

  it('keep the extension when they’re too long', () => {
    const name = diskFileName(`${'Приветствие '.repeat(30)}.mp4`);
    expect(name.endsWith('.mp4')).toBe(true);
    expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(204);
  });
});

describe('file names Windows can save', () => {
  it('adds "_" to the names Windows keeps for devices, with or without an extension', () => {
    expect(windowsSafeName('CON')).toBe('CON_');
    expect(windowsSafeName('nul.mp4')).toBe('nul_.mp4');
    expect(windowsSafeName('Com1.lumen')).toBe('Com1_.lumen');
    expect(windowsSafeName('LPT9')).toBe('LPT9_');
  });

  it('drops dots and spaces at the end, and leaves other names alone', () => {
    expect(windowsSafeName('Worship. ')).toBe('Worship');
    expect(windowsSafeName('Con Todo')).toBe('Con Todo');
    expect(windowsSafeName('Console.mp4')).toBe('Console.mp4');
    expect(windowsSafeName('Auxilio')).toBe('Auxilio');
    expect(windowsSafeName('...')).toBe('');
  });
});
