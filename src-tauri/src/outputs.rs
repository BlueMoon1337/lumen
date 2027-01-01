//! Output windows. The operator window says which it wants (see `DesktopOutputRequest` in
//! src/outputs.ts): one per display, fullscreen and showing every output that goes to that
//! display, or a plain window for an output with no display of its own.

use crate::displays::{monitor_id, points, put};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};
use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, Monitor, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputRequest {
    key: String,
    /// App route after "#/", e.g. "screen?size=1920x1080&o=…".
    route: String,
    title: String,
    /// Fullscreen on this display; unset opens a window on the operator's screen.
    display_id: Option<u32>,
}

struct Open {
    label: String,
    display: Option<u32>,
    /// It fills its display (one other than the operator's), rather than being a window.
    fills: bool,
    route: String,
}

/// Open output windows by request key.
#[derive(Default)]
pub struct Outputs {
    open: Mutex<HashMap<String, Open>>,
    next: AtomicU32,
    /// One update at a time: two at once could open the same output twice.
    busy: tauri::async_runtime::Mutex<()>,
    /// The last setup asked for, and the operator window's display then, so outputs can be put
    /// right when the operator window moves to another display.
    last: Mutex<Vec<OutputRequest>>,
    operator: Mutex<Option<u32>>,
}

/// Whether a window is an output filling a display (window arranging leaves those alone).
pub fn fills_display(app: &AppHandle, label: &str) -> bool {
    app.state::<Outputs>()
        .open
        .lock()
        .unwrap()
        .values()
        .any(|o| o.label == label && o.fills)
}

/// The operator window moved: if it's now on another display, outputs that would cover it (or
/// that can now fill the display it left) are opened again the right way.
fn operator_moved(app: &AppHandle) {
    let now = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten())
        .map(|m| monitor_id(&m));
    let state = app.state::<Outputs>();
    if *state.operator.lock().unwrap() == now {
        return;
    }
    let requests = state.last.lock().unwrap().clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = set_outputs(app, requests).await;
    });
}

/// Whether Lumen is showing on a screen.
pub fn any_open(app: &AppHandle) -> bool {
    !app.state::<Outputs>().open.lock().unwrap().is_empty()
}

fn tell_operator(app: &AppHandle) {
    let keys: Vec<String> = app.state::<Outputs>().open.lock().unwrap().keys().cloned().collect();
    let _ = app.emit_to("main", "outputs-changed", keys);
    crate::awake::update(app);
}

#[tauri::command]
pub fn open_outputs(outputs: tauri::State<'_, Outputs>) -> Vec<String> {
    outputs.open.lock().unwrap().keys().cloned().collect()
}

/// Opens, moves, re-points and closes output windows to match the operator window's setup.
#[tauri::command]
pub async fn set_outputs(app: AppHandle, outputs: Vec<OutputRequest>) -> Result<(), String> {
    let state = app.state::<Outputs>();
    let _busy = state.busy.lock().await;
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    let operator = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten())
        .map(|m| monitor_id(&m));
    *state.last.lock().unwrap() = outputs.clone();
    *state.operator.lock().unwrap() = operator;

    // Decide under the lock; touch windows after it, because a closing window reports back through `on_window_event`.
    let mut close = Vec::new();
    let mut update = Vec::new();
    let mut create = Vec::new();
    {
        let mut open = state.open.lock().unwrap();
        open.retain(|key, o| {
            let keep = outputs.iter().any(|r| &r.key == key);
            if !keep {
                close.push(o.label.clone());
            }
            keep
        });
        for r in &outputs {
            let display = r.display_id.filter(|id| monitors.iter().any(|m| monitor_id(m) == *id));
            // On another display it fills it; on the operator's it's a window, so it can't cover the controls.
            let fills = display.is_some() && display != operator;
            match open.get_mut(&r.key) {
                Some(o) if o.display == display && o.fills == fills && app.get_webview_window(&o.label).is_some() => {
                    // Same display: keep the window; only its outputs (the address) may have changed.
                    update.push((o.label.clone(), r.title.clone(), (o.route != r.route).then(|| r.route.clone())));
                    o.route = r.route.clone();
                }
                Some(o) => {
                    close.push(o.label.clone());
                    create.push((r, display));
                }
                None => create.push((r, display)),
            }
        }
        for (r, _) in &create {
            open.remove(&r.key);
        }
    }

    for label in &close {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.destroy();
        }
    }
    if !create.is_empty() {
        until_gone(&app, close).await;
    }
    for (label, title, route) in update {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.set_title(&title);
            if let Some(route) = route {
                let hash = serde_json::to_string(&format!("#/{route}")).unwrap_or_default();
                let _ = w.eval(format!("location.hash = {hash}"));
            }
        }
    }
    // Showing an output takes the keyboard (Windows activates a window as it goes fullscreen, macOS
    // makes a window key as it shows it), so the arrows and Space stopped changing slides until the
    // operator clicked back in. Outputs filling their displays give it back; a window opened on the
    // operator's own screen keeps it, to come up in front.
    let main = app.get_webview_window("main");
    let operator_had_keys = main.as_ref().is_some_and(|w| w.is_focused().unwrap_or(false));
    let mut filled = false;
    let mut windowed = false;
    for (r, display) in create {
        // New labels each time: a closing window may not be gone yet (one that takes long to close).
        let label = format!("out-{}", state.next.fetch_add(1, Ordering::Relaxed));
        let monitor = display.and_then(|id| monitors.iter().find(|m| monitor_id(m) == id));
        match build(&app, &label, r, monitor, operator) {
            Ok(_) => {
                let fills = display.is_some() && display != operator;
                filled |= fills;
                windowed |= !fills;
                state.open.lock().unwrap().insert(
                    r.key.clone(),
                    Open {
                        label,
                        display,
                        fills,
                        route: r.route.clone(),
                    },
                );
            }
            Err(e) => eprintln!("Lumen: couldn't open output window: {e}"),
        }
    }
    if operator_had_keys
        && filled
        && !windowed
        && let Some(main) = main
    {
        let _ = main.set_focus();
    }
    tell_operator(&app);
    crate::window::refresh_windows(&app);
    Ok(())
}

/// Waits until windows told to close are gone: a few milliseconds. On a Mac windows are told apart by
/// their place in memory. A new one made while an old one was on its way out could get that place, and
/// with it the news that the old one had closed: the new output was closed instead, and the display
/// showed the desktop. (https://github.com/tauri-apps/tauri/issues/16717)
async fn until_gone(app: &AppHandle, labels: Vec<String>) {
    let app = app.clone();
    let waiting = move || {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(1) && labels.iter().any(|l| app.get_webview_window(l).is_some()) {
            std::thread::sleep(Duration::from_millis(5));
        }
    };
    let _ = tauri::async_runtime::spawn_blocking(waiting).await;
}

fn build(
    app: &AppHandle,
    label: &str,
    r: &OutputRequest,
    monitor: Option<&Monitor>,
    operator: Option<u32>,
) -> tauri::Result<WebviewWindow> {
    // Outputs on another display fill it; one on the operator's screen stays a window, so it can't cover the controls.
    let target = monitor.filter(|m| Some(monitor_id(m)) != operator);
    let url = WebviewUrl::App(format!("index.html#/{}", r.route).into());
    let mut builder = WebviewWindowBuilder::new(app, label, url)
        .title(&r.title)
        .background_color(Color(0, 0, 0, 255))
        .background_throttling(crate::KEEP_RUNNING)
        .disable_drag_drop_handler();
    builder = match target {
        // A Mac makes a window on the operator's screen unless told where, and moves it after it's shown:
        // the output would cover the controls for a moment on its way.
        Some(m) if cfg!(target_os = "macos") => {
            let (at, size) = points(*m.position(), *m.size(), m.scale_factor());
            builder
                .decorations(false)
                .visible(false)
                .position(at.x, at.y)
                .inner_size(size.width, size.height)
        }
        Some(_) => builder.decorations(false).visible(false),
        None => builder.inner_size(960.0, 540.0),
    };
    let win = builder.build()?;
    crate::camera::enable(&win);
    crate::no_browser_keys(&win);
    crate::run_while_covered(&win);
    crate::crashes::watch(&win);
    // Windows and Linux give every window the app menu; outputs shouldn't have one.
    #[cfg(not(target_os = "macos"))]
    let _ = win.remove_menu();
    if let Some(m) = target {
        put(&win, m.scale_factor(), *m.position(), *m.size())?;
        win.show()?;
        // macOS: cover the display without the fullscreen animation or a new Space, like a presentation app.
        #[cfg(target_os = "macos")]
        cover_display(&win);
        // Elsewhere, fullscreen on that display by name: Wayland ignores set_position, and plain
        // fullscreen would fill whichever display the window was put on (the operator's, often).
        #[cfg(not(target_os = "macos"))]
        win.set_fullscreen_on_monitor(tauri::PhysicalPosition::new(m.position().x as f64, m.position().y as f64))?;
    }
    Ok(win)
}

/// The displays changed: each output still covers the whole of its own. One given a new resolution
/// (a projector that settles on another after it's plugged in, say) kept a window of the old size,
/// so the slide filled a corner of it, or ran off its edges.
pub fn refit(app: &AppHandle) {
    let monitors = app.available_monitors().unwrap_or_default();
    let filling: Vec<(String, u32)> = app
        .state::<Outputs>()
        .open
        .lock()
        .unwrap()
        .values()
        .filter(|o| o.fills)
        .filter_map(|o| Some((o.label.clone(), o.display?)))
        .collect();
    for (label, display) in filling {
        let monitor = monitors.iter().find(|m| monitor_id(m) == display);
        if let (Some(w), Some(m)) = (app.get_webview_window(&label), monitor) {
            let _ = put(&w, m.scale_factor(), *m.position(), *m.size());
        }
    }
}

/// Simple fullscreen puts an output window over its whole display (the way that worked), but it
/// also hides the menu bar and the Dock for the whole app, so they'd hide on the operator's screen
/// whenever Lumen is in front. This brings them back, and lifts the output over its own display's
/// menu bar instead, on every Space.
#[cfg(target_os = "macos")]
fn cover_display(win: &WebviewWindow) {
    let target = win.clone();
    // Queued after the window is shown, which runs on the main thread too.
    let _ = win.run_on_main_thread(move || {
        use objc2::runtime::AnyObject;
        use objc2::{class, msg_send};
        // NSMainMenuWindowLevel (24) + 1: above the menu bar.
        const ABOVE_MENU_BAR: isize = 25;
        // Can join all Spaces (1 << 0), stationary (1 << 4), left out of ⌘` (1 << 6), beside full-screen windows (1 << 8).
        const BEHAVIOR: usize = (1 << 0) | (1 << 4) | (1 << 6) | (1 << 8);
        let Ok(ptr) = target.ns_window() else { return };
        // SAFETY: the window's NSWindow, used on the main thread while the window is open.
        let window = unsafe { &*(ptr as *mut AnyObject) };
        // A display that's gone again already (a cable coming loose) leaves the window on none, and
        // simple fullscreen takes for granted that it's on one: Lumen would stop. It has the
        // display's place and size without it.
        let screen: *mut AnyObject = unsafe { msg_send![window, screen] };
        if !screen.is_null() {
            let _ = target.set_simple_fullscreen(true);
        }
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            if !app.is_null() {
                // NSApplicationPresentationDefault: the menu bar and the Dock as the user has them.
                let _: () = msg_send![&*app, setPresentationOptions: 0usize];
            }
            let _: () = msg_send![window, setLevel: ABOVE_MENU_BAR];
            let _: () = msg_send![window, setCollectionBehavior: BEHAVIOR];
        }
    });
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    let app = window.app_handle();
    if window.label() == "main" && matches!(event, WindowEvent::Moved(_) | WindowEvent::ScaleFactorChanged { .. }) {
        operator_moved(app);
    }
    // Window lists the open windows, with a checkmark on the one in front.
    if matches!(event, WindowEvent::Focused(_) | WindowEvent::Destroyed) {
        crate::window::refresh_windows(app);
    }
    if !matches!(event, WindowEvent::Destroyed) {
        return;
    }
    if window.label() == "main" {
        // Closing the controls closes the outputs too, and with them the app.
        for (label, w) in app.webview_windows() {
            if label != "main" {
                let _ = w.destroy();
            }
        }
        return;
    }
    // An output closed by hand (or by us): forget it and tell the operator window.
    let forgotten = {
        let state = app.state::<Outputs>();
        let mut open = state.open.lock().unwrap();
        let before = open.len();
        open.retain(|_, o| o.label != window.label());
        open.len() != before
    };
    if forgotten {
        tell_operator(app);
    }
}
