//! File ▸ Export's zipped files (a presentation bundle, a playlist, themes): lumen.json, and the media
//! and slide pictures it uses. The media goes from Lumen's folder into the zip from disk to disk, as a
//! video can be more than a web view can hold; the page sends only what it keeps itself.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Deserialize;
use tauri::ipc::{Channel, InvokeBody, Request};
use tauri::{AppHandle, State};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::files::{SavePlaces, header, make_at, percents, pump};

/// What the page has sent ahead for a zip, by the id it gave each.
#[derive(Default)]
pub struct Held(Mutex<HashMap<String, Vec<u8>>>);

#[derive(Deserialize)]
pub struct Entry {
    /// Its name in the zip.
    name: String,
    /// What the page sent ahead under this id…
    held: Option<String>,
    /// …or a file in one of Lumen's folders.
    folder: Option<String>,
    file: Option<String>,
}

enum Contents {
    Bytes(Vec<u8>),
    File(PathBuf),
}

/// Keeps bytes of the page's (the request's) for the zip it asks for next, under the id `x-held` gives.
#[tauri::command]
pub async fn hold_for_zip(held: State<'_, Held>, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("There was nothing to save.".into());
    };
    held.0
        .lock()
        .map_err(|e| e.to_string())?
        .insert(header(&request, "x-held"), bytes.clone());
    Ok(())
}

/// Gives up on what was sent ahead for a zip.
#[tauri::command]
pub fn drop_for_zip(held: State<'_, Held>, ids: Vec<String>) {
    if let Ok(mut held) = held.0.lock() {
        ids.iter().for_each(|id| drop(held.remove(id)));
    }
}

/// Writes a zip where the operator chose to in a Save panel (`choose_save_place`), telling `progress`
/// how much of it is done, in percent.
#[tauri::command]
pub async fn save_zip(
    app: AppHandle,
    places: State<'_, SavePlaces>,
    held: State<'_, Held>,
    path: String,
    entries: Vec<Entry>,
    progress: Channel<u64>,
) -> Result<(), String> {
    let mut contents = Vec::new();
    {
        let mut held = held.0.lock().map_err(|e| e.to_string())?;
        for Entry {
            name,
            held: id,
            folder,
            file,
        } in entries
        {
            let what = match (id.and_then(|id| held.remove(&id)), folder.zip(file)) {
                (Some(bytes), _) => Contents::Bytes(bytes),
                (None, Some((folder, file))) => Contents::File(crate::finder::file_in(&app, &folder, &file)?),
                (None, None) => return Err(format!("“{name}” is missing.")),
            };
            contents.push((name, what));
        }
    }
    let path = places.take(&path)?;
    let making = tauri::async_runtime::spawn_blocking(move || {
        make_at(&path, |to| {
            write_zip(&contents, to, |percent| {
                let _ = progress.send(percent);
            })
        })
        .map_err(|e| format!("Couldn’t save {}: {e}", path.display()))
    });
    making.await.map_err(|e| e.to_string())?
}

fn write_zip(entries: &[(String, Contents)], to: &Path, progress: impl Fn(u64)) -> Result<(), String> {
    let size = |what: &Contents| match what {
        Contents::Bytes(bytes) => Ok(bytes.len() as u64),
        Contents::File(path) => std::fs::metadata(path)
            .map(|m| m.len())
            .map_err(|e| format!("{} can’t be read ({e})", path.display())),
    };
    let sizes = entries.iter().map(|(_, what)| size(what)).collect::<Result<Vec<_>, _>>()?;
    let mut moved = percents(sizes.iter().sum(), progress);
    let mut zip = ZipWriter::new(BufWriter::new(File::create(to).map_err(|e| e.to_string())?));
    for ((name, what), size) in entries.iter().zip(sizes) {
        // The words get smaller. Pictures and videos don't: they're stored as they are, so Lumen can
        // copy them out again from where they are in the file.
        let small = name.ends_with(".json");
        let options = SimpleFileOptions::default()
            .compression_method(if small {
                CompressionMethod::Deflated
            } else {
                CompressionMethod::Stored
            })
            .large_file(size >= u32::MAX as u64);
        zip.start_file(name.as_str(), options).map_err(|e| e.to_string())?;
        match what {
            Contents::Bytes(bytes) => pump(&mut bytes.as_slice(), &mut zip, &mut moved),
            Contents::File(path) => File::open(path).and_then(|file| pump(&mut file.take(size), &mut zip, &mut moved)),
        }
        .map_err(|e| e.to_string())?;
    }
    // What's still waiting to be written goes now, so a full disk is heard of.
    zip.finish()
        .map_err(|e| e.to_string())
        .and_then(|mut file| file.flush().map_err(|e| e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::{Contents, write_zip};
    use std::cell::RefCell;
    use std::io::Read;

    #[test]
    fn zips_words_and_media() {
        let dir = std::env::temp_dir().join(format!("lumen-zip-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let video: Vec<u8> = (0..3_000_000u32).map(|i| (i.wrapping_mul(7919) >> 5) as u8).collect();
        std::fs::write(dir.join("Clouds.mp4"), &video).unwrap();
        let entries = [
            ("lumen.json".to_string(), Contents::Bytes(b"{\"format\": \"lumen\"}".to_vec())),
            ("media/clouds".to_string(), Contents::File(dir.join("Clouds.mp4"))),
            ("media/blank".to_string(), Contents::Bytes(vec![])),
        ];
        let out = dir.join("Sunday.lumenbundle");
        let heard = RefCell::new(Vec::new());
        write_zip(&entries, &out, |percent| heard.borrow_mut().push(percent)).unwrap();
        assert_eq!(heard.borrow().last(), Some(&100));
        assert!(heard.borrow().is_sorted());
        let mut zip = zip::ZipArchive::new(std::fs::File::open(&out).unwrap()).unwrap();
        assert_eq!(zip.len(), 3);
        let mut read = |name: &str| {
            let mut entry = zip.by_name(name).unwrap();
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).unwrap();
            (bytes, entry.compression())
        };
        assert_eq!(read("lumen.json").0, b"{\"format\": \"lumen\"}");
        // As it is, so it can be copied straight out of the file.
        assert_eq!(read("media/clouds"), (video, zip::CompressionMethod::Stored));
        assert_eq!(read("media/blank").0, b"");
        // A file that has gone is named.
        let gone = [("media/gone".to_string(), Contents::File(dir.join("Gone.mp4")))];
        assert!(write_zip(&gone, &out, |_| {}).unwrap_err().contains("Gone.mp4"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
