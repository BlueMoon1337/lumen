import { beforeEach, describe, expect, it } from 'vitest';
import { runIn } from './components/editCommands';
import { playlistItemsMenu } from './components/menus';
import { clearHistory, installHistory, undo } from './history';
import { usePlaylistSelection } from './selection';
import { useStore } from './store';

installHistory();

const s = () => useStore.getState();
const open = () => s().playlists.find((pl) => pl.id === s().activePlaylistId)!;
const names = () => open().items.map((it) => (it.type === 'header' ? `# ${it.label}` : s().presentations[it.presentationId]?.title));
const ids = () => open().items.map((it) => it.id);

describe('several playlist entries highlighted', () => {
  beforeEach(() => {
    clearHistory();
    const pl = s().addPlaylist('Highlight Test', []);
    s().setActivePlaylist(pl);
    for (const title of ['One', 'Two', 'Three', 'Four']) s().addToPlaylist(s().createPresentation({ title }, 'words'));
    s().addPlaylistHeader('Offering');
    clearHistory();
  });

  it('move together, in their order, to where they’re dropped', () => {
    const [one, , three] = ids();
    // Dragged to the end: the header comes before them.
    s().movePlaylistItems([three, one], ids().length);
    expect(names()).toEqual(['Two', 'Four', '# Offering', 'One', 'Three']);
    // Dragged up, to before Two.
    const [two, four, offering] = ids();
    s().movePlaylistItems([four, offering], ids().indexOf(two));
    expect(names()).toEqual(['Four', '# Offering', 'Two', 'One', 'Three']);
    // Dropped among themselves: they stay together where the first was.
    s().movePlaylistItems([ids()[0], ids()[2]], 1);
    expect(names()).toEqual(['Four', 'Two', '# Offering', 'One', 'Three']);
  });

  it('come out of the playlist with Delete, one step to undo, and the next entry opens', () => {
    const [one, two, three, four, offering] = ids();
    const second = open().items[1];
    if (second.type === 'presentation') s().select(second.presentationId, two);
    runIn('delete', { kind: 'playlist', ids: [two, three, offering], shown: ids() });
    expect(names()).toEqual(['One', 'Four']);
    expect(s().selectedPlaylistItemId).toBe(four);
    undo();
    expect(ids()).toEqual([one, two, three, four, offering]);
  });

  it('are all highlighted by Select All', () => {
    runIn('select-all', { kind: 'playlist', ids: [], shown: ids() });
    expect(usePlaylistSelection.getState().ids).toEqual(ids());
  });

  it('offer to add them to another playlist only when there is one', () => {
    const labels = () => playlistItemsMenu(ids().slice(0, 2)).flatMap((e) => (e && e !== '-' && 'label' in e ? [e.label] : []));
    const onlyOne = s().playlists.filter((pl) => pl.id !== s().activePlaylistId);
    useStore.setState({ playlists: [open()] });
    expect(labels()).toEqual(['2 Items', 'Remove from Playlist']);
    useStore.setState({ playlists: [open(), ...onlyOne] });
    expect(labels()).toContain('Add to Playlist');
  });
});
