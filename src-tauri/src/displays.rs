//! The displays the computer can see, named the way the operator knows them
//! ("Built-in Retina Display", "E65-E0", "DELL U2720Q"), and a watcher that reports
//! when one is plugged in, unplugged or rearranged.

use serde::Serialize;
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::time::Duration;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow};

/// One display, in the shape of `DetectedDisplay` in src/screens.ts.
#[derive(Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Display {
    pub id: u32,
    pub label: String,
    /// Device pixels.
    pub width: u32,
    pub height: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub internal: Option<bool>,
    pub primary: bool,
    /// The display the operator window is on.
    pub current: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refresh: Option<f64>,
    /// Desktop position, in desktop units.
    pub left: f64,
    pub top: f64,
    pub scale: f64,
    /// The name Lumen gave it before it read Windows' names ("Display 2"), so screens and
    /// favorites saved under that name still find it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub legacy_label: Option<String>,
}

/// A stable id for a monitor from its name and where it sits, so it survives a resolution change.
pub fn monitor_id(m: &Monitor) -> u32 {
    let mut h = DefaultHasher::new();
    (m.name(), m.position().x, m.position().y).hash(&mut h);
    (h.finish() & 0x7fff_ffff) as u32
}

/// A display's own pixels as macOS's points.
pub fn points(position: PhysicalPosition<i32>, size: PhysicalSize<u32>, scale: f64) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    (position.to_logical(scale), size.to_logical(scale))
}

/// Moves and sizes a window to a place on a display, given in that display's pixels (it has this
/// scale). macOS works in points, and Tauri turns pixels into them by the scale of the display the
/// window is on, not the one it's going to: from a Retina screen, the output for a 1080p projector
/// went half as far over at half the size, still on the operator's screen. So there it's given the
/// points.
///
/// A Mac window's size changes from its bottom left corner, so there it's moved last: moved first,
/// its top ended up too high as it grew, and too low as it shrank.
pub fn put(window: &WebviewWindow, scale: f64, position: PhysicalPosition<i32>, size: PhysicalSize<u32>) -> tauri::Result<()> {
    if cfg!(target_os = "macos") {
        let (position, size) = points(position, size, scale);
        window.set_size(size)?;
        return window.set_position(position);
    }
    window.set_position(position)?;
    window.set_size(size)
}

/// What the operating system can add about a display, keyed by `native_key`.
#[derive(Default, Clone)]
struct Native {
    name: Option<String>,
    internal: Option<bool>,
    refresh: Option<f64>,
}

pub fn list<R: Runtime>(app: &AppHandle<R>) -> Vec<Display> {
    let monitors = app.available_monitors().unwrap_or_default();
    let primary = app.primary_monitor().ok().flatten();
    let current = app.get_webview_window("main").and_then(|w| w.current_monitor().ok().flatten());
    let same = |a: &Monitor, b: &Option<Monitor>| b.as_ref().is_some_and(|b| a.position() == b.position() && a.size() == b.size());
    let native = native_info(app);
    let mut seen: HashMap<String, usize> = HashMap::new();
    monitors
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let pos = m.position();
            let extra = native.get(&native_key(m)).cloned().unwrap_or_default();
            let fallback = fallback_name(m.name(), i);
            let legacy_label = (cfg!(windows) && extra.name.as_ref().is_some_and(|n| *n != fallback)).then(|| fallback.clone());
            // Two displays with the same name still need telling apart.
            let mut label = extra.name.unwrap_or(fallback);
            let n = seen.entry(label.clone()).or_default();
            *n += 1;
            if *n > 1 {
                label = format!("{label} ({n})");
            }
            let scale = m.scale_factor();
            Display {
                id: monitor_id(m),
                label,
                width: m.size().width,
                height: m.size().height,
                internal: extra.internal,
                primary: same(m, &primary),
                current: same(m, &current),
                refresh: extra.refresh,
                left: pos.x as f64 / scale,
                top: pos.y as f64 / scale,
                scale,
                legacy_label,
            }
        })
        .collect()
}

/// Tauri's own monitor names: the display's model on Linux, "\\.\DISPLAY2" on Windows (shown as "Display 2").
fn fallback_name(name: Option<&String>, index: usize) -> String {
    match name {
        Some(n) if n.starts_with(r"\\.\DISPLAY") => format!("Display {}", &n[11..]),
        Some(n) if !n.trim().is_empty() && !n.starts_with("Monitor #") => n.clone(),
        _ => format!("Display {}", index + 1),
    }
}

/// How `native_info` finds a monitor: on macOS by where it sits, in device pixels; on Windows by
/// its device name ("\\.\DISPLAY2").
fn native_key(m: &Monitor) -> String {
    if cfg!(target_os = "macos") {
        format!("{},{}", m.position().x, m.position().y)
    } else {
        m.name().cloned().unwrap_or_default()
    }
}

#[cfg(target_os = "macos")]
fn native_info<R: Runtime>(app: &AppHandle<R>) -> HashMap<String, Native> {
    // AppKit is only usable on the main thread.
    if let Some(mtm) = objc2::MainThreadMarker::new() {
        return macos::screens(mtm);
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let asked = app.run_on_main_thread(move || {
        if let Some(mtm) = objc2::MainThreadMarker::new() {
            let _ = tx.send(macos::screens(mtm));
        }
    });
    if asked.is_err() {
        return HashMap::new();
    }
    rx.recv_timeout(Duration::from_secs(2)).unwrap_or_default()
}

#[cfg(target_os = "windows")]
fn native_info<R: Runtime>(_app: &AppHandle<R>) -> HashMap<String, Native> {
    win::screens()
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn native_info<R: Runtime>(_app: &AppHandle<R>) -> HashMap<String, Native> {
    HashMap::new()
}

#[cfg(target_os = "windows")]
mod win {
    use super::Native;
    use std::collections::HashMap;
    use windows::Win32::Devices::Display::{
        DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME, DISPLAYCONFIG_MODE_INFO,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED, DISPLAYCONFIG_PATH_INFO, DISPLAYCONFIG_SOURCE_DEVICE_NAME,
        DISPLAYCONFIG_TARGET_DEVICE_NAME, DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QDC_ONLY_ACTIVE_PATHS,
        QueryDisplayConfig,
    };
    use windows::Win32::Foundation::ERROR_SUCCESS;

    fn text(wide: &[u16]) -> String {
        let end = wide.iter().position(|&c| c == 0).unwrap_or(wide.len());
        String::from_utf16_lossy(&wide[..end]).trim().to_string()
    }

    /// The names Windows' Display settings show ("DELL U2720Q"), whether each display is the
    /// laptop's own, and its refresh rate, keyed by the device name Tauri gives the monitor.
    pub fn screens() -> HashMap<String, Native> {
        let mut out = HashMap::new();
        let mut paths = Vec::new();
        // The displays can change between asking how many and asking which: then ask again.
        for _ in 0..3 {
            let (mut path_count, mut mode_count) = (0u32, 0u32);
            if unsafe { GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut path_count, &mut mode_count) } != ERROR_SUCCESS {
                return out;
            }
            paths = vec![DISPLAYCONFIG_PATH_INFO::default(); path_count as usize];
            let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); mode_count as usize];
            let asked = unsafe {
                QueryDisplayConfig(
                    QDC_ONLY_ACTIVE_PATHS,
                    &mut path_count,
                    paths.as_mut_ptr(),
                    &mut mode_count,
                    modes.as_mut_ptr(),
                    None,
                )
            };
            if asked == ERROR_SUCCESS {
                paths.truncate(path_count as usize);
                break;
            }
            paths.clear();
        }
        for path in &paths {
            let mut source = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
            source.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
            source.header.size = std::mem::size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32;
            source.header.adapterId = path.sourceInfo.adapterId;
            source.header.id = path.sourceInfo.id;
            if unsafe { DisplayConfigGetDeviceInfo(&mut source.header) } != 0 {
                continue;
            }
            let device = text(&source.viewGdiDeviceName);
            // A mirrored display shares its source with another: the first one names it.
            if device.is_empty() || out.contains_key(&device) {
                continue;
            }
            let mut target = DISPLAYCONFIG_TARGET_DEVICE_NAME::default();
            target.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME;
            target.header.size = std::mem::size_of::<DISPLAYCONFIG_TARGET_DEVICE_NAME>() as u32;
            target.header.adapterId = path.targetInfo.adapterId;
            target.header.id = path.targetInfo.id;
            let named = unsafe { DisplayConfigGetDeviceInfo(&mut target.header) } == 0;
            let tech = if named {
                target.outputTechnology
            } else {
                path.targetInfo.outputTechnology
            };
            let internal = [
                DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL,
                DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED,
                DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED,
            ]
            .contains(&tech);
            let name = Some(if named {
                text(&target.monitorFriendlyDeviceName)
            } else {
                String::new()
            })
            .filter(|n| !n.is_empty())
            // A laptop's own panel often has no name of its own.
            .or_else(|| internal.then(|| "Built-in Display".to_string()));
            let rate = path.targetInfo.refreshRate;
            let refresh = (rate.Denominator > 0 && rate.Numerator > 0).then(|| rate.Numerator as f64 / rate.Denominator as f64);
            out.insert(
                device,
                Native {
                    name,
                    internal: Some(internal),
                    refresh,
                },
            );
        }
        out
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::Native;
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSScreen;
    use objc2_foundation::{NSNumber, ns_string};
    use std::collections::HashMap;
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGDisplayBounds(display: u32) -> CGRect;
        fn CGDisplayIsBuiltin(display: u32) -> u32;
        fn CGDisplayCopyDisplayMode(display: u32) -> *mut c_void;
        fn CGDisplayModeGetRefreshRate(mode: *mut c_void) -> f64;
        fn CGDisplayModeRelease(mode: *mut c_void);
    }

    /// The names System Settings shows, whether each display is built in, and its refresh rate.
    /// Keyed the way Tauri positions monitors on macOS: the display's origin in points, times its scale.
    pub fn screens(mtm: MainThreadMarker) -> HashMap<String, Native> {
        let mut out = HashMap::new();
        for screen in NSScreen::screens(mtm).iter() {
            let Some(number) = screen.deviceDescription().objectForKey(ns_string!("NSScreenNumber")) else {
                continue;
            };
            let Ok(number) = number.downcast::<NSNumber>() else {
                continue;
            };
            let id = number.unsignedIntValue();
            let scale = screen.backingScaleFactor();
            let bounds = unsafe { CGDisplayBounds(id) };
            let key = format!(
                "{},{}",
                (bounds.origin.x * scale).round() as i32,
                (bounds.origin.y * scale).round() as i32
            );
            let refresh = unsafe {
                let mode = CGDisplayCopyDisplayMode(id);
                if mode.is_null() {
                    None
                } else {
                    let hz = CGDisplayModeGetRefreshRate(mode);
                    CGDisplayModeRelease(mode);
                    (hz > 0.0).then_some(hz)
                }
            };
            out.insert(
                key,
                Native {
                    name: Some(screen.localizedName().to_string()),
                    internal: Some(unsafe { CGDisplayIsBuiltin(id) } != 0),
                    refresh,
                },
            );
        }
        out
    }
}

#[tauri::command]
pub async fn get_displays(app: AppHandle) -> Vec<Display> {
    list(&app)
}

/// Checks the displays every second and tells the operator window when they change, so
/// outputs open as soon as an HDMI cable goes in and close when it comes out.
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last = Vec::new();
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let now = list(&app);
            if now != last {
                crate::outputs::refit(&app);
                let _ = app.emit_to("main", "displays-changed", &now);
                last = now;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_windows_by_the_display_they_go_to() {
        // A 1080p projector to the right of a MacBook's Retina screen (1512 points wide, 3024 pixels).
        let (at, size) = points(PhysicalPosition::new(1512, 0), PhysicalSize::new(1920, 1080), 1.0);
        assert_eq!((at.x, at.y, size.width, size.height), (1512.0, 0.0, 1920.0, 1080.0));
        // A 4K TV, shown as 1080p, to the right of a 1080p monitor.
        let (at, size) = points(PhysicalPosition::new(3840, 0), PhysicalSize::new(3840, 2160), 2.0);
        assert_eq!((at.x, at.y, size.width, size.height), (1920.0, 0.0, 1920.0, 1080.0));
    }
}
