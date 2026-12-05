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
        if on { write_launch_agent() } else { remove_launch_agent() }
    };
    #[cfg(not(target_os = "macos"))]
    let changed = {
        let manager = app.autolaunch();
        if on { manager.enable() } else { manager.disable() }.map_err(|e| e.to_string())
    };
    changed.map_err(|e| format!("Couldn’t change opening at login: {e}"))
}

/// macOS, at startup: rewrites a launch agent that is on, so one made by an earlier version (which
/// ran the program directly) or for where Lumen used to be opens this Lumen.app the Dock's way.
pub fn refresh() {
    #[cfg(target_os = "macos")]
    if launch_agent().is_some_and(|file| file.exists()) {
        let _ = write_launch_agent();
    }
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

#[cfg(target_os = "macos")]
fn write_launch_agent() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe = exe.canonicalize().unwrap_or(exe);
    let bundle = bundle_of(&exe).ok_or("Lumen isn’t running from Lumen.app")?;
    // A copy macOS is running from a temporary place (opened straight from Downloads) wouldn't be
    // there at the next login.
    if bundle.to_string_lossy().contains("/AppTranslocation/") {
        return Err("move Lumen to the Applications folder first".into());
    }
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
    fn launch_agent_opens_the_app() {
        let plist = launch_agent_plist("/Applications/A & B/Lumen.app", "app.lumen.presenter");
        assert!(plist.contains("<array><string>/usr/bin/open</string><string>/Applications/A &amp; B/Lumen.app</string></array>"));
        assert!(plist.contains("<string>app.lumen.presenter</string>"));
        assert!(plist.contains("<key>RunAtLoad</key>\n  <true/>"));
        assert!(!plist.contains("Contents/MacOS"));
    }
}
