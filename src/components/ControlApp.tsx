import { useCallback, useEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { registerFonts } from '../fonts';
import { installHistory, runHistoryCommand, useHistory } from '../history';
import { startFrameSync, useLiveFrame } from '../liveFrame';
import { checkForUpdates, startUpdateChecks } from '../updates';
import { moveMediaToFolders } from '../finder';
import { startLibraryFiles } from '../libraryFiles';
import { forgetBackup, startBackups } from '../backups';
import { clearDeletedMedia, startMediaFiles, stillWaiting } from '../mediaFiles';
import { checkMediaFiles, deleteUnusedBlobs } from '../media';
import { dismiss, notify, useNotices } from '../notices';
import { startScreenManager } from '../outputs';
import { startPlayerRemote } from '../remote';
import { forgetLive, resume, startKeeping } from '../resume';
import { after } from '../steadyTimer';
import { openSampleLibrary, unreadLibraries, useStore, type AppState } from '../store';
import { editorHistoryState, onEditorHistory } from '../richText';
import { resumeTyping } from '../typing';
import { isTypingTarget, shortcutKey } from '../util';
import { AskHost, isAsking } from './Ask';
import { AudioPlayer } from './AudioPlayer';
import { BIBLE_STEPS, BibleView } from './BibleView';
import { CaptureDialog } from './CaptureDialog';
import { ClearGroupsDialog } from './ClearGroups';
import { MediaClock } from './MediaClock';
import { ContextMenuHost } from './ContextMenu';
import { LabelsDialog, SettingsDialog } from './Dialogs';
import { useEditKeys, useEditMenuState } from './editCommands';
import { EditView } from './EditView';
import { errorText, Guard } from './Guard';
import { usePresentationKeys, usePresentationMenu } from './presentationCommands';
import { dropFiles, exportTarget, importFileCommand, newPresentationCommand, runFileCommand, useLibraryChoice } from './fileCommands';
import { AudioLibraryDialog } from './AudioTab';
import { ExportThemesDialog, ImportLibraryDialog, SlideImagesDialog, TextImportDialog } from './FileDialogs';
import { showPlace } from './listPlace';
import { LivePanel } from './LivePanel';
import { LooksDialog } from './LooksDialog';
import { MediaContent, MediaSidebar, mediaKeys } from './MediaBin';
import { ReflowView } from './ReflowView';
import { ScreenConfigDialog } from './ScreenConfig';
import { useScreensCommands } from './screensCommands';
import { useViewCommands } from './viewCommands';
import { useWindowCommands } from './windowCommands';
import { UpdateDialog } from './UpdateDialog';
import { ShowView } from './ShowView';
import { StageLayoutsEditor } from './StageLayoutsEditor';
import { Sidebar } from './Sidebar';
import { DEFAULT_PANES, setPaneSize, Splitter } from './Splitter';
import { ThemeEditorDialog } from './ThemeEditor';
import { Toolbar } from './Toolbar';
import { hasOutsideFiles } from './ui';
import { PairingPrompt } from './PlayerPairing';
import { isSlideshow, ownFiles } from '../slideshows';
import { closeVerse, isVerseShown, useVerse, verseOnOpening } from '../verseOfDay';
import { VerseOfDay } from './VerseOfDay';

// Its page loaded again (after a crash, say): what was live goes back before the screens hear from it.
resume();
// Record edits for undo from the start, before any view reads the store's actions.
installHistory();

/**
 * Back in Lumen (from Finder, say): media files replaced there meanwhile get new thumbnails, and
 * play as they are now. What's on the screens is left alone until it's off them.
 */
function useReplacedMediaFiles() {
  useEffect(() => {
    if (!window.lumenDesktop?.lumenFileStamps) return;
    let checking = false;
    const check = () => {
      if (checking) return;
      checking = true;
      const showing = JSON.stringify([useLiveFrame.getState().frame, useStore.getState().live]);
      void checkMediaFiles((id) => showing.includes(id)).finally(() => (checking = false));
    };
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);
}

/**
 * ⌘Z undoes, ⇧⌘Z (or Ctrl+Y) redoes. The desktop app's Edit menu handles the keys itself
 * and sends them here; in a text field they undo the typing.
 */
function useUndoKeys() {
  useEffect(() => {
    const bridge = window.lumenDesktop;
    const stopMenu = bridge?.onMenu((command) => {
      if (command === 'undo' || command === 'redo') runHistoryCommand(command);
    });
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || isTypingTarget(e.target)) return;
      const key = shortcutKey(e);
      const command = key === 'KeyZ' ? (e.shiftKey ? 'redo' : 'undo') : key === 'KeyY' && !e.shiftKey ? 'redo' : null;
      // The desktop menu has ⌘Z and ⇧⌘Z; Ctrl+Y isn't on it.
      if (!command || (bridge && key === 'KeyZ')) return;
      e.preventDefault();
      runHistoryCommand(command);
    };
    window.addEventListener('keydown', onKey);
    // Keep the desktop menu's Undo and Redo named after the next step: the typing's, while a
    // slide's words are being edited.
    const name = () => bridge?.setUndoState(editorHistoryState() ?? useHistory.getState());
    name();
    const stopNames = useHistory.subscribe(name);
    const stopEditor = onEditorHistory(name);
    // After the focus has moved (an editor opened or closed).
    const onFocus = () => setTimeout(name);
    window.addEventListener('focusin', onFocus);
    window.addEventListener('focusout', onFocus);
    return () => {
      stopMenu?.();
      stopNames();
      stopEditor();
      window.removeEventListener('focusin', onFocus);
      window.removeEventListener('focusout', onFocus);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
}

/**
 * Words being typed: the slide keys leave them alone. A slider, checkbox or button the operator
 * has just used keeps the focus but not the keys, so the arrows and Space still change slides.
 */
const typingIn = (el: EventTarget | null) =>
  isTypingTarget(el) && !(el instanceof HTMLInputElement && ['range', 'checkbox', 'radio', 'button', 'color'].includes(el.type));

function useShortcuts(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (typingIn(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const s = useStore.getState();
      // Slide navigation only in Show, where Edit's arrow keys nudge the selected text box instead.
      // (The function keys clear layers: see presentationCommands.ts.)
      const navigation: Record<string, () => void> = {
        ArrowRight: s.next,
        ArrowDown: s.next,
        PageDown: s.next,
        ' ': s.next,
        ArrowLeft: s.prev,
        ArrowUp: s.prev,
        PageUp: s.prev,
      };
      // The arrows in the media bin, once it's been clicked: its sidebar's rows, or the items in its grid.
      if (s.mode === 'show' && e.key.startsWith('Arrow') && !e.shiftKey && mediaKeys(e.key)) return void e.preventDefault();
      // Up and down: through the library or playlist list being worked in, or to the slide above or below.
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.shiftKey && (s.mode === 'show' || s.mode === 'bible')) {
        const by = e.key === 'ArrowDown' ? 1 : -1;
        if (moveInList(by)) return void e.preventDefault();
        if (s.mode === 'show') {
          e.preventDefault();
          return void moveToSlideBelow(by);
        }
      }
      // Bible mode's arrows step through the verse slides.
      const verse = BIBLE_STEPS[e.key];
      const action = s.mode === 'show' ? navigation[e.key] : s.mode === 'bible' && verse ? () => s.bibleStep(verse) : undefined;
      if (action) {
        e.preventDefault();
        action();
      } else if (s.mode === 'show' && /^[a-z]$/i.test(e.key) && !e.shiftKey) {
        s.jumpToGroup(e.key);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}

/**
 * With a library or playlist list being worked in (it has the focus), the arrow keys pick the
 * item above or below, as clicking it would. False when no list has the focus.
 */
function moveInList(by: 1 | -1): boolean {
  const list = document.activeElement?.closest<HTMLElement>('.item-list[data-edit-scope]');
  if (!list) return false;
  const all = [...list.querySelectorAll<HTMLElement>('.item-row')];
  const isHeader = (r: HTMLElement) => r.classList.contains('playlist-header');
  const rows = all.filter((r) => !isHeader(r));
  if (!rows.length) return true;
  const chosen = all.find((r) => r.classList.contains('selected'));
  let next: HTMLElement | undefined;
  if (!chosen) next = by > 0 ? rows[0] : rows[rows.length - 1];
  // A playlist header highlighted: the entry below it (or above it).
  else if (isHeader(chosen)) {
    const at = all.indexOf(chosen);
    next = (by > 0 ? all.slice(at + 1) : all.slice(0, at).reverse()).find((r) => !isHeader(r));
  } else next = rows[Math.max(0, Math.min(rows.length - 1, rows.indexOf(chosen) + by))];
  const at = rows.findIndex((r) => r === chosen);
  if (next && next !== rows[at]) {
    next.click();
    next.scrollIntoView({ block: 'nearest' });
  }
  return true;
}

/**
 * Down (or up) from the slide on screen (or there until a clear, or the one selected) to the slide directly below (or
 * above) it in the grid, shown as clicking it would. In a one-column view (Table) that's simply
 * the next slide. Past the last row (or before the first) it carries on as the next (previous)
 * slide would, so a playlist still moves on to its next item.
 */
function moveToSlideBelow(by: 1 | -1) {
  const s = useStore.getState();
  const view = document.querySelector('main.center') ?? document;
  const slides = [...view.querySelectorAll<HTMLElement>('.slide-thumb[data-slide-id], .slide-row[data-slide-id]')];
  // In a playlist listed whole, from the presentation the other arrows go through too, not from the
  // announcements (say) that are on screen further up.
  const { part } = showPlace(s);
  const own = part === null ? slides : slides.filter((el) => el.closest<HTMLElement>('.cp-item')?.dataset.item === part);
  const from =
    own.find((el) => el.classList.contains('live')) ??
    own.find((el) => el.dataset.last) ??
    own.find((el) => el.classList.contains('selected'));
  if (!from) return by > 0 ? s.next() : s.prev();
  const r = from.getBoundingClientRect();
  const middle = r.left + r.width / 2;
  // The nearest row in that direction, then the slide in it nearest straight below (above).
  const ahead = slides
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r: o }) => (by > 0 ? o.top >= r.bottom - 4 : o.bottom <= r.top + 4));
  if (!ahead.length) {
    const last = by > 0 ? slides.at(-1) === from : slides[0] === from;
    if (last) by > 0 ? s.next() : s.prev();
    return;
  }
  const rowTop = by > 0 ? Math.min(...ahead.map((a) => a.r.top)) : Math.max(...ahead.map((a) => a.r.top));
  const row = ahead.filter((a) => Math.abs(a.r.top - rowTop) < 4);
  const target = row.reduce((best, a) =>
    Math.abs(a.r.left + a.r.width / 2 - middle) < Math.abs(best.r.left + best.r.width / 2 - middle) ? a : best,
  );
  target.el.click();
}

/**
 * Presentations set to advance by themselves (an announcement loop, say) move on after their
 * time, on whichever layer they're showing. Changing slide by hand starts the time again.
 */
function useAutoAdvance() {
  const slide = useStore((s) => s.live.slide);
  const announcement = useStore((s) => s.live.announcement);
  const slideSeconds = useStore((s) => (s.live.slide ? s.presentations[s.live.slide.presentationId]?.autoAdvance?.seconds : undefined));
  const announcementSeconds = useStore((s) =>
    s.live.announcement ? s.presentations[s.live.announcement.presentationId]?.autoAdvance?.seconds : undefined,
  );
  useEffect(() => {
    if (!slide || !slideSeconds) return;
    return after(slideSeconds * 1000, () => useStore.getState().advanceLayer('slide'));
  }, [slide, slideSeconds]);
  useEffect(() => {
    if (!announcement || !announcementSeconds) return;
    return after(announcementSeconds * 1000, () => useStore.getState().advanceLayer('announcement'));
  }, [announcement, announcementSeconds]);
}

/**
 * File menu commands. The desktop app's menu sends them (with ⌘N and ⇧⌘I); in a browser those
 * keys are caught here, where the browser lets them through. The desktop menu's Export items
 * follow whether a presentation is selected.
 */
function useFileCommands() {
  useEffect(() => {
    const bridge = window.lumenDesktop;
    if (bridge) {
      const stopMenu = bridge.onMenu((command) => runFileCommand(command));
      let selected: boolean | null = null;
      const sync = () => {
        const now = !!exportTarget();
        if (now !== selected) bridge.setFileState({ presentation: (selected = now) });
      };
      sync();
      const stopSync = useStore.subscribe(sync);
      return () => {
        stopMenu();
        stopSync();
      };
    }
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || isTypingTarget(e.target)) return;
      const key = shortcutKey(e);
      const action =
        key === 'KeyI' && e.shiftKey ? () => void importFileCommand() : key === 'KeyN' && !e.shiftKey ? newPresentationCommand : null;
      if (!action) return;
      e.preventDefault();
      action();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

function Notices() {
  const notices = useNotices((s) => s.notices);
  if (!notices.length) return null;
  return (
    <div className="notices" role="status">
      {notices.map((n) => (
        <div key={n.id} className={`notice ${n.kind}`} onClick={() => dismiss(n.id)} title="Dismiss">
          {n.text}
        </div>
      ))}
    </div>
  );
}

/**
 * The draggable dividers between the panes. Pane sizes live in CSS variables on the app's grid,
 * so a drag only touches the variable until it's saved.
 */
function PaneSplitters({
  app,
  layout,
  media,
}: {
  app: RefObject<HTMLDivElement | null>;
  layout: 'show' | 'edit' | 'reflow' | 'layouts';
  media: boolean;
}) {
  const track = (prop: 'gridTemplateColumns' | 'gridTemplateRows', i: number) =>
    app.current ? parseFloat(getComputedStyle(app.current)[prop].split(' ').at(i) ?? '0') : 0;
  const live = (name: string) => (size: number) => app.current?.style.setProperty(name, `${size}px`);
  const vw = (f: number) => () => window.innerWidth * f;

  if (layout !== 'show')
    return (
      <>
        <Splitter
          axis="x"
          label="Slide list width"
          className="pane-split-outline"
          measure={() => track('gridTemplateColumns', 0)}
          min={160}
          max={vw(0.4)}
          apply={live('--outline-w')}
          commit={(v) => setPaneSize('outline', v)}
          reset={() => setPaneSize('outline', undefined)}
        />
        <Splitter
          axis="x"
          label="Inspector width"
          className="pane-split-inspector"
          invert
          measure={() => track('gridTemplateColumns', -1)}
          min={260}
          max={vw(0.45)}
          apply={live('--inspector-w')}
          commit={(v) => setPaneSize('inspector', v)}
          reset={() => setPaneSize('inspector', undefined)}
        />
      </>
    );
  return (
    <>
      <Splitter
        axis="x"
        label="Library width"
        className="pane-split-side"
        measure={() => track('gridTemplateColumns', 0)}
        min={180}
        max={vw(0.35)}
        apply={live('--side-w')}
        commit={(v) => setPaneSize('side', v)}
        reset={() => setPaneSize('side', undefined)}
      />
      <Splitter
        axis="x"
        label="Live panel width"
        className="pane-split-live"
        invert
        measure={() => track('gridTemplateColumns', -1)}
        min={260}
        max={vw(0.45)}
        apply={live('--live-w')}
        commit={(v) => setPaneSize('live', v)}
        reset={() => setPaneSize('live', undefined)}
      />
      {media && (
        <Splitter
          axis="y"
          label="Media bin height"
          className="pane-split-media"
          invert
          measure={() => track('gridTemplateRows', -1)}
          min={120}
          max={() => window.innerHeight * 0.6}
          apply={live('--media-h')}
          commit={(v) => setPaneSize('media', v)}
          reset={() => setPaneSize('media', undefined)}
        />
      )}
    </>
  );
}

/**
 * Files dropped where nothing else takes them (the slides' background, the live panel, the
 * toolbar…) come in as they would dropped on the library: Lumen files ask which library.
 * Not while a window or question is open over Lumen (src/main.tsx turns those away).
 */
function useWindowFileDrop() {
  useEffect(() => {
    const takes = (e: DragEvent) =>
      !e.defaultPrevented &&
      hasOutsideFiles(e) &&
      !useStore.getState().dialog &&
      !useStore.getState().editingThemeId &&
      !isAsking() &&
      !isVerseShown();
    const over = (e: DragEvent) => {
      if (!takes(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
    };
    const drop = (e: DragEvent) => {
      if (!takes(e)) return;
      e.preventDefault();
      void dropFiles(Array.from(e.dataTransfer!.files));
    };
    document.addEventListener('dragover', over);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('dragover', over);
      document.removeEventListener('drop', drop);
    };
  }, []);
}

/**
 * A part of the window, on its own: something in it that can't be drawn says so in its place, and the
 * rest goes on working. It's drawn again when it has something else to show (`of`).
 */
function Part({ className, of, children }: { className: string; of: (s: AppState) => unknown; children: ReactNode }) {
  return (
    <Guard
      of={useStore(of)}
      instead={(retry, error) => (
        <div className={`${className} broken-part`} role="alert">
          <p>Lumen ran into a problem here. The rest still works, and your screens aren’t affected.</p>
          <p className="muted small-print">{errorText(error)}</p>
          <button className="btn" onClick={retry}>
            Try Again
          </button>
        </div>
      )}
    >
      {children}
    </Guard>
  );
}

/** The operator window. Should it not be drawn at all, it says so, with a way on. */
export default function ControlApp() {
  return (
    <Guard
      instead={(retry, error) => (
        <div className="broken-window" role="alert">
          <h2>Lumen ran into a problem</h2>
          <p>Your screens keep showing what’s on them.</p>
          <button className="btn primary" onClick={retry}>
            Try Again
          </button>
          <p className="muted small-print">
            If it keeps coming back, something in your library may be damaged. Lumen can open with the sample library instead: yours is
            kept, and Settings ▸ Library saves it to a file.
          </p>
          <button className="btn" onClick={() => (forgetLive(), forgetBackup(), openSampleLibrary())}>
            Open with the Sample Library
          </button>
          <p className="muted small-print">{errorText(error)}</p>
        </div>
      )}
    >
      <OperatorWindow />
    </Guard>
  );
}

function OperatorWindow() {
  const dialog = useStore((s) => s.dialog);
  const setDialog = useCallback((d: typeof dialog) => useStore.getState().setUI({ dialog: d }), []);
  const mode = useStore((s) => s.mode);
  const layout = mode === 'bible' ? 'show' : mode;
  const showMediaBin = useStore((s) => s.showMediaBin);
  const editingTheme = useStore((s) => s.editingThemeId);
  const librarySeq = useLibraryChoice((s) => s.seq);

  const fonts = useStore((s) => s.fonts);

  useEffect(() => startFrameSync(), []);
  useEffect(() => startKeeping(), []);
  // Words still being typed when Lumen closed.
  useEffect(() => void resumeTyping().catch(() => {}), []);
  // Settings ▸ Highlight Color.
  const highlight = useStore((s) => s.settings.highlight);
  useEffect(() => {
    if (highlight && highlight !== 'pink') document.documentElement.dataset.highlight = highlight;
    else delete document.documentElement.dataset.highlight;
  }, [highlight]);
  // PowerPoint and Keynote presentations have no Reflow (their slides are pictures): choosing one leaves it.
  useEffect(
    () =>
      useStore.subscribe((s) => {
        const p = s.selectedPresentationId ? s.presentations[s.selectedPresentationId] : null;
        if (s.mode === 'reflow' && isSlideshow(p)) s.setUI({ mode: 'show' });
      }),
    [],
  );
  // The files of deleted media leave Documents ▸ Lumen with it (the desktop app).
  useEffect(() => startMediaFiles(), []);
  useEffect(() => {
    // Deleted media is kept for Undo until now. Imported slideshows keep their files while they're here.
    const clearAway = async () => {
      // Not while there's a library Lumen couldn't open: what only it uses would go.
      if (unreadLibraries().length) return;
      await clearDeletedMedia();
      const { media, fonts, presentations } = useStore.getState();
      const own = Object.values(presentations).flatMap((p) => ownFiles(p).map((f) => f.id));
      await deleteUnusedBlobs(new Set([...media.map((m) => m.id), ...fonts.map((f) => f.id), ...own, ...stillWaiting()]));
    };
    void clearAway()
      .catch(() => {})
      // Then media Lumen still keeps itself moves into Documents ▸ Lumen ▸ Media (the desktop app).
      .then(() => moveMediaToFolders())
      .catch(() => {});
  }, []);
  useUndoKeys();
  useReplacedMediaFiles();
  useWindowFileDrop();
  useFileCommands();
  useAutoAdvance();
  useEffect(() => startScreenManager(), []);
  // Player can play a random countdown or the outro (src/remote.ts).
  useEffect(() => startPlayerRemote(), []);
  // Documents ▸ Lumen ▸ Libraries keeps a .lumen copy of each presentation (the desktop app),
  useEffect(() => startLibraryFiles(), []);
  // and Backups a copy of the whole library for each day it changed.
  useEffect(() => startBackups(), []);
  const openScreens = useCallback(() => setDialog('screens'), [setDialog]);
  useScreensCommands();
  useViewCommands();
  useWindowCommands();
  useEffect(() => startUpdateChecks(), []);
  // Settings ▸ Verse of the Day.
  useEffect(() => void verseOnOpening(), []);
  useEffect(
    () =>
      window.lumenDesktop?.onMenu((id) => {
        if (id !== 'check-updates') return;
        setDialog('update');
        void checkForUpdates();
      }),
    [setDialog],
  );
  useEffect(() => {
    void registerFonts(fonts);
  }, [fonts]);
  const verse = useVerse((s) => s.shown);
  useShortcuts(dialog === null && !editingTheme && !verse);
  useEditKeys();
  useEditMenuState();
  usePresentationKeys();
  usePresentationMenu();
  useEffect(() => {
    // The desktop app's web view has its own right-click menu (Reload, Inspect…); Lumen's
    // menus replace it, and text fields keep theirs for copy and paste.
    if (!window.lumenDesktop) return;
    const onMenu = (e: MouseEvent) => !isTypingTarget(e.target) && e.preventDefault();
    window.addEventListener('contextmenu', onMenu);
    return () => window.removeEventListener('contextmenu', onMenu);
  }, []);

  const appRef = useRef<HTMLDivElement>(null);
  const savedPanes = useStore((s) => s.settings.panes);
  const spellcheck = useStore((s) => s.settings.spellcheck !== false);
  const panes = { ...DEFAULT_PANES, ...savedPanes };
  const sizes = {
    '--side-w': `${panes.side}px`,
    '--live-w': `${panes.live}px`,
    '--media-h': `${panes.media}px`,
    '--outline-w': `${panes.outline}px`,
    '--inspector-w': `${panes.inspector}px`,
  } as CSSProperties;

  return (
    // Bible mode has Show mode's layout, with the Bible in place of the slides.
    // Text fields take Check Spelling While Typing from here.
    <div
      ref={appRef}
      className={`app mode-${layout} ${layout === 'show' && !showMediaBin ? 'no-media' : ''}`}
      style={sizes}
      spellCheck={spellcheck}
    >
      <Part className="toolbar" of={(s) => s.mode}>
        <Toolbar onSettings={() => setDialog('settings')} onScreens={openScreens} />
      </Part>
      {/* Show's library, slides and media bin stay put (hidden) while editing, so coming back to
          Show is instant rather than rebuilding every list and reloading every thumbnail. */}
      {(layout === 'show' || mode === 'edit' || mode === 'reflow') && (
        <div style={{ display: layout === 'show' ? 'contents' : 'none' }}>
          <Part className="sidebar" of={(s) => `${s.sidebar} ${s.libraryCategory} ${s.activePlaylistId}`}>
            <Sidebar />
          </Part>
          <main className="center">
            <Part className="" of={(s) => `${s.sidebar} ${s.activePlaylistId} ${s.selectedPresentationId}`}>
              {mode === 'bible' ? <BibleView /> : <ShowView />}
            </Part>
          </main>
          {showMediaBin && (
            <>
              <Part className="media-sidebar" of={(s) => s.mediaPlaylistId}>
                <MediaSidebar />
              </Part>
              <Part className="media-content" of={(s) => `${s.mediaFilter} ${s.mediaPlaylistId}`}>
                <MediaContent />
              </Part>
            </>
          )}
        </div>
      )}
      {layout === 'show' && (
        <Part className="live-side" of={(s) => s.live}>
          <LivePanel />
        </Part>
      )}
      <Part className="edit-center" of={(s) => `${s.mode} ${s.selectedPresentationId} ${s.editSlideId} ${s.stageLayoutId}`}>
        {mode === 'edit' && <EditView />}
        {mode === 'reflow' && <ReflowView />}
        {mode === 'layouts' && <StageLayoutsEditor />}
      </Part>
      <PaneSplitters app={appRef} layout={layout} media={showMediaBin} />
      <PairingPrompt />
      <Guard
        of={dialog ?? editingTheme}
        onError={(error) => {
          useStore.getState().setUI({ dialog: null, editingThemeId: null });
          notify(`Lumen couldn’t show that: ${errorText(error)}`, 'error');
        }}
      >
        {dialog === 'settings' && <SettingsDialog onClose={() => setDialog(null)} onScreens={openScreens} />}
        {dialog === 'screens' && <ScreenConfigDialog onClose={() => setDialog(null)} />}
        {dialog === 'labels' && <LabelsDialog onClose={() => setDialog(null)} />}
        {dialog === 'update' && <UpdateDialog onClose={() => setDialog(null)} />}
        {dialog === 'capture' && <CaptureDialog onClose={() => setDialog(null)} />}
        {dialog === 'looks' && <LooksDialog onClose={() => setDialog(null)} />}
        {dialog === 'clearGroups' && <ClearGroupsDialog onClose={() => setDialog(null)} />}
        {dialog === 'textImport' && <TextImportDialog onClose={() => setDialog(null)} />}
        {dialog === 'slideImages' && <SlideImagesDialog onClose={() => setDialog(null)} />}
        {dialog === 'exportThemes' && <ExportThemesDialog onClose={() => setDialog(null)} />}
        {dialog === 'audioLibrary' && <AudioLibraryDialog onClose={() => setDialog(null)} />}
        {dialog === 'importLibrary' && <ImportLibraryDialog key={librarySeq} />}
        {editingTheme && <ThemeEditorDialog />}
      </Guard>
      <Guard of={verse} onError={closeVerse}>
        <VerseOfDay />
      </Guard>
      <Notices />
      <ContextMenuHost />
      <AskHost />
      <AudioPlayer />
      <MediaClock />
    </div>
  );
}
