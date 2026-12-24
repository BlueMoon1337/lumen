//! Lumen's folder in Documents, laid out like ProPresenter's: Media ▸ Assets holds the media bin's
//! images and videos, Media ▸ Audio the Audio tab's tracks, and Libraries ▸ (each library) a copy
//! of each presentation as a .lumen file, kept up to date as it changes. In the desktop app media is kept
//! there as files (the page plays them through the asset protocol), so Show in Finder opens with
//! the item's own file selected, and a file moved or deleted in Finder can be reconnected.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager};

use crate::media_server::{found, renamed};

/// The folders media goes in, under Documents ▸ Lumen.
pub(crate) const FOLDERS: [&str; 2] = ["Media/Assets", "Media/Audio"];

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

fn folder(app: &AppHandle, which: &str) -> Result<PathBuf, String> {
    if !FOLDERS.contains(&which) && library_folder(which).is_none() {
        return Err(format!("“{which}” isn’t one of Lumen’s folders."));
    }
    // With the system's own slashes: Windows' Explorer doesn't take the others.
    Ok(base(app)?.join(which).components().collect())
}

/// Deletes a file Lumen keeps (a presentation's copy, when it's deleted, renamed or moved), and its
/// library's folder once that's empty.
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
    for which in FOLDERS {
        let dir = folder(&app, which)?;
        std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn’t make the folder {}: {e}", dir.display()))?;
    }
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

/// Whether a media file is still where Lumen put it.
#[tauri::command]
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

/// Renames a file, to a numbered name when another file has the one asked for, and gives the name
/// it has then. Nothing when it isn't there.
fn rename(dir: &Path, name: &str, to: &str) -> Result<Option<String>, String> {
    check_name(name)?;
    check_name(to)?;
    let file = dir.join(name);
    if !file.is_file() {
        return Ok(None);
    }
    // "clouds.mp4" is "Clouds.mp4" on a Mac's or Windows' disk: this very file, so the name's free.
    let taken = |name: &str| {
        let there = dir.join(name);
        there.exists() && !same_file::is_same_file(&file, there).unwrap_or(false)
    };
    let mut free = to.to_string();
    let mut n = 2;
    while taken(&free) {
        free = numbered(to, n);
        n += 1;
    }
    if free != name {
        std::fs::rename(&file, dir.join(&free)).map_err(|e| format!("Couldn’t rename {}: {e}", file.display()))?;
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
fn same_ends(path: &std::path::Path, head: &[u8], tail: &[u8]) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return false };
    let mut buf = vec![0; head.len()];
    if f.read_exact(&mut buf).is_err() || buf != head {
        return false;
    }
    let mut buf = vec![0; tail.len()];
    f.seek(SeekFrom::End(-(tail.len() as i64))).is_ok() && f.read_exact(&mut buf).is_ok() && buf == tail
}

/// Where an item's copy goes: its own name, or a numbered one if a different file has that name.
/// A file there with the same size, beginning and end is this one, already saved.
#[tauri::command]
pub fn finder_file(
    app: AppHandle,
    folder: String,
    name: String,
    size: u64,
    head: Option<Vec<u8>>,
    tail: Option<Vec<u8>>,
) -> Result<FinderFile, String> {
    check_name(&name)?;
    let dir = self::folder(&app, &folder)?;
    let (head, tail) = (head.unwrap_or_default(), tail.unwrap_or_default());
    for n in 1..1000 {
        let candidate = if n == 1 { name.clone() } else { numbered(&name, n) };
        match std::fs::metadata(dir.join(&candidate)) {
            Ok(meta) if meta.len() == size && same_ends(&dir.join(&candidate), &head, &tail) => {
                return Ok(FinderFile {
                    name: candidate,
                    saved: true,
                });
            }
            Ok(_) => continue,
            Err(_) => {
                return Ok(FinderFile {
                    name: candidate,
                    saved: false,
                });
            }
        }
    }
    Err("There are too many files with that name.".into())
}

/// Saves an item's copy (the request's bytes), named by `x-file-name`, in the folder `x-folder` names.
#[tauri::command]
pub async fn write_finder_file(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let header = |key: &str| crate::files::header(&request, key);
    let name = header("x-file-name");
    check_name(&name)?;
    let dir = folder(&app, &header("x-folder"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn’t make the folder {}: {e}", dir.display()))?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("There was nothing to save.".into());
    };
    let path = dir.join(&name);
    // Written beside it first, so a failed save (a full disk) never leaves half a copy in its place.
    let part = dir.join(format!(".{name}.lumen-part"));
    let saved = std::fs::write(&part, bytes).and_then(|_| std::fs::rename(&part, &path));
    if let Err(e) = saved {
        let _ = std::fs::remove_file(&part);
        return Err(format!("Couldn’t save {}: {e}", path.display()));
    }
    Ok(())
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
    use super::{numbered, rename, same_ends, stamp};
    use crate::media_server::found;
    use std::path::PathBuf;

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

    #[test]
    fn numbers_names_before_the_extension() {
        assert_eq!(numbered("Walk In.mp4", 2), "Walk In 2.mp4");
        assert_eq!(numbered("Logo", 3), "Logo 3");
    }
}
