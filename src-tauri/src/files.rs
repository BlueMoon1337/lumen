//! Opening and saving files, and reading the clipboard, for the File menu. The web view can't
//! do these for a menu command: it only shows a file chooser for a click in the page, a download
//! link does nothing in it, and it can't read the clipboard. So the system's Open and Save
//! panels run here; files opened come back as bytes, and exports come here as bytes.

use std::collections::HashSet;
use std::io::{Cursor, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};

/// The folders chosen for exports of several files (slide images). Files are only written there.
#[derive(Default)]
pub struct ExportFolders(Mutex<HashSet<PathBuf>>);

impl ExportFolders {
    fn get(&self, path: &str) -> Result<PathBuf, String> {
        let path = PathBuf::from(path);
        if !self.0.lock().map_err(|e| e.to_string())?.contains(&path) {
            return Err("That folder wasn’t chosen for an export.".into());
        }
        Ok(path)
    }
}

/// Where the operator chose, in a Save panel, to save what's made after it closes (a zip of media, a
/// copy of Lumen). Only there is anything written.
#[derive(Default)]
pub struct SavePlaces(Mutex<HashSet<PathBuf>>);

impl SavePlaces {
    pub(crate) fn add(&self, path: &Path) -> Result<String, String> {
        self.0.lock().map_err(|e| e.to_string())?.insert(path.to_path_buf());
        Ok(path.display().to_string())
    }

    /// The place, to save there once.
    pub(crate) fn take(&self, path: &str) -> Result<PathBuf, String> {
        let path = PathBuf::from(path);
        if !self.0.lock().map_err(|e| e.to_string())?.remove(&path) {
            return Err("That wasn’t chosen in a Save panel.".into());
        }
        Ok(path)
    }
}

/// Files the operator chose in an Open panel. Only these can be read.
#[derive(Default)]
pub struct OpenedFiles(Mutex<HashSet<PathBuf>>);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenOptions {
    /// Extensions to offer, without dots; empty for any file.
    extensions: Vec<String>,
    /// What the filter is called, e.g. "Songs and Playlists".
    kind: String,
    multiple: bool,
    /// Choose a folder, and get the files in it (and its subfolders) with those extensions.
    folder: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedFile {
    name: String,
    path: String,
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    /// The chosen folder's name, when a folder was chosen.
    folder: Option<String>,
    files: Vec<OpenedFile>,
}

/// A folder holds at most this many files to open, looking this deep.
const MAX_FILES: usize = 5000;
const MAX_DEPTH: usize = 4;

fn matches(path: &Path, extensions: &[String]) -> bool {
    extensions.is_empty()
        || path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| extensions.iter().any(|x| x.eq_ignore_ascii_case(e)))
}

/// The files in a folder and its subfolders, skipping hidden ones, in name order.
fn files_in(dir: &Path, extensions: &[String], depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut paths: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|e| e.path())).collect();
    paths.sort();
    for path in paths {
        if out.len() >= MAX_FILES {
            return;
        }
        if path.file_name().and_then(|n| n.to_str()).is_none_or(|n| n.starts_with('.')) {
            continue;
        }
        if path.is_dir() {
            if depth < MAX_DEPTH {
                files_in(&path, extensions, depth + 1, out);
            }
        } else if matches(&path, extensions) {
            out.push(path);
        }
    }
}

/// Undoes the front end's `encodeURIComponent`, which keeps any file name safe in a header.
fn decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Some(byte) = std::str::from_utf8(&bytes[i + 1..i + 3])
                .ok()
                .and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(byte);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(crate) fn header(request: &Request<'_>, name: &str) -> String {
    decode(request.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or_default())
}

fn body(request: &Request<'_>) -> Result<Vec<u8>, String> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        InvokeBody::Json(_) => Err("There was nothing to save.".into()),
    }
}

/// A dialog in front of the operator window.
pub(crate) fn dialog(app: &AppHandle) -> FileDialogBuilder<tauri::Wry> {
    let builder = app.dialog().file();
    match app.get_webview_window("main") {
        Some(window) => builder.set_parent(&window),
        None => builder,
    }
}

/// Shows the Open panel (for files, or a folder) and says what was chosen. Read each file with `read_opened_file`.
#[tauri::command]
pub async fn open_files(app: AppHandle, opened: tauri::State<'_, OpenedFiles>, options: OpenOptions) -> Result<Opened, String> {
    let mut panel = dialog(&app);
    let extensions: Vec<&str> = options.extensions.iter().map(String::as_str).collect();
    if !options.folder && !extensions.is_empty() {
        panel = panel.add_filter(&options.kind, &extensions);
    }
    let mut folder = None;
    let paths: Vec<PathBuf> = if options.folder {
        let Some(dir) = panel.blocking_pick_folder() else {
            return Ok(Opened {
                folder: None,
                files: vec![],
            });
        };
        let dir = dir.into_path().map_err(|e| e.to_string())?;
        folder = dir.file_name().map(|n| n.to_string_lossy().into_owned());
        let mut found = Vec::new();
        files_in(&dir, &options.extensions, 0, &mut found);
        found
    } else if options.multiple {
        panel
            .blocking_pick_files()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|p| p.into_path().ok())
            .collect()
    } else {
        panel.blocking_pick_file().and_then(|p| p.into_path().ok()).into_iter().collect()
    };
    let mut allowed = opened.0.lock().map_err(|e| e.to_string())?;
    let files = paths
        .into_iter()
        .map(|path| {
            let file = OpenedFile {
                name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                path: path.display().to_string(),
                size: std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
            };
            allowed.insert(path);
            file
        })
        .collect();
    Ok(Opened { folder, files })
}

/// The contents of a file chosen in an Open panel (only those can be read).
pub(crate) fn read_opened(opened: &OpenedFiles, path: &str) -> Result<Vec<u8>, String> {
    let path = opened_path(opened, path)?;
    std::fs::read(&path).map_err(|e| format!("Couldn’t open {}: {e}", path.display()))
}

/// A file chosen in an Open panel (only those can be used), for what reads it itself.
pub(crate) fn opened_path(opened: &OpenedFiles, path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(path);
    if !opened.0.lock().map_err(|e| e.to_string())?.contains(&path) {
        return Err("That file wasn’t chosen in an Open panel.".into());
    }
    Ok(path)
}

/// The contents of a file chosen in an Open panel.
#[tauri::command]
pub async fn read_opened_file(opened: tauri::State<'_, OpenedFiles>, path: String) -> Result<Response, String> {
    Ok(Response::new(read_opened(&opened, &path)?))
}

/// Part of a file chosen in an Open panel: `size` bytes, `at` this many in. (A bundle holds videos, and
/// can be more than a web view can hold.)
#[tauri::command]
pub async fn read_opened_part(opened: tauri::State<'_, OpenedFiles>, path: String, at: u64, size: u64) -> Result<Response, String> {
    let path = opened_path(&opened, &path)?;
    part(&path, at, size)
        .map(Response::new)
        .map_err(|e| format!("Couldn’t read {}: {e}", path.display()))
}

fn part(path: &Path, at: u64, size: u64) -> std::io::Result<Vec<u8>> {
    let mut file = std::fs::File::open(path)?;
    file.seek(SeekFrom::Start(at))?;
    let mut bytes = Vec::new();
    if file.take(size).read_to_end(&mut bytes)? as u64 != size {
        return Err(std::io::Error::other("part of it is missing"));
    }
    Ok(bytes)
}

/// Writes a file. When it replaces one and the disk is too full for it, the old one is left as it
/// was: the room it needs is taken first, and only then is the old one written over. (Writing it
/// beside the old one and swapping them would do too, but macOS asks the operator before Lumen may
/// touch any file in the folder besides the one chosen in the Save panel.)
pub(crate) fn write_over(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    copy_over(path, &mut Cursor::new(bytes), bytes.len() as u64)
}

fn copy_over(path: &Path, from: &mut (impl Read + Seek), size: u64) -> std::io::Result<()> {
    let new = !path.exists();
    let mut file = std::fs::File::options().write(true).create(true).truncate(false).open(path)?;
    let old = file.metadata()?.len();
    let shared = old.min(size);
    let mut rest = || {
        from.seek(SeekFrom::Start(shared))?;
        file.seek(SeekFrom::Start(shared))?;
        pump(from, &mut file, &mut |_| {})
    };
    if let Err(e) = rest() {
        let _ = file.set_len(old);
        drop(file);
        if new {
            let _ = std::fs::remove_file(path);
        }
        return Err(e);
    }
    from.rewind()?;
    file.rewind()?;
    pump(&mut from.take(shared), &mut file, &mut |_| {})?;
    file.set_len(size)
}

/// Copies all there is, telling `moved` of each piece's size.
pub(crate) fn pump(from: &mut impl Read, to: &mut impl Write, moved: &mut impl FnMut(u64)) -> std::io::Result<()> {
    let mut bytes = vec![0; 1 << 20];
    loop {
        match from.read(&mut bytes) {
            Ok(0) => return Ok(()),
            Ok(n) => {
                to.write_all(&bytes[..n])?;
                moved(n as u64);
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
}

/// For `pump`: tells `progress` how much of `size` is done, in percent, each time that changes.
pub(crate) fn percents(size: u64, progress: impl Fn(u64)) -> impl FnMut(u64) {
    let (mut done, mut told) = (0, 0);
    move |bytes| {
        done += bytes;
        let percent = (done * 100 / size.max(1)).min(100);
        if percent > told {
            told = percent;
            progress(percent);
        }
    }
}

/// Has `make` make a file at `path`. When that fails, nothing's left of it; and one that's there
/// already stays as it is until the new one is whole: that's made in a temporary folder first, then
/// written over it.
pub(crate) fn make_at(path: &Path, make: impl FnOnce(&Path) -> Result<(), String>) -> Result<(), String> {
    if !path.exists() {
        return make(path).inspect_err(|_| {
            let _ = std::fs::remove_file(path);
        });
    }
    with_folder(|dir| {
        let made = dir.join(path.file_name().ok_or("It has no name.")?);
        make(&made)?;
        let put = || {
            let mut from = std::fs::File::open(&made)?;
            let size = from.metadata()?.len();
            copy_over(path, &mut from, size)
        };
        put().map_err(|e| e.to_string())
    })
}

/// A temporary folder to make something in, removed afterwards.
pub(crate) fn with_folder<T>(run: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
    // Its own each time, so two exports at once can't use (and remove) the same one.
    static COUNT: AtomicUsize = AtomicUsize::new(0);
    let n = COUNT.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("lumen-export-{}-{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let result = run(&dir);
    let _ = std::fs::remove_dir_all(&dir);
    result
}

/// Shows the Save panel for a file (named, and filtered to its type, as the front end says) and
/// writes it. Returns where it went, or nothing when the operator cancelled.
#[tauri::command]
pub async fn save_file(app: AppHandle, request: Request<'_>) -> Result<Option<String>, String> {
    let data = body(&request)?;
    let name = header(&request, "x-file-name");
    let kind = header(&request, "x-file-kind");
    let extensions = header(&request, "x-file-extensions");
    let extensions: Vec<&str> = extensions.split(',').filter(|e| !e.is_empty()).collect();
    let mut panel = dialog(&app).set_file_name(&name);
    if !extensions.is_empty() {
        panel = panel.add_filter(&kind, &extensions);
    }
    let Some(path) = panel.blocking_save_file() else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    write_over(&path, &data).map_err(|e| format!("Couldn’t save {}: {e}", path.display()))?;
    Ok(Some(path.display().to_string()))
}

/// Shows the Save panel for something that's made after it (a zip of media): where it goes, or
/// nothing when the operator cancelled.
#[tauri::command]
pub async fn choose_save_place(
    app: AppHandle,
    places: tauri::State<'_, SavePlaces>,
    name: String,
    kind: String,
    extensions: Vec<String>,
) -> Result<Option<String>, String> {
    let extensions: Vec<&str> = extensions.iter().map(String::as_str).collect();
    let Some(path) = dialog(&app)
        .set_file_name(&name)
        .add_filter(&kind, &extensions)
        .blocking_save_file()
    else {
        return Ok(None);
    };
    places.add(&path.into_path().map_err(|e| e.to_string())?).map(Some)
}

/// Asks for a folder to export several files into. Returns its path, or nothing when cancelled.
#[tauri::command]
pub async fn choose_export_folder(app: AppHandle, folders: tauri::State<'_, ExportFolders>) -> Result<Option<String>, String> {
    let Some(path) = dialog(&app)
        .set_title("Choose a Folder for the Slide Images")
        .blocking_pick_folder()
    else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    let shown = path.display().to_string();
    folders.0.lock().map_err(|e| e.to_string())?.insert(path);
    Ok(Some(shown))
}

/// Which of these names a folder chosen for an export has files of already.
#[tauri::command]
pub async fn export_files_there(
    folders: tauri::State<'_, ExportFolders>,
    folder: String,
    names: Vec<String>,
) -> Result<Vec<String>, String> {
    let dir = folders.get(&folder)?;
    Ok(names.into_iter().filter(|name| dir.join(name).exists()).collect())
}

/// Writes one file into a folder chosen for an export (`x-folder`). Its name can't lead out of it.
#[tauri::command]
pub async fn write_export_file(folders: tauri::State<'_, ExportFolders>, request: Request<'_>) -> Result<(), String> {
    let name = header(&request, "x-file-name");
    if name.is_empty() || name.contains(['/', '\\', ':']) || name.starts_with('.') {
        return Err(format!("“{name}” isn’t a file name Lumen can save."));
    }
    let path = folders.get(&header(&request, "x-folder"))?.join(&name);
    write_over(&path, &body(&request)?).map_err(|e| format!("Couldn’t save {}: {e}", path.display()))
}

/// The text on the clipboard, if there is any. It can take a while to come (it was copied on an
/// iPhone, say), so not on the main thread, where every window would stand still until it's here.
#[tauri::command(async)]
pub fn read_clipboard_text(app: AppHandle) -> Option<String> {
    app.clipboard().read_text().ok()
}

/// Files copied in Finder or Explorer, for Edit ▸ Paste to add as media. Each can then be read
/// with `read_opened_file`, as if it had been chosen in an Open panel.
#[tauri::command]
pub async fn clipboard_files(opened: tauri::State<'_, OpenedFiles>) -> Result<Vec<OpenedFile>, String> {
    let paths = arboard::Clipboard::new().and_then(|mut c| c.get().file_list()).unwrap_or_default();
    let mut allowed = opened.0.lock().map_err(|e| e.to_string())?;
    Ok(paths
        .into_iter()
        .filter(|path| path.is_file())
        .map(|path| {
            let file = OpenedFile {
                name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                path: path.display().to_string(),
                size: std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
            };
            allowed.insert(path);
            file
        })
        .collect())
}

/// A picture copied in another app (a web browser, Preview, Photos, a screenshot), as a PNG, for
/// Edit ▸ Paste to add as media. Empty when there's none.
#[tauri::command]
pub async fn clipboard_image(app: AppHandle) -> Result<Response, String> {
    let Ok(image) = app.clipboard().read_image() else {
        return Ok(Response::new(Vec::new()));
    };
    png_of(image.rgba(), image.width(), image.height()).map(Response::new)
}

/// RGBA pixels as a PNG file.
pub(crate) fn png_of(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 || rgba.len() != width as usize * height as usize * 4 {
        return Err("The picture on the clipboard couldn’t be read.".into());
    }
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
    writer.write_image_data(rgba).map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())?;
    Ok(out)
}

/// Puts text on the clipboard: Edit ▸ Cut and Copy in a text field. (Not on the main thread either: it
/// waits while the clipboard is being read.)
#[tauri::command(async)]
pub fn write_clipboard_text(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::{decode, make_at, part, png_of, write_over};

    #[test]
    fn writes_over_a_file() {
        let dir = std::env::temp_dir().join(format!("lumen-write-over-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("Service.lumenbundle");
        // A new one, a longer one, a shorter one, an empty one.
        for text in ["Amazing", "Amazing Grace, how sweet", "Holy", "", "Again"] {
            write_over(&path, text.as_bytes()).unwrap();
            assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        }
        // A folder by that name is an error, and stays.
        std::fs::create_dir_all(dir.join("Folder")).unwrap();
        assert!(write_over(&dir.join("Folder"), b"x").is_err());
        assert!(dir.join("Folder").is_dir());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn makes_a_file_where_one_is_without_losing_it() {
        let dir = std::env::temp_dir().join(format!("lumen-make-at-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("Sunday.lumenbundle");
        let read = || std::fs::read_to_string(&path).ok();
        let write = |text: &'static str| move |to: &std::path::Path| std::fs::write(to, text).map_err(|e| e.to_string());
        let half = |to: &std::path::Path| {
            std::fs::write(to, "half").unwrap();
            Err("The disk is full.".to_string())
        };
        // One that couldn't be made isn't left half made.
        assert!(make_at(&path, half).is_err());
        assert_eq!(read(), None);
        make_at(&path, write("the first one")).unwrap();
        assert_eq!(read().as_deref(), Some("the first one"));
        // Nor does it take the place of one that's there. A whole one does, shorter or longer.
        assert!(make_at(&path, half).is_err());
        assert_eq!(read().as_deref(), Some("the first one"));
        for text in ["short", "a longer one than the first one"] {
            make_at(&path, write(text)).unwrap();
            assert_eq!(read().as_deref(), Some(text));
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reads_part_of_a_file() {
        let path = std::env::temp_dir().join(format!("lumen-part-{}", std::process::id()));
        std::fs::write(&path, "Amazing Grace").unwrap();
        assert_eq!(part(&path, 8, 5).unwrap(), b"Grace");
        assert_eq!(part(&path, 13, 0).unwrap(), b"");
        assert!(part(&path, 8, 6).is_err());
        std::fs::remove_file(&path).unwrap();
    }

    /// Set LUMEN_FULL_DISK to a folder on a small, nearly full disk.
    #[test]
    #[ignore]
    fn keeps_the_old_file_when_the_disk_is_full() {
        let dir = std::path::PathBuf::from(std::env::var("LUMEN_FULL_DISK").unwrap());
        let old = dir.join("Old.lumen");
        std::fs::write(&old, "the old one").unwrap();
        let big = vec![b'x'; 64 << 20];
        assert!(write_over(&old, &big).is_err());
        assert_eq!(std::fs::read_to_string(&old).unwrap(), "the old one");
        assert!(write_over(&dir.join("New.lumen"), &big).is_err());
        assert!(!dir.join("New.lumen").exists());
    }

    #[test]
    fn makes_a_png_of_a_pasted_picture() {
        let rgba = [255, 0, 0, 255, 0, 0, 255, 128];
        let png = png_of(&rgba, 2, 1).unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(png)).read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut pixels).unwrap();
        assert_eq!((info.width, info.height), (2, 1));
        assert_eq!(&pixels[..info.buffer_size()], &rgba);
        // Pixels that don't make up the picture are refused, not encoded.
        assert!(png_of(&rgba, 3, 1).is_err());
        assert!(png_of(&[], 0, 0).is_err());
    }

    #[test]
    fn decodes_uri_components() {
        assert_eq!(
            decode("Amazing%20Grace%20%E2%80%93%20Chris%20Tomlin.lumen"),
            "Amazing Grace – Chris Tomlin.lumen"
        );
        assert_eq!(decode("100%25"), "100%");
        // A stray % is kept as it is.
        assert_eq!(decode("50%"), "50%");
        assert_eq!(decode("%zz"), "%zz");
    }
}
