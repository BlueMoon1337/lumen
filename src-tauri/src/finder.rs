//! Lumen's folder in Documents, laid out like ProPresenter's: Media ▸ Assets holds the media bin's
//! images and videos, Media ▸ Audio the Audio tab's tracks, Libraries ▸ (each library) a copy of
//! each presentation as a .lumen file, kept up to date as it changes, and Backups the automatic
//! backups (src/backups.ts). In the desktop app media is kept there as files (the page plays them
//! through the asset protocol), so Show in Finder opens with the item's own file selected, and a
//! file moved or deleted in Finder can be reconnected.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, Once};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};

use crate::files::{OpenedFiles, opened_path, percents, pump};
use crate::media_server::{found, renamed};

/// The folders media goes in, under Documents ▸ Lumen.
pub(crate) const FOLDERS: [&str; 2] = ["Media/Assets", "Media/Audio"];
/// The automatic backups' folder there, made with the first one.
const BACKUPS: &str = "Backups";

/// Documents ▸ Lumen (the home folder's Lumen if there's no Documents folder).
pub(crate) fn base(app: &AppHandle) -> Result<PathBuf, String> {
    let paths = app.path();
    let documents = paths.document_dir().or_else(|_| paths.home_dir()).map_err(|e| e.to_string())?;
    Ok(documents.join("Lumen"))
}

/// A library's folder: "Libraries/Songs".
fn library_folder(which: &str) -> Option<&str> {
    which.strip_prefix("Libraries/").filter(|name| check_name(name).is_ok())
}

/// Whether it's a folder Lumen keeps files in: the page can't read or write any other.
fn is_ours(which: &str) -> bool {
    FOLDERS.contains(&which) || which == BACKUPS || library_folder(which).is_some()
}

fn folder(app: &AppHandle, which: &str) -> Result<PathBuf, String> {
    if !is_ours(which) {
        return Err(format!("“{which}” isn’t one of Lumen’s folders."));
    }
    // With the system's own slashes: Windows' Explorer doesn't take the others.
    Ok(base(app)?.join(which).components().collect())
}

/// A file in one of Lumen's folders, or an error that names it when it isn't there.
pub(crate) fn file_in(app: &AppHandle, which: &str, name: &str) -> Result<PathBuf, String> {
    check_name(name)?;
    let path = found(folder(app, which)?.join(name), None);
    if !path.is_file() {
        return Err(format!("{} isn’t there.", path.display()));
    }
    Ok(path)
}

/// Deletes a file Lumen keeps (a presentation's copy, when it's deleted, renamed or moved, or a
/// backup that's too old), and a library's folder once that's empty.
#[tauri::command]
pub fn remove_lumen_file(app: AppHandle, folder: String, name: String) -> Result<(), String> {
    check_name(&name)?;
    let dir = self::folder(&app, &folder)?;
    let path = dir.join(&name);
    if path.is_file() {
        std::fs::remove_file(&path).map_err(|e| format!("Couldn’t remove {}: {e}", path.display()))?;
    }
    if library_folder(&folder).is_some() {
        // Gone once nothing's left in it but Finder's .DS_Store.
        let left: Vec<_> = std::fs::read_dir(&dir)
            .map(|d| d.flatten().map(|e| e.file_name()).collect())
            .unwrap_or_default();
        if left.iter().all(|n| n == ".DS_Store") {
            let _ = std::fs::remove_file(dir.join(".DS_Store"));
            let _ = std::fs::remove_dir(&dir);
        }
    }
    Ok(())
}

/// Opens one of Lumen's folders in Finder (Libraries ▸ Songs, say), making it if it isn't there.
#[tauri::command]
pub fn reveal_lumen_folder(app: AppHandle, folder: String) -> Result<(), String> {
    let path = if folder == "Libraries" {
        base(&app)?.join("Libraries")
    } else {
        self::folder(&app, &folder)?
    };
    std::fs::create_dir_all(&path).map_err(|e| format!("Couldn’t make the folder {}: {e}", path.display()))?;
    let result = if cfg!(target_os = "macos") {
        Command::new("open").arg(&path).spawn()
    } else if cfg!(target_os = "windows") {
        Command::new("explorer").arg(&path).spawn()
    } else {
        Command::new("xdg-open").arg(&path).spawn()
    };
    result.map(|_| ()).map_err(|e| format!("Couldn’t open the folder: {e}"))
}

/// Makes Lumen's folders, and gives the path of Documents ▸ Lumen, for the page to play files from.
#[tauri::command]
pub fn lumen_folder(app: AppHandle) -> Result<String, String> {
    /// The page asks for the folder before it saves anything in it, so the first time, nothing is being saved.
    static FIRST: Once = Once::new();
    for which in FOLDERS {
        let dir = folder(&app, which)?;
        std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn’t make the folder {}: {e}", dir.display()))?;
    }
    FIRST.call_once(|| {
        FOLDERS
            .iter()
            .chain([&BACKUPS])
            .filter_map(|f| folder(&app, f).ok())
            .for_each(|dir| clear_parts(&dir))
    });
    Ok(base(&app)?.to_string_lossy().into_owned())
}

/// A media file's bytes, for exporting it or drawing it into a slide picture.
#[tauri::command]
pub async fn read_lumen_file(app: AppHandle, folder: String, name: String) -> Result<Response, String> {
    check_name(&name)?;
    let path = found(self::folder(&app, &folder)?.join(&name), None);
    let data = std::fs::read(&path).map_err(|e| format!("Couldn’t read {}: {e}", path.display()))?;
    Ok(Response::new(data))
}

/// Where media files are played from: the media server's addresses on this computer, a file being
/// at the same place on each (src/media_server.rs).
#[tauri::command]
pub fn media_servers(app: AppHandle) -> Result<Vec<String>, String> {
    crate::media_server::addresses(base(&app)?)
}

/// Whether a media file is still where Lumen put it. (Not looked up on the main thread, as the disk can
/// be slow to answer: a network's, or iCloud's.)
#[tauri::command(async)]
pub fn lumen_file_exists(app: AppHandle, folder: String, name: String) -> Result<bool, String> {
    check_name(&name)?;
    Ok(found(self::folder(&app, &folder)?.join(&name), None).is_file())
}

/// Each media file's size and when it last changed ("size-modified"), or nothing where it's gone.
/// A file replaced in Finder with another of the same name changes it: Lumen then makes its
/// thumbnail again, and plays the new one.
#[tauri::command]
pub async fn lumen_file_stamps(app: AppHandle, folder: String, names: Vec<String>) -> Result<Vec<Option<String>>, String> {
    let dir = self::folder(&app, &folder)?;
    Ok(names
        .iter()
        .map(|name| check_name(name).ok().and_then(|_| stamp(&found(dir.join(name), None))))
        .collect())
}

pub(crate) fn stamp(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok().filter(|m| m.is_file())?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    Some(format!("{}-{modified}", meta.len()))
}

pub(crate) fn check_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.contains(['/', '\\', ':']) || name.starts_with('.') {
        return Err(format!("“{name}” isn’t a file name Lumen can save."));
    }
    Ok(())
}

/// "Walk In.mp4" → "Walk In 2.mp4".
pub(crate) fn numbered(name: &str, n: u32) -> String {
    match name.rsplit_once('.') {
        Some((stem, ext)) => format!("{stem} {n}.{ext}"),
        None => format!("{name} {n}"),
    }
}

/// The names in a folder, but for hidden ones (Finder's .DS_Store).
pub(crate) fn names(dir: &Path) -> Vec<String> {
    let entries = std::fs::read_dir(dir).into_iter().flatten().flatten();
    entries
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| !name.starts_with('.'))
        .collect()
}

/// The names of the files in a folder: for finding those of media items that have none (a backup's),
/// and the backups there are.
#[tauri::command]
pub async fn media_folder_files(app: AppHandle, folder: String) -> Result<Vec<String>, String> {
    let dir = self::folder(&app, &folder)?;
    Ok(names(&dir).into_iter().filter(|name| dir.join(name).is_file()).collect())
}

/// Moves a file into a folder under this name, or a numbered one when another file has it, and
/// gives the name it got. One at a time, so that two files can't both find a name free.
pub(crate) fn take_name(file: &Path, dir: &Path, name: &str) -> std::io::Result<String> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _turn = ONE_AT_A_TIME.lock();
    // "clouds.mp4" is "Clouds.mp4" on a Mac's or Windows' disk: this very file, so the name's free.
    let taken = |name: &str| {
        let there = dir.join(name);
        there.exists() && !same_file::is_same_file(file, there).unwrap_or(false)
    };
    let mut free = name.to_string();
    let mut n = 2;
    while taken(&free) {
        free = numbered(name, n);
        n += 1;
    }
    let place = dir.join(&free);
    if place != file {
        std::fs::rename(file, place)?;
    }
    Ok(free)
}

/// Renames a file, to a numbered name when another file has the one asked for, and gives the name
/// it has then. Nothing when it isn't there.
fn rename(dir: &Path, name: &str, to: &str) -> Result<Option<String>, String> {
    check_name(name)?;
    check_name(to)?;
    let file = dir.join(name);
    if !file.is_file() {
        return Ok(None);
    }
    let free = take_name(&file, dir, to).map_err(|e| format!("Couldn’t rename {}: {e}", file.display()))?;
    if free != name {
        renamed(file, dir.join(&free));
    }
    Ok(Some(free))
}

/// Renames a media item's file, as the item is renamed (src/mediaFiles.ts).
#[tauri::command]
pub async fn rename_media_file(app: AppHandle, folder: String, name: String, to: String) -> Result<Option<String>, String> {
    if !FOLDERS.contains(&folder.as_str()) {
        return Err(format!("“{folder}” isn’t one of Lumen’s media folders."));
    }
    rename(&self::folder(&app, &folder)?, &name, &to)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FinderFile {
    /// The copy's name in the folder.
    name: String,
    /// It's there already (the same size), so it needn't be saved again.
    saved: bool,
}

/// Whether a file starts with `head` and ends with `tail`: with the same size, the same file (a
/// different one of the same size and name almost never matches both).
fn same_ends(path: &Path, head: &[u8], tail: &[u8]) -> bool {
    let Ok(mut f) = File::open(path) else { return false };
    let mut buf = vec![0; head.len()];
    if f.read_exact(&mut buf).is_err() || buf != head {
        return false;
    }
    let mut buf = vec![0; tail.len()];
    f.seek(SeekFrom::End(-(tail.len() as i64))).is_ok() && f.read_exact(&mut buf).is_ok() && buf == tail
}

/// Where an item's copy goes: its own name, or a numbered one if a different file has that name.
/// A file there with the same size, beginning and end is this one, already saved.
fn place_for(dir: &Path, name: &str, size: u64, head: &[u8], tail: &[u8]) -> Result<FinderFile, String> {
    check_name(name)?;
    for n in 1..1000 {
        let candidate = if n == 1 { name.to_string() } else { numbered(name, n) };
        let path = dir.join(&candidate);
        let saved = match std::fs::metadata(&path) {
            Ok(there) if there.len() == size && same_ends(&path, head, tail) => true,
            Ok(_) => continue,
            Err(_) => false,
        };
        return Ok(FinderFile { name: candidate, saved });
    }
    Err("There are too many files with that name.".into())
}

/// The same, for a file the page has.
#[tauri::command(async)]
pub fn finder_file(
    app: AppHandle,
    folder: String,
    name: String,
    size: u64,
    head: Option<Vec<u8>>,
    tail: Option<Vec<u8>>,
) -> Result<FinderFile, String> {
    let dir = self::folder(&app, &folder)?;
    place_for(&dir, &name, size, &head.unwrap_or_default(), &tail.unwrap_or_default())
}

/// Where a file is while it's being saved: beside its place, under a hidden name, so that a save that
/// fails (a full disk) never leaves half a file there.
fn part_of(dir: &Path, name: &str) -> PathBuf {
    dir.join(format!(".{name}{PART}"))
}
const PART: &str = ".lumen-part";

/// Clears away what's left of files Lumen was closed in the middle of saving.
fn clear_parts(dir: &Path) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = entry.file_name();
        if name.to_str().is_some_and(|n| n.starts_with('.') && n.ends_with(PART)) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Writes a file under a hidden name and, once it's whole, puts it in the place of the one that's
/// there. `surely`: on the disk itself by then, so that a power cut can't take both.
fn write_over(dir: &Path, name: &str, bytes: &[u8], surely: bool) -> std::io::Result<()> {
    let part = part_of(dir, name);
    let write = || {
        let mut file = File::create(&part)?;
        file.write_all(bytes)?;
        if surely {
            file.sync_all()?;
        }
        drop(file);
        std::fs::rename(&part, dir.join(name))
    };
    write().inspect_err(|_| {
        let _ = std::fs::remove_file(&part);
    })
}

/// Saves a presentation's copy, or a backup (the request's bytes), named by `x-file-name`, in the
/// folder `x-folder` names, over the one it had there.
#[tauri::command]
pub async fn write_finder_file(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let header = |key: &str| crate::files::header(&request, key);
    let name = header("x-file-name");
    check_name(&name)?;
    let which = header("x-folder");
    let dir = folder(&app, &which)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn’t make the folder {}: {e}", dir.display()))?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("There was nothing to save.".into());
    };
    write_over(&dir, &name, bytes, which == BACKUPS).map_err(|e| format!("Couldn’t save {}: {e}", dir.join(&name).display()))
}

/// Adds a piece to a new media file, `at` this many bytes in. With the `last` one the file takes its
/// place in the folder, and this gives the name it got there.
fn save_piece(dir: &Path, name: &str, part: &str, at: u64, bytes: &[u8], last: bool) -> Result<Option<String>, String> {
    check_name(name)?;
    check_name(part)?;
    let part = part_of(dir, part);
    let write = || {
        std::fs::create_dir_all(dir)?;
        let mut file = File::options().create(true).write(true).truncate(false).open(&part)?;
        if file.metadata()?.len() < at {
            return Err(std::io::Error::other("part of it is gone"));
        }
        // A piece sent twice goes over itself.
        file.set_len(at)?;
        file.seek(SeekFrom::Start(at))?;
        file.write_all(bytes)?;
        drop(file);
        if last { take_name(&part, dir, name).map(Some) } else { Ok(None) }
    };
    write().map_err(|e| format!("Couldn’t save {}: {e}", dir.join(name).display()))
}

/// Saves a new media file (the request's bytes), named by `x-file-name`, in the folder `x-folder`
/// names. A video can be more than a web view can hold, so it comes a piece at a time: `x-part` tells
/// it from others being saved, `x-at` says where the piece goes, and `x-last` that it's all there now.
#[tauri::command]
pub async fn save_media_piece(app: AppHandle, request: Request<'_>) -> Result<Option<String>, String> {
    let header = |key: &str| crate::files::header(&request, key);
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("There was nothing to save.".into());
    };
    let dir = folder(&app, &header("x-folder"))?;
    let at = header("x-at").parse().map_err(|_| "Where the piece goes is missing.")?;
    save_piece(
        &dir,
        &header("x-file-name"),
        &header("x-part"),
        at,
        bytes,
        header("x-last") == "yes",
    )
}

/// Gives up on a file being saved in pieces.
#[tauri::command]
pub async fn drop_media_part(app: AppHandle, folder: String, part: String) -> Result<(), String> {
    check_name(&part)?;
    let _ = std::fs::remove_file(part_of(&self::folder(&app, &folder)?, &part));
    Ok(())
}

/// How much of a file is compared to tell whether it's one that's there already (as in src/media.ts).
const SAMPLE: u64 = 64 * 1024;

/// A file to copy, or a part of one: media in a bundle, stored in it as it is.
struct Source<'a> {
    path: &'a Path,
    /// Where the part starts, and its size.
    part: Option<(u64, u64)>,
}

impl Source<'_> {
    /// The file, where in it to start, and how much there is.
    fn open(&self) -> std::io::Result<(File, u64, u64)> {
        let file = File::open(self.path)?;
        let all = file.metadata()?.len();
        let (at, size) = self.part.unwrap_or((0, all));
        if at.checked_add(size).is_none_or(|end| end > all) {
            return Err(std::io::Error::other("part of it is missing"));
        }
        Ok((file, at, size))
    }

    /// Its size, and its first and last bytes.
    fn ends(&self) -> std::io::Result<(u64, Vec<u8>, Vec<u8>)> {
        let (mut file, at, size) = self.open()?;
        let sample = size.min(SAMPLE);
        let (mut head, mut tail) = (Vec::new(), Vec::new());
        file.seek(SeekFrom::Start(at))?;
        (&mut file).take(sample).read_to_end(&mut head)?;
        file.seek(SeekFrom::Start(at + size - sample))?;
        file.take(sample).read_to_end(&mut tail)?;
        Ok((size, head, tail))
    }

    /// Copies it, telling `progress` how much is done, in percent.
    fn copy(&self, to: &Path, progress: impl Fn(u64)) -> std::io::Result<()> {
        // On one disk, a Mac copies a file of any size at once, and it takes no more room. (Not a locked
        // one, whose copy would be locked too; nor one that's still in iCloud.)
        #[cfg(target_os = "macos")]
        if self.part.is_none() {
            use std::os::macos::fs::MetadataExt;
            let (file, folder) = (std::fs::metadata(self.path)?, std::fs::metadata(to.parent().unwrap_or(to))?);
            if file.st_flags() == 0 && file.st_dev() == folder.st_dev() && std::fs::copy(self.path, to).is_ok() {
                return Ok(());
            }
        }
        let (mut from, at, size) = self.open()?;
        from.seek(SeekFrom::Start(at))?;
        pump(&mut from.take(size), &mut File::create(to)?, &mut percents(size, progress))
    }
}

/// Puts a copy of a file, or of part of one, in a folder, unless it's there already.
fn copy_in(dir: &Path, name: &str, from: &Source, progress: impl Fn(u64)) -> Result<FinderFile, String> {
    static COPIES: AtomicU32 = AtomicU32::new(0);
    let (size, head, tail) = from.ends().map_err(|e| format!("Couldn’t read {}: {e}", from.path.display()))?;
    let place = place_for(dir, name, size, &head, &tail)?;
    if place.saved {
        return Ok(place);
    }
    let part = part_of(dir, &format!("copy-{}", COPIES.fetch_add(1, Ordering::Relaxed)));
    let copied = std::fs::create_dir_all(dir)
        .and_then(|_| from.copy(&part, progress))
        .and_then(|_| take_name(&part, dir, name));
    match copied {
        Ok(name) => Ok(FinderFile { name, saved: false }),
        Err(e) => {
            let _ = std::fs::remove_file(&part);
            Err(format!("Couldn’t save {}: {e}", dir.join(name).display()))
        }
    }
}

/// Adds a file chosen in an Open panel, or copied in Finder, to a media folder: or the part of it
/// that starts at `part`'s first number and is as long as its second (media in a bundle). It goes
/// from disk to disk, as a video can be more than a web view can hold.
#[tauri::command]
pub async fn copy_media_file(
    app: AppHandle,
    opened: State<'_, OpenedFiles>,
    path: String,
    part: Option<(u64, u64)>,
    folder: String,
    name: String,
    progress: Channel<u64>,
) -> Result<FinderFile, String> {
    let from = opened_path(&opened, &path)?;
    let dir = self::folder(&app, &folder)?;
    let copying = tauri::async_runtime::spawn_blocking(move || {
        copy_in(&dir, &name, &Source { path: &from, part }, |percent| {
            let _ = progress.send(percent);
        })
    });
    copying.await.map_err(|e| e.to_string())?
}

/// Opens Finder (Explorer on Windows) with the copy selected.
#[tauri::command]
pub fn reveal_finder_file(app: AppHandle, folder: String, name: String) -> Result<(), String> {
    check_name(&name)?;
    let path = self::folder(&app, &folder)?.join(&name);
    if !path.exists() {
        return Err(format!("{} isn’t there.", path.display()));
    }
    // Explorer wants the path quoted on its own after "/select," (quoting it all, as Rust would for
    // a path with a space, or a comma in the name, opens Documents instead).
    #[cfg(windows)]
    let result = {
        use std::os::windows::process::CommandExt;
        Command::new("explorer").raw_arg(format!("/select,\"{}\"", path.display())).spawn()
    };
    #[cfg(not(windows))]
    let result = if cfg!(target_os = "macos") {
        Command::new("open").arg("-R").arg(&path).spawn()
    } else {
        Command::new("xdg-open").arg(path.parent().unwrap_or(&path)).spawn()
    };
    result.map(|_| ()).map_err(|e| format!("Couldn’t open the folder: {e}"))
}

#[cfg(test)]
mod tests {
    use super::{SAMPLE, Source, clear_parts, copy_in, is_ours, numbered, part_of, rename, same_ends, save_piece, stamp, write_over};
    use crate::media_server::found;
    use std::cell::RefCell;
    use std::path::{Path, PathBuf};

    /// A folder of files, each holding its own name.
    fn folder_of(test: &str, files: &[&str]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lumen-{test}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for name in files {
            std::fs::write(dir.join(name), name).unwrap();
        }
        dir
    }

    #[test]
    fn renames_a_file_without_taking_another_ones_name() {
        let dir = folder_of("rename", &["Clouds.mp4", "Sunday.mp4"]);
        let read = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap_or_default();
        assert_eq!(rename(&dir, "Clouds.mp4", "Sunday.mp4"), Ok(Some("Sunday 2.mp4".into())));
        assert_eq!(
            (read("Sunday.mp4"), read("Sunday 2.mp4")),
            ("Sunday.mp4".into(), "Clouds.mp4".into())
        );
        // Its number is its own, so asking again leaves it; and only its letters' case can change.
        assert_eq!(rename(&dir, "Sunday 2.mp4", "Sunday.mp4"), Ok(Some("Sunday 2.mp4".into())));
        assert_eq!(rename(&dir, "Sunday 2.mp4", "sunday 2.mp4"), Ok(Some("sunday 2.mp4".into())));
        assert_eq!(read("sunday 2.mp4"), "Clouds.mp4");
        assert_eq!(rename(&dir, "Gone.mp4", "Here.mp4"), Ok(None));
        assert!(rename(&dir, "Sunday.mp4", "../Sunday.mp4").is_err());
        assert!(rename(&dir, "../Sunday.mp4", "Sunday.mp4").is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn finds_a_renamed_file_where_it_was() {
        let dir = folder_of("found", &["Clouds.mp4"]);
        let at = |name: &str| dir.join(name);
        let first = stamp(&at("Clouds.mp4")).unwrap();
        rename(&dir, "Clouds.mp4", "Sunday.mp4").unwrap();
        rename(&dir, "Sunday.mp4", "Monday.mp4").unwrap();
        for name in ["Clouds.mp4", "Sunday.mp4", "Monday.mp4"] {
            assert_eq!(found(at(name), None), at("Monday.mp4"));
            assert_eq!(found(at(name), Some(&first)), at("Monday.mp4"));
        }
        // Another file has its first name by now, and is renamed too: each is told by its stamp.
        std::fs::write(at("Clouds.mp4"), "another file").unwrap();
        let second = stamp(&at("Clouds.mp4")).unwrap();
        assert_eq!(found(at("Clouds.mp4"), None), at("Clouds.mp4"));
        assert_eq!(found(at("Clouds.mp4"), Some(&first)), at("Monday.mp4"));
        rename(&dir, "Clouds.mp4", "Rain.mp4").unwrap();
        assert_eq!(found(at("Clouds.mp4"), Some(&first)), at("Monday.mp4"));
        assert_eq!(found(at("Clouds.mp4"), Some(&second)), at("Rain.mp4"));
        // Undone: it's where it was.
        rename(&dir, "Monday.mp4", "Sunday.mp4").unwrap();
        assert_eq!(found(at("Sunday.mp4"), Some(&first)), at("Sunday.mp4"));
        assert_eq!(found(at("Monday.mp4"), Some(&first)), at("Sunday.mp4"));
        // One that isn't there stays where it's said to be.
        assert_eq!(found(at("Gone.mp4"), Some(&first)), at("Gone.mp4"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stamps_a_file_anew_when_it_is_replaced() {
        let dir = std::env::temp_dir().join(format!("lumen-stamp-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("Walk In.mp4");
        std::fs::write(&file, b"first").unwrap();
        let first = stamp(&file).unwrap();
        assert!(first.starts_with("5-"));
        assert_eq!(stamp(&file), Some(first.clone()));
        // Another file of the same name put in its place.
        std::fs::write(&file, b"second file").unwrap();
        assert_ne!(stamp(&file), Some(first));
        assert_eq!(stamp(&dir), None);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(stamp(&file), None);
    }

    #[test]
    fn knows_a_file_by_its_ends() {
        let path = std::env::temp_dir().join(format!("lumen-same-ends-{}", std::process::id()));
        std::fs::write(&path, b"abcdefghij").unwrap();
        assert!(same_ends(&path, b"abc", b"hij"));
        assert!(!same_ends(&path, b"abd", b"hij"));
        assert!(!same_ends(&path, b"abc", b"hiJ"));
        assert!(same_ends(&path, b"", b""));
        let _ = std::fs::remove_file(path);
    }

    fn names_in(dir: &Path) -> Vec<String> {
        let entries = std::fs::read_dir(dir).unwrap().flatten();
        let mut names: Vec<_> = entries.map(|e| e.file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    #[test]
    fn saves_a_file_in_pieces() {
        let dir = folder_of("pieces", &[]);
        let save = |name, part, at, bytes: &str, last| save_piece(&dir, name, part, at, bytes.as_bytes(), last);
        let read = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap();
        // Two of one name at the same time: each is whole, under a name of its own.
        assert_eq!(save("Sermon.mp4", "a1", 0, "In the ", false), Ok(None));
        assert_eq!(save("Sermon.mp4", "b2", 0, "For God ", false), Ok(None));
        assert_eq!(save("Sermon.mp4", "a1", 7, "beginning ", false), Ok(None));
        assert_eq!(names_in(&dir), [".a1.lumen-part", ".b2.lumen-part"]);
        assert_eq!(save("Sermon.mp4", "b2", 8, "so loved", true), Ok(Some("Sermon.mp4".into())));
        // A piece that's sent again counts once.
        assert_eq!(save("Sermon.mp4", "a1", 7, "beginning ", false), Ok(None));
        assert_eq!(save("Sermon.mp4", "a1", 17, "was the Word", true), Ok(Some("Sermon 2.mp4".into())));
        assert_eq!(read("Sermon.mp4"), "For God so loved");
        assert_eq!(read("Sermon 2.mp4"), "In the beginning was the Word");
        // In one piece; an empty one; and one whose beginning is gone.
        assert_eq!(save("Logo.png", "c3", 0, "logo", true), Ok(Some("Logo.png".into())));
        assert_eq!(save("Empty.mp3", "d4", 0, "", true), Ok(Some("Empty.mp3".into())));
        assert!(save("Lost.mp4", "e5", 7, "beginning", true).is_err());
        assert!(save("../Out.mp4", "f6", 0, "x", true).is_err());
        assert!(save("Out.mp4", "../f6", 0, "x", true).is_err());
        assert_eq!(read("Logo.png"), "logo");
        // What's left of one that was never finished goes.
        clear_parts(&dir);
        assert_eq!(names_in(&dir), ["Empty.mp3", "Logo.png", "Sermon 2.mp4", "Sermon.mp4"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn writes_only_in_its_own_folders() {
        for ours in ["Media/Assets", "Media/Audio", "Libraries/Songs", "Backups"] {
            assert!(is_ours(ours), "{ours}");
        }
        for other in [
            "",
            "Media",
            "Libraries",
            "Libraries/",
            "Libraries/../Media",
            "Backups/Old",
            "../Backups",
            "backups",
        ] {
            assert!(!is_ours(other), "{other}");
        }
    }

    #[test]
    fn writes_a_file_over_the_one_it_had() {
        let dir = folder_of("over", &["Backup.json", "Other.json"]);
        let read = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap();
        for (surely, text) in [(true, "first"), (false, "second"), (true, "third")] {
            write_over(&dir, "Backup.json", text.as_bytes(), surely).unwrap();
            assert_eq!(read("Backup.json"), text);
        }
        assert_eq!(names_in(&dir), ["Backup.json", "Other.json"]);
        // One that can't take its place (a folder has it) leaves nothing behind.
        std::fs::create_dir(dir.join("Taken.json")).unwrap();
        std::fs::write(dir.join("Taken.json").join("in it"), "x").unwrap();
        assert!(write_over(&dir, "Taken.json", b"text", true).is_err());
        assert_eq!(names_in(&dir), ["Backup.json", "Other.json", "Taken.json"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn copies_a_file_that_is_not_there_yet() {
        let dir = folder_of("copies", &["Walk In.mp4"]);
        let elsewhere = folder_of("copied-from", &[]);
        let path = elsewhere.join("Walk In.mp4");
        let from = Source { path: &path, part: None };
        // More than one piece of it.
        let video: Vec<u8> = (0..20u32 << 20).map(|i| (i % 251) as u8).collect();
        std::fs::write(&path, &video).unwrap();
        let heard = RefCell::new(Vec::new());
        let add = |name: &str| copy_in(&dir, name, &from, |percent| heard.borrow_mut().push(percent)).unwrap();
        // Another file has its name.
        let first = add("Walk In.mp4");
        assert_eq!((first.name.as_str(), first.saved), ("Walk In 2.mp4", false));
        assert!(std::fs::read(dir.join("Walk In 2.mp4")).unwrap() == video);
        #[cfg(not(target_os = "macos"))]
        assert_eq!(*heard.borrow(), (1..=20).map(|i| i * 5).collect::<Vec<u64>>());
        // Added again, it's there already.
        let again = add("Walk In.mp4");
        assert_eq!((again.name.as_str(), again.saved), ("Walk In 2.mp4", true));
        assert_eq!(names_in(&dir), ["Walk In 2.mp4", "Walk In.mp4"]);
        let gone = elsewhere.join("Gone.mp4");
        assert!(copy_in(&dir, "Gone.mp4", &Source { path: &gone, part: None }, |_| {}).is_err());
        assert!(copy_in(&dir, "../Out.mp4", &from, |_| {}).is_err());
        assert_eq!(names_in(&dir), ["Walk In 2.mp4", "Walk In.mp4"]);
        // Part of a file: media in a bundle.
        let part = |at, size| Source {
            path: &path,
            part: Some((at, size)),
        };
        assert_eq!(copy_in(&dir, "Loop.mp4", &part(1000, 5_000_000), |_| {}).unwrap().name, "Loop.mp4");
        assert!(std::fs::read(dir.join("Loop.mp4")).unwrap() == video[1000..5_001_000]);
        assert!(copy_in(&dir, "Loop.mp4", &part(1000, 5_000_000), |_| {}).unwrap().saved);
        // More than there is: the bundle was cut short.
        assert!(copy_in(&dir, "Cut.mp4", &part(1000, video.len() as u64), |_| {}).is_err());
        assert_eq!(names_in(&dir), ["Loop.mp4", "Walk In 2.mp4", "Walk In.mp4"]);
        std::fs::remove_dir_all(dir).unwrap();
        std::fs::remove_dir_all(elsewhere).unwrap();
    }

    #[test]
    fn reads_the_ends_of_a_file() {
        let dir = folder_of("ends", &["Small.mp3"]);
        let small = b"Small.mp3".to_vec();
        let ends = |name: &str, part| {
            let path = dir.join(name);
            Source { path: &path, part }.ends().unwrap()
        };
        assert_eq!(ends("Small.mp3", None), (9, small.clone(), small));
        assert_eq!(ends("Small.mp3", Some((5, 4))), (4, b".mp3".to_vec(), b".mp3".to_vec()));
        let long: Vec<u8> = (0..SAMPLE as u32 * 3).map(|i| (i % 251) as u8).collect();
        std::fs::write(dir.join("Long.mp3"), &long).unwrap();
        let (size, head, tail) = ends("Long.mp3", None);
        assert_eq!(size, SAMPLE * 3);
        assert!(head == long[..SAMPLE as usize] && tail == long[SAMPLE as usize * 2..]);
        assert_eq!(part_of(&dir, "a1"), dir.join(".a1.lumen-part"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn numbers_names_before_the_extension() {
        assert_eq!(numbered("Walk In.mp4", 2), "Walk In 2.mp4");
        assert_eq!(numbered("Logo", 3), "Logo 3");
    }
}
