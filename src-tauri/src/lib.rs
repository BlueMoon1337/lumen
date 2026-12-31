//! Lumen's desktop app: hosts the operator window and opens output windows on the
//! connected displays. The interface itself is the web app in src/; this side gives it
//! the display list, output windows, the menus, Save panels, the clipboard and capture files
//! (see the `DesktopBridge` in src/outputs.ts and src/desktop.ts).

mod awake;
mod camera;
mod capture;
mod crashes;
mod deleted;
mod disk_image;
mod displays;
mod edit;
mod export_app;
mod files;
mod finder;
mod interface;
mod keynote;
mod media_server;
mod menu;
mod outputs;
mod presentation;
mod remote;
mod screens;
mod startup;
mod updates;
mod view;
mod window;
mod zips;

use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::window::Color;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

/// macOS (14 and later) stops a hidden window's web view after a few minutes: with the controls
/// minimized, an announcement loop stood still. Lumen's windows run on. (Windows ignores this.)
pub(crate) const KEEP_RUNNING: BackgroundThrottlingPolicy = BackgroundThrottlingPolicy::Disabled;

/// macOS also counts a window as hidden while another app covers it, or it's left on another
/// desktop: its timers run once a second and it hardly draws, so a recording froze and music faded
/// in steps. This has it count as showing. (WebKit's own switch for it isn't in its public headers,
/// so it's looked for first.)
pub(crate) fn run_while_covered(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    let _ = window.with_webview(|webview| unsafe {
        use objc2::runtime::AnyObject;
        use objc2::{msg_send, sel};
        // SAFETY: the window's WKWebView, on the main thread while it's open.
        let Some(view) = (webview.inner() as *mut AnyObject).as_ref() else {
            return;
        };
        let known: bool = msg_send![view, respondsToSelector: sel!(_setWindowOcclusionDetectionEnabled:)];
        if known {
            let _: () = msg_send![view, _setWindowOcclusionDetectionEnabled: false];
        }
    });
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

/// Opens the window filling the main screen (the one with the menu bar), as ProPresenter's does: all
/// of it but the menu bar and the Dock, which stay showing (a maximized window covered them on macOS).
/// Never the projector or TV, which the outputs use.
///
/// On Windows it's maximized there, which fills the screen above the taskbar exactly: sizing it to
/// the screen sized only its inside, so the title bar pushed the bottom of Lumen under the taskbar.
fn fill_work_area(window: &tauri::WebviewWindow) {
    let monitor = window
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| window.current_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        let area = monitor.work_area();
        if cfg!(windows) {
            let _ = window.set_position(area.position);
            let _ = window.maximize();
        } else {
            let _ = displays::put(window, monitor.scale_factor(), area.position, area.size);
        }
    }
}

/// Windows: turns off WebView2's browser keys, so F5 (Clear Audio) and Ctrl+R (Reflow Editor) can't
/// reload the window, and Ctrl+F, F3 and Ctrl+P can't open a find bar or print it. Editing keys
/// (Ctrl+C, Ctrl+Z…) and the menu's keys still work.
pub(crate) fn no_browser_keys(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    let _ = window.with_webview(|webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
        use windows_core::Interface;
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let Ok(settings) = core.Settings() else { return };
        if let Ok(settings) = settings.cast::<ICoreWebView2Settings3>() {
            let _ = settings.SetAreBrowserAcceleratorKeysEnabled(false);
        }
    });
    #[cfg(not(windows))]
    let _ = window;
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // An interface update, once installed, is served in place of the interface built in.
    let mut context = tauri::generate_context!();
    interface::wrap_assets(&mut context);
    let builder = tauri::Builder::default()
        // One Lumen at a time: opening it again (from the Dock, Finder or a disk image) brings the
        // open one to the front instead of starting a second copy.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.unminimize();
                let _ = main.show();
                let _ = main.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Settings ▸ Open at Login on Windows and Linux (macOS writes its own launch agent: startup.rs).
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .manage(updates::Updates::default())
        .manage(outputs::Outputs::default())
        .manage(files::ExportFolders::default())
        .manage(files::SavePlaces::default())
        .manage(zips::Held::default())
        .manage(files::OpenedFiles::default())
        .manage(capture::Capture::default())
        .manage(awake::Awake::default())
        .manage(keynote::KeynoteExports::default())
        .manage(remote::Remote::default())
        .on_permission_request(camera::on_permission_request)
        .invoke_handler(tauri::generate_handler![
            displays::get_displays,
            outputs::set_outputs,
            outputs::open_outputs,
            screens::set_menu_state,
            view::set_view_state,
            window::set_window_state,
            window::run_window_command,
            updates::app_version,
            updates::has_update_token,
            updates::update_blocker,
            updates::set_update_token,
            updates::check_update,
            updates::install_update,
            edit::set_undo_state,
            edit::set_edit_state,
            presentation::set_presentation_state,
            menu::set_file_state,
            files::open_files,
            files::read_opened_file,
            files::read_opened_part,
            files::save_file,
            files::choose_save_place,
            files::choose_export_folder,
            files::export_files_there,
            files::write_export_file,
            zips::hold_for_zip,
            zips::drop_for_zip,
            zips::save_zip,
            export_app::choose_app_place,
            export_app::export_app,
            interface::interface_state,
            interface::check_interface_package,
            interface::install_interface_package,
            interface::interface_go_back,
            disk_image::check_disk_image,
            disk_image::install_disk_image,
            finder::finder_file,
            finder::write_finder_file,
            finder::save_media_piece,
            finder::drop_media_part,
            finder::copy_media_file,
            finder::media_folder_files,
            finder::reveal_finder_file,
            finder::lumen_folder,
            finder::lumen_file_exists,
            finder::lumen_file_stamps,
            finder::media_servers,
            finder::read_lumen_file,
            finder::remove_lumen_file,
            finder::rename_media_file,
            finder::reveal_lumen_folder,
            deleted::set_aside_media,
            deleted::bring_back_media,
            deleted::clear_deleted_media,
            files::read_clipboard_text,
            files::clipboard_files,
            files::clipboard_image,
            files::write_clipboard_text,
            capture::capture_open,
            capture::capture_write,
            capture::capture_close,
            capture::choose_capture_folder,
            keynote::keynote_export,
            keynote::keynote_image,
            keynote::keynote_pptx,
            keynote::keynote_done,
            startup::open_at_login,
            startup::set_open_at_login,
            remote::remote_status,
            remote::remote_players,
            remote::remote_unpair,
            remote::remote_cancel_pairing,
        ])
        .setup(|app| {
            let handle = app.handle();
            let (menu, screens, edit, presentation, view, window, file) = menu::build(handle)?;
            app.set_menu(menu)?;
            #[cfg(target_os = "macos")]
            edit::attach_text_menus();
            app.manage(screens);
            app.manage(edit);
            app.manage(presentation);
            app.manage(view);
            app.manage(window);
            app.manage(file);

            let main = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Lumen")
                .inner_size(1440.0, 900.0)
                .min_inner_size(window::SMALLEST.width, window::SMALLEST.height)
                .background_color(Color(0x1d, 0x1d, 0x1d, 255))
                .background_throttling(KEEP_RUNNING)
                // Files dropped on the window go to the page (import songs, media and Bibles by dragging).
                .disable_drag_drop_handler();
            // macOS: the window buttons sit inside the toolbar, as in ProPresenter.
            #[cfg(target_os = "macos")]
            let main = main
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(18.0, 24.0));
            let main = main.build()?;
            fill_work_area(&main);
            camera::enable(&main);
            no_browser_keys(&main);
            run_while_covered(&main);
            crashes::watch(&main);

            startup::refresh();
            displays::watch(handle.clone());
            // Player can play a random countdown or the outro (see remote.rs).
            remote::start(handle.clone());
            window::refresh_windows(handle);
            Ok(())
        })
        .on_menu_event(menu::on_event)
        .on_window_event(outputs::on_window_event);
    // A window whose page crashed is loaded again (see crashes.rs; Windows: crashes::watch).
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(crashes::reload);
    builder.run(context).expect("error while running Lumen");
}
