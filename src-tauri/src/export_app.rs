//! File ▸ Export ▸ Lumen App: saves a copy of the installed app, to put on another computer.
//!
//! On a Mac, as a disk image like the one Lumen is downloaded as (the app, an Applications folder
//! to drag it onto, and the Read Me), or as a zip; elsewhere, the folder Lumen runs from, zipped.
//! Only the app goes: presentations, libraries and media stay in Documents ▸ Lumen. An interface
//! update in use goes inside the copy, which installs it when it first opens (interface.rs).

use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::{AppHandle, State};

use crate::files::{SavePlaces, dialog, make_at, with_folder};

/// What Lumen runs from: Lumen.app on a Mac, the folder holding the program on Windows, the
/// AppImage (or the program itself) on Linux.
fn installed() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe = exe.canonicalize().unwrap_or(exe);
    #[cfg(target_os = "macos")]
    {
        // Lumen.app/Contents/MacOS/lumen
        exe.ancestors()
            .nth(3)
            .filter(|p| p.extension().is_some_and(|e| e == "app"))
            .map(Path::to_path_buf)
            .ok_or_else(|| "Only Lumen installed as an app can export itself.".to_string())
    }
    #[cfg(target_os = "windows")]
    {
        exe.parent()
            .map(Path::to_path_buf)
            .ok_or_else(|| "Couldn’t find Lumen’s folder.".to_string())
    }
    // Not the program's folder: a .deb or .rpm puts it in /usr/bin with everything else, and an
    // AppImage runs it from a temporary mount.
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Ok(std::env::var_os("APPIMAGE")
            .map(PathBuf::from)
            .filter(|p| p.is_file())
            .unwrap_or(exe))
    }
}

/// Runs a tool, with what it printed as the error if it fails.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn run(command: &mut Command) -> Result<(), String> {
    let out = command.output().map_err(|e| e.to_string())?;
    if out.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&out.stderr).trim().to_string();
    let tool = Path::new(command.get_program()).file_name().unwrap_or_default();
    Err(if said.is_empty() {
        format!("{} failed ({})", tool.display(), out.status)
    } else {
        said
    })
}

/// Copies the app into `stage`, with the interface update in use (its signed package) inside it, so
/// the copy opens at the same version: it installs the package the first time it opens (see
/// interface.rs). On a Mac the copy is signed again (ad hoc, as it was), since its contents changed.
fn stage_copy(app: &Path, package: Option<&Path>, stage: &Path) -> Result<PathBuf, String> {
    let name = app.file_name().ok_or("Couldn’t find Lumen’s folder.")?;
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let copy = {
        // A Lumen folder holding the program (or AppImage), with the package beside it.
        let folder = stage.join("Lumen");
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        std::fs::copy(app, folder.join(name)).map_err(|e| e.to_string())?;
        if let Some(package) = package {
            std::fs::copy(package, folder.join(crate::interface::BUNDLED)).map_err(|e| e.to_string())?;
        }
        folder
    };
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let copy = stage.join(name);
    #[cfg(target_os = "macos")]
    {
        run(Command::new("/usr/bin/ditto").arg(app).arg(&copy))?;
        if let Some(package) = package {
            std::fs::copy(package, copy.join("Contents/Resources").join(crate::interface::BUNDLED)).map_err(|e| e.to_string())?;
            run(Command::new("/usr/bin/codesign")
                .args(["--force", "--deep", "--sign", "-"])
                .arg(&copy))?;
        }
    }
    #[cfg(target_os = "windows")]
    {
        copy_dir(app, &copy).map_err(|e| e.to_string())?;
        if let Some(package) = package {
            std::fs::copy(package, copy.join(crate::interface::BUNDLED)).map_err(|e| e.to_string())?;
        }
    }
    Ok(copy)
}

#[cfg(target_os = "windows")]
fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

/// A disk image: the app, a link to Applications, and the Read Me, as in the downloaded one.
#[cfg(target_os = "macos")]
fn disk_image(app: &Path, package: Option<&Path>, out: &Path, version: &str) -> Result<(), String> {
    with_folder(|stage| {
        let copy = stage_copy(app, package, stage)?;
        if copy.file_name() != Some(std::ffi::OsStr::new("Lumen.app")) {
            std::fs::rename(&copy, stage.join("Lumen.app")).map_err(|e| e.to_string())?;
        }
        std::os::unix::fs::symlink("/Applications", stage.join("Applications")).map_err(|e| e.to_string())?;
        std::fs::write(stage.join("Read Me First.txt"), include_str!("../dmg/Read Me First.txt")).map_err(|e| e.to_string())?;
        // macOS can be busy with the disk image it's making (it looks through what's on it), for a moment.
        let busy = |said: &str| said.contains("busy") || said.contains("unavailable");
        let mut made = Ok(());
        for wait in [0, 1, 3, 6] {
            std::thread::sleep(std::time::Duration::from_secs(wait));
            made = run(Command::new("/usr/bin/hdiutil")
                .args(["create", "-ov", "-format", "UDZO", "-fs", "HFS+", "-volname"])
                .arg(format!("Lumen {version}"))
                .arg("-srcfolder")
                .arg(stage)
                .arg(out));
            if !made.as_ref().is_err_and(|said| busy(said)) {
                break;
            }
        }
        made.map_err(|said| match busy(&said) {
            true => "macOS is too busy to make a disk image. Try again in a minute, or export a zip.".into(),
            false => said,
        })
    })
}

fn zip(app: &Path, package: Option<&Path>, out: &Path) -> Result<(), String> {
    with_folder(|stage| {
        let app = stage_copy(app, package, stage)?;
        #[cfg(target_os = "macos")]
        {
            // ditto keeps what makes it an app (its signature, links and permissions), as Finder's Compress does.
            run(Command::new("/usr/bin/ditto")
                .args(["-c", "-k", "--sequesterRsrc", "--keepParent"])
                .arg(&app)
                .arg(out))
        }
        // Elsewhere Lumen zips the folder itself. (Windows's own tar, used before, is a console
        // program: started from Lumen it flashed a black window up while it worked.)
        #[cfg(not(target_os = "macos"))]
        {
            zip_folder(&app, out)
        }
    })
}

/// The files in a folder and the folders in it, in name order.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn files_under(dir: &Path, out: &mut Vec<PathBuf>) -> std::io::Result<()> {
    let mut entries: Vec<PathBuf> = std::fs::read_dir(dir)?.flatten().map(|e| e.path()).collect();
    entries.sort();
    for path in entries {
        if path.is_dir() {
            files_under(&path, out)?;
        } else if path.is_file() {
            out.push(path);
        }
    }
    Ok(())
}

/// Windows and Linux: zips a folder (with the folders in it), keeping the program runnable on Linux
/// (`zip` isn't on every Linux).
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn zip_folder(dir: &Path, out: &Path) -> Result<(), String> {
    use zip::write::SimpleFileOptions;
    let folder = dir
        .file_name()
        .ok_or("Couldn’t find Lumen’s folder.")?
        .to_string_lossy()
        .into_owned();
    let mut files = Vec::new();
    files_under(dir, &mut files).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipWriter::new(std::fs::File::create(out).map_err(|e| e.to_string())?);
    for path in files {
        let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        let options = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .large_file(meta.len() >= u32::MAX as u64);
        #[cfg(unix)]
        let options = {
            use std::os::unix::fs::PermissionsExt;
            options.unix_permissions(meta.permissions().mode())
        };
        // Zip names use "/" between folders, on Windows too.
        let name = path
            .strip_prefix(dir)
            .map_err(|e| e.to_string())?
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        zip.start_file(format!("{folder}/{name}"), options).map_err(|e| e.to_string())?;
        std::io::copy(&mut std::fs::File::open(&path).map_err(|e| e.to_string())?, &mut zip).map_err(|e| e.to_string())?;
    }
    zip.finish().map_err(|e| e.to_string())?;
    Ok(())
}

/// The interface update in use (if any), which goes along, and the version the copy opens at.
fn going_along(app: &AppHandle) -> Result<(Option<PathBuf>, String), String> {
    let native = app.package_info().version.to_string();
    let package = crate::interface::active_package(&app.config().identifier, &native);
    if let (None, Some(serving)) = (&package, crate::interface::serving()) {
        return Err(format!(
            "Lumen {serving}’s update package can’t be found, so it can’t go along with the export. Install it again (Settings ▸ Updates ▸ Install from Zip…), then export."
        ));
    }
    Ok(match package {
        Some((package, version)) => (Some(package), version),
        None => (None, native),
    })
}

/// Asks where to save Lumen as a disk image ("dmg", Mac only) or a zip. Returns where, for
/// `export_app`, or nothing when the operator cancelled.
#[tauri::command]
pub async fn choose_app_place(app: AppHandle, places: State<'_, SavePlaces>, format: String) -> Result<Option<String>, String> {
    installed()?;
    let (_, version) = going_along(&app)?;
    let dmg = format == "dmg";
    if dmg && !cfg!(target_os = "macos") {
        return Err("Disk images are for Macs: export Lumen as a zip.".into());
    }
    let (kind, extension) = if dmg { ("Disk Image", "dmg") } else { ("Zip Archive", "zip") };
    let Some(path) = dialog(&app)
        .set_file_name(format!("Lumen {version}.{extension}"))
        .add_filter(kind, &[extension])
        .blocking_save_file()
    else {
        return Ok(None);
    };
    places
        .add(&with_extension(path.into_path().map_err(|e| e.to_string())?, extension))
        .map(Some)
}

/// A path with this extension after it, unless it has it. (Not in place of what's after its last
/// dot: "Lumen 1.0.57" ends in its version.)
fn with_extension(path: PathBuf, extension: &str) -> PathBuf {
    if path.extension().is_some_and(|e| e.eq_ignore_ascii_case(extension)) {
        return path;
    }
    let mut name = path.into_os_string();
    name.push(".");
    name.push(extension);
    name.into()
}

/// Makes the copy where the operator chose. One that's there is only written over once the new one is whole.
#[tauri::command]
pub async fn export_app(app: AppHandle, places: State<'_, SavePlaces>, path: String) -> Result<(), String> {
    let path = places.take(&path)?;
    let installed = installed()?;
    let (package, version) = going_along(&app)?;
    let making = tauri::async_runtime::spawn_blocking(move || {
        make_at(&path, |to| {
            #[cfg(target_os = "macos")]
            if to.extension().is_some_and(|e| e.eq_ignore_ascii_case("dmg")) {
                return disk_image(&installed, package.as_deref(), to, &version);
            }
            let _ = &version;
            zip(&installed, package.as_deref(), to)
        })
    });
    making.await.map_err(|e| e.to_string())?
}

#[cfg(all(test, unix))]
mod tests {
    use super::{with_extension, zip_folder};
    use std::io::Read;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn adds_the_extension_after_the_version() {
        let named = |name: &str| with_extension(name.into(), "dmg").display().to_string();
        assert_eq!(named("/a/Lumen 1.0.57"), "/a/Lumen 1.0.57.dmg");
        assert_eq!(named("/a/Lumen 1.0.57.dmg"), "/a/Lumen 1.0.57.dmg");
        assert_eq!(named("/a/Lumen.DMG"), "/a/Lumen.DMG");
    }

    #[test]
    fn zips_a_runnable_program() {
        let base = std::env::temp_dir().join(format!("lumen-export-test-{}", std::process::id()));
        let dir = base.join("Lumen");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("lumen"), b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(dir.join("lumen"), std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(dir.join("interface-update.zip"), b"package").unwrap();
        std::fs::create_dir_all(dir.join("resources")).unwrap();
        std::fs::write(dir.join("resources/readme.txt"), b"in a folder").unwrap();
        let out = base.join("Lumen.zip");
        zip_folder(&dir, &out).unwrap();
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&out).unwrap()).unwrap();
        let mut names: Vec<String> = archive.file_names().map(String::from).collect();
        names.sort();
        assert_eq!(names, ["Lumen/interface-update.zip", "Lumen/lumen", "Lumen/resources/readme.txt"]);
        let mut program = archive.by_name("Lumen/lumen").unwrap();
        assert_eq!(program.unix_mode().unwrap() & 0o777, 0o755);
        let mut text = String::new();
        program.read_to_string(&mut text).unwrap();
        assert_eq!(text, "#!/bin/sh\n");
        drop(program);
        let _ = std::fs::remove_dir_all(base);
    }
}

/// Run on a Mac: the disk image is macOS's own to make.
#[cfg(all(test, target_os = "macos"))]
mod on_a_mac {
    use super::{disk_image, run};
    use std::process::Command;

    #[test]
    fn makes_a_disk_image() {
        let dir = std::env::temp_dir().join(format!("lumen-export-dmg-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let app = dir.join("My Lumen.app");
        std::fs::create_dir_all(app.join("Contents/Resources")).unwrap();
        std::fs::write(app.join("Contents/Resources/words.txt"), "Lumen").unwrap();
        let (out, volume) = (dir.join("Lumen 1.0.99.dmg"), dir.join("volume"));
        disk_image(&app, None, &out, "1.0.99").unwrap();
        std::fs::create_dir(&volume).unwrap();
        let hdiutil = |args: &[&str]| run(Command::new("/usr/bin/hdiutil").args(args));
        hdiutil(&[
            "attach",
            "-nobrowse",
            "-mountpoint",
            volume.to_str().unwrap(),
            out.to_str().unwrap(),
        ])
        .unwrap();
        // Called Lumen on it, whatever it's called here, beside what the downloaded one has.
        let words = std::fs::read_to_string(volume.join("Lumen.app/Contents/Resources/words.txt"));
        let beside = [volume.join("Applications").is_symlink(), volume.join("Read Me First.txt").is_file()];
        hdiutil(&["detach", "-force", volume.to_str().unwrap()]).unwrap();
        assert_eq!(words.unwrap(), "Lumen");
        assert_eq!(beside, [true, true]);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
