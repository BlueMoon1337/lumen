//! Keeps the computer's screens on while Lumen is showing on one, or recording. Nobody touches the
//! controls during a talk, so the projector went dark, or showed the screen saver, with a slide
//! still up: web views see to this only for a video playing with sound.

use std::sync::Mutex;
use tauri::{AppHandle, Manager};

/// The request to stay on, while there is one.
#[derive(Default)]
pub struct Awake(Mutex<Option<system::StayOn>>);

/// Outputs opened or closed, or a recording began or ended: stays on for as long as there's one.
pub fn update(app: &AppHandle) {
    let handle = app.clone();
    // Windows ties the request to the thread that made it, so it's always the main one, which lasts.
    let _ = app.run_on_main_thread(move || {
        let wanted = crate::outputs::any_open(&handle) || crate::capture::recording(&handle);
        let awake = handle.state::<Awake>();
        let mut on = awake.0.lock().unwrap();
        if wanted != on.is_some() {
            *on = wanted.then(system::StayOn::ask);
        }
    });
}

#[cfg(target_os = "macos")]
mod system {
    use objc2::rc::Retained;
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, ns_string};

    pub struct StayOn(Retained<ProtocolObject<dyn NSObjectProtocol>>);

    // SAFETY: NSProcessInfo may be used from any thread, and this is only ever handed back to it.
    unsafe impl Send for StayOn {}

    impl StayOn {
        /// The displays stay on (no dimming, no screen saver), and macOS doesn't slow Lumen down
        /// (App Nap) when its windows are covered.
        pub fn ask() -> Self {
            let options = NSActivityOptions::UserInitiated | NSActivityOptions::IdleDisplaySleepDisabled;
            Self(NSProcessInfo::processInfo().beginActivityWithOptions_reason(options, ns_string!("Showing slides")))
        }
    }

    impl Drop for StayOn {
        fn drop(&mut self) {
            // SAFETY: it's what beginActivityWithOptions gave, ended once.
            unsafe { NSProcessInfo::processInfo().endActivity(&self.0) };
        }
    }
}

#[cfg(target_os = "windows")]
mod system {
    use windows::Win32::System::Power::{ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED, SetThreadExecutionState};

    pub struct StayOn;

    impl StayOn {
        pub fn ask() -> Self {
            // SAFETY: takes flags only.
            unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED) };
            Self
        }
    }

    impl Drop for StayOn {
        fn drop(&mut self) {
            // SAFETY: as above; back to the user's own settings.
            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod system {
    pub struct StayOn;

    impl StayOn {
        pub fn ask() -> Self {
            Self
        }
    }
}
