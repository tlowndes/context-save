//! The tray icon: the app's only permanent presence.
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::{quiet, settings::Settings, windows, AppState};

const ICON: &[u8] = include_bytes!("../icons/tray.png");
const ICON_QUIET: &[u8] = include_bytes!("../icons/tray-quiet.png");
const ICON_QUIET_LONG: &[u8] = include_bytes!("../icons/tray-quiet-long.png");

/// The Quiet Screen menu item, kept so its label can change.
struct QuietItem(MenuItem<tauri::Wry>);

fn quiet_label(quiet: bool, shortcut: &str) -> String {
    format!("{}\t{shortcut}", if quiet { "Put it back" } else { "Quiet screen" })
}

/// `long` adds a dot, for a screen that has been quiet for an hour.
pub fn set_quiet(app: &AppHandle, quiet: bool, long: bool) {
    let shortcut = app.state::<AppState>().settings.lock().map(|s| s.quiet_shortcut.clone()).unwrap_or_default();
    if let Some(item) = app.try_state::<QuietItem>() {
        let _ = item.0.set_text(quiet_label(quiet, &shortcut));
    }
    if let Some(tray) = app.tray_by_id("main") {
        let bytes = if long { ICON_QUIET_LONG } else if quiet { ICON_QUIET } else { ICON };
        let _ = tray.set_icon(Image::from_bytes(bytes).ok());
        let _ = tray.set_tooltip(Some(if quiet { "Context Save: quiet screen is on" } else { "Context Save" }));
    }
}

pub fn build(app: &AppHandle, s: &Settings) -> tauri::Result<()> {
    let save = MenuItem::with_id(app, "save", format!("Save context\t{}", s.save_shortcut), true, None::<&str>)?;
    let restore = MenuItem::with_id(app, "restore", format!("Restore…\t{}", s.restore_shortcut), true, None::<&str>)?;
    let quiet = MenuItem::with_id(app, "quiet", quiet_label(false, &s.quiet_shortcut), true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Context Save", true, None::<&str>)?;
    let sep = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(app, &[&save, &restore, &quiet, &sep()?, &settings, &quit])?;
    app.manage(QuietItem(quiet));

    TrayIconBuilder::with_id("main")
        .icon(Image::from_bytes(ICON)?)
        .tooltip("Context Save")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "save" => windows::open_save(app),
            "restore" => windows::open_restore(app),
            "settings" => windows::open_settings(app),
            "quiet" => quiet::toggle(app, None),
            "quit" => quiet::quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                windows::open_restore(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}
