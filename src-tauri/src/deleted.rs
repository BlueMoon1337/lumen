//! The files of deleted media. An item deleted in Lumen takes its file out of Documents ▸ Lumen ▸
//! Media ▸ Assets (or Audio) with it. The file isn't gone yet: it's set aside in a hidden folder
//! beside them, which takes no time even for a long video, so Undo can put it back. The next time
//! Lumen opens, what's still set aside goes to the Trash (the Recycle Bin on Windows). The page
//! says which files, and when: src/deletedMedia.ts.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::AppHandle;

use crate::finder::{FOLDERS, base, check_name, numbered};

/// Where they're set aside, under Documents ▸ Lumen: each in a folder of its item's, so that two
/// files of one name can't meet (`Media/.Deleted/Assets/<item>/Walk In.mp4`).
fn aside(base: &Path) -> PathBuf {
    base.join("Media").join(".Deleted")
}

/// The part of it for a media folder ("Media/Assets").
fn aside_from(base: &Path, folder: &str) -> Result<PathBuf, String> {
    let inner = folder.strip_prefix("Media/").filter(|_| FOLDERS.contains(&folder));
    Ok(aside(base).join(inner.ok_or_else(|| format!("“{folder}” isn’t one of Lumen’s media folders."))?))
}

fn place(base: &Path, folder: &str, item: &str) -> Result<PathBuf, String> {
    check_name(item)?;
    Ok(aside_from(base, folder)?.join(item))
}

/// The names in a folder, but for hidden ones (Finder's .DS_Store).
fn names(dir: &Path) -> Vec<String> {
    let entries = std::fs::read_dir(dir).into_iter().flatten().flatten();
    entries
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| !name.starts_with('.'))
        .collect()
}

/// Takes a deleted item's file out of its folder. False when it isn't there any more.
fn set_aside(base: &Path, folder: &str, name: &str, item: &str) -> Result<bool, String> {
    check_name(name)?;
    let place = place(base, folder, item)?;
    let file = base.join(folder).join(name);
    if !file.is_file() {
        return Ok(false);
    }
    let moved = std::fs::create_dir_all(&place).and_then(|_| {
        hide(&aside(base));
        std::fs::rename(&file, place.join(name))
    });
    if let Err(e) = moved {
        let _ = std::fs::remove_dir(&place);
        return Err(format!("Couldn’t take {} out of its folder: {e}", file.display()));
    }
    Ok(true)
}

/// Puts an item's file back in its folder, and gives its name there: its own, or a numbered one
/// when another file has that by now. Nothing when none is set aside.
fn bring_back(base: &Path, folder: &str, item: &str) -> Result<Option<String>, String> {
    let place = place(base, folder, item)?;
    let dir = base.join(folder);
    let Some(name) = names(&place).into_iter().find(|name| place.join(name).is_file()) else {
        let _ = std::fs::remove_dir(&place);
        return Ok(None);
    };
    let mut free = name.clone();
    let mut n = 2;
    while dir.join(&free).exists() {
        free = numbered(&name, n);
        n += 1;
    }
    std::fs::create_dir_all(&dir)
        .and_then(|_| std::fs::rename(place.join(&name), dir.join(&free)))
        .map_err(|e| format!("Couldn’t put {name} back in {}: {e}", dir.display()))?;
    let _ = std::fs::remove_dir(&place);
    Ok(Some(free))
}

/// A file put back in its folder at launch.
#[derive(Serialize, Debug, PartialEq)]
pub struct Back {
    item: String,
    folder: &'static str,
    name: String,
}

/// Clears away what's set aside. The files of items the library has after all (Lumen closed before
/// it could save that they were deleted) go back to their folders, and are returned; the rest go to the Trash.
fn clear(base: &Path, library: &[String], trash: impl Fn(&Path) -> Result<(), String>) -> Result<Vec<Back>, String> {
    let mut back = Vec::new();
    for folder in FOLDERS {
        let dir = aside_from(base, folder)?;
        for item in names(&dir) {
            // To the Trash from its own folder, as that's where the Trash puts it back.
            let Ok(Some(name)) = bring_back(base, folder, &item) else {
                continue;
            };
            if library.contains(&item) {
                back.push(Back { item, folder, name });
            } else if trash(&base.join(folder).join(&name)).is_err() {
                // Out of the way again, and tried again the next time.
                let _ = set_aside(base, folder, &name, &item);
            }
        }
        let _ = std::fs::remove_dir(&dir);
    }
    let _ = std::fs::remove_dir(aside(base));
    Ok(back)
}

/// Windows shows a folder whose name starts with a dot, unless it's marked hidden.
#[cfg(windows)]
fn hide(folder: &Path) {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_HIDDEN, SetFileAttributesW};
    let path: Vec<u16> = folder.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: the path ends in a zero, and outlives the call.
    let _ = unsafe { SetFileAttributesW(windows_core::PCWSTR(path.as_ptr()), FILE_ATTRIBUTE_HIDDEN) };
}
#[cfg(not(windows))]
fn hide(_folder: &Path) {}

#[cfg(target_os = "macos")]
fn to_trash(path: &Path) -> Result<(), String> {
    use objc2::rc::autoreleasepool;
    use objc2_foundation::{NSFeatureUnsupportedError, NSFileManager, NSString, NSURL};
    let failed = autoreleasepool(|_| {
        let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
        let moved = NSFileManager::defaultManager().trashItemAtURL_resultingItemURL_error(&url, None);
        moved.err().map(|e| (e.code(), e.localizedDescription().to_string()))
    });
    match failed {
        None => Ok(()),
        // A disk without a Trash (on a network, say): it's deleted, as Finder does.
        Some((code, _)) if code == NSFeatureUnsupportedError => std::fs::remove_file(path).map_err(|e| e.to_string()),
        Some((_, why)) => Err(why),
    }
}

/// The Recycle Bin. (On a drive without one, Windows deletes the file.)
#[cfg(windows)]
fn to_trash(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::UI::Shell::{FO_DELETE, FOF_ALLOWUNDO, FOF_NO_UI, SHFILEOPSTRUCTW, SHFileOperationW};
    // It takes only backslashes, and a list of paths: this one, then an empty one.
    let path: PathBuf = path.components().collect();
    let list: Vec<u16> = path.as_os_str().encode_wide().chain([0, 0]).collect();
    let mut operation = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE,
        pFrom: windows_core::PCWSTR(list.as_ptr()),
        fFlags: (FOF_ALLOWUNDO | FOF_NO_UI).0 as u16,
        ..Default::default()
    };
    // SAFETY: the list outlives the call.
    let result = unsafe { SHFileOperationW(&mut operation) };
    if result != 0 || operation.fAnyOperationsAborted.as_bool() {
        return Err(format!("Windows couldn’t move it to the Recycle Bin ({result})."));
    }
    Ok(())
}

/// Elsewhere, with GNOME's tool for it; without that, the file is deleted.
#[cfg(not(any(target_os = "macos", windows)))]
fn to_trash(path: &Path) -> Result<(), String> {
    let trashed = std::process::Command::new("gio").arg("trash").arg(path).status();
    if trashed.is_ok_and(|status| status.success()) {
        return Ok(());
    }
    std::fs::remove_file(path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_aside_media(app: AppHandle, folder: String, name: String, item: String) -> Result<bool, String> {
    set_aside(&base(&app)?, &folder, &name, &item)
}

#[tauri::command]
pub async fn bring_back_media(app: AppHandle, folder: String, item: String) -> Result<Option<String>, String> {
    bring_back(&base(&app)?, &folder, &item)
}

/// At launch, with the ids of the library's media.
#[tauri::command]
pub async fn clear_deleted_media(app: AppHandle, library: Vec<String>) -> Result<Vec<Back>, String> {
    clear(&base(&app)?, &library, to_trash)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const ASSETS: &str = "Media/Assets";

    /// Documents ▸ Lumen, with these files in Assets.
    struct Folder(PathBuf);
    impl Folder {
        fn new(test: &str, files: &[&str]) -> Self {
            let base = std::env::temp_dir().join(format!("lumen-deleted-{test}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&base);
            std::fs::create_dir_all(base.join(ASSETS)).unwrap();
            for name in files {
                std::fs::write(base.join(ASSETS).join(name), name).unwrap();
            }
            Self(base)
        }
        fn assets(&self) -> Vec<String> {
            let mut found = names(&self.0.join(ASSETS));
            found.sort();
            found
        }
        fn read(&self, name: &str) -> String {
            std::fs::read_to_string(self.0.join(ASSETS).join(name)).unwrap()
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_deleted_items_file_leaves_its_folder_and_comes_back() {
        let lumen = Folder::new("back", &["Walk In.mp4", "Logo.png"]);
        assert_eq!(set_aside(&lumen.0, ASSETS, "Walk In.mp4", "a1"), Ok(true));
        assert_eq!(lumen.assets(), ["Logo.png"]);
        assert_eq!(bring_back(&lumen.0, ASSETS, "a1"), Ok(Some("Walk In.mp4".into())));
        assert_eq!(lumen.assets(), ["Logo.png", "Walk In.mp4"]);
        assert_eq!(lumen.read("Walk In.mp4"), "Walk In.mp4");
        // Nothing set aside any more; and one that isn't in the folder can't be.
        assert_eq!(bring_back(&lumen.0, ASSETS, "a1"), Ok(None));
        assert_eq!(set_aside(&lumen.0, ASSETS, "Gone.mp4", "a2"), Ok(false));
    }

    #[test]
    fn a_file_comes_back_beside_another_of_its_name() {
        let lumen = Folder::new("names", &["Walk In.mp4"]);
        assert_eq!(set_aside(&lumen.0, ASSETS, "Walk In.mp4", "a1"), Ok(true));
        std::fs::write(lumen.0.join(ASSETS).join("Walk In.mp4"), "another").unwrap();
        // Both deleted: neither takes the other's place.
        assert_eq!(set_aside(&lumen.0, ASSETS, "Walk In.mp4", "a2"), Ok(true));
        assert_eq!(bring_back(&lumen.0, ASSETS, "a2"), Ok(Some("Walk In.mp4".into())));
        assert_eq!(bring_back(&lumen.0, ASSETS, "a1"), Ok(Some("Walk In 2.mp4".into())));
        assert_eq!(lumen.read("Walk In.mp4"), "another");
        assert_eq!(lumen.read("Walk In 2.mp4"), "Walk In.mp4");
    }

    #[test]
    fn what_is_still_set_aside_goes_to_the_trash_from_its_folder() {
        let lumen = Folder::new("trash", &["One.mp4", "Two.mp4", "Three.mp4", "Kept.mp4"]);
        for (name, item) in [("One.mp4", "a1"), ("Two.mp4", "a2"), ("Three.mp4", "a3")] {
            set_aside(&lumen.0, ASSETS, name, item).unwrap();
        }
        let trashed = RefCell::new(Vec::new());
        let trash = |path: &Path| {
            if path.ends_with("Three.mp4") {
                return Err("in use".to_string());
            }
            trashed.borrow_mut().push(path.to_path_buf());
            std::fs::remove_file(path).map_err(|e| e.to_string())
        };
        // The library has the second after all: it goes back.
        let back = clear(&lumen.0, &["a2".into(), "a9".into()], trash).unwrap();
        let two = Back {
            item: "a2".into(),
            folder: ASSETS,
            name: "Two.mp4".into(),
        };
        assert_eq!(back, [two]);
        assert_eq!(*trashed.borrow(), [lumen.0.join(ASSETS).join("One.mp4")]);
        assert_eq!(lumen.assets(), ["Kept.mp4", "Two.mp4"]);
        // The third couldn't go: it's out of the way, and goes the next time. Then the folder goes too.
        assert_eq!(names(&aside_from(&lumen.0, ASSETS).unwrap()), ["a3"]);
        let gone = |path: &Path| std::fs::remove_file(path).map_err(|e| e.to_string());
        assert_eq!(clear(&lumen.0, &[], gone), Ok(vec![]));
        assert_eq!(lumen.assets(), ["Kept.mp4", "Two.mp4"]);
        assert!(!aside(&lumen.0).exists());
        assert_eq!(clear(&lumen.0, &[], gone), Ok(vec![]));
    }

    #[test]
    fn only_media_folders_and_plain_names_will_do() {
        let lumen = Folder::new("guard", &["Walk In.mp4"]);
        assert!(set_aside(&lumen.0, "Libraries/Songs", "Oceans.lumen", "a1").is_err());
        assert!(set_aside(&lumen.0, "Media/..", "Walk In.mp4", "a1").is_err());
        assert!(set_aside(&lumen.0, ASSETS, "../Assets/Walk In.mp4", "a1").is_err());
        assert!(set_aside(&lumen.0, ASSETS, "Walk In.mp4", "../a1").is_err());
        assert!(bring_back(&lumen.0, ASSETS, "..").is_err());
        assert_eq!(lumen.assets(), ["Walk In.mp4"]);
    }
}
