import { describe, expect, it } from 'vitest';
import { searchPresentations } from './search';
import { useStore } from './store';

const s = () => useStore.getState();

describe('Search', () => {
  it('finds a song by its CCLI number or author, after title matches', () => {
    const hymn = s().createPresentation(
      { title: 'Example Hymn Of Light', ccli: '7000001', author: 'Ann Example, Ben Sample' },
      '[Verse 1]\nLanterns glow',
    );
    const other = s().createPresentation({ title: 'Song 7000001' }, '[Verse 1]\nEvening falls');
    const all = s().presentations;
    expect(searchPresentations(all, '7000001')).toEqual([
      { id: other, title: 'Song 7000001' },
      { id: hymn, title: 'Example Hymn Of Light', line: 'CCLI 7000001' },
    ]);
    expect(searchPresentations(all, 'ben sample')).toEqual([{ id: hymn, title: 'Example Hymn Of Light', line: 'Ann Example, Ben Sample' }]);
    expect(searchPresentations(all, 'lanterns')).toEqual([{ id: hymn, title: 'Example Hymn Of Light', line: 'Lanterns glow' }]);
    expect(searchPresentations(all, '  ')).toEqual([]);
  });
});
