import { describe, expect, it } from 'vitest';
import {
  getSequence,
  parseLyrics,
  presentationToText,
  readLyrics,
  renamedGroups,
  renameRepeats,
  slidesEvery,
  songsIn,
  songTitle,
  withNewlines,
} from './lyrics';
import type { Presentation } from './types';

const make = (text: string): Presentation => ({ id: 'p', title: 'T', category: 'song', updatedAt: 0, ...parseLyrics(text) });

describe('parseLyrics', () => {
  it('splits groups on headers and slides on blank lines', () => {
    const { groups } = parseLyrics('[Verse 1]\na\nb\n\nc\n\n[Chorus]\nd');
    expect(groups.map((g) => g.name)).toEqual(['Verse 1', 'Chorus']);
    expect(groups[0].slides.map((s) => s.text)).toEqual(['a\nb', 'c']);
    expect(groups[1].slides.map((s) => s.text)).toEqual(['d']);
  });

  it('takes every kind of line break for one: Windows’s, a Mac app’s soft return, PowerPoint’s', () => {
    for (const br of ['\n', '\r\n', '\r', '\u2028', '\u2029', '\u000b']) {
      const text = ['Verse 1', 'Lanterns low', 'harbor lights', '', 'Two', '', 'Chorus', 'Sing'].join(br);
      const { groups } = parseLyrics(readLyrics(text).text);
      expect(groups.map((g) => [g.name, ...g.slides.map((sl) => sl.text)])).toEqual([
        ['Verse 1', 'Lanterns low\nharbor lights', 'Two'],
        ['Chorus', 'Sing'],
      ]);
      expect(slidesEvery(['a', 'b', 'c'].join(br), 2)).toBe('a\nb\n\nc');
    }
  });

  it('puts right a song from before it did, and leaves one with none to put right as it is', () => {
    const song = make('[Verse 1]\na\n~ caption\n> note\n\nb');
    expect(withNewlines(song)).toBe(song);
    const soft = structuredClone(song);
    Object.assign(soft.groups[0].slides[0], { text: '<b>Lanterns\u2028low</b>', caption: 'x\u000by', notes: 'soft\u2028ly' });
    soft.groups[0].slides[1].source = { picture: 'pic', text: 'Keynote\u2028words', number: 2 };
    const fixed = withNewlines(soft);
    expect(fixed.groups[0].slides[0]).toMatchObject({ text: '<b>Lanterns\nlow</b>', caption: 'x\ny', notes: 'soft\nly' });
    expect(fixed.groups[0].slides[1]).toEqual({
      ...song.groups[0].slides[1],
      source: { picture: 'pic', text: 'Keynote\nwords', number: 2 },
    });
    expect(fixed.updatedAt).toBeGreaterThan(song.updatedAt);
    expect(presentationToText(fixed)).toContain('Lanterns\nlow');
  });

  it('treats an empty repeated header as a repeat in the arrangement', () => {
    const { groups, arrangement } = parseLyrics('[Verse 1]\na\n\n[Chorus]\nc\n\n[Verse 2]\nb\n\n[Chorus]');
    expect(groups).toHaveLength(3);
    expect(arrangement.map((id) => groups.find((g) => g.id === id)!.name)).toEqual(['Verse 1', 'Chorus', 'Verse 2', 'Chorus']);
  });

  it('renames a repeated header that has different lines', () => {
    const { groups } = parseLyrics('[Chorus]\na\n\n[Chorus]\nb');
    expect(groups.map((g) => g.name)).toEqual(['Chorus', 'Chorus 2']);
  });

  it('reads captions and stage notes', () => {
    const [slide] = parseLyrics('[John 3:16]\nFor God so loved\n~ John 3:16\n> slow').groups[0].slides;
    expect(slide).toMatchObject({ text: 'For God so loved', caption: 'John 3:16', notes: 'slow' });
  });

  it('puts text without a header into a default group', () => {
    const { groups } = parseLyrics('hello\n\nworld');
    expect(groups[0].name).toBe('Verse 1');
    expect(groups[0].slides).toHaveLength(2);
  });

  it('keeps a title above [Verse 1] apart from the verse, which a repeat plays', () => {
    for (const verse of ['Verse 1', 'Verse', 'Verso 1', 'Estrofa 1']) {
      const { groups, arrangement } = parseLyrics(`Sublime Gracia\nJohn Newton\n\n[${verse}]\na\n\n[Chorus]\nb\n\n[${verse}]\n\n[Chorus]`);
      const name = new Map(groups.map((g) => [g.id, g.name]));
      expect(arrangement.map((id) => name.get(id))).toEqual(['Title', verse, 'Chorus', verse, 'Chorus']);
      expect(groups[0].slides[0].text).toBe('Sublime Gracia\nJohn Newton');
    }
    // Words that are the first verse stay it, and a song with a [Title] of its own keeps that apart too.
    expect(parseLyrics('a\n\n[Chorus]\nb\n\n[Verse 2]\nc').groups.map((g) => g.name)).toEqual(['Verse 1', 'Chorus', 'Verse 2']);
    expect(parseLyrics('x\n\n[Title]\na\n\n[Verse 1]\nb').groups.map((g) => g.name)).toEqual(['Intro', 'Title', 'Verse 1']);
  });

  it('assigns colors by group type', () => {
    const { groups } = parseLyrics('[Chorus]\na\n\n[Pre-Chorus]\nb');
    expect(groups[0].color).not.toBe(groups[1].color);
  });
});

describe('readLyrics', () => {
  it('reads lyrics copied from a page that keeps its empty lines open with a character that shows nothing', () => {
    const copied = [
      'Verse 1',
      'Amazing grace',
      'how sweet the sound',
      '\u200b',
      'Chorus\u200b',
      'My chains are gone',
      '\u200b',
      'Verse 2',
      'The Lord has promised',
    ];
    expect(parseLyrics(readLyrics(copied.join('\n')).text).groups.map((g) => [g.name, ...g.slides.map((s) => s.text)])).toEqual([
      ['Verse 1', 'Amazing grace\nhow sweet the sound'],
      ['Chorus', 'My chains are gone'],
      ['Verse 2', 'The Lord has promised'],
    ]);
  });

  it('reads what a ProPresenter text file says about a song', () => {
    const about = 'Title: Sublime Gracia\nAuthor:John Newton\nCopyright: Public Domain\nCCLI: 22025\nHymnal:Hymn 108\nKey:\n\n';
    expect(readLyrics(`${about}Verse 1\na\n\nChorus\nb`)).toEqual({
      text: '[Verse 1]\na\n\n[Chorus]\nb',
      title: 'Sublime Gracia',
      details: { author: 'John Newton', copyright: 'Public Domain', ccli: '22025' },
    });
    // A © alone, and a field left empty, say nothing; words right under the title are words.
    expect(readLyrics('Title:Lanterns\nAuthor:©\nCCLI:\nwords: of the song\nmore')).toEqual({
      text: 'words: of the song\nmore',
      title: 'Lanterns',
      details: {},
    });
    expect(readLyrics('Entitled: nothing\na').title).toBeUndefined();
  });

  it('calls a song by its title, or by its first words', () => {
    expect(songTitle('Verse 1\n\nAmazing grace,\n\nhow sweet the sound')).toBe('Amazing grace');
    expect(songTitle('Coro\nSublime gracia del Señor\nque un infeliz salvó')).toBe('Sublime gracia del Señor');
    expect(songTitle('Title: Lanterns\n\nVerse 1\nWe light them')).toBe('Lanterns');
    expect(songTitle('[Chorus]\nHoly')).toBe('Holy');
    expect(songTitle('')).toBe('');
  });

  it('finds each song of a ProPresenter text file that has several', () => {
    const file = '\nTitle: One\n\na\n\nb\n\nTitle: Two\nAuthor: X\n\nc\nTitle: of the king\n';
    expect(songsIn(file)).toEqual(['Title: One\n\na\n\nb', 'Title: Two\nAuthor: X\n\nc\nTitle: of the king']);
    // One song, or words before the first title: all one, as it is.
    for (const one of ['Title: One\n\na', 'a\n\nTitle: One\n\nTitle: Two', 'just words\n\nmore']) expect(songsIn(one)).toEqual([one]);
  });
});

describe('presentationToText', () => {
  it('round-trips through the parser', () => {
    const text = '[Verse 1]\na\nb\n\nc\n~ cap\n> note\n\n[Chorus]\nd\n\n[Verse 2]\ne\n\n[Chorus]';
    expect(presentationToText(make(text))).toBe(text);
  });

  it('keeps blank slides, and a group of only blank slides', () => {
    const p = make('[Verse 1]\na\n\nb');
    p.groups[0].slides.splice(1, 0, { id: 'blank', text: '', media: 'm1' });
    p.groups.push({ id: 'g-blank', name: 'Blank', color: '#000000', slides: [{ id: 'b2', text: '' }] });
    p.arrangement.push('g-blank');
    const text = presentationToText(p);
    expect(text).toBe('[Verse 1]\na\n\n(blank)\n\nb\n\n[Blank]\n(blank)');
    const again = parseLyrics(text);
    expect(again.groups.map((g) => g.slides.map((sl) => sl.text))).toEqual([['a', '', 'b'], ['']]);
    expect(again.arrangement).toHaveLength(2);
  });

  it('keeps an empty line in a slide’s words as one slide', () => {
    const p = make('[Verse 1]\nx\n\ny');
    p.groups[0].slides[0].text = 'line one\n\nline three';
    p.groups[0].slides[1].text = '\nlow down\n';
    const text = presentationToText(p);
    expect(text).toBe('[Verse 1]\nline one\n\\\nline three\n\n\\\nlow down\n\\');
    expect(parseLyrics(text).groups[0].slides.map((sl) => sl.text)).toEqual(['line one\n\nline three', '\nlow down\n']);
    // A slide of only empty lines is a blank one.
    p.groups[0].slides[1].text = '\n';
    expect(presentationToText(p)).toBe('[Verse 1]\nline one\n\\\nline three\n\n(blank)');
  });

  it('keeps words that look like a header, caption or note as words', () => {
    const p = make('[Chorus]\nx');
    p.groups[0].slides[0].text = '[Repeat 2x]\n~ not a caption\n> not a note\n(blank)\n\\back';
    const text = presentationToText(p);
    const [slide] = parseLyrics(text).groups[0].slides;
    expect(slide.text).toBe(p.groups[0].slides[0].text);
    expect(slide.caption).toBeUndefined();
    expect(slide.notes).toBeUndefined();
  });
});

describe('getSequence', () => {
  it('expands the arrangement into slides in order', () => {
    const seq = getSequence(make('[V]\n1\n\n2\n\n[C]\n3\n\n[V]'));
    expect(seq.map((e) => e.slide.text)).toEqual(['1', '2', '3', '1', '2']);
    expect(seq.map((e) => e.indexInGroup)).toEqual([0, 1, 0, 0, 1]);
  });
});

describe('renameRepeats', () => {
  it('gives a renamed group’s repeats its new name, marks kept, the caret where it was', () => {
    const before = make('[Chorus]\nc\n\n[Verse 1]\na\n\n[Chorus]');
    const after = { ...before, groups: before.groups.map((g) => (g.name === 'Chorus' ? { ...g, name: 'Coro' } : g)) };
    const renames = renamedGroups(before, after);
    expect([...renames]).toEqual([['chorus', 'Coro']]);
    const text = '[Coro]\nc\n\n[Chorus] (2x)\n\n[Verse 1]\na typed\n\n[chorus]\n';
    const caret = text.indexOf('typed');
    const out = renameRepeats(text, renames, [caret, 3]);
    expect(out.text).toBe('[Coro]\nc\n\n[Coro] (2x)\n\n[Verse 1]\na typed\n\n[Coro]\n');
    expect(out.at).toEqual([out.text.indexOf('typed'), 3]);
  });

  it('leaves a header with lines under it, and names still in use', () => {
    const before = make('[Chorus]\nc\n\n[Bridge]\nb');
    // Renamed to a name another group had: the old one is someone else's now.
    const after = {
      ...before,
      groups: [
        { ...before.groups[0], name: 'Bridge' },
        { ...before.groups[1], name: 'Chorus' },
      ],
    };
    expect(renamedGroups(before, after).size).toBe(0);
    const renames = new Map([['chorus', 'Coro']]);
    expect(renameRepeats('[Chorus]\nwords\n\n[Verse]\nv', renames).text).toBe('[Chorus]\nwords\n\n[Verse]\nv');
  });

  it('renames a repeat just above the groups left out of the arrangement', () => {
    const renames = new Map([['chorus', 'Coro']]);
    const text = '[Coro]\nTwo\n\n[Verse 1]\nOne\n\n[Chorus]\n\n--- Not in the arrangement ---\n\n[Tag]\nFour';
    expect(renameRepeats(text, renames).text).toBe(text.replace('[Chorus]', '[Coro]'));
  });
});
