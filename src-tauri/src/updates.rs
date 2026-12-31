//! The Update button: new versions of Lumen come from the GitHub repository's releases, which a
//! GitHub Actions workflow builds and signs (.github/workflows/release.yml). The repository is
//! public, so Lumen checks and downloads without signing in. A read-only GitHub token the operator
//! pastes in is used when there is one (a private repository, or past GitHub's limit for checks
//! without one); it's kept in a file of its own in Lumen's settings folder, never in the page.
//!
//! Each release carries `latest.json` (the version, and each platform's download and signature).
//! Lumen reads it through GitHub's API, lets Tauri's updater check the signature against the key
//! in tauri.conf.json, downloads and installs the new version, and restarts.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use reqwest::header::{ACCEPT, AUTHORIZATION, HeaderMap, HeaderValue, USER_AGENT};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};
use url::Url;

/// Where releases come from.
pub const REPOSITORY: &str = "BlueMoon1337/lumen";

/// What the last check found, ready to install: a whole new app, or a new interface for this one
/// (see interface.rs), by its download address.
pub enum Pending {
    App(Update),
    Interface(String),
}

/// The update found by the last check, ready to install.
#[derive(Default)]
pub struct Updates(Mutex<Option<Pending>>);

fn token_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("update-token"))
}

fn token(app: &AppHandle) -> Option<String> {
    let token = std::fs::read_to_string(token_path(app).ok()?).ok()?;
    let token = token.trim().to_string();
    (!token.is_empty()).then_some(token)
}

/// macOS runs an app downloaded from the internet, and not notarized, from a temporary read-only
/// copy ("App Translocation") until the download mark is taken off it. An update can't replace
/// that copy, so the Update window explains how to take the mark off.
fn translocated() -> bool {
    cfg!(target_os = "macos")
        && std::env::current_exe()
            .map(|p| p.to_string_lossy().contains("/AppTranslocation/"))
            .unwrap_or(false)
}

/// Why updates can't be installed here, if they can't: "translocated" (see above).
#[tauri::command]
pub fn update_blocker() -> Option<&'static str> {
    translocated().then_some("translocated")
}

/// Lumen's version: an installed interface update's, or the app's as built.
#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    crate::interface::effective_version(&app)
}

/// Whether a GitHub token has been given.
#[tauri::command]
pub fn has_update_token(app: AppHandle) -> bool {
    token(&app).is_some()
}

/// Keeps the GitHub token (readable only by this user); an empty one forgets it.
#[tauri::command]
pub fn set_update_token(app: AppHandle, token: String) -> Result<(), String> {
    let path = token_path(&app)?;
    let token = token.trim();
    if token.is_empty() {
        let _ = std::fs::remove_file(&path);
        return Ok(());
    }
    if token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("That doesn’t look like a GitHub token.".into());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, token).map_err(|e| format!("Couldn’t keep the token: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    assets: Vec<Asset>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    /// The API address, which downloads with a token too (the browser address doesn't, for a private repository).
    url: String,
}

#[derive(Serialize)]
pub struct Found {
    version: String,
    current: String,
    notes: Option<String>,
    date: Option<String>,
}

fn headers(token: Option<&str>, accept: &'static str) -> Result<HeaderMap, String> {
    let mut h = HeaderMap::new();
    if let Some(token) = token {
        h.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {token}")).map_err(|_| "That doesn’t look like a GitHub token.")?,
        );
    }
    h.insert(ACCEPT, HeaderValue::from_static(accept));
    h.insert(USER_AGENT, HeaderValue::from_static("Lumen"));
    h.insert("X-GitHub-Api-Version", HeaderValue::from_static("2022-11-28"));
    Ok(h)
}

/// GitHub's API. A development build can be pointed elsewhere (LUMEN_UPDATE_API) to try updates
/// against a stand-in; a release build always asks GitHub, and checks every update's signature.
fn api() -> String {
    std::env::var("LUMEN_UPDATE_API")
        .ok()
        .filter(|_| cfg!(debug_assertions))
        .unwrap_or_else(|| "https://api.github.com".into())
}

/// What a GitHub API answer that isn't 200 means for the operator.
fn github_error(code: u16, token: Option<&str>) -> String {
    match (code, token) {
        (401, _) => "GitHub didn’t accept the token. It may have expired: make a new one and paste it in.".into(),
        (403 | 429, None) => {
            "GitHub’s limit on checks without a token has been reached for now. Try again in an hour, or add a token.".into()
        }
        (403 | 404, Some(_)) => format!(
            "No release found. Either none has been published yet, or the token can’t read {REPOSITORY} (it needs Contents: Read-only on that repository)."
        ),
        (404, None) => {
            format!("No release found. Either none has been published yet, or {REPOSITORY} is private: add a token that can read it.")
        }
        (code, _) => format!("GitHub answered with an error ({code}). Try again later."),
    }
}

/// Gives up on a network that takes a connection and then says nothing (a venue's Wi-Fi waiting for
/// a sign-in, or gone mid-download): without this, a check or a download would go on for ever, and
/// another couldn't be started.
fn time_limits(client: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    client
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(45))
}

fn client() -> Result<reqwest::Client, String> {
    // The updater sets up the same TLS; whichever runs first does it.
    let _ = rustls::crypto::ring::default_provider().install_default();
    time_limits(reqwest::Client::builder())
        .build()
        .map_err(|e| format!("Couldn’t reach GitHub: {e}"))
}

/// Asks GitHub's API for `path` (under the repository) and reads the JSON answer.
async fn api_json<T: serde::de::DeserializeOwned>(token: Option<&str>, path: &str) -> Result<T, String> {
    let res = client()?
        .get(format!("{}/repos/{REPOSITORY}/{path}", api()))
        .headers(headers(token, "application/vnd.github+json")?)
        .send()
        .await
        .map_err(|e| format!("Couldn’t reach GitHub: {e}"))?;
    match res.status().as_u16() {
        200 => res.json::<T>().await.map_err(|e| format!("GitHub sent something unexpected: {e}")),
        code => Err(github_error(code, token)),
    }
}

/// The newest release, through GitHub's API.
async fn latest_release(token: Option<&str>) -> Result<Release, String> {
    api_json(token, "releases/latest").await
}

/// The newest published release that carries a whole new app (latest.json), if one of the recent ones does.
async fn newest_app_release(token: Option<&str>) -> Result<Option<Release>, String> {
    let releases: Vec<Release> = api_json(token, "releases?per_page=20").await?;
    Ok(releases
        .into_iter()
        .find(|r| !r.draft && !r.prerelease && r.assets.iter().any(|a| a.name == "latest.json")))
}

/// Downloads a release file through GitHub's API.
async fn download(token: Option<&str>, url: &str) -> Result<Vec<u8>, String> {
    let res = client()?
        .get(url)
        .headers(headers(token, "application/octet-stream")?)
        .send()
        .await
        .map_err(|e| format!("Couldn’t reach GitHub: {e}"))?;
    if !res.status().is_success() {
        return Err(github_error(res.status().as_u16(), token));
    }
    Ok(res.bytes().await.map_err(|e| format!("The download stopped: {e}"))?.to_vec())
}

/// What a release offers as an interface update.
enum InterfaceUpdate {
    /// None, or none newer than the one in use.
    None,
    /// A newer interface, and its download address.
    Found(Found, String),
    /// A newer interface that needs a newer app than this one: why.
    NeedsApp(String),
}

/// A release made without building the app (no Actions minutes needed) carries a new interface:
/// `lumen-interface.json` says its version and the app it needs, `Lumen-<version>-interface.zip` is it.
async fn interface_release(app: &AppHandle, token: Option<&str>, release: &Release) -> Result<InterfaceUpdate, String> {
    let (Some(info), Some(package)) = (
        release.assets.iter().find(|a| a.name == crate::interface::MANIFEST),
        release.assets.iter().find(|a| a.name.ends_with("-interface.zip")),
    ) else {
        return Ok(InterfaceUpdate::None);
    };
    let manifest: crate::interface::Manifest =
        serde_json::from_slice(&download(token, &info.url).await?).map_err(|e| format!("GitHub sent something unexpected: {e}"))?;
    let native = app.package_info().version.to_string();
    let current = crate::interface::effective_version(app);
    if crate::interface::compare(&manifest.version, &current).is_le() {
        return Ok(InterfaceUpdate::None);
    }
    if crate::interface::compare(&manifest.requires, &native).is_gt() {
        return Ok(InterfaceUpdate::NeedsApp(crate::interface::needs_app(&manifest, &native)));
    }
    let found = Found {
        version: manifest.version,
        current,
        notes: manifest.notes,
        date: None,
    };
    Ok(InterfaceUpdate::Found(found, package.url.clone()))
}

/// Windows: has the installer put an update over the Lumen in `dir`, this one. Left to itself, it puts it
/// where Lumen was last installed (or would be), and a copy unzipped from Export Lumen stayed as it was,
/// offering the update again each time it opened. Not for a folder Lumen can't write to, where only the
/// installer's own choice works, nor for a temporary one.
fn install_over(dir: &Path, temporary: &Path) -> Option<OsString> {
    let probe = dir.join("lumen-update-check");
    if dir.starts_with(temporary) || dir.parent().is_none() || std::fs::write(&probe, "").is_err() {
        return None;
    }
    let _ = std::fs::remove_file(&probe);
    // The last of what the installer is told, and without quotes, whatever is in the path.
    let mut arg = OsString::from("/D=");
    arg.push(dir);
    Some(arg)
}

/// Looks for a newer version. Returns it, or nothing when Lumen is up to date.
#[tauri::command]
pub async fn check_update(app: AppHandle, updates: tauri::State<'_, Updates>) -> Result<Option<Found>, String> {
    let token = token(&app);
    let token = token.as_deref();
    let mut release = latest_release(token).await?;
    // Set when the newest interface needs a newer app: the newest app release is offered instead.
    let mut needs_app = None;
    match interface_release(&app, token, &release).await? {
        InterfaceUpdate::Found(found, url) => {
            *updates.0.lock().unwrap() = Some(Pending::Interface(url));
            return Ok(Some(found));
        }
        InterfaceUpdate::NeedsApp(why) => match newest_app_release(token).await? {
            Some(app_release) => {
                release = app_release;
                needs_app = Some(why);
            }
            None => return Err(why),
        },
        InterfaceUpdate::None => {}
    }
    if release.assets.iter().all(|a| a.name != "latest.json") {
        // An interface-only release that isn't newer than this Lumen.
        if release.assets.iter().any(|a| a.name == crate::interface::MANIFEST) {
            *updates.0.lock().unwrap() = None;
            return Ok(None);
        }
    }
    let manifest = release.assets.iter().find(|a| a.name == "latest.json").ok_or(format!(
        "{} has no update files yet. It may still be building: try again in a few minutes.",
        release.tag_name
    ))?;
    let endpoint = Url::parse(&manifest.url).map_err(|e| e.to_string())?;
    // Newer than the version in use, which an interface update may have made newer than the app.
    let in_use = crate::interface::effective_version(&app);
    // Only the .exe installer takes it: the .msi would refuse to start.
    let with_exe = tauri::utils::platform::bundle_type() == Some(tauri::utils::config::BundleType::Nsis);
    let exe = std::env::current_exe().ok().filter(|_| with_exe);
    let place = exe.and_then(|exe| install_over(exe.parent()?, &std::env::temp_dir()));
    let updater = app
        .updater_builder()
        .configure_client(time_limits)
        .installer_args(place)
        .version_comparator(move |_, remote| crate::interface::compare(&remote.version.to_string(), &in_use).is_gt())
        .endpoints(vec![endpoint])
        .map_err(|e| e.to_string())?
        .headers(headers(token, "application/octet-stream")?)
        .build()
        .map_err(|e| e.to_string())?;
    let Some(mut update) = updater.check().await.map_err(|e| format!("Couldn’t check for updates: {e}"))? else {
        *updates.0.lock().unwrap() = None;
        // No app newer than this one to install first: say what the interface needs.
        return match needs_app {
            Some(why) => Err(why),
            None => Ok(None),
        };
    };
    // The manifest names the file by its browser address; download it through the API instead.
    let file = update
        .download_url
        .path_segments()
        .and_then(|mut s| s.next_back())
        .map(|f| percent_decode(f))
        .unwrap_or_default();
    let asset = release
        .assets
        .iter()
        .find(|a| a.name == file || a.name.replace(' ', ".") == file)
        .ok_or(format!("{} has no download for this computer.", release.tag_name))?;
    update.download_url = Url::parse(&asset.url).map_err(|e| e.to_string())?;
    let found = Found {
        version: update.version.clone(),
        current: crate::interface::effective_version(&app),
        notes: update.body.clone().filter(|b| !b.trim().is_empty()),
        date: update.date.map(|d| d.date().to_string()),
    };
    *updates.0.lock().unwrap() = Some(Pending::App(update));
    Ok(Some(found))
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Some(b) = s.get(i + 1..i + 3).and_then(|hex| u8::from_str_radix(hex, 16).ok()) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[derive(Clone, Serialize)]
struct Progress {
    received: u64,
    total: Option<u64>,
}

/// Downloads the update found by the last check, checks its signature, installs it and restarts
/// Lumen. Reports progress as `update-progress` events.
#[tauri::command]
pub async fn install_update(app: AppHandle, updates: tauri::State<'_, Updates>) -> Result<(), String> {
    if translocated() {
        return Err(
            "macOS is running Lumen from a temporary read-only copy, so it can’t be updated. Follow the steps above, then try again."
                .into(),
        );
    }
    // A Mac running Lumen straight from its disk image can't put a new app there: say so now, not
    // after the download. (An interface update goes in Lumen's settings folder, so it still can.)
    #[cfg(target_os = "macos")]
    {
        let full = matches!(*updates.0.lock().unwrap(), Some(Pending::App(_)));
        if full && let Some(bundle) = std::env::current_exe().ok().and_then(|exe| crate::startup::bundle_of(&exe)) {
            crate::disk_image::replaceable(&bundle)?;
        }
    }
    let pending = updates.0.lock().unwrap().take().ok_or("Check for updates first.")?;
    let update = match pending {
        Pending::App(update) => update,
        Pending::Interface(url) => {
            let token = token(&app);
            let _ = app.emit_to("main", "update-progress", Progress { received: 0, total: None });
            let bytes = download(token.as_deref(), &url).await?;
            let total = bytes.len() as u64;
            let _ = app.emit_to(
                "main",
                "update-progress",
                Progress {
                    received: total,
                    total: Some(total),
                },
            );
            let (package, _) = crate::interface::check(&app, &bytes)?;
            crate::interface::install(&app.config().identifier, &package, &bytes)?;
            restart(&app);
            return Ok(());
        }
    };
    let mut received = 0u64;
    let progress = app.clone();
    update
        .download_and_install(
            |chunk, total| {
                received += chunk as u64;
                let _ = progress.emit_to("main", "update-progress", Progress { received, total });
            },
            || {},
        )
        .await
        .map_err(|e| format!("Couldn’t install the update: {e}"))?;
    restart(&app);
    Ok(())
}

/// Quits Lumen and opens it again (on a Mac, once this copy has quit: see below).
pub fn restart(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    if reopen_after_quitting(&app.config().identifier) {
        app.exit(0);
        return;
    }
    app.restart();
}

/// macOS: opens Lumen again once this copy has quit, the way the Dock or Finder opens it. Tauri's
/// restart opens a second copy while this one is still quitting (`open -n`), and the Dock gives
/// that copy an icon of its own beside the one kept in the Dock. False if it can't be arranged.
///
/// The helper that waits gets a process group of its own: when an app opened from the Dock or
/// Finder quits, launchd ends every process left in the app's group, and the helper went with it,
/// so Lumen didn't open again. It waits two minutes at most, then opens Lumen anyway (which only
/// brings this copy forward if it's somehow still running). When Lumen isn't where it was any more
/// (it was moved, or ran from macOS's temporary copy, which goes as it quits), macOS finds it.
#[cfg(target_os = "macos")]
fn reopen_after_quitting(identifier: &str) -> bool {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    let Ok(exe) = std::env::current_exe() else { return false };
    let Some(bundle) = crate::startup::bundle_of(&exe) else {
        return false;
    };
    let script = "trap '' HUP; n=0; \
        while kill -0 \"$1\" 2>/dev/null && [ $n -lt 600 ]; do sleep 0.2; n=$((n+1)); done; \
        /usr/bin/open \"$2\" || exec /usr/bin/open -b \"$3\"";
    Command::new("/bin/sh")
        .arg("-c")
        .arg(script)
        .arg("lumen-reopen")
        .arg(std::process::id().to_string())
        .arg(bundle)
        .arg(identifier)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installs_a_windows_update_over_the_lumen_that_runs() {
        let dir = std::env::temp_dir().join(format!("lumen update test {}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let elsewhere = Path::new("/elsewhere");
        assert_eq!(install_over(&dir, elsewhere), Some(format!("/D={}", dir.display()).into()));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        // Opened from inside its zip, or somewhere it can't write.
        assert_eq!(install_over(&dir, &std::env::temp_dir()), None);
        assert_eq!(install_over(&dir.join("missing"), elsewhere), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn decodes_file_names() {
        assert_eq!(
            percent_decode("Lumen_0.2.0_universal.app.tar.gz"),
            "Lumen_0.2.0_universal.app.tar.gz"
        );
        assert_eq!(percent_decode("Lumen%200.2.0.msi"), "Lumen 0.2.0.msi");
        assert_eq!(percent_decode("bad%2"), "bad%2");
    }
}
