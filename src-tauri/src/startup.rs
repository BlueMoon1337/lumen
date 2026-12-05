//! Settings ▸ Open at Login: Lumen starts when the operator logs in (a launch agent on macOS,
//! the startup entries on Windows, an autostart entry on Linux).
//!
//! macOS: the launch agent opens Lumen.app with `open`, the way the Dock and Finder do. The
//! plugin's agent ran the program inside the app directly, which macOS doesn't treat as opening
//! the app: if anything else opened Lumen at login too (reopening the windows left open at
//! logout, or a login item), both copies started, and the Dock showed an icon for each.

use std::path::{Path, PathBuf};
use tauri::AppHandle;
#[cfg(not(target_os = "macos"))]
use tauri_plugin_autostart::ManagerExt;

/// Whether Lumen is set to open at login.
#[tauri::command]
pub fn open_at_login(app: AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        Ok(launch_agent().is_some_and(|file| file.exists()))
    }
    #[cfg(not(target_os = "macos"))]
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

/// Turns opening at login on or off.
#[tauri::command]
pub fn set_open_at_login(app: AppHandle, on: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let changed = {
        let _ = app;
        if on {
            this_bundle().and_then(|b| write_launch_agent(&b))
        } else {
            remove_launch_agent()
        }
    };
    #[cfg(not(target_os = "macos"))]
    let changed = {
        let manager = app.autolaunch();
        if on { manager.enable() } else { manager.disable() }.map_err(|e| e.to_string())
    };
    changed.map_err(|e| format!("Couldn’t change opening at login: {e}"))
}

/// macOS, at startup: a launch agent an earlier version made (which ran the program directly) is
/// made to open the same Lumen.app the Dock's way. Only that: opening another copy (from its disk
/// image, say) doesn't make it the one opened at login.
pub fn refresh() {
    #[cfg(target_os = "macos")]
    if let Some(file) = launch_agent() {
        if let Some(bundle) = std::fs::read_to_string(&file).ok().and_then(|old| old_agent_bundle(&old)) {
            let _ = write_launch_agent(&bundle);
        }
    }
}

/// The Lumen.app an earlier version's launch agent ran the program of, or None for one that
/// already opens the app (or doesn't run Lumen.app).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn old_agent_bundle(plist: &str) -> Option<PathBuf> {
    if plist.contains("<string>/usr/bin/open</string>") {
        return None;
    }
    let args = &plist[plist.find("<key>ProgramArguments</key>")?..];
    let start = args.find("<string>")? + "<string>".len();
    let program = &args[start..start + args[start..].find("</string>")?];
    let program = program.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&");
    bundle_of(Path::new(&program))
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
/// The Lumen.app holding this program (…/Lumen.app/Contents/MacOS/lumen → …/Lumen.app).
pub fn bundle_of(exe: &Path) -> Option<PathBuf> {
    exe.ancestors()
        .nth(3)
        .filter(|b| b.extension().is_some_and(|e| e == "app"))
        .map(Path::to_path_buf)
}

/// ~/Library/LaunchAgents/Lumen.plist, the file the autostart plugin used, so turning the setting
/// off also removes an agent an earlier version made.
#[cfg(target_os = "macos")]
fn launch_agent() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(PathBuf::from(home).join("Library/LaunchAgents/Lumen.plist"))
}

/// The Lumen.app running now, which turning Open at Login on opens at login.
#[cfg(target_os = "macos")]
fn this_bundle() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe = exe.canonicalize().unwrap_or(exe);
    let bundle = bundle_of(&exe).ok_or("Lumen isn’t running from Lumen.app")?;
    // A copy macOS is running from a temporary place (opened straight from Downloads) wouldn't be
    // there at the next login.
    if bundle.to_string_lossy().contains("/AppTranslocation/") {
        return Err("move Lumen to the Applications folder first".into());
    }
    Ok(bundle)
}

#[cfg(target_os = "macos")]
fn write_launch_agent(bundle: &Path) -> Result<(), String> {
    let file = launch_agent().ok_or("no home folder")?;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let plist = launch_agent_plist(&bundle.to_string_lossy(), "app.lumen.presenter");
    if std::fs::read_to_string(&file).is_ok_and(|old| old == plist) {
        return Ok(());
    }
    std::fs::write(&file, plist).map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
fn remove_launch_agent() -> Result<(), String> {
    match launch_agent() {
        Some(file) if file.exists() => std::fs::remove_file(file).map_err(|e| e.to_string()),
        _ => Ok(()),
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
/// The launch agent: at login, `open` the app, as the Dock does (it brings an open Lumen forward
/// instead of starting another).
pub fn launch_agent_plist(bundle: &str, identifier: &str) -> String {
    let xml = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>Lumen</string>
  <key>AssociatedBundleIdentifiers</key>
  <array><string>{}</string></array>
  <key>ProgramArguments</key>
  <array><string>/usr/bin/open</string><string>{}</string></array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
"#,
        xml(identifier),
        xml(bundle)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_app_bundle() {
        assert_eq!(
            bundle_of(Path::new("/Applications/Lumen.app/Contents/MacOS/lumen")),
            Some(PathBuf::from("/Applications/Lumen.app"))
        );
        assert_eq!(bundle_of(Path::new("/Users/me/lumen/target/debug/lumen")), None);
    }

    #[test]
    fn converts_only_an_earlier_versions_agent() {
        let old = "<plist version=\"1.0\">\n  <dict>\n  <key>Label</key>\n  <string>Lumen</string>\n  <key>AssociatedBundleIdentifiers</key>\n  <array></array>\n  <key>ProgramArguments</key>\n  <array><string>/Applications/Lumen.app/Contents/MacOS/lumen</string></array>\n  <key>RunAtLoad</key>\n  <true/>\n  </dict>\n</plist>";
        assert_eq!(old_agent_bundle(old), Some(PathBuf::from("/Applications/Lumen.app")));
        let new = launch_agent_plist("/Volumes/Lumen 1.0.25/Lumen.app", "app.lumen.presenter");
        assert_eq!(old_agent_bundle(&new), None);
        let elsewhere = old.replace("/Applications/Lumen.app/Contents/MacOS/lumen", "/usr/local/bin/lumen");
        assert_eq!(old_agent_bundle(&elsewhere), None);
    }

    #[test]
    fn launch_agent_opens_the_app() {
        let plist = launch_agent_plist("/Applications/A & B/Lumen.app", "app.lumen.presenter");
        assert!(plist.contains("<array><string>/usr/bin/open</string><string>/Applications/A &amp; B/Lumen.app</string></array>"));
        assert!(plist.contains("<string>app.lumen.presenter</string>"));
        assert!(plist.contains("<key>RunAtLoad</key>\n  <true/>"));
        assert!(!plist.contains("Contents/MacOS"));
    }
}
