import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { DetectedDisplay } from './screens';
import { mimeFromName } from './mime';
import type { DesktopOutputRequest } from './outputs';
import { uid } from './util';

/** Subscribes to an event from the desktop app; the returned function unsubscribes, even before listening has started. */
function subscribe<T>(event: string, cb: (payload: T) => void): () => void {
  let stop: (() => void) | undefined;
  let stopped = false;
  void listen<T>(event, (e) => cb(e.payload)).then((unlisten) => {
    if (stopped) unlisten();
    else stop = unlisten;
  });
  return () => {
    stopped = true;
    stop?.();
  };
}

/** Where files chosen in an Open panel, or copied in Finder, are, for those whose bytes weren't read; and which part (where it starts, its size), for a part of one. */
const onDisk = new WeakMap<Blob, { path: string; part?: [number, number] }>();

/** Stands for a file that's left on the disk: it has a name, a type and a size, and no bytes to read here. */
function leftOnDisk(name: string, type: string, size: number, where: { path: string; part?: [number, number] }): File {
  const file = new File([], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  onDisk.set(file, where);
  return file;
}

/**
 * A file chosen in an Open panel or copied in Finder. A video or a track is left on the disk, for
 * copyMediaFile to copy from there: it can be more than the page can hold. So is a Lumen file with
 * media in it (a bundle), and a PowerPoint, which are read a part at a time (zip.ts).
 */
async function openedFile({ name, path, size }: { name: string; path: string; size: number }): Promise<File> {
  const type = mimeFromName(name);
  if (/^(video|audio)\//.test(type) || /\.(lumen(bundle|playlist|themes)|p(pt|ps)[xm])$/i.test(name))
    return leftOnDisk(name, type, size, { path });
  return new File([await invoke<ArrayBuffer>('read_opened_file', { path })], name, { type });
}

/**
 * In Lumen's desktop app (src-tauri), connects the shared code to it through
 * `window.lumenDesktop`. In a browser this does nothing.
 */
export function installDesktopBridge() {
  if (!isTauri() || window.lumenDesktop) return;
  repaintOnWindowChanges();
  const ua = navigator.userAgent;
  window.lumenDesktop = {
    platform: /Mac/.test(ua) ? 'darwin' : /Windows/.test(ua) ? 'win32' : 'linux',
    getDisplays: () => invoke<DetectedDisplay[]>('get_displays'),
    onDisplaysChanged: (cb) => subscribe('displays-changed', cb),
    setOutputs: (outputs: DesktopOutputRequest[]) => invoke('set_outputs', { outputs }),
    onOutputsChanged: (cb) => {
      const stop = subscribe('outputs-changed', cb);
      void invoke<string[]>('open_outputs').then(cb);
      return stop;
    },
    onMenu: (cb) => subscribe('menu', cb),
    setMenuState: (state) => void invoke('set_menu_state', { state }),
    setUndoState: (state) => void invoke('set_undo_state', { state }),
    captureOpen: (folder, name) => invoke<string>('capture_open', { folder, name }),
    captureWrite: (data) => invoke('capture_write', data),
    captureClose: () => invoke('capture_close'),
    chooseCaptureFolder: () => invoke<string | null>('choose_capture_folder'),
    setFileState: (state) => void invoke('set_file_state', { state }),
    // File contents go as the raw request body; names in headers, encoded so any name survives.
    saveFile: ({ name, data, kind, extensions }) =>
      invoke<string | null>('save_file', data, {
        headers: {
          'x-file-name': encodeURIComponent(name),
          'x-file-kind': encodeURIComponent(kind),
          'x-file-extensions': encodeURIComponent(extensions.join(',')),
        },
      }),
    chooseSavePlace: (options) => invoke<string | null>('choose_save_place', options),
    saveZip: async (path, entries, progress) => {
      // What the page keeps itself goes ahead, a piece at a time.
      const held: string[] = [];
      try {
        const list = [];
        for (const { name, contents } of entries) {
          if (contents instanceof Uint8Array || contents instanceof Blob) {
            const id = uid();
            held.push(id);
            const bytes = contents instanceof Blob ? new Uint8Array(await contents.arrayBuffer()) : contents;
            await invoke('hold_for_zip', bytes, { headers: { 'x-held': id } });
            list.push({ name, held: id });
          } else list.push({ name, folder: contents.folder, file: contents.name });
        }
        await invoke('save_zip', { path, entries: list, progress: new Channel<number>(progress) });
      } catch (e) {
        void invoke('drop_for_zip', { ids: held });
        throw e;
      }
    },
    chooseAppPlace: (format) => invoke<string | null>('choose_app_place', { format }),
    exportApp: (path) => invoke('export_app', { path }),
    chooseExportFolder: () => invoke<string | null>('choose_export_folder'),
    exportFilesThere: (folder, names) => invoke<string[]>('export_files_there', { folder, names }),
    writeExportFile: (folder, name, data) =>
      invoke('write_export_file', data, { headers: { 'x-folder': encodeURIComponent(folder), 'x-file-name': encodeURIComponent(name) } }),
    finderFile: (folder, name, size, head, tail) =>
      invoke('finder_file', { folder, name, size, head: head && Array.from(head), tail: tail && Array.from(tail) }),
    writeFinderFile: (folder, name, data) =>
      invoke('write_finder_file', data, { headers: { 'x-file-name': encodeURIComponent(name), 'x-folder': encodeURIComponent(folder) } }),
    copyMediaFile: (file, folder, name, progress) => {
      const from = onDisk.get(file);
      return from ? invoke('copy_media_file', { ...from, folder, name, progress: new Channel<number>(progress) }) : null;
    },
    filePart: (file, at, size) => {
      const from = onDisk.get(file);
      return from ? leftOnDisk('', '', size, { path: from.path, part: [(from.part?.[0] ?? 0) + at, size] }) : null;
    },
    readFile: (file) => {
      const from = onDisk.get(file);
      if (!from) return null;
      const [at, size] = from.part ?? [0, file.size];
      return invoke<ArrayBuffer>('read_opened_part', { path: from.path, at, size });
    },
    saveMediaPiece: (folder, name, part, at, data, last) =>
      invoke<string | null>('save_media_piece', data, {
        headers: {
          'x-file-name': encodeURIComponent(name),
          'x-folder': encodeURIComponent(folder),
          'x-part': part,
          'x-at': String(at),
          'x-last': last ? 'yes' : 'no',
        },
      }),
    dropMediaPart: (folder, part) => invoke('drop_media_part', { folder, part }),
    revealFinderFile: (folder, name) => invoke('reveal_finder_file', { folder, name }),
    lumenFolder: () => invoke<string>('lumen_folder'),
    lumenFileExists: (folder, name) => invoke<boolean>('lumen_file_exists', { folder, name }),
    mediaFolderFiles: (folder) => invoke<string[]>('media_folder_files', { folder }),
    lumenFileStamps: (folder, names) => invoke<(string | null)[]>('lumen_file_stamps', { folder, names }),
    mediaServers: () => invoke<string[]>('media_servers'),
    readLumenFile: (folder, name) => invoke<ArrayBuffer>('read_lumen_file', { folder, name }),
    renameMediaFile: (folder, name, to) => invoke<string | null>('rename_media_file', { folder, name, to }),
    removeLumenFile: (folder, name) => invoke('remove_lumen_file', { folder, name }),
    setAsideMedia: (folder, name, item) => invoke<boolean>('set_aside_media', { folder, name, item }),
    bringBackMedia: (folder, item) => invoke<string | null>('bring_back_media', { folder, item }),
    clearDeletedMedia: (library) => invoke('clear_deleted_media', { library }),
    revealLumenFolder: (folder) => invoke('reveal_lumen_folder', { folder }),
    readClipboardText: () => invoke<string | null>('read_clipboard_text'),
    clipboardFiles: async () => {
      const copied = await invoke<{ name: string; path: string; size: number }[]>('clipboard_files');
      // Only media is read: a large file of another kind (a zip, say) isn't.
      return Promise.all(copied.filter((f) => /^(image|video|audio)\//.test(mimeFromName(f.name))).map(openedFile));
    },
    clipboardImage: async () => {
      const png = await invoke<ArrayBuffer>('clipboard_image');
      return png.byteLength ? png : null;
    },
    writeClipboardText: (text) => invoke('write_clipboard_text', { text }),
    setEditState: (state) => void invoke('set_edit_state', { state }),
    setPresentationState: (state) => void invoke('set_presentation_state', { state }),
    setViewState: (state) => void invoke('set_view_state', { state }),
    setWindowState: (state) => void invoke('set_window_state', { state }),
    runWindowCommand: (id) => invoke('run_window_command', { id }),
    appVersion: () => invoke<string>('app_version'),
    hasUpdateToken: () => invoke<boolean>('has_update_token'),
    setUpdateToken: (token) => invoke('set_update_token', { token }),
    checkUpdate: () => invoke('check_update'),
    installUpdate: () => invoke('install_update'),
    onUpdateProgress: (cb) => subscribe('update-progress', cb),
    updateBlocker: () => invoke<string | null>('update_blocker'),
    ...(/Mac/.test(ua)
      ? {
          keynoteExport: (name: string, data: Uint8Array) =>
            invoke('keynote_export', data, { headers: { 'x-file-name': encodeURIComponent(name) } }),
        }
      : {}),
    keynoteImage: (id, index) => invoke<ArrayBuffer>('keynote_image', { id, index }),
    keynotePptx: (id) => invoke<ArrayBuffer>('keynote_pptx', { id }),
    keynoteDone: (id) => invoke('keynote_done', { id }),
    setRemoteStatus: (status) => void invoke('remote_status', { status }),
    onRemotePlay: (cb) => subscribe('remote-play', cb),
    onRemotePair: (cb) => subscribe('remote-pair', cb),
    remotePlayers: () => invoke('remote_players'),
    remoteUnpair: (id) => invoke('remote_unpair', { id }),
    remoteCancelPairing: () => invoke('remote_cancel_pairing'),
    openAtLogin: () => invoke<boolean>('open_at_login'),
    setOpenAtLogin: (on) => invoke('set_open_at_login', { on }),
    interfaceUpdates: {
      state: () => invoke('interface_state'),
      pick: async () => {
        const opened = await invoke<{ files: { path: string }[] }>('open_files', {
          options: { extensions: ['zip'], kind: 'Lumen Update', multiple: false, folder: false },
        });
        return opened.files[0]?.path ?? null;
      },
      check: (path) => invoke('check_interface_package', { path }),
      install: (path) => invoke('install_interface_package', { path }),
      goBack: () => invoke('interface_go_back'),
    },
    diskImages: /Mac/.test(ua)
      ? {
          pick: async () => {
            const opened = await invoke<{ files: { path: string }[] }>('open_files', {
              options: { extensions: ['dmg'], kind: 'Lumen Disk Image', multiple: false, folder: false },
            });
            return opened.files[0]?.path ?? null;
          },
          check: (path) => invoke('check_disk_image', { path }),
          install: (path) => invoke('install_disk_image', { path }),
        }
      : undefined,
    openFiles: async (options) => {
      const opened = await invoke<{ folder: string | null; files: { name: string; path: string; size: number }[] }>('open_files', {
        options,
      });
      return { folder: opened.folder, files: await Promise.all(opened.files.map(openedFile)) };
    },
  };
}

/**
 * Redraws the whole window after it's moved, resized, put in or out of full screen, moved to
 * another screen, or brought back to the front. The Mac web view (with the title bar laid over
 * the window) sometimes leaves the old picture behind after those, so parts of the window show
 * twice, one copy a little below the other. Promoting the page to its own layer for a frame makes
 * it draw everything again.
 */
function repaintOnWindowChanges() {
  let timer = 0;
  const repaint = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      const root = document.documentElement;
      root.classList.add('repaint');
      requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('repaint')));
    }, 120);
  };
  const win = getCurrentWindow();
  void win.onResized(repaint);
  void win.onMoved(repaint);
  void win.onScaleChanged(repaint);
  void win.onFocusChanged(({ payload: focused }) => focused && repaint());
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && repaint());
}
