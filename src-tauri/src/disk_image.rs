//! Settings ▸ Updates ▸ Install from Disk Image… (Mac): a whole new Lumen app, from a disk image —
//! a release's (Lumen_<version>_universal.dmg) or one Export Lumen made — for when the Update
//! button can't be used. A copy of the disk image is opened out of sight, its Lumen checked (that it's Lumen,
//! that it runs on this Mac, and its version), copied next to this one and put in its place, as the
//! Update button does; macOS asks for an administrator's password if this Lumen can't be replaced
//! otherwise. Lumen then restarts as the new one. Libraries, media and settings aren't touched.
//!
//! Unlike an update package (interface.rs), a disk image carries no signature from Lumen's update
//! key: what it holds is trusted as dragging it to Applications would be, since it's the operator
//! who chooses it.

#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::process::{Command, Stdio};
#[cfg(target_os = "macos")]
use std::time::Duration;

use serde::Serialize;
use tauri::AppHandle;

/// What installing a disk image's Lumen would do.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checked {
    version: String,
    current: String,
    /// "newer", "same" or "older" than the version in use.
    compared: &'static str,
    /// An update installed from a zip that's newer still, so stays in use on the new app.
    kept: Option<String>,
}

/// What a Lumen.app says about itself (its Info.plist).
#[derive(Debug, PartialEq)]
struct AppInfo {
    identifier: String,
    version: String,
    executable: String,
}

/// The strings in an XML property list after `<key>key</key>`, wherever it is.
fn plist_strings(xml: &str, key: &str) -> Vec<String> {
    let tag = format!("<key>{key}</key>");
    xml.match_indices(&tag)
        .filter_map(|(at, _)| {
            let value = xml[at + tag.len()..].trim_start().strip_prefix("<string>")?;
            let value = &value[..value.find("</string>")?];
            Some(
                value
                    .replace("&lt;", "<")
                    .replace("&gt;", ">")
                    .replace("&quot;", "\"")
                    .replace("&apos;", "'")
                    .replace("&amp;", "&")
                    .trim()
                    .to_string(),
            )
        })
        .collect()
}

/// A string in an XML property list: the first value after `<key>key</key>`.
fn plist_string(xml: &str, key: &str) -> Option<String> {
    plist_strings(xml, key).into_iter().next()
}

fn app_info(xml: &str) -> Option<AppInfo> {
    Some(AppInfo {
        identifier: plist_string(xml, "CFBundleIdentifier")?,
        version: plist_string(xml, "CFBundleShortVersionString").or_else(|| plist_string(xml, "CFBundleVersion"))?,
        executable: plist_string(xml, "CFBundleExecutable")?,
    })
}

/// An app's Info.plist, as XML (macOS can keep it in a binary form too).
fn read_info(app: &Path) -> Result<AppInfo, String> {
    let plist = app.join("Contents/Info.plist");
    #[cfg(target_os = "macos")]
    let xml = {
        let out = Command::new("/usr/bin/plutil")
            .args(["-convert", "xml1", "-o", "-"])
            .arg(&plist)
            .output()
            .map_err(|e| e.to_string())?;
        String::from_utf8_lossy(&out.stdout).into_owned()
    };
    #[cfg(not(target_os = "macos"))]
    let xml = std::fs::read_to_string(&plist).unwrap_or_default();
    app_info(&xml).ok_or_else(|| "The app on that disk image can’t be read.".into())
}

const CPU_X86_64: u32 = 0x0100_0007;
const CPU_ARM64: u32 = 0x0100_000c;

/// The processors a Mac program is built for, from the start of its file: both for a universal one.
fn architectures(head: &[u8]) -> Vec<u32> {
    let be = |at: usize| head.get(at..at + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]));
    let le = |at: usize| head.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    match be(0) {
        // Universal: a list of the programs in it (20 bytes each, or 32 in the 64-bit form).
        Some(magic @ (0xcafe_babe | 0xcafe_babf)) => {
            let size = if magic == 0xcafe_babf { 32 } else { 20 };
            let count = be(4).unwrap_or(0).min(16) as usize;
            (0..count).filter_map(|i| be(8 + i * size)).collect()
        }
        // One processor's (64- or 32-bit).
        _ if matches!(le(0), Some(0xfeed_facf | 0xfeed_face)) => le(4).into_iter().collect(),
        _ => Vec::new(),
    }
}

/// Whether a program built for `archs` runs on this Mac (`machine` as Rust names it): an Intel one
/// runs on Apple silicon too, through Rosetta.
fn runs_here(archs: &[u32], machine: &str) -> Result<(), String> {
    let ok = match machine {
        "aarch64" => archs.contains(&CPU_ARM64) || archs.contains(&CPU_X86_64),
        _ => archs.contains(&CPU_X86_64),
    };
    match ok {
        true => Ok(()),
        false if archs.is_empty() => Err("The Lumen on that disk image isn’t a Mac app.".into()),
        false => Err("The Lumen on that disk image is for Macs with Apple silicon only, and this Mac has an Intel processor. Use the universal disk image.".into()),
    }
}

/// The Lumen app at the top of a disk image (as Lumen's own are laid out), checked to run here.
fn find_app(volume: &Path, identifier: &str) -> Result<(PathBuf, AppInfo), String> {
    let mut apps: Vec<PathBuf> = std::fs::read_dir(volume)
        .map_err(|e| e.to_string())?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "app") && p.is_dir())
        .collect();
    apps.sort();
    for app in apps {
        let Ok(info) = read_info(&app) else { continue };
        if info.identifier != identifier {
            continue;
        }
        let mut head = vec![0u8; 4096];
        let program = app.join("Contents/MacOS").join(&info.executable);
        let read = std::fs::File::open(&program)
            .and_then(|mut f| std::io::Read::read(&mut f, &mut head))
            .map_err(|_| "The Lumen on that disk image is incomplete.".to_string())?;
        runs_here(&architectures(&head[..read]), std::env::consts::ARCH)?;
        #[cfg(target_os = "macos")]
        signature_intact(&app)?;
        return Ok((app, info));
    }
    Err("There’s no Lumen app on that disk image.".into())
}

/// What version of Lumen a disk image's is: an exported copy's is the update it carries, when
/// that's newer (installed when the copy first opens: see interface.rs).
fn version_of(config: &tauri::Config, app: &Path, info: &AppInfo) -> String {
    std::fs::read(app.join("Contents/Resources").join(crate::interface::BUNDLED))
        .ok()
        .and_then(|bytes| crate::interface::carried(config, &bytes, &info.version))
        .unwrap_or_else(|| info.version.clone())
}

/// That an app is as it was signed (every Lumen is, if only by its builder): one that's been
/// damaged or changed since wouldn't open, and would leave no Lumen that does.
#[cfg(target_os = "macos")]
fn signature_intact(app: &Path) -> Result<(), String> {
    let out = Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep"])
        .arg(app)
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&out.stderr);
    let said = said.lines().last().unwrap_or("").trim();
    Err(format!("The Lumen on that disk image is damaged, so it wouldn’t open ({said})."))
}

/// Compares a disk image's Lumen (its app's version `native`, and `version`) with the one in use.
fn checked(app: &AppHandle, native: &str, version: String) -> Checked {
    let current = crate::interface::effective_version(app);
    let kept = crate::interface::active(&app.config().identifier, native)
        .map(|(_, e)| e.version)
        .filter(|kept| crate::interface::compare(kept, &version).is_gt());
    Checked {
        compared: match crate::interface::compare(&version, &current) {
            std::cmp::Ordering::Greater => "newer",
            std::cmp::Ordering::Equal => "same",
            std::cmp::Ordering::Less => "older",
        },
        version,
        current,
        kept,
    }
}

/// A folder of its own in `dir`, for one install.
fn fresh_dir(dir: &Path, what: &str) -> Result<PathBuf, String> {
    static COUNT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let n = COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let path = dir.join(format!(".lumen-{what}-{}-{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&path);
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path)
}

/// A disk image's own device ("/dev/disk4"), from what `hdiutil attach -plist` says: the first of
/// its disks, whose parts ("/dev/disk4s1") and, with APFS, one macOS makes up ("/dev/disk5") follow.
fn device_of(plist: &str) -> Option<String> {
    plist_strings(plist, "dev-entry")
        .iter()
        .filter_map(|d| d.strip_prefix("/dev/disk")?.split('s').next()?.parse::<u32>().ok())
        .min()
        .map(|n| format!("/dev/disk{n}"))
}

/// Whether something (a disk image) is open on a folder: it's on another disk than the one it's in.
#[cfg(unix)]
fn is_open_on(folder: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let disk = |p: &Path| std::fs::metadata(p).map(|m| m.dev()).ok();
    let (own, around) = (disk(folder), folder.parent().and_then(disk));
    own.is_some() && around.is_some() && own != around
}

/// The temporary folder, by the name macOS gives it itself: it's in /var, a link to /private/var.
#[cfg(target_os = "macos")]
fn temp_dir() -> PathBuf {
    let temp = std::env::temp_dir();
    temp.canonicalize().unwrap_or(temp)
}

/// The start of the names of the folders disk images are opened in, in the temporary folder.
#[cfg(target_os = "macos")]
const FOLDER: &str = "disk-image";
/// In one of them: the copy of the disk image, and the folder it's opened on.
#[cfg(target_os = "macos")]
const COPY: &str = "Lumen.dmg";
#[cfg(target_os = "macos")]
const VOLUME: &str = "volume";

/// A disk image opened out of sight (not on the desktop or in Finder), and closed when dropped.
/// It's a copy that's opened: macOS opens a disk image only once, so one that's open already (in
/// Finder, say) can't be opened here too ("Resource busy").
#[cfg(target_os = "macos")]
struct Mounted {
    dir: PathBuf,
    device: Option<String>,
}

#[cfg(target_os = "macos")]
impl Mounted {
    fn open(image: &Path) -> Result<Self, String> {
        let temp = temp_dir();
        close_left_open(&temp);
        let mut mounted = Self {
            dir: fresh_dir(&temp, FOLDER)?,
            device: None,
        };
        let (copy, volume) = (mounted.dir.join(COPY), mounted.volume());
        std::fs::copy(image, &copy).map_err(|e| format!("That disk image couldn’t be read: {e}"))?;
        std::fs::create_dir(&volume).map_err(|e| e.to_string())?;
        let busy = |said: &str| said.contains("busy") || said.contains("unavailable");
        let mut said = String::new();
        // macOS can be busy with another disk image for a moment.
        for wait in [0, 1, 2] {
            std::thread::sleep(Duration::from_secs(wait));
            let out = Command::new("/usr/bin/hdiutil")
                .args(["attach", "-nobrowse", "-readonly", "-noautoopen", "-plist", "-mountpoint"])
                .arg(&volume)
                .arg(&copy)
                .stdin(Stdio::null())
                .output()
                .map_err(|e| e.to_string())?;
            if out.status.success() {
                mounted.device = device_of(&String::from_utf8_lossy(&out.stdout));
                return match is_open_on(&volume) {
                    true => Ok(mounted),
                    false => Err("There’s nothing on that disk image that can be opened.".into()),
                };
            }
            said = String::from_utf8_lossy(&out.stderr).trim().to_string();
            if !busy(&said) {
                break;
            }
        }
        Err(match said.as_str() {
            "" => "That disk image couldn’t be opened.".into(),
            s if busy(s) => "macOS is too busy to open that disk image. Try again in a minute, or restart the Mac.".into(),
            s => format!("That disk image couldn’t be opened: {s}"),
        })
    }

    /// Where what's on it is.
    fn volume(&self) -> PathBuf {
        self.dir.join(VOLUME)
    }
}

#[cfg(target_os = "macos")]
impl Drop for Mounted {
    fn drop(&mut self) {
        close(&self.dir, self.device.as_deref());
    }
}

/// Closes the disk image opened in `dir`, and removes its copy. (By its folder, or by its device
/// when nothing on it could be opened.)
#[cfg(target_os = "macos")]
fn close(dir: &Path, device: Option<&str>) {
    let volume = dir.join(VOLUME);
    // macOS may be looking at what's on it, for a moment: then it's tried again, and at last
    // closed all the same.
    for (wait, force) in [(0, false), (500, false), (1000, true), (2000, true)] {
        std::thread::sleep(Duration::from_millis(wait));
        let closed = match (is_open_on(&volume), device) {
            (true, _) => detach(volume.as_os_str(), force),
            (false, Some(device)) => detach(device.as_ref(), force),
            (false, None) => true,
        };
        if closed {
            break;
        }
    }
    // One by one: nothing on a disk image that's still open is touched.
    let _ = std::fs::remove_dir(&volume);
    let _ = std::fs::remove_file(dir.join(COPY));
    let _ = std::fs::remove_dir(dir);
}

#[cfg(target_os = "macos")]
fn detach(what: &std::ffi::OsStr, force: bool) -> bool {
    let mut command = Command::new("/usr/bin/hdiutil");
    command.args(["detach", "-quiet"]).arg(what);
    if force {
        command.arg("-force");
    }
    command.status().is_ok_and(|s| s.success())
}

/// Closes what an earlier Lumen left open: one that was quit in the middle, or one before 1.0.55,
/// which never closed them (and had them open on the folder itself).
#[cfg(target_os = "macos")]
fn close_left_open(temp: &Path) {
    let (any, own) = (format!(".lumen-{FOLDER}-"), format!(".lumen-{FOLDER}-{}-", std::process::id()));
    for entry in std::fs::read_dir(temp).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with(&any) || name.starts_with(&own) {
            continue;
        }
        let dir = entry.path();
        if is_open_on(&dir) {
            detach(dir.as_os_str(), true);
            let _ = std::fs::remove_dir(&dir);
        } else {
            close(&dir, None);
        }
    }
}

/// Copies an app, keeping what makes it one (its signature, links and permissions).
fn copy_app(from: &Path, to: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut command = Command::new("/usr/bin/ditto");
    #[cfg(not(target_os = "macos"))]
    let mut command = {
        let mut c = std::process::Command::new("cp");
        c.arg("-a");
        c
    };
    let out = command.arg(from).arg(to).output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!(
            "The app couldn’t be copied off the disk image: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ))
    }
}

/// Puts `staged` where `target` is, keeping `target` in `backup` until that's done; if the second
/// move fails, the first is undone, so `target` is left as it was. Both on one volume.
fn replace_app(target: &Path, staged: &Path, backup: &Path) -> std::io::Result<()> {
    std::fs::rename(target, backup)?;
    if let Err(e) = std::fs::rename(staged, target) {
        let _ = std::fs::rename(backup, target);
        return Err(e);
    }
    Ok(())
}

/// Whether something can be put in a folder.
fn writable(dir: &Path) -> std::io::Result<()> {
    let probe = dir.join(format!(".lumen-probe-{}", std::process::id()));
    std::fs::create_dir(&probe)?;
    std::fs::remove_dir(&probe)
}

/// Where to put the new app together: on the same volume as the one it replaces (so it can be
/// moved into place), in the temporary folder if that is, else beside it.
fn stage_dir(target: &Path) -> PathBuf {
    let temp = std::env::temp_dir();
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let parent = target.parent().map(Path::to_path_buf).unwrap_or_else(|| temp.clone());
        let device = |p: &Path| std::fs::metadata(p).map(|m| m.dev()).ok();
        if device(&temp).is_some() && device(&temp) == device(&parent) {
            return temp;
        }
        if writable(&parent).is_ok() {
            return parent;
        }
    }
    #[cfg(not(unix))]
    let _ = target;
    temp
}

/// What to say when this Lumen is somewhere nothing can be changed.
const READ_ONLY: &str = "This Lumen is running from somewhere it can’t be replaced (a disk image, say). Put it in Applications, open it from there, and try again.";

/// Whether `target` is somewhere it could be replaced, if only by an administrator: not on a disk
/// image or anything else read-only.
pub(crate) fn replaceable(target: &Path) -> Result<(), String> {
    match target.parent() {
        Some(parent) if writable(parent).is_err_and(|e| e.kind() == std::io::ErrorKind::ReadOnlyFilesystem) => Err(READ_ONLY.into()),
        _ => Ok(()),
    }
}

/// Puts the app at `new` in place of `target`: copied beside it first, then swapped in.
fn install_app(new: &Path, target: &Path) -> Result<(), String> {
    // Before asking for a password that couldn't help.
    replaceable(target)?;
    let stage = fresh_dir(&stage_dir(target), "install")?;
    let result = (|| {
        let staged = stage.join("new.app");
        let backup = stage.join("old.app");
        copy_app(new, &staged)?;
        // Not marked as downloaded (a disk image from a browser is), so macOS doesn't stop it opening.
        #[cfg(target_os = "macos")]
        let _ = Command::new("/usr/bin/xattr")
            .args(["-dr", "com.apple.quarantine"])
            .arg(&staged)
            .status();
        match replace_app(target, &staged, &backup) {
            Ok(()) => Ok(()),
            #[cfg(target_os = "macos")]
            Err(e) if matches!(e.kind(), std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::CrossesDevices) => {
                replace_as_admin(target, &staged, &backup)
            }
            Err(e) if e.kind() == std::io::ErrorKind::ReadOnlyFilesystem => Err(READ_ONLY.into()),
            Err(e) => Err(format!("Lumen couldn’t be replaced: {e}")),
        }
    })();
    let _ = std::fs::remove_dir_all(&stage);
    result?;
    // So Finder and the Dock notice the new app.
    #[cfg(target_os = "macos")]
    let _ = Command::new("/usr/bin/touch").arg(target).status();
    Ok(())
}

/// Quotes a path as one word for `sh`.
#[cfg(any(target_os = "macos", test))]
fn sh_quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', r"'\''"))
}

/// The moves `replace_app` makes, for a shell run as an administrator.
#[cfg(any(target_os = "macos", test))]
fn admin_command(target: &Path, staged: &Path, backup: &Path) -> String {
    let (t, s, b) = (sh_quote(target), sh_quote(staged), sh_quote(backup));
    format!("mv -f {t} {b} && {{ mv -f {s} {t} || {{ mv -f {b} {t}; exit 1; }}; }} && rm -rf {b}")
}

/// When this Lumen can only be replaced by an administrator (installed by another account, say):
/// macOS asks for the password, as the Update button's install does.
#[cfg(target_os = "macos")]
fn replace_as_admin(target: &Path, staged: &Path, backup: &Path) -> Result<(), String> {
    let command = admin_command(target, staged, backup);
    let script = format!(
        "do shell script \"{}\" with administrator privileges",
        command.replace('\\', r"\\").replace('"', "\\\"")
    );
    let out = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(script)
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&out.stderr);
    // -128: the operator clicked Cancel.
    Err(if said.contains("-128") {
        "Lumen wasn’t replaced: it needs an administrator’s password.".into()
    } else {
        format!("Lumen couldn’t be replaced: {}", said.trim())
    })
}

/// The Lumen.app running now, which a disk image's replaces.
#[cfg(target_os = "macos")]
fn this_app() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe = exe.canonicalize().unwrap_or(exe);
    if exe.to_string_lossy().contains("/AppTranslocation/") {
        return Err("macOS is running Lumen from a temporary, read-only copy, which can’t be replaced. Quit Lumen, make sure it’s in Applications, run xattr -dr com.apple.quarantine /Applications/Lumen.app in Terminal once, and open it again.".into());
    }
    crate::startup::bundle_of(&exe).ok_or_else(|| "Only Lumen installed as an app can install a disk image.".into())
}

#[cfg(target_os = "macos")]
fn identifier(app: &AppHandle) -> String {
    app.config().identifier.clone()
}

/// Puts the Lumen on a disk image in place of `target`.
#[cfg(target_os = "macos")]
fn install_from(image: &Path, identifier: &str, target: &Path) -> Result<(), String> {
    let mounted = Mounted::open(image)?;
    let (new, _) = find_app(&mounted.volume(), identifier)?;
    install_app(&new, target)
}

/// Opens a disk image chosen in an Open panel and says what installing its Lumen would do.
#[tauri::command]
pub async fn check_disk_image(
    app: AppHandle,
    opened: tauri::State<'_, crate::files::OpenedFiles>,
    path: String,
) -> Result<Checked, String> {
    let image = crate::files::opened_path(&opened, &path)?;
    #[cfg(target_os = "macos")]
    {
        // Before the operator is asked to install something that can't be installed.
        let target = this_app()?;
        let handle = app.clone();
        let (native, version) = tauri::async_runtime::spawn_blocking(move || {
            replaceable(&target)?;
            let mounted = Mounted::open(&image)?;
            let (found, info) = find_app(&mounted.volume(), &identifier(&handle))?;
            let version = version_of(handle.config(), &found, &info);
            Ok::<_, String>((info.version, version))
        })
        .await
        .map_err(|e| e.to_string())??;
        Ok(checked(&app, &native, version))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, image);
        Err("Disk images can only be installed on a Mac.".into())
    }
}

/// Installs the Lumen on a disk image chosen in an Open panel, in place of this one, and restarts.
#[tauri::command]
pub async fn install_disk_image(app: AppHandle, opened: tauri::State<'_, crate::files::OpenedFiles>, path: String) -> Result<(), String> {
    let image = crate::files::opened_path(&opened, &path)?;
    #[cfg(target_os = "macos")]
    {
        let target = this_app()?;
        let id = identifier(&app);
        tauri::async_runtime::spawn_blocking(move || install_from(&image, &id, &target))
            .await
            .map_err(|e| e.to_string())??;
        crate::interface::install_bundled_again(&identifier(&app));
        crate::updates::restart(&app);
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, image);
        Err("Disk images can only be installed on a Mac.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLIST: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>CFBundleExecutable</key>
	<string>lumen</string>
	<key>CFBundleIdentifier</key>
	<string>app.lumen.presenter</string>
	<key>CFBundleName</key>
	<string>Lumen &amp; Co</string>
	<key>CFBundleShortVersionString</key>
	<string>1.0.38</string>
	<key>CFBundleVersion</key>
	<string>1.0.38</string>
</dict>
</plist>"#;

    #[test]
    fn reads_what_an_app_says_about_itself() {
        assert_eq!(
            app_info(PLIST),
            Some(AppInfo {
                identifier: "app.lumen.presenter".into(),
                version: "1.0.38".into(),
                executable: "lumen".into()
            })
        );
        assert_eq!(plist_string(PLIST, "CFBundleName").as_deref(), Some("Lumen & Co"));
        assert_eq!(plist_string(PLIST, "Missing"), None);
        assert_eq!(app_info("<plist/>"), None);
    }

    fn fat(archs: &[u32]) -> Vec<u8> {
        let mut head = vec![0xca, 0xfe, 0xba, 0xbe];
        head.extend((archs.len() as u32).to_be_bytes());
        for a in archs {
            head.extend(a.to_be_bytes());
            head.extend([0u8; 16]);
        }
        head
    }

    fn thin(arch: u32) -> Vec<u8> {
        let mut head = 0xfeed_facfu32.to_le_bytes().to_vec();
        head.extend(arch.to_le_bytes());
        head
    }

    #[test]
    fn knows_a_disk_images_device() {
        let plist = |devices: &[&str]| {
            let parts: String = devices
                .iter()
                .map(|d| format!("<dict><key>content-hint</key><string>Apple_HFS</string><key>dev-entry</key><string>{d}</string></dict>"))
                .collect();
            format!("<plist version=\"1.0\"><dict><key>system-entities</key><array>{parts}</array></dict></plist>")
        };
        let device = |devices: &[&str]| device_of(&plist(devices));
        assert_eq!(device(&["/dev/disk4", "/dev/disk4s1"]).as_deref(), Some("/dev/disk4"));
        // Listed in another order, and with the disk macOS makes up for an APFS one.
        assert_eq!(
            device(&["/dev/disk11s1", "/dev/disk10s1", "/dev/disk11", "/dev/disk10"]).as_deref(),
            Some("/dev/disk10")
        );
        assert_eq!(device(&[]), None);
    }

    #[test]
    fn knows_a_folder_with_a_disk_image_open_on_it() {
        let dir = temp("open-on");
        assert!(!is_open_on(&dir));
        assert!(!is_open_on(&dir.join("missing")));
        // A disk of its own on every system the tests run on.
        assert!(is_open_on(Path::new("/dev")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn knows_which_macs_a_program_runs_on() {
        assert_eq!(architectures(&fat(&[CPU_X86_64, CPU_ARM64])), vec![CPU_X86_64, CPU_ARM64]);
        assert_eq!(architectures(&thin(CPU_ARM64)), vec![CPU_ARM64]);
        assert_eq!(architectures(b"#!/bin/sh\n"), Vec::<u32>::new());
        // Universal: anywhere. Intel only: through Rosetta on Apple silicon. Apple silicon only: not on Intel.
        let universal = architectures(&fat(&[CPU_X86_64, CPU_ARM64]));
        assert!(runs_here(&universal, "aarch64").is_ok() && runs_here(&universal, "x86_64").is_ok());
        assert!(runs_here(&[CPU_X86_64], "aarch64").is_ok());
        assert!(runs_here(&[CPU_ARM64], "x86_64").unwrap_err().contains("universal"));
        assert!(runs_here(&[], "aarch64").unwrap_err().contains("isn’t a Mac app"));
    }

    /// A made-up Lumen.app on a made-up disk image.
    fn fake_app(dir: &Path, name: &str, identifier: &str, version: &str, head: &[u8]) -> PathBuf {
        let app = dir.join(name);
        std::fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        std::fs::write(
            app.join("Contents/Info.plist"),
            PLIST.replace("app.lumen.presenter", identifier).replace("1.0.38", version),
        )
        .unwrap();
        std::fs::write(app.join("Contents/MacOS/lumen"), head).unwrap();
        app
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lumen-disk-image-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    #[cfg_attr(target_os = "macos", ignore = "its made-up app isn’t signed; on_a_mac has ones that are")]
    fn finds_the_lumen_on_a_disk_image() {
        let volume = temp("volume");
        let here = if std::env::consts::ARCH == "aarch64" {
            CPU_ARM64
        } else {
            CPU_X86_64
        };
        fake_app(&volume, "Another.app", "com.example.other", "9.0", &fat(&[CPU_X86_64, CPU_ARM64]));
        std::os::unix::fs::symlink("/Applications", volume.join("Applications")).unwrap();
        fake_app(&volume, "Lumen.app", "app.lumen.presenter", "1.0.38", &fat(&[CPU_X86_64, here]));
        let (app, info) = find_app(&volume, "app.lumen.presenter").unwrap();
        assert_eq!(
            (app.file_name().unwrap().to_str().unwrap(), info.version.as_str()),
            ("Lumen.app", "1.0.38")
        );
        assert!(find_app(&volume, "app.lumen.other").unwrap_err().contains("no Lumen"));
        let _ = std::fs::remove_dir_all(&volume);
    }

    #[test]
    fn puts_the_new_app_in_place_of_the_old() {
        let dir = temp("install");
        let volume = dir.join("volume");
        let installed = dir.join("Applications");
        std::fs::create_dir_all(&volume).unwrap();
        std::fs::create_dir_all(&installed).unwrap();
        let new = fake_app(
            &volume,
            "Lumen.app",
            "app.lumen.presenter",
            "1.0.38",
            &fat(&[CPU_X86_64, CPU_ARM64]),
        );
        let old = fake_app(
            &installed,
            "Lumen.app",
            "app.lumen.presenter",
            "1.0.36",
            &fat(&[CPU_X86_64, CPU_ARM64]),
        );
        std::fs::write(old.join("Contents/MacOS/left-over"), "old").unwrap();

        install_app(&new, &old).unwrap();
        assert_eq!(read_info(&old).unwrap().version, "1.0.38");
        // The old app is gone (not mixed in), the disk image's is untouched, and nothing's left behind.
        assert!(!old.join("Contents/MacOS/left-over").exists());
        assert_eq!(read_info(&new).unwrap().version, "1.0.38");
        let left: Vec<_> = std::fs::read_dir(stage_dir(&old))
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert!(
            !left
                .iter()
                .any(|n| n.to_string_lossy().starts_with(&format!(".lumen-install-{}", std::process::id())))
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn leaves_the_old_app_when_the_new_one_cant_go_in() {
        let dir = temp("restore");
        let old = fake_app(&dir, "Lumen.app", "app.lumen.presenter", "1.0.36", &[]);
        let backup = dir.join("backup.app");
        // Nothing to move in: the old app goes back where it was.
        assert!(replace_app(&old, &dir.join("missing.app"), &backup).is_err());
        assert_eq!(read_info(&old).unwrap().version, "1.0.36");
        assert!(!backup.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn knows_a_lumen_it_could_replace() {
        let dir = temp("replaceable");
        let old = fake_app(&dir, "Lumen.app", "app.lumen.presenter", "1.0.36", &[]);
        assert_eq!(replaceable(&old), Ok(()));
        // Nothing left behind by asking.
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn quotes_paths_for_the_administrator_shell() {
        let command = admin_command(
            Path::new("/Applications/Lumen.app"),
            Path::new("/tmp/it's new.app"),
            Path::new("/tmp/old.app"),
        );
        assert_eq!(
            command,
            r"mv -f '/Applications/Lumen.app' '/tmp/old.app' && { mv -f '/tmp/it'\''s new.app' '/Applications/Lumen.app' || { mv -f '/tmp/old.app' '/Applications/Lumen.app'; exit 1; }; } && rm -rf '/tmp/old.app'"
        );
    }

    /// With real disk images, which only a Mac makes and opens.
    #[cfg(target_os = "macos")]
    mod on_a_mac {
        use super::*;

        const LUMEN: &str = "app.lumen.presenter";

        /// They take turns: opening a disk image closes the ones left open, another test's too.
        fn alone() -> std::sync::MutexGuard<'static, ()> {
            static TURN: std::sync::Mutex<()> = std::sync::Mutex::new(());
            TURN.lock().unwrap_or_else(|e| e.into_inner())
        }

        fn run(command: &mut Command) -> String {
            let out = command.stdin(Stdio::null()).output().unwrap();
            assert!(out.status.success(), "{command:?}: {}", String::from_utf8_lossy(&out.stderr));
            String::from_utf8_lossy(&out.stdout).into_owned()
        }

        fn hdiutil(args: &[&str], path: &Path) -> String {
            run(Command::new("/usr/bin/hdiutil").args(args).arg(path))
        }

        /// The disk images open now, wherever they were opened from.
        fn open_now() -> String {
            run(Command::new("/usr/bin/hdiutil").arg("info"))
        }

        /// A small Lumen, signed as the released ones are.
        fn signed_app(dir: &Path, version: &str) -> PathBuf {
            let program = std::fs::read("/usr/bin/true").unwrap();
            let app = fake_app(dir, "Lumen.app", LUMEN, version, &program);
            run(Command::new("/bin/chmod").arg("755").arg(app.join("Contents/MacOS/lumen")));
            run(Command::new("/usr/bin/codesign").args(["--force", "--sign", "-"]).arg(&app));
            app
        }

        /// A disk image with one on it, laid out as Lumen's own.
        fn disk_image(dir: &Path, version: &str) -> PathBuf {
            let stage = dir.join("stage");
            std::fs::create_dir_all(&stage).unwrap();
            signed_app(&stage, version);
            std::os::unix::fs::symlink("/Applications", stage.join("Applications")).unwrap();
            let image = dir.join("Lumen test.dmg");
            run(Command::new("/usr/bin/hdiutil")
                .args([
                    "create",
                    "-quiet",
                    "-ov",
                    "-format",
                    "UDZO",
                    "-fs",
                    "HFS+",
                    "-volname",
                    "Lumen test",
                    "-srcfolder",
                ])
                .arg(&stage)
                .arg(&image));
            image
        }

        #[test]
        fn opens_a_disk_image_again_and_again() {
            let _turn = alone();
            let dir = temp("again");
            let image = disk_image(&dir, "1.0.99");
            for _ in 0..3 {
                let mounted = Mounted::open(&image).unwrap();
                let folder = mounted.dir.clone();
                assert_eq!(find_app(&mounted.volume(), LUMEN).unwrap().1.version, "1.0.99");
                assert!(open_now().contains(&*folder.to_string_lossy()));
                drop(mounted);
                assert!(!folder.exists() && !open_now().contains(&*folder.to_string_lossy()), "left open");
            }
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn opens_one_thats_open_in_finder() {
            let _turn = alone();
            let dir = temp("finder");
            let image = disk_image(&dir, "1.0.99");
            let said = hdiutil(&["attach", "-nobrowse", "-plist"], &image);
            let finders = PathBuf::from(plist_string(&said, "mount-point").unwrap());
            let mounted = Mounted::open(&image).unwrap();
            assert_eq!(find_app(&mounted.volume(), LUMEN).unwrap().1.version, "1.0.99");
            drop(mounted);
            assert!(finders.join("Lumen.app").exists(), "Finder’s was closed");
            hdiutil(&["detach", "-force"], &finders);
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn closes_what_an_earlier_lumen_left_open() {
            let _turn = alone();
            let dir = temp("left-open");
            let image = disk_image(&dir, "1.0.99");
            // As 1.0.38 to 1.0.54 left them, opened on the folder itself; and as one quit in the middle does.
            let old = temp_dir().join(format!(".lumen-{FOLDER}-1-0"));
            let new = temp_dir().join(format!(".lumen-{FOLDER}-1-1"));
            std::fs::create_dir_all(&old).unwrap();
            std::fs::create_dir_all(new.join(VOLUME)).unwrap();
            std::fs::copy(&image, new.join(COPY)).unwrap();
            let point = |p: &Path| p.to_string_lossy().into_owned();
            hdiutil(&["attach", "-nobrowse", "-readonly", "-mountpoint", &point(&old)], &image);
            hdiutil(
                &["attach", "-nobrowse", "-readonly", "-mountpoint", &point(&new.join(VOLUME))],
                &new.join(COPY),
            );
            assert!(is_open_on(&old) && is_open_on(&new.join(VOLUME)));
            drop(Mounted::open(&image).unwrap());
            assert!(!old.exists() && !new.exists());
            assert!(!open_now().contains(&format!(".lumen-{FOLDER}-1-")));
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn installs_the_lumen_on_a_disk_image() {
            let _turn = alone();
            let dir = temp("from-image");
            let image = disk_image(&dir, "1.0.99");
            let installed = dir.join("Applications");
            std::fs::create_dir_all(&installed).unwrap();
            let target = signed_app(&installed, "1.0.54");
            // Looked at first, as the operator is asked in between.
            drop(Mounted::open(&image).unwrap());
            install_from(&image, LUMEN, &target).unwrap();
            assert_eq!(read_info(&target).unwrap().version, "1.0.99");
            signature_intact(&target).unwrap();
            assert_eq!(std::fs::read_dir(&installed).unwrap().count(), 1);
            let _ = std::fs::remove_dir_all(&dir);
        }

        /// LUMEN_DMG=….dmg LUMEN_APP=/Applications/Lumen.app cargo test --lib released -- --ignored
        #[test]
        #[ignore = "puts a released Lumen in place of the one given"]
        fn installs_a_released_lumen() {
            let _turn = alone();
            let path = |name: &str| PathBuf::from(std::env::var(name).unwrap());
            let (image, target) = (path("LUMEN_DMG"), path("LUMEN_APP"));
            let mounted = Mounted::open(&image).unwrap();
            let version = find_app(&mounted.volume(), LUMEN).unwrap().1.version;
            drop(mounted);
            println!("{} was {}", target.display(), read_info(&target).unwrap().version);
            install_from(&image, LUMEN, &target).unwrap();
            println!("and is {version} now");
            assert_eq!(read_info(&target).unwrap().version, version);
            signature_intact(&target).unwrap();
            assert!(!open_now().contains(&format!(".lumen-{FOLDER}-")), "left open");
        }
    }
}
