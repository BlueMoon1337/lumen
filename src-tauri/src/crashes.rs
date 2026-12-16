//! A window whose page crashed (its web content process ended: out of memory, say) is loaded
//! again, as a browser reloads a tab, so a projector window doesn't stay blank: an output window
//! asks the operator window for what's on screen as it loads. One that keeps crashing is left
//! alone after a few tries, rather than reloading over and over.
#![cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// Reloads of a window within `WITHIN` before it's left alone.
const TRIES: usize = 3;
const WITHIN: Duration = Duration::from_secs(60);

static RELOADS: LazyLock<Mutex<HashMap<String, Vec<Instant>>>> = LazyLock::new(Default::default);

/// Whether a window that crashed at `now`, having been reloaded at `times`, is reloaded again.
fn may_reload(times: &mut Vec<Instant>, now: Instant) -> bool {
    times.retain(|t| now.duration_since(*t) < WITHIN);
    if times.len() >= TRIES {
        return false;
    }
    times.push(now);
    true
}

fn reload_once(label: &str, reload: impl FnOnce()) {
    let again = {
        let mut reloads = RELOADS.lock().unwrap_or_else(|e| e.into_inner());
        may_reload(reloads.entry(label.to_string()).or_default(), Instant::now())
    };
    if again {
        reload();
    }
}

/// macOS: the app's hook for any window whose page's process ended.
#[cfg(target_os = "macos")]
pub fn reload<R: tauri::Runtime>(webview: &tauri::Webview<R>) {
    reload_once(webview.label(), || {
        let _ = webview.reload();
    });
}

/// Windows: WebView2 says when a window's page's process ended (not when it's only slow, as
/// during a long import, which reloading would lose).
#[cfg(windows)]
pub fn watch(window: &tauri::WebviewWindow) {
    let target = window.clone();
    let _ = window.with_webview(move |webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        };
        use webview2_com::ProcessFailedEventHandler;
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            args.ProcessFailedKind(&mut kind)?;
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                reload_once(target.label(), || {
                    let _ = target.reload();
                });
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = core.add_ProcessFailed(&handler, &mut token);
    });
}

/// Elsewhere, macOS's is the app's hook (`reload`), and Linux has none.
#[cfg(not(windows))]
pub fn watch(_window: &tauri::WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stops_reloading_a_window_that_keeps_crashing() {
        let start = Instant::now();
        let mut times = Vec::new();
        assert!(may_reload(&mut times, start));
        assert!(may_reload(&mut times, start + Duration::from_secs(5)));
        assert!(may_reload(&mut times, start + Duration::from_secs(10)));
        assert!(!may_reload(&mut times, start + Duration::from_secs(20)));
        // A minute on from the first, it's tried again.
        assert!(may_reload(&mut times, start + Duration::from_secs(61)));
    }

    #[test]
    fn counts_each_window_by_itself() {
        let mut reloaded = Vec::new();
        for label in ["output-test-a", "output-test-a", "output-test-a", "output-test-a", "output-test-b"] {
            reload_once(label, || reloaded.push(label));
        }
        assert_eq!(reloaded, ["output-test-a", "output-test-a", "output-test-a", "output-test-b"]);
    }
}
