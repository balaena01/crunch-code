//! Tauri v2 desktop shell for Crunch Code.
//!
//! - Single-instance enforcement (`tauri-plugin-single-instance` registered first)
//! - System tray (Open, Open in Browser, Quit) with window close-to-tray so mobile/Tailscale stays alive
//! - App-wide Job Object supervision of the Node sidecar (`supervisor::SidecarSupervisor`)
//! - Graceful `quit` on `RunEvent::ExitRequested` before final exit

pub mod paths;
pub mod protocol;
pub mod supervisor;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, Url, WindowEvent};

use crate::paths::RuntimePaths;
use crate::protocol::SupervisorEvent;
use crate::supervisor::{open_url_in_browser, SidecarSupervisor};

struct AppState {
    supervisor: Arc<SidecarSupervisor>,
    quitting: AtomicBool,
}

fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

fn navigate_main_window(app: &AppHandle, raw_url: &str) {
    if let Ok(parsed) = Url::parse(raw_url) {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.navigate(parsed);
        }
    }
}

fn set_splash_status(app: &AppHandle, status: &str, detail: &str, is_error: bool) {
    if let Some(win) = app.get_webview_window("main") {
        let s = serde_json::to_string(status).unwrap_or_else(|_| "\"\"".to_string());
        let d = serde_json::to_string(detail).unwrap_or_else(|_| "\"\"".to_string());
        let js = format!(
            "if (window.__crunchDesktopStatus) window.__crunchDesktopStatus({s}, {d}, {});",
            if is_error { "true" } else { "false" }
        );
        let _ = win.eval(&js);
    }
}

pub fn run() {
    let app = tauri::Builder::default()
        // Register single-instance FIRST so a second launch focuses the running window and exits.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .setup(|app| {
            let resource_dir = app.path().resource_dir().ok();
            let runtime_paths = RuntimePaths::resolve(resource_dir.as_deref())
                .map_err(std::io::Error::other)?;

            let app_handle = app.handle().clone();
            let sup = SidecarSupervisor::start(runtime_paths, move |ev| match ev {
                SupervisorEvent::Ready { url, .. } => {
                    navigate_main_window(&app_handle, &url);
                }
                SupervisorEvent::LockBusy { pid, port, data_dir } => {
                    let detail = format!(
                        "Another Crunch Code server is already using {data_dir} (pid {:?}, port {:?}).",
                        pid, port
                    );
                    set_splash_status(
                        &app_handle,
                        "Crunch Code is already running",
                        &detail,
                        true,
                    );
                }
                SupervisorEvent::Restarted { .. }
                | SupervisorEvent::Quitting { .. }
                | SupervisorEvent::Pong { .. } => {}
            })
            .map_err(std::io::Error::other)?;

            app.manage(AppState {
                supervisor: sup,
                quitting: AtomicBool::new(false),
            });

            // Build system tray menu.
            let open_item = MenuItemBuilder::with_id("open", "Open Crunch Code").build(app)?;
            let browser_item = MenuItemBuilder::with_id("browser", "Open in Browser").build(app)?;
            let quit_item = MenuItemBuilder::with_id("quit", "Quit Crunch Code").build(app)?;
            let menu = MenuBuilder::new(app)
                .items(&[&open_item, &browser_item, &quit_item])
                .build()?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Crunch Code")
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show_main_window(app),
                    "browser" => {
                        if let Some(st) = app.try_state::<AppState>() {
                            let url = st.supervisor.base_url();
                            open_url_in_browser(&url);
                        }
                    }
                    "quit" => {
                        if let Some(st) = app.try_state::<AppState>() {
                            st.quitting.store(true, Ordering::Release);
                            st.supervisor.shutdown_graceful(Duration::from_secs(5));
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            let _tray = tray_builder.build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let quitting = window
                    .app_handle()
                    .try_state::<AppState>()
                    .is_some_and(|st| st.quitting.load(Ordering::Acquire));
                if !quitting {
                    // Hide to tray instead of stopping the server (keeps phone/Tailscale access alive).
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Crunch Code desktop shell");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { .. } = event {
            if let Some(st) = app_handle.try_state::<AppState>() {
                st.quitting.store(true, Ordering::Release);
                st.supervisor.shutdown_graceful(Duration::from_secs(5));
            }
        }
    });
}
