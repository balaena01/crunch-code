#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::time::Duration;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();

    if args.first().map(String::as_str) == Some("--stop-running") {
        let mut data_dir = crunch_desktop_lib::paths::resolve_data_dir();
        if let Some(pos) = args.iter().position(|a| a == "--data-dir") {
            if let Some(val) = args.get(pos + 1) {
                data_dir = PathBuf::from(val);
            }
        }
        let report =
            crunch_desktop_lib::supervisor::stop_running_from_lock(&data_dir, Duration::from_secs(5));
        if report.found {
            println!(
                "stopped pid={:?} supervisor_pid={:?} graceful={} forced={}",
                report.pid, report.supervisor_pid, report.stopped_gracefully, report.forced
            );
        }
        return;
    }

    if args.first().map(String::as_str) == Some("--headless-check") {
        let code = crunch_desktop_lib::run_headless_check();
        std::process::exit(code);
    }

    crunch_desktop_lib::run();
}
