import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { byName, foldText } from '../util';
import { importFiles } from '../commands';
import { libraryIcon } from '../libraryIcons';
import { useStore } from '../store';
import type { Category } from '../types';
import { openContextMenu, type ContextEntries } from './ContextMenu';
import { deleteLibrary, deletePlaylist, removePlaylistItem } from './deleting';
import { dropFiles, importFileCommand, newLibrary, newPlaylist, newPresentationNamed } from './fileCommands';
import { goToPicked } from './listPlace';
import {
  libraryMenu,
  playlistHeaderMenu,
  playlistItemsMenu,
  playlistMenu,
  presentationMenu,
  presentationsMenu,
  addedNotice,
} from './menus';
import { actedOn, clickSelection, isExtending, useLibrarySelection, usePlaylistSelection } from '../selection';
import {
  draggedIds,
  hasOutsideFiles,
  setDragLabel,
  DRAG_PLAYLIST_ITEM,
  DRAG_PLAYLIST_ITEM_IDS,
  DRAG_PRESENTATION,
  DRAG_PRESENTATION_IDS,
  FilterField,
  Icon,
  IconButton,
  pickFiles,
  SectionHeader,
  useDropMark,
  type IconName,
} from './ui';

/** The libraries as options, for a library menu. */
export function LibraryOptions() {
  const libraries = useStore((s) => s.libraries);
  return (
    <>
      {libraries.map((l) => (
        <option key={l.id} value={l.id}>
          {l.name}
        </option>
      ))}
    </>
  );
}

const hasDrag = (e: DragEvent, type: string) => e.dataTransfer.types.includes(type);

/** Drag payload types for a library or playlist being moved up or down its list: its id. */
const DRAG_LIBRARY = 'application/x-lumen-library';
const DRAG_PLAYLIST = 'application/x-lumen-playlist';

/** Above or below the row the pointer is over: the top half or the bottom half. */
const halfOf = (e: DragEvent): 'before' | 'after' => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return e.clientY < r.top + r.height / 2 ? 'before' : 'after';
};

/** ProPresenter's left column: collections on top, the selected collection's items below. */
export function Sidebar() {
  const sidebar = useStore((s) => s.sidebar);
  return (
    <aside className="sidebar">
      <Collections />
      {sidebar === 'library' ? <LibraryItems /> : <PlaylistItems />}
    </aside>
  );
}

function Collections() {
  const sidebar = useStore((s) => s.sidebar);
  const category = useStore((s) => s.libraryCategory);
  const libraries = useStore((s) => s.libraries);
  const playlists = useStore((s) => s.playlists);
  const activeId = useStore((s) => s.activePlaylistId);
  const s = useStore.getState();
  const [libOpen, setLibOpen] = useState(true);
  const [plOpen, setPlOpen] = useState(true);
  const [dropTarget, setDropTarget] = useDropMark<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  // A library or playlist dragged over another goes above or below it.
  const [moving, setMoving] = useDropMark<{ id: string; at: 'before' | 'after' } | null>(null);

  return (
    // Edit ▸ Delete (and the Delete key) here deletes the open library or playlist, after asking.
    <div className="collections" tabIndex={-1} data-edit-scope="collections">
      <SectionHeader
        title="Library"
        onAdd={() => void newLibrary()}
        addTitle="New library"
        collapsed={!libOpen}
        onToggle={() => setLibOpen(!libOpen)}
      >
        <IconButton
          icon="download"
          title="Import ProPresenter songs (.pro), playlists (.proplaylist), lyrics (.txt) or Bibles (.rvbible)"
          onClick={() => void importFileCommand()}
        />
      </SectionHeader>
      {libOpen &&
        libraries.map((lib, i) => (
          <CollectionRow
            key={lib.id}
            dragType={DRAG_LIBRARY}
            dragId={lib.id}
            moveAt={moving?.id === lib.id ? moving.at : null}
            icon={libraryIcon(lib)}
            kind="library"
            name={lib.name}
            selected={sidebar === 'library' && category === lib.id}
            drop={dropTarget === lib.id}
            renaming={renaming === lib.id}
            setRenaming={(on) => setRenaming(on ? lib.id : null)}
            onOpen={() => s.setUI({ sidebar: 'library', libraryCategory: lib.id })}
            onRename={(name) => s.renameLibrary(lib.id, name)}
            onDelete={libraries.length > 1 ? () => deleteLibrary(lib.id) : undefined}
            menu={() => libraryMenu(lib, () => setRenaming(lib.id))}
            title="Double-click to rename. Drag to reorder. Drop presentations or files here to add them."
            onDragOver={(e) => {
              if (hasDrag(e, DRAG_LIBRARY)) {
                e.preventDefault();
                setMoving({ id: lib.id, at: halfOf(e) });
              } else if (hasDrag(e, DRAG_PRESENTATION) || hasDrag(e, 'Files')) {
                e.preventDefault();
                setDropTarget(lib.id);
              }
            }}
            onDragLeave={() => {
              setDropTarget(null);
              setMoving(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDropTarget(null);
              setMoving(null);
              const moved = e.dataTransfer.getData(DRAG_LIBRARY);
              if (moved) {
                if (moved !== lib.id) s.moveLibraries([moved], halfOf(e) === 'after' ? (libraries[i + 1]?.id ?? null) : lib.id);
                return;
              }
              const ids = draggedIds(e, DRAG_PRESENTATION, DRAG_PRESENTATION_IDS);
              if (ids.length) s.updatePresentations(ids, { category: lib.id });
              else void importFiles(Array.from(e.dataTransfer.files), lib.id);
            }}
          />
        ))}
      <SectionHeader
        title="Playlist"
        onAdd={() => void newPlaylist()}
        addTitle="New playlist"
        collapsed={!plOpen}
        onToggle={() => setPlOpen(!plOpen)}
      >
        <IconButton
          icon="download"
          title="Import a ProPresenter playlist (.proplaylist)"
          onClick={() => pickFiles('.proplaylist').then((files) => importFiles(files))}
        />
      </SectionHeader>
      {plOpen &&
        playlists.map((pl, i) => (
          <CollectionRow
            key={pl.id}
            dragType={DRAG_PLAYLIST}
            dragId={pl.id}
            moveAt={moving?.id === pl.id ? moving.at : null}
            icon="playlist"
            kind="playlist"
            name={pl.name}
            selected={sidebar === 'playlist' && activeId === pl.id}
            badge={activeId === pl.id && <TargetDot count={pl.items.filter((it) => it.type === 'presentation').length} />}
            drop={dropTarget === pl.id}
            renaming={renaming === pl.id}
            setRenaming={(on) => setRenaming(on ? pl.id : null)}
            onOpen={() => {
              s.setActivePlaylist(pl.id);
              s.setUI({ sidebar: 'playlist' });
            }}
            onRename={(name) => s.renamePlaylist(pl.id, name)}
            onDelete={playlists.length > 1 ? () => deletePlaylist(pl.id) : undefined}
            menu={() => playlistMenu(pl, () => setRenaming(pl.id))}
            title="Double-click to rename. Drag to reorder. Drop presentations or files here to add them."
            onDragOver={(e) => {
              if (hasDrag(e, DRAG_PLAYLIST)) {
                e.preventDefault();
                setMoving({ id: pl.id, at: halfOf(e) });
              } else if (hasDrag(e, DRAG_PRESENTATION) || hasOutsideFiles(e)) {
                e.preventDefault();
                setDropTarget(pl.id);
              }
            }}
            onDragLeave={() => {
              setDropTarget(null);
              setMoving(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDropTarget(null);
              setMoving(null);
              const moved = e.dataTransfer.getData(DRAG_PLAYLIST);
              if (moved) {
                if (moved !== pl.id) s.movePlaylists([moved], halfOf(e) === 'after' ? (playlists[i + 1]?.id ?? null) : pl.id);
                return;
              }
              const ids = draggedIds(e, DRAG_PRESENTATION, DRAG_PRESENTATION_IDS);
              if (ids.length) addedNotice(s.addManyToPlaylist(ids, undefined, pl.id), ids.length, pl.name);
              // Files go in at the end of it (Lumen files ask which library first).
              else if (e.dataTransfer.files.length)
                void dropFiles(Array.from(e.dataTransfer.files), { playlistId: pl.id, index: pl.items.length });
            }}
          />
        ))}
    </div>
  );
}

/** A library or playlist in the sidebar: click to open, double-click to rename, right-click for more. */
function CollectionRow({
  icon,
  kind,
  name,
  selected,
  drop,
  renaming,
  setRenaming,
  onOpen,
  onRename,
  onDelete,
  menu,
  title,
  onDragOver,
  onDragLeave,
  onDrop,
  dragType,
  dragId,
  moveAt,
  badge,
}: {
  icon: IconName;
  kind: 'library' | 'playlist';
  name: string;
  selected: boolean;
  drop: boolean;
  renaming: boolean;
  setRenaming: (on: boolean) => void;
  onOpen: () => void;
  onRename: (name: string) => void;
  onDelete?: () => void;
  menu: () => ContextEntries;
  title: string;
  onDragOver: (e: DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: DragEvent) => void;
  /** Dragging the row moves it up or down its list: this payload type, carrying `dragId`. */
  dragType: string;
  dragId: string;
  /** Another row dragged over this one lands above or below it. */
  moveAt: 'before' | 'after' | null;
  /** Shown after the name: the active playlist's dot. */
  badge?: ReactNode;
}) {
  return (
    <div
      className={`collection-row ${selected ? 'selected' : ''} ${drop ? 'drop' : ''} ${moveAt ? `move-${moveAt}` : ''}`}
      draggable={!renaming}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(dragType, dragId);
      }}
      onClick={onOpen}
      onDoubleClick={() => setRenaming(true)}
      onContextMenu={(e) => {
        onOpen();
        openContextMenu(e, menu());
      }}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      title={title}
    >
      <span className={`collection-icon ${kind}`}>
        <Icon name={icon} size={14} />
      </span>
      {renaming ? (
        <input
          autoFocus
          defaultValue={name}
          onClick={(e) => e.stopPropagation()}
          onFocus={(e) => e.target.select()}
          onBlur={(e) => {
            if (e.target.value.trim()) onRename(e.target.value.trim());
            setRenaming(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') setRenaming(false);
          }}
          aria-label={`${kind === 'library' ? 'Library' : 'Playlist'} name`}
        />
      ) : (
        <span className="list-label">{name}</span>
      )}
      {!renaming && badge}
      {onDelete && !renaming && (
        <span className="row-actions">
          <IconButton icon="trash" title={`Delete ${kind}`} danger onClick={onDelete} />
        </span>
      )}
    </div>
  );
}

/**
 * The active playlist's dot: the library's + buttons add presentations to it. It pulses when one is
 * added, so it's plain where it went.
 */
function TargetDot({ count }: { count: number }) {
  const last = useRef(count);
  const [added, setAdded] = useState(0);
  useEffect(() => {
    if (count > last.current) setAdded((n) => n + 1);
    last.current = count;
  }, [count]);
  return (
    <span
      // A new element each time, so the pulse plays again.
      key={added}
      className={`live-dot playlist-target ${added ? 'pulse' : ''}`}
      title="The active playlist: + in the library adds presentations here"
    />
  );
}

function ItemIcon({ category, announcements }: { category?: Category; announcements?: boolean }) {
  return (
    <span className="item-icon">
      <Icon name={announcements ? 'megaphone' : category === 'scripture' ? 'bible' : 'slides'} size={14} />
    </span>
  );
}

/** Opens a presentation from its row. Open already, its slides go back to where it is, if they were scrolled away. */
function pick(presentationId: string, playlistItemId: string | null = null) {
  const s = useStore.getState();
  const open = s.mode === 'show' && s.selectedPresentationId === presentationId && s.selectedPlaylistItemId === playlistItemId;
  s.select(presentationId, playlistItemId);
  if (open) goToPicked();
}

/**
 * Brings the open presentation's row into view as a library or playlist comes up (otherwise it starts at its
 * top), or as one is opened another way than with its row, which `opened` tells: a row that's clicked stays
 * under the mouse.
 */
function useOpenRow(rows: RefObject<HTMLUListElement | null>, id: string | null, list: string | undefined, opened: () => boolean) {
  const shown = useRef<string | undefined>(undefined);
  useEffect(() => {
    const another = shown.current !== list;
    shown.current = list;
    if (another) rows.current?.scrollTo({ top: 0 });
    if (opened() || another) rows.current?.querySelector(`[data-item-id="${CSS.escape(id ?? '')}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [id, list]);
}

function LibraryItems() {
  const category = useStore((s) => s.libraryCategory);
  const presentations = useStore((s) => s.presentations);
  const selectedId = useStore((s) => s.selectedPresentationId);
  const selectedItem = useStore((s) => s.selectedPlaylistItemId);
  const liveId = useStore((s) => s.live.slide?.presentationId);
  const announcementId = useStore((s) => s.live.announcement?.presentationId);
  const [filter, setFilter] = useState('');
  const [dropping, setDropping] = useDropMark(false);
  const highlighted = useLibrarySelection((st) => st.ids);
  const activePlaylistName = useStore((st) => st.playlists.find((pl) => pl.id === st.activePlaylistId)?.name ?? 'the playlist');

  const list = useMemo(() => {
    // By title only (the toolbar's Search finds words in the slides too).
    const q = foldText(filter);
    return Object.values(presentations)
      .filter((p) => p.category === category && !p.hidden)
      .filter((p) => !q || foldText(p.title).includes(q))
      .sort((a, b) => byName(a.title, b.title));
  }, [presentations, category, filter]);
  const order = useRef<string[]>([]);
  order.current = useMemo(() => list.map((p) => p.id), [list]);
  // The highlight is only ever of rows that are shown, so Delete never takes a hidden one.
  useEffect(() => {
    const sel = useLibrarySelection.getState();
    const there = new Set(list.map((p) => p.id));
    const shown = sel.ids.filter((id) => there.has(id));
    if (shown.length !== sel.ids.length) useLibrarySelection.setState({ ids: shown });
  }, [list]);
  // One opened another way (Search, or its name in the live panel) is the highlight, and comes into view.
  const rows = useRef<HTMLUListElement>(null);
  const openId = selectedItem ? null : selectedId;
  useOpenRow(rows, openId, category, () => {
    if (!openId || !order.current.includes(openId) || useLibrarySelection.getState().ids.includes(openId)) return false;
    useLibrarySelection.setState({ ids: [openId], anchor: openId });
    return true;
  });
  const several = useMemo(() => (highlighted.length > 1 ? new Set(highlighted) : null), [highlighted]);

  return (
    <div
      className={`items ${dropping ? 'dropping' : ''}`}
      onDragOver={(e) => {
        if (hasDrag(e, 'Files')) {
          e.preventDefault();
          setDropping(true);
        }
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDropping(false);
        // Lumen files ask which library (this one to start with); the rest come into this one.
        void dropFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <SectionHeader
        title={`${list.length} ${list.length === 1 ? 'item' : 'items'}`}
        onAdd={() => void newPresentationNamed(category)}
        addTitle="New presentation"
      />
      <ul ref={rows} className="item-list" tabIndex={-1} data-edit-scope="library">
        {list.map((p) => (
          <LibraryRow
            key={p.id}
            id={p.id}
            title={p.title}
            category={p.category}
            announcements={p.destination === 'announcements'}
            selected={several ? several.has(p.id) : selectedId === p.id && !selectedItem}
            live={liveId === p.id || announcementId === p.id}
            playlistName={activePlaylistName}
            order={order}
          />
        ))}
        {list.length === 0 && (
          <li className="empty">{filter ? 'No matches.' : 'Drop ProPresenter .pro or .txt lyric files here, or press + to add.'}</li>
        )}
      </ul>
      <FilterField value={filter} onChange={setFilter} />
    </div>
  );
}

/** A presentation in the library's list. A long library is a thousand of these, so each is drawn again only when it changes. */
const LibraryRow = memo(function LibraryRow({
  id,
  title,
  category,
  announcements,
  selected,
  live,
  playlistName,
  order,
}: {
  id: string;
  title: string;
  category: Category;
  announcements: boolean;
  selected: boolean;
  live: boolean;
  playlistName: string;
  /** The rows as listed, for a ⇧-click's range and what's dragged or deleted with this one. */
  order: RefObject<string[]>;
}) {
  const s = useStore.getState();
  const acted = () => actedOn(useLibrarySelection.getState(), order.current, id);
  return (
    <li
      className={`item-row ${selected ? 'selected' : ''}`}
      data-item-id={id}
      draggable
      onDragStart={(e) => {
        // A highlighted presentation takes the rest of the highlight with it.
        const ids = acted();
        e.dataTransfer.setData(DRAG_PRESENTATION, id);
        e.dataTransfer.setData(DRAG_PRESENTATION_IDS, JSON.stringify(ids));
        setDragLabel(e, ids.length > 1 ? `${ids.length} presentations` : title);
      }}
      onClick={(e) => {
        useLibrarySelection.setState(clickSelection(useLibrarySelection.getState(), order.current, id, e));
        // ⌘- and ⇧-clicks only highlight; a plain click opens it, as before.
        if (!isExtending(e)) pick(id);
      }}
      onContextMenu={(e) => {
        if (!useLibrarySelection.getState().ids.includes(id)) useLibrarySelection.setState({ ids: [id], anchor: id });
        const ids = acted();
        if (ids.length > 1) return openContextMenu(e, presentationsMenu(ids));
        s.select(id);
        openContextMenu(e, presentationMenu(useStore.getState().presentations[id]));
      }}
    >
      <ItemIcon category={category} announcements={announcements} />
      <span className="list-label">{title}</span>
      <span className="row-actions">
        <IconButton
          icon="plus"
          title={`Add to “${playlistName}”`}
          onClick={() => {
            const ids = acted();
            addedNotice(
              s.addManyToPlaylist(ids),
              ids.length,
              useStore.getState().playlists.find((pl) => pl.id === useStore.getState().activePlaylistId)?.name,
            );
          }}
        />
      </span>
      {live && <span className="live-dot" title="Live" />}
    </li>
  );
});

function PlaylistItems() {
  const playlist = useStore((s) => s.playlists.find((p) => p.id === s.activePlaylistId) ?? s.playlists[0]);
  const presentations = useStore((s) => s.presentations);
  const selectedItem = useStore((s) => s.selectedPlaylistItemId);
  const liveItem = useStore((s) => s.live.slide?.playlistItemId);
  const announcementItem = useStore((s) => s.live.announcement?.playlistItemId);
  const s = useStore.getState();
  const [filter, setFilter] = useState('');
  const [dropIndex, setDropIndex] = useDropMark<number | null>(null);
  const [editingHeader, setEditingHeader] = useState<string | null>(null);
  const highlighted = usePlaylistSelection((st) => st.ids);

  const items = playlist?.items ?? [];
  const q = foldText(filter);
  const visible = (index: number) => {
    if (!q) return true;
    const it = items[index];
    const p = it.type === 'presentation' ? presentations[it.presentationId] : undefined;
    return foldText(it.type === 'header' ? it.label : (p?.title ?? '')).includes(q);
  };
  // The entries as shown (the filter hides some), for ⇧-click ranges and what's dragged or deleted.
  const order = items.filter((_, i) => visible(i)).map((it) => it.id);
  const orderKey = order.join('|');
  // The highlight is only ever of entries that are shown, so Delete never takes a hidden one.
  useEffect(() => {
    const sel = usePlaylistSelection.getState();
    const shown = sel.ids.filter((id) => order.includes(id));
    if (shown.length !== sel.ids.length)
      usePlaylistSelection.setState({ ids: shown, anchor: shown.includes(sel.anchor ?? '') ? sel.anchor : null });
  }, [orderKey]);
  // An entry opened another way (the arrow keys, going on through the playlist) is the highlight, and comes into view.
  const rows = useRef<HTMLUListElement>(null);
  useOpenRow(rows, selectedItem, playlist?.id, () => {
    if (!selectedItem || usePlaylistSelection.getState().ids.includes(selectedItem)) return false;
    usePlaylistSelection.setState({ ids: [selectedItem], anchor: selectedItem });
    return true;
  });

  if (!playlist) return null;
  const count = items.filter((it) => it.type === 'presentation').length;
  // Several highlighted: those. One: a header clicked (alone: Delete takes it, not the entry open), else the entry that's open.
  const headerAlone = highlighted.length === 1 && items.some((it) => it.id === highlighted[0] && it.type === 'header');
  const isHighlighted = (id: string) =>
    highlighted.length > 1 ? highlighted.includes(id) : headerAlone ? highlighted[0] === id : selectedItem === id;
  const highlight = (e: ReactMouseEvent, id: string) =>
    usePlaylistSelection.setState(clickSelection(usePlaylistSelection.getState(), order, id, e));
  /** Right-clicked: the highlight if it's in it, else just it. */
  const menuFor = (id: string) => {
    if (!usePlaylistSelection.getState().ids.includes(id)) usePlaylistSelection.setState({ ids: [id], anchor: id });
    return actedOn(usePlaylistSelection.getState(), order, id);
  };

  const onDragOver = (e: DragEvent, index: number) => {
    // Files dropped here are imported into the playlist, where they're dropped.
    if (!hasDrag(e, DRAG_PRESENTATION) && !hasDrag(e, DRAG_PLAYLIST_ITEM) && !hasDrag(e, 'Files')) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setDropIndex(e.clientY > rect.top + rect.height / 2 ? index + 1 : index);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const to = dropIndex ?? items.length;
    setDropIndex(null);
    if (e.dataTransfer.files.length) return void dropFiles(Array.from(e.dataTransfer.files), { playlistId: playlist.id, index: to });
    const ids = draggedIds(e, DRAG_PRESENTATION, DRAG_PRESENTATION_IDS);
    if (ids.length) return void addedNotice(s.addManyToPlaylist(ids, to), ids.length, playlist.name);
    // An entry, or the highlighted ones it was dragged with, in their order.
    const moving = draggedIds(e, DRAG_PLAYLIST_ITEM, DRAG_PLAYLIST_ITEM_IDS).filter((id) => items.some((it) => it.id === id));
    if (moving.length) s.movePlaylistItems(moving, to);
  };

  return (
    <div
      className="items"
      onDragOver={(e) => {
        // Below the entries (or on the header) adds at the end; the entries say before or after themselves.
        onDragOver(e, items.length - 1);
        if (hasDrag(e, DRAG_PRESENTATION) || hasDrag(e, DRAG_PLAYLIST_ITEM) || hasDrag(e, 'Files')) setDropIndex(items.length);
      }}
      onDragLeave={() => setDropIndex(null)}
      onDrop={onDrop}
    >
      <SectionHeader
        title={`${count} ${count === 1 ? 'item' : 'items'}`}
        onAdd={() => s.addPlaylistHeader('Header')}
        addTitle="Add header"
      />
      {/* Delete takes the selected entry out of the playlist; the presentation stays in the library. */}
      <ul ref={rows} className="item-list" tabIndex={-1} data-edit-scope="playlist">
        {items.map((item, index) => {
          if (!visible(index)) return null;
          const drop = dropIndex === index ? 'drop-before' : dropIndex === index + 1 && index === items.length - 1 ? 'drop-after' : '';
          const common = {
            'data-item-id': item.id,
            draggable: true,
            onDragStart: (e: DragEvent) => {
              // A highlighted entry takes the rest of the highlight with it.
              const ids = actedOn(usePlaylistSelection.getState(), order, item.id);
              e.dataTransfer.setData(DRAG_PLAYLIST_ITEM, item.id);
              e.dataTransfer.setData(DRAG_PLAYLIST_ITEM_IDS, JSON.stringify(ids));
              if (ids.length > 1) setDragLabel(e, `${ids.length} items`);
            },
            onDragOver: (e: DragEvent) => onDragOver(e, index),
          };
          if (item.type === 'header') {
            return (
              <li
                key={item.id}
                className={`item-row playlist-header ${isHighlighted(item.id) ? 'selected' : ''} ${drop}`}
                {...common}
                onClick={(e) => highlight(e, item.id)}
                onDoubleClick={() => setEditingHeader(item.id)}
                onContextMenu={(e) => {
                  const ids = menuFor(item.id);
                  openContextMenu(e, ids.length > 1 ? playlistItemsMenu(ids) : playlistHeaderMenu(item, () => setEditingHeader(item.id)));
                }}
              >
                {editingHeader === item.id ? (
                  <input
                    autoFocus
                    defaultValue={item.label}
                    onBlur={(e) => {
                      s.updatePlaylistItem(item.id, { label: e.target.value.trim() || 'Header' });
                      setEditingHeader(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      // Escape leaves the name as it was, as renaming a library or playlist does.
                      if (e.key === 'Escape') setEditingHeader(null);
                    }}
                    aria-label="Header name"
                  />
                ) : (
                  <span className="list-label">{item.label}</span>
                )}
                <span className="row-actions">
                  <IconButton icon="close" title="Remove header" onClick={() => removePlaylistItem(item.id)} />
                </span>
              </li>
            );
          }
          const p = presentations[item.presentationId];
          return (
            <li
              key={item.id}
              className={`item-row ${isHighlighted(item.id) ? 'selected' : ''} ${drop}`}
              {...common}
              onClick={(e) => {
                highlight(e, item.id);
                // ⌘- and ⇧-clicks only highlight; a plain click opens it, as before.
                if (!isExtending(e)) pick(item.presentationId, item.id);
              }}
              onContextMenu={(e) => {
                const ids = menuFor(item.id);
                if (ids.length > 1) return openContextMenu(e, playlistItemsMenu(ids));
                s.select(item.presentationId, item.id);
                openContextMenu(
                  e,
                  p ? presentationMenu(p, item.id) : [{ label: 'Remove from Playlist', action: () => removePlaylistItem(item.id) }],
                );
              }}
            >
              <ItemIcon category={p?.category} announcements={p?.destination === 'announcements'} />
              <span className="list-label">{p?.title ?? 'Missing presentation'}</span>
              {(liveItem === item.id || announcementItem === item.id) && <span className="live-dot" title="Live" />}
              <span className="row-actions">
                <IconButton icon="close" title="Remove from playlist" onClick={() => removePlaylistItem(item.id)} />
              </span>
            </li>
          );
        })}
        {items.length === 0 && <li className="empty">Drag presentations here, or drop a ProPresenter .proplaylist file.</li>}
      </ul>
      <FilterField value={filter} onChange={setFilter} />
    </div>
  );
}
