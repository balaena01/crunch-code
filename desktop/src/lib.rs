//! Tauri v2 desktop shell for Crunch Code.
//!
//! - Single-instance enforcement (`tauri-plugin-single-instance` registered first)
//! - System tray (Open, Open in Browser, Quit) with window close-to-tray so mobile/Tailscale stays alive
//! - App-wide Job Object supervision of the Node sidecar (`supervisor::SidecarSupervisor`)
//! - Graceful `quit` on `RunEvent::ExitRequested` before final exit

pub mod paths;
pub mod protocol;
pub mod supervisor;

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, RunEvent, Url, Webview, WindowEvent};

use crate::paths::RuntimePaths;
use crate::protocol::SupervisorEvent;
use crate::supervisor::{
    launch_detached_installer, open_url_in_browser, validate_update_installer, SidecarSupervisor,
};

#[derive(Debug, Clone)]
struct SplashStatus {
    status: String,
    detail: String,
    is_error: bool,
}

struct SplashStore {
    ready_url: Mutex<Option<String>>,
    splash: Mutex<Option<SplashStatus>>,
}

impl SplashStore {
    fn new() -> Self {
        Self {
            ready_url: Mutex::new(None),
            splash: Mutex::new(None),
        }
    }

    fn record_ready(&self, url: &str) {
        if let Ok(mut g) = self.ready_url.lock() {
            *g = Some(url.to_string());
        }
    }

    fn record_splash(&self, status: &str, detail: &str, is_error: bool) {
        if let Ok(mut g) = self.splash.lock() {
            *g = Some(SplashStatus {
                status: status.to_string(),
                detail: detail.to_string(),
                is_error,
            });
        }
    }

    fn snapshot(&self) -> (Option<String>, Option<SplashStatus>) {
        let ready = self.ready_url.lock().ok().and_then(|g| g.clone());
        let splash = self.splash.lock().ok().and_then(|g| g.clone());
        (ready, splash)
    }
}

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

fn eval_splash_on_webview(webview: &Webview, status: &str, detail: &str, is_error: bool) {
    let s = serde_json::to_string(status).unwrap_or_else(|_| "\"\"".to_string());
    let d = serde_json::to_string(detail).unwrap_or_else(|_| "\"\"".to_string());
    let js = format!(
        "if (window.__crunchDesktopStatus) window.__crunchDesktopStatus({s}, {d}, {});",
        if is_error { "true" } else { "false" }
    );
    let _ = webview.eval(&js);
}

fn set_splash_status(app: &AppHandle, status: &str, detail: &str, is_error: bool) {
    if let Some(store) = app.try_state::<SplashStore>() {
        store.record_splash(status, detail, is_error);
    }
    if let Some(win) = app.get_webview_window("main") {
        eval_splash_on_webview(win.as_ref(), status, detail, is_error);
    }
}

/// Formats a concise user-facing error detail when the local Node sidecar exits unexpectedly.
pub fn format_exit_splash_detail(code: i32, stderr_summary: &str, log_file: &str) -> String {
    let mut parts = vec![format!("Exit code: {code}")];
    let trimmed = stderr_summary.trim();
    if !trimmed.is_empty() {
        parts.push(trimmed.to_string());
    }
    if !log_file.trim().is_empty() {
        parts.push(format!("Log: {log_file}"));
    }
    parts.join("\n\n")
}

fn is_local_server_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost"))
}

pub fn run() {
    let app = tauri::Builder::default()
        // Register single-instance FIRST so a second launch focuses the running window and exits.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .on_page_load(|webview, payload| {
            // Prevent early-crash / early-ready race: when the bundled splash page finishes loading,
            // replay the latest recorded ready URL or error status if it arrived before the WebView initialized.
            if payload.event() != PageLoadEvent::Finished || is_local_server_url(payload.url()) {
                return;
            }
            if let Some(store) = webview.app_handle().try_state::<SplashStore>() {
                let (ready_url, splash) = store.snapshot();
                if let Some(url) = ready_url {
                    if let Ok(parsed) = Url::parse(&url) {
                        let _ = webview.navigate(parsed);
                    }
                } else if let Some(msg) = splash {
                    eval_splash_on_webview(webview, &msg.status, &msg.detail, msg.is_error);
                }
            }
        })
        .setup(|app| {
            // Manage SplashStore BEFORE starting the sidecar so even an immediate crash is captured.
            app.manage(SplashStore::new());

            let resource_dir = app.path().resource_dir().ok();
            let runtime_paths = RuntimePaths::resolve(resource_dir.as_deref())
                .map_err(std::io::Error::other)?;

            let app_handle = app.handle().clone();
            let data_dir_cb = runtime_paths.data_dir.clone();
            let install_once = Arc::new(AtomicBool::new(false));
            let sup = SidecarSupervisor::start(runtime_paths, move |ev| match ev {
                SupervisorEvent::Ready { url, .. } => {
                    if let Some(store) = app_handle.try_state::<SplashStore>() {
                        store.record_ready(&url);
                    }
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
                SupervisorEvent::Exited {
                    code,
                    stderr_summary,
                    log_file,
                    ..
                } => {
                    let detail = format_exit_splash_detail(code, &stderr_summary, &log_file);
                    set_splash_status(
                        &app_handle,
                        "Failed to start local server",
                        &detail,
                        true,
                    );
                    show_main_window(&app_handle);
                }
                SupervisorEvent::Quitting { reason, .. } => {
                    // When an external upgrade/uninstall hook (`--stop-running`) asked the server
                    // to quit via `DATA_DIR/run/quit-<pid>`, exit the tray shell too so NSIS can
                    // overwrite `crunch-desktop.exe` and bundled binaries cleanly.
                    if reason == "supervisor-signal" {
                        if let Some(st) = app_handle.try_state::<AppState>() {
                            st.quitting.store(true, Ordering::Release);
                        }
                        app_handle.exit(0);
                    }
                }
                SupervisorEvent::InstallUpdate {
                    version,
                    path,
                    sha256,
                } => {
                    // Defense-in-depth: re-verify installer path and SHA-256 on disk before stopping server.
                    let verified = match validate_update_installer(
                        &data_dir_cb,
                        Path::new(&path),
                        &sha256,
                    ) {
                        Ok(p) => p,
                        Err(e) => {
                            eprintln!("desktop update rejected before launch: {e}");
                            return;
                        }
                    };
                    if install_once
                        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                        .is_err()
                    {
                        return;
                    }
                    let app_c = app_handle.clone();
                    thread::spawn(move || {
                        if let Some(st) = app_c.try_state::<AppState>() {
                            st.quitting.store(true, Ordering::Release);
                            st.supervisor.shutdown_graceful(Duration::from_secs(5));
                        }
                        match launch_detached_installer(&verified) {
                            Ok(_) => {
                                app_c.exit(0);
                            }
                            Err(e) => {
                                let detail = format!(
                                    "Could not start the installer for v{version}: {e}\n\nFile: {}",
                                    verified.display()
                                );
                                set_splash_status(
                                    &app_c,
                                    "Failed to start installer",
                                    &detail,
                                    true,
                                );
                                show_main_window(&app_c);
                            }
                        }
                    });
                }
                SupervisorEvent::Restarted { .. } | SupervisorEvent::Pong { .. } => {}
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

/// Headless supervisor check mode (`crunch-desktop --headless-check`) for automated E2E testing
/// of staged bundles without opening a WebView2 window.
/// Resolves `RuntimePaths` (honoring `CRUNCH_RESOURCE_DIR`), starts the bundled Node server inside
/// `AppJob`, emits a JSON `ready` line on stdout, waits for `quit` (or EOF) on stdin, shuts down
/// gracefully, and emits a JSON `stopped` line reporting surviving Job Object PIDs.
pub fn run_headless_check() -> i32 {
    use std::io::{BufRead, Write};

    let paths = match RuntimePaths::resolve(None) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("headless-check resolve error: {e}");
            return 2;
        }
    };
    let node_s = paths.node_bin.to_string_lossy().into_owned();
    let server_s = paths.server_entry.to_string_lossy().into_owned();
    let sh_s = paths
        .crunch_sh_bin
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned());
    let kernel_s = paths
        .kernel_bin
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned());

    let dry_install = std::env::var("CRUNCH_TEST_INSTALL_DRY_RUN").as_deref() == Ok("1");
    let data_dir_cb = paths.data_dir.clone();
    let sup = match SidecarSupervisor::start(paths, move |ev| {
        if dry_install {
            if let SupervisorEvent::InstallUpdate {
                version,
                path,
                sha256,
            } = ev
            {
                let res = validate_update_installer(&data_dir_cb, Path::new(&path), &sha256);
                let line = match res {
                    Ok(p) => serde_json::json!({
                        "crunch": "desktop",
                        "type": "install_verified",
                        "ok": true,
                        "version": version,
                        "path": p.to_string_lossy(),
                        "sha256": sha256,
                    }),
                    Err(e) => serde_json::json!({
                        "crunch": "desktop",
                        "type": "install_verified",
                        "ok": false,
                        "version": version,
                        "error": e,
                    }),
                };
                println!("{line}");
                let _ = std::io::stdout().flush();
            }
        }
    }) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("headless-check start error: {e}");
            return 1;
        }
    };

    let ready = sup.wait_until_ready(Duration::from_secs(20));
    match ready {
        crate::supervisor::ServerState::Ready { url, pid, boot_id } => {
            let line = serde_json::json!({
                "crunch": "desktop",
                "type": "ready",
                "url": url,
                "pid": pid,
                "bootId": boot_id,
                "node": node_s,
                "server": server_s,
                "crunchSh": sh_s,
                "kernel": kernel_s,
            });
            println!("{line}");
            let _ = std::io::stdout().flush();
        }
        other => {
            eprintln!("headless-check failed before ready: {other:?}");
            sup.shutdown_graceful(Duration::from_secs(2));
            return 1;
        }
    }

    let stdin = std::io::stdin();
    for line in stdin.lock().lines() {
        match line {
            Ok(l) if l.trim() == "quit" => break,
            Ok(_) => {}
            Err(_) => break,
        }
    }

    sup.shutdown_graceful(Duration::from_secs(5));
    let surviving = sup.active_job_pids();
    let done_line = serde_json::json!({
        "crunch": "desktop",
        "type": "stopped",
        "surviving": surviving.len(),
        "survivingPids": surviving,
    });
    println!("{done_line}");
    let _ = std::io::stdout().flush();
    if surviving.is_empty() { 0 } else { 1 }
}
