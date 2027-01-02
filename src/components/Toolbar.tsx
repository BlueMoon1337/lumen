import { useCallback, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { runHistoryCommand, useHistory } from '../history';
import { editorHistoryState } from '../richText';
import { reopenOutputs, setScreensEnabled, useDisplays } from '../outputs';
import { activeOutputs, hostKey } from '../screens';
import { useStore, type Mode } from '../store';
import { applyStyles, resolveTheme } from '../theme';
import { capitalizationOf } from '../textEffects';
import type { ScreenKind, TextStyle, Theme } from '../types';
import { SlidePreview } from './Canvas';
import { openContextMenu } from './ContextMenu';
import { editContext, editEntries, refocus, type EditContext } from './editCommands';
import { enterEditMode } from './slideSelection';
import { fileEntries } from './fileCommands';
import { presentationEntries } from './presentationCommands';
import { screensEntries } from './screensCommands';
import { viewEntries } from './viewCommands';
import { windowEntries } from './windowCommands';
import { useElapsed } from './CaptureDialog';
import { stopCapture, useCapture } from '../capture';
import { checkForUpdates, useUpdates } from '../updates';
import { searchPresentations } from '../search';
import { isSlideshow, REFLOW_NOTICE } from '../slideshows';
import { FontSelect } from './FontSelect';
import { useToolbarPop, type PopoverName } from './toolbarState';
import {
  DRAG_PRESENTATION,
  DRAG_PRESENTATION_IDS,
  Icon,
  IconButton,
  NumberField,
  oneClick,
  Popover,
  setDragLabel,
  shortcut,
  type IconName,
} from './ui';

function Tool({
  icon,
  label,
  active,
  disabled,
  onClick,
  onMouseDown,
  children,
  glyph,
  title,
}: {
  icon?: IconName;
  label: string;
  /** Says why it's off, say (on the tool, since a disabled button shows no tooltip). */
  title?: string;
  active?: boolean;
  disabled?: boolean;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  onMouseDown?: (e: MouseEvent<HTMLButtonElement>) => void;
  children?: ReactNode;
  glyph?: ReactNode;
}) {
  return (
    <div className="tool" title={title}>
      <button
        type="button"
        className={`tool-btn ${active ? 'active' : ''}`}
        disabled={disabled}
        onClick={onClick}
        onMouseDown={onMouseDown}
        title={label}
      >
        <span className="tool-icon">{glyph ?? (icon && <Icon name={icon} size={20} />)}</span>
        <span className="tool-label">{label}</span>
      </button>
      {children}
    </div>
  );
}

/** Reset Section Sizes: every pane back to its original size (also in Settings ▸ Layout). */
function ResetSizesTool() {
  const resized = useStore((s) => !!s.settings.panes && Object.keys(s.settings.panes).length > 0);
  return (
    <Tool
      icon="layout"
      label="Reset Sizes"
      title={
        resized
          ? 'Reset Section Sizes: put every section back to its original size'
          : 'Reset Section Sizes: the sections are their original sizes'
      }
      disabled={!resized}
      onClick={() => useStore.getState().updateSettings({ panes: undefined })}
    />
  );
}

/** Settings, with a dot when a newer Lumen is ready to install (its Update button is in Settings). */
function SettingsTool({ onClick }: { onClick: () => void }) {
  const u = useUpdates();
  const ready = u.status === 'available' || u.status === 'installing';
  return (
    <div className="tool">
      <button
        type="button"
        className={`tool-btn ${ready ? 'update-ready' : ''}`}
        title={ready && u.found ? `Settings · Lumen ${u.found.version} is available` : 'Settings'}
        onClick={onClick}
      >
        <span className="tool-icon">
          <Icon name="gear" size={20} />
          {ready && <span className="update-dot" />}
        </span>
        <span className="tool-label">Settings</span>
      </button>
    </div>
  );
}

/** While a capture records: a red dot and how long it's been going; a click stops it. */
function CaptureIndicator() {
  const capture = useCapture();
  const time = useElapsed(capture.startedAt);
  if (!capture.recording) return null;
  return (
    <button
      type="button"
      className="capture-rec"
      disabled={capture.stopping}
      onClick={() => void stopCapture()}
      onContextMenu={(e) => (e.preventDefault(), useStore.getState().setUI({ dialog: 'capture' }))}
      title={`Recording to ${capture.file ?? ''}. Click to stop · Right-click for Capture Settings`}
    >
      <span className="capture-dot" />
      {capture.stopping ? 'Finishing…' : time}
    </button>
  );
}

/** Audience / Stage: on (green) when that kind's screens are enabled and showing, as in ProPresenter. */
function ScreenTool({ kind, label, onConfigure }: { kind: ScreenKind; label: string; onConfigure: () => void }) {
  const setup = useStore((s) => s.screens);
  const displays = useDisplays((s) => s.displays);
  const openHosts = useDisplays((s) => s.openHosts);
  const enabled = kind === 'audience' ? setup.audienceEnabled : setup.stageEnabled;
  const wanted = activeOutputs(setup, displays).filter((p) => p.kind === kind);
  const showing = wanted.filter((p) => openHosts.includes(hostKey(p))).length;
  const hasScreens = setup.screens.some((x) => x.kind === kind);
  const title = !hasScreens
    ? `No ${label.toLowerCase()} screens. Click to set one up.`
    : `${label}: ${enabled ? `on, ${showing} of ${wanted.length} output${wanted.length === 1 ? '' : 's'} showing` : 'off'}. Right-click to configure.`;
  return (
    <div className="tool" onContextMenu={(e) => (e.preventDefault(), onConfigure())}>
      <button
        type="button"
        className="tool-btn"
        title={title}
        onClick={oneClick(() => {
          if (!hasScreens) return onConfigure();
          // Windows the operator closed (or a browser blocked) reopen on the next click.
          if (enabled && showing < wanted.length) reopenOutputs();
          else setScreensEnabled(kind, !enabled);
        })}
      >
        <span className="tool-icon">
          <span className={`screen-ring ${enabled ? (showing < wanted.length ? 'partial' : 'on') : ''}`} />
        </span>
        <span className="tool-label">{label}</span>
      </button>
    </div>
  );
}

export function Toolbar({ onSettings, onScreens }: { onSettings: () => void; onScreens: () => void }) {
  const mode = useStore((s) => s.mode);
  const hasSelection = useStore((s) => !!s.selectedPresentationId && !!s.presentations[s.selectedPresentationId]);
  const pictures = useStore((s) => isSlideshow(s.selectedPresentationId ? s.presentations[s.selectedPresentationId] : null));
  const showMediaBin = useStore((s) => s.showMediaBin);
  const pop = useToolbarPop((s) => s.pop);
  const close = useCallback(() => useToolbarPop.setState({ pop: null }), []);
  const toggle = (name: PopoverName) => useToolbarPop.setState((s) => ({ pop: s.pop === name ? null : name }));
  const setMode = (m: Mode) => useStore.getState().setUI({ mode: m });
  const macInset = window.lumenDesktop?.platform === 'darwin';

  return (
    // In the desktop app, dragging the toolbar's background moves the window (data-tauri-drag-region).
    <header className={`toolbar ${macInset ? 'mac-inset' : ''}`} data-tauri-drag-region>
      <div className="tool-group">
        <Tool icon="search" label="Search" active={pop === 'search'} onClick={() => toggle('search')}>
          <Popover open={pop === 'search'} onClose={close} className="search-pop">
            <SearchPopover onDone={close} />
          </Popover>
        </Tool>
      </div>
      <div className="tool-group">
        <Tool glyph={<span className="tool-glyph">Aa</span>} label="Text" active={pop === 'text'} onClick={() => toggle('text')}>
          <Popover open={pop === 'text'} onClose={close} className="text-pop">
            <TextPopover />
          </Popover>
        </Tool>
        <Tool icon="theme" label="Theme" active={pop === 'theme'} onClick={() => toggle('theme')}>
          <Popover open={pop === 'theme'} onClose={close} className="theme-pop">
            <ThemePopover />
          </Popover>
        </Tool>
      </div>
      <div className="tool-group">
        <Tool icon="play" label="Show" active={mode === 'show'} onClick={() => setMode('show')} />
        <Tool icon="edit" label="Edit" active={mode === 'edit'} disabled={!hasSelection} onClick={enterEditMode} />
        <Tool
          icon="reflow"
          label="Reflow"
          active={mode === 'reflow'}
          disabled={!hasSelection || pictures}
          title={pictures ? REFLOW_NOTICE : undefined}
          onClick={() => setMode('reflow')}
        />
        <Tool icon="bible" label="Bible" active={mode === 'bible'} onClick={() => setMode(mode === 'bible' ? 'show' : 'bible')} />
        <Tool
          icon="more"
          label="More"
          // Edit's commands work where the focus was before the menu took it: on a press, where it
          // is now; from the keyboard (the focus on More itself), where it was before the toolbar.
          // A slide's words being typed keep the focus (and stay open) for the menu's text commands.
          onMouseDown={(e) => {
            moreContext = editContext();
            if (moreContext.kind === 'text') e.preventDefault();
          }}
          onClick={(e) => {
            if (e.detail === 0) moreContext = editContext(focusBeforeToolbar?.isConnected ? focusBeforeToolbar : document.body);
            openMoreMenu(e.currentTarget, { onBible: () => setMode('bible'), onSettings });
          }}
        />
      </div>
      <div className="toolbar-spacer" data-tauri-drag-region />
      <div className="tool-group">
        <ResetSizesTool />
        <Tool
          icon="image"
          label="Media"
          active={showMediaBin && mode === 'show'}
          // From Edit, Reflow or the Bible: back to Show with the Media bin open.
          onClick={() => useStore.getState().setUI({ showMediaBin: !(showMediaBin && mode === 'show'), mode: 'show' })}
        />
      </div>
      <CaptureIndicator />
      <div className="tool-group">
        <ScreenTool kind="audience" label="Audience" onConfigure={onScreens} />
        <ScreenTool kind="stage" label="Stage" onConfigure={onScreens} />
      </div>
      <div className="tool-group">
        <SettingsTool onClick={onSettings} />
      </div>
    </header>
  );
}

function SearchPopover({ onDone }: { onDone: () => void }) {
  const presentations = useStore((s) => s.presentations);
  const [query, setQuery] = useState('');

  const results = useMemo(() => searchPresentations(presentations, query), [presentations, query]);

  const open = (id: string) => {
    const s = useStore.getState();
    const p = s.presentations[id];
    s.select(id);
    // Bible mode and the stage layouts editor don't show presentations: a result picked there opens in Show.
    const mode = s.mode === 'layouts' || s.mode === 'bible' ? 'show' : s.mode;
    s.setUI({ sidebar: 'library', libraryCategory: p.category, mode });
    onDone();
  };

  return (
    <>
      <label className="pop-search">
        <Icon name="search" size={14} />
        <input
          autoFocus
          placeholder="Search titles, lyrics and CCLI #"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && results[0] && open(results[0].id)}
        />
      </label>
      <ul className="pop-results">
        {results.map((r) => (
          <li key={r.id}>
            <button
              onClick={() => open(r.id)}
              // Dragged to the playlist (or onto a playlist in the sidebar), as from the library.
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(DRAG_PRESENTATION, r.id);
                e.dataTransfer.setData(DRAG_PRESENTATION_IDS, JSON.stringify([r.id]));
                e.dataTransfer.effectAllowed = 'copy';
                setDragLabel(e, r.title);
              }}
            >
              <Icon name="slides" size={14} />
              <span className="pop-result-title">{r.title}</span>
              {r.line && <span className="pop-result-line">{r.line}</span>}
            </button>
          </li>
        ))}
        {query.trim() && results.length === 0 && <li className="pop-empty">No matches</li>}
      </ul>
    </>
  );
}

function TextPopover() {
  const p = useStore((s) => (s.selectedPresentationId ? s.presentations[s.selectedPresentationId] : undefined));
  const themes = useStore((s) => s.themes);
  const settings = useStore((s) => s.settings);
  if (!p) return <p className="pop-empty">Select a presentation to format its text.</p>;

  const eff = applyStyles(resolveTheme({ themes, settings }, p), p.style);
  const set = (patch: TextStyle) => useStore.getState().updatePresentation(p.id, { style: { ...p.style, ...patch } });

  return (
    <div className="text-pop-body">
      <div className="pop-title">Text · {p.title}</div>
      <div className="pop-row">
        <FontSelect value={eff.fontFamily} onChange={(fontFamily) => set({ fontFamily })} />
        <NumberField
          className="num"
          min={12}
          max={300}
          value={eff.fontSize}
          onChange={(fontSize) => set({ fontSize })}
          aria-label="Size"
          title="Maximum size"
        />
        <input type="color" value={eff.color} onChange={(e) => set({ color: e.target.value })} aria-label="Color" />
      </div>
      <div className="pop-row">
        <div className="seg">
          <button
            className={eff.fontWeight >= 600 ? 'on' : ''}
            onClick={() => set({ fontWeight: eff.fontWeight >= 600 ? 400 : 700 })}
            title="Bold"
          >
            <b>B</b>
          </button>
          <button className={eff.italic ? 'on' : ''} onClick={() => set({ italic: !eff.italic })} title="Italic">
            <i>I</i>
          </button>
          <button
            className={capitalizationOf(eff) === 'upper' ? 'on' : ''}
            onClick={() => {
              const upper = capitalizationOf(eff) !== 'upper';
              set({ uppercase: upper, capitalization: upper ? 'upper' : 'none' });
            }}
            title="All caps"
          >
            AA
          </button>
        </div>
        <AlignButtons theme={eff} onChange={set} />
      </div>
      <div className="pop-foot">
        <span className="muted">Applies to every slide in this presentation.</span>
        <button
          className="btn small"
          disabled={!p.style}
          onClick={() => useStore.getState().updatePresentation(p.id, { style: undefined })}
        >
          Use theme
        </button>
      </div>
    </div>
  );
}

export function AlignButtons({ theme, onChange }: { theme: Pick<Theme, 'textAlign' | 'verticalAlign'>; onChange: (s: TextStyle) => void }) {
  return (
    <>
      <div className="seg">
        {(['left', 'center', 'right'] as const).map((a) => (
          <button key={a} className={theme.textAlign === a ? 'on' : ''} onClick={() => onChange({ textAlign: a })} title={`Align ${a}`}>
            <Icon name={a === 'left' ? 'alignLeft' : a === 'center' ? 'alignCenter' : 'alignRight'} size={14} />
          </button>
        ))}
      </div>
      <div className="seg">
        {(['top', 'middle', 'bottom'] as const).map((a) => (
          <button
            key={a}
            className={theme.verticalAlign === a ? 'on' : ''}
            onClick={() => onChange({ verticalAlign: a })}
            title={`Align ${a}`}
          >
            <Icon name={a === 'top' ? 'alignTop' : a === 'middle' ? 'alignMiddle' : 'alignBottom'} size={14} />
          </button>
        ))}
      </div>
    </>
  );
}

const SAMPLE = 'Amazing grace, how sweet the sound\nThat saved a wretch like me';
/** How long a click on a theme waits for a second one (a double-click edits instead). */
const DOUBLE_CLICK_MS = 250;

function ThemePopover() {
  const themes = useStore((s) => s.themes);
  const defaultId = useStore((s) => s.settings.defaultThemeId);
  const p = useStore((s) => (s.selectedPresentationId ? s.presentations[s.selectedPresentationId] : undefined));
  const s = useStore.getState();
  const activeId = p ? (themes.some((t) => t.id === p.themeId) ? p.themeId : defaultId) : null;
  const applying = useRef<number | undefined>(undefined);

  return (
    <>
      <div className="pop-title">
        Themes
        <IconButton icon="plus" title="New theme" onClick={() => s.createTheme()} />
      </div>
      <div className="theme-grid">
        {themes.map((t) => (
          <div
            key={t.id}
            className={`theme-card ${activeId === t.id ? 'selected' : ''}`}
            onClick={(e) => {
              // A double-click opens the theme without applying it: the click waits to see if a second follows.
              window.clearTimeout(applying.current);
              if (e.detail > 1 || !p) return;
              applying.current = window.setTimeout(() => s.updatePresentation(p.id, { themeId: t.id }), DOUBLE_CLICK_MS);
            }}
            onDoubleClick={() => {
              window.clearTimeout(applying.current);
              s.setUI({ editingThemeId: t.id });
            }}
          >
            <div className="theme-card-canvas">
              <SlidePreview text={SAMPLE} theme={t} />
            </div>
            <div className="theme-card-name">
              <span className="list-label">{t.name}</span>
              {defaultId === t.id && <span className="badge">Default</span>}
              <IconButton icon="edit" title="Edit theme" onClick={() => s.setUI({ editingThemeId: t.id })} />
            </div>
          </div>
        ))}
      </div>
      <div className="pop-foot muted">
        {p
          ? `Click a theme to apply it to “${p.title}”. Double-click to edit.`
          : 'Select a presentation to apply a theme. Double-click to edit.'}
      </div>
    </>
  );
}

/** Where the focus was when More was pressed. */
let moreContext: EditContext | null = null;

/** The last thing focused outside the toolbar (and its menus), for More opened from the keyboard. */
let focusBeforeToolbar: Element | null = null;
if (typeof document !== 'undefined')
  document.addEventListener('focusin', (e) => {
    if (e.target instanceof Element && !e.target.closest('.toolbar, .context-menu')) focusBeforeToolbar = e.target;
  });

/**
 * More: the menu bar's File and Edit menus (for a browser, which has no menu bar), and the
 * windows.
 */
function openMoreMenu(button: HTMLElement, { onBible, onSettings }: { onBible: () => void; onSettings: () => void }) {
  // A slide's words being typed: their own Undo, as the desktop menu has it.
  const editor = editorHistoryState();
  const { undo, redo } = editor ?? useHistory.getState();
  const ctx = moreContext ?? editContext();
  moreContext = null;
  const r = button.getBoundingClientRect();
  openContextMenu({ clientX: r.left, clientY: r.bottom + 4, preventDefault() {}, stopPropagation() {}, currentTarget: button }, [
    { label: 'File', submenu: fileEntries },
    {
      label: 'Edit',
      submenu: () => [
        {
          label: undo ? `Undo ${undo}` : 'Undo',
          shortcut: shortcut('Z'),
          disabled: !undo && (!!editor || ctx.kind !== 'text'),
          action: () => (refocus(ctx), runHistoryCommand('undo')),
        },
        {
          label: redo ? `Redo ${redo}` : 'Redo',
          shortcut: shortcut('Z', false, true),
          disabled: !redo && (!!editor || ctx.kind !== 'text'),
          action: () => (refocus(ctx), runHistoryCommand('redo')),
        },
        '-',
        ...editEntries(ctx),
      ],
    },
    { label: 'Presentation', submenu: presentationEntries },
    { label: 'Screens', submenu: screensEntries },
    { label: 'View', submenu: viewEntries },
    { label: 'Window', submenu: windowEntries },
    '-',
    { label: 'Bible…', action: onBible },
    window.lumenDesktop && {
      label: 'Check for Updates…',
      action: () => {
        useStore.getState().setUI({ dialog: 'update' });
        void checkForUpdates();
      },
    },
    { label: 'Settings & Shortcuts…', action: onSettings },
  ]);
}
