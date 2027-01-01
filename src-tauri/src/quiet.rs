//! Quiet Screen's native side: the record of what is hidden, the card, and
//! passing the shortcut, tray and quit on to the card's window, where the
//! steps themselves run (src/services/quiet.ts).
//!
//! The record is a file outside the vault. While it exists the screen is quiet,
//! so the tray can't disagree with what a crash would find.
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::{desktop, tray, windows};

const CARD: &str = "quiet";
const CARD_WIDTH: f64 = 360.0;
const CARD_MARGIN: f64 = 16.0;
/// After this long the tray icon gets a dot.
const LONG_WHILE: Duration = Duration::from_secs(60 * 60);
/// How long quitting waits for windows to come back. The record is kept if they don't.
const QUIT_WAIT: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct QuietState {
    /// Goes up on each change, so an old hour-long timer knows it's out of date.
    turn: AtomicU64,
    /// Our own settings window was open and was minimised too.
    settings_hidden: AtomicBool,
}

#[derive(Clone, Serialize)]
struct Request {
    action: &'static str,
    front: Option<isize>,
}

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map(|d| d.join("quiet.json")).map_err(|e| e.to_string())
}

pub fn is_quiet(app: &AppHandle) -> bool {
    file(app).is_ok_and(|p| p.is_file())
}

/// Matches the tray to the record, and starts the hour if the screen is quiet.
pub fn refresh(app: &AppHandle) {
    let turn = app.state::<QuietState>().turn.fetch_add(1, Ordering::SeqCst) + 1;
    let quiet = is_quiet(app);
    tray::set_quiet(app, quiet, false);
    if quiet {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(LONG_WHILE);
            if app.state::<QuietState>().turn.load(Ordering::SeqCst) == turn {
                tray::set_quiet(&app, true, true);
            }
        });
    }
}

/// From the shortcut `front` is the window in use. The tray takes focus itself, so it passes None.
pub fn toggle(app: &AppHandle, front: Option<isize>) {
    let _ = app.emit_to(CARD, "quiet", Request { action: "toggle", front });
}

/// Quits once everything is back.
pub fn quit(app: &AppHandle) {
    if !is_quiet(app) {
        app.exit(0);
        return;
    }
    let _ = app.emit_to(CARD, "quiet", Request { action: "quit", front: None });
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_WAIT);
        app.exit(0);
    });
}

#[tauri::command]
pub fn exit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn quiet_read(app: AppHandle) -> Result<Option<String>, String> {
    match fs::read_to_string(file(&app)?) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn quiet_write(app: AppHandle, text: String) -> Result<(), String> {
    crate::vault::write_atomic(&file(&app)?, &text).map_err(|e| format!("Nothing was hidden, as the undo file couldn't be written. {e}"))?;
    // Our own windows aren't in the list of windows to hide, so see to them here.
    windows::hide(&app, "save");
    windows::hide(&app, "restore");
    if let Some(h) = app.get_webview_window("settings").and_then(|w| handle(&w)) {
        if desktop::is_showing(h) {
            desktop::minimise_windows(vec![h]);
            app.state::<QuietState>().settings_hidden.store(true, Ordering::SeqCst);
        }
    }
    refresh(&app);
    Ok(())
}

/// Updates the record only: used when some windows couldn't come back. Nothing is hidden or shown.
#[tauri::command]
pub fn quiet_keep(app: AppHandle, text: String) -> Result<(), String> {
    crate::vault::write_atomic(&file(&app)?, &text).map_err(|e| format!("Couldn't update the undo file. {e}"))?;
    refresh(&app);
    Ok(())
}

#[tauri::command]
pub fn quiet_clear(app: AppHandle) -> Result<(), String> {
    match fs::remove_file(file(&app)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
        _ => {}
    }
    if app.state::<QuietState>().settings_hidden.swap(false, Ordering::SeqCst) {
        if let Some(hwnd) = app.get_webview_window("settings").and_then(|w| handle(&w)) {
            desktop::unminimise_windows(vec![desktop::Unminimise { hwnd, maximised: false }]);
        }
    }
    refresh(&app);
    Ok(())
}

#[cfg(windows)]
fn handle(w: &WebviewWindow) -> Option<isize> {
    w.hwnd().ok().map(|h| h.0 as isize)
}
#[cfg(not(windows))]
fn handle(_w: &WebviewWindow) -> Option<isize> {
    None
}

/// Shows the card in the bottom corner of the screen the pointer is on. It never
/// takes the keyboard, and screen shares are asked to leave it out.
#[tauri::command]
pub fn show_card(app: AppHandle, height: f64) -> Result<(), String> {
    let w = app.get_webview_window(CARD).ok_or("The card's window is missing.")?;
    let err = |e: tauri::Error| e.to_string();
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or(app.primary_monitor().map_err(err)?);
    if let Some(m) = monitor {
        let scale = m.scale_factor();
        let area = m.work_area();
        let px = |v: f64| (v * scale).ceil() as i32;
        let (cw, ch) = (px(CARD_WIDTH), px(height.clamp(48.0, 400.0)));
        let x = area.position.x + area.size.width as i32 - cw - px(CARD_MARGIN);
        let y = area.position.y + area.size.height as i32 - ch - px(CARD_MARGIN);
        // Move first: crossing to a screen with another scale resizes the window.
        w.set_position(PhysicalPosition::new(x, y)).map_err(err)?;
        w.set_size(PhysicalSize::new(cw as u32, ch as u32)).map_err(err)?;
    }
    if let Some(h) = handle(&w) {
        desktop::show_card(h);
    }
    Ok(())
}

#[tauri::command]
pub fn hide_card(app: AppHandle) {
    if let Some(h) = app.get_webview_window(CARD).and_then(|w| handle(&w)) {
        desktop::hide_card(h);
    }
}
