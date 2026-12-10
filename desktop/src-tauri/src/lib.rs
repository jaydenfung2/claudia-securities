//! Claudia Securities desktop shell.
//!
//! A thin native wrapper that opens the hosted web terminal from a configurable
//! server address. The remote page gets no IPC. Only the bundled connect page
//! (local origin) can call the commands below.

mod settings;
mod updater;

use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::time::Duration;

use settings::{Settings, SettingsState};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

const MENU_SETTINGS: &str = "server-settings";
const MENU_UPDATES: &str = "check-updates";

/// Base URL of the bundled connect page. Windows serves bundled assets over
/// http://tauri.localhost, other platforms over tauri://localhost.
fn local_base() -> &'static str {
    if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    }
}

fn platform_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

#[tauri::command]
fn get_settings(state: State<'_, SettingsState>) -> Settings {
    state.0.lock().unwrap().clone()
}

#[tauri::command]
fn save_settings(
    app: AppHandle,
    state: State<'_, SettingsState>,
    settings: Settings,
) -> Result<Settings, String> {
    let clean = settings.validated()?;
    settings::write(&app, &clean)?;
    *state.0.lock().unwrap() = clean.clone();
    Ok(clean)
}

/// Checks that the server's host and port accept a TCP connection (3 second limit).
#[tauri::command]
async fn check_server(state: State<'_, SettingsState>) -> Result<bool, String> {
    let url = state.0.lock().unwrap().server_url.clone();
    tauri::async_runtime::spawn_blocking(move || reachable(&url))
        .await
        .map_err(|e| e.to_string())
}

fn reachable(server_url: &str) -> bool {
    let Ok(url) = Url::parse(server_url) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    let Some(port) = url.port_or_known_default() else {
        return false;
    };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let Ok(addrs) = (host, port).to_socket_addrs() else {
        return false;
    };
    addrs
        .into_iter()
        .any(|a| TcpStream::connect_timeout(&a, Duration::from_secs(3)).is_ok())
}

#[tauri::command]
fn open_server(app: AppHandle, state: State<'_, SettingsState>) -> Result<(), String> {
    let url = state.0.lock().unwrap().server_url.clone();
    let url = Url::parse(&url).map_err(|e| e.to_string())?;
    main_window(&app)?.navigate(url).map_err(|e| e.to_string())
}

fn main_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window("main")
        .ok_or_else(|| "main window is missing".to_string())
}

fn show_connect_page(app: &AppHandle, settings_mode: bool) {
    let query = if settings_mode { "?settings=1" } else { "" };
    let Ok(url) = Url::parse(&format!("{}/index.html{}", local_base(), query)) else {
        return;
    };
    if let Ok(w) = main_window(app) {
        let _ = w.navigate(url);
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Navigation policy. Allowed in the window: the app's own local origin, the
/// configured server and Cloudflare Access sign-in. Other web links go to the
/// system browser. Everything else is denied.
fn allow_navigation(app: &AppHandle, url: &Url) -> bool {
    let host = url.host_str().unwrap_or("");
    match url.scheme() {
        "tauri" if host == "localhost" => return true,
        "about" | "blob" => return true,
        "http" | "https" => {}
        _ => return false,
    }
    if matches!(url.scheme(), "http" | "https") && host == "tauri.localhost" {
        return true;
    }
    let server_origin = app
        .state::<SettingsState>()
        .0
        .lock()
        .unwrap()
        .server_url
        .clone();
    if let Ok(server) = Url::parse(&server_origin) {
        if server.origin() == url.origin() {
            return true;
        }
    }
    if url.scheme() == "https" && (host == "cloudflareaccess.com" || host.ends_with(".cloudflareaccess.com")) {
        return true;
    }
    let _ = app.opener().open_url(url.as_str(), None::<&str>);
    false
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let settings = MenuItem::with_id(app, MENU_SETTINGS, "Server settings...", true, None::<&str>)?;
    let updates = MenuItem::with_id(app, MENU_UPDATES, "Check for updates", true, None::<&str>)?;

    let app_menu = Submenu::new(app, "Claudia Securities", true)?;
    if cfg!(target_os = "macos") {
        app_menu.append(&PredefinedMenuItem::about(app, None, None)?)?;
        app_menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    app_menu.append(&settings)?;
    app_menu.append(&updates)?;
    app_menu.append(&PredefinedMenuItem::separator(app)?)?;
    if cfg!(target_os = "macos") {
        app_menu.append(&PredefinedMenuItem::hide(app, None)?)?;
        app_menu.append(&PredefinedMenuItem::hide_others(app, None)?)?;
        app_menu.append(&PredefinedMenuItem::show_all(app, None)?)?;
        app_menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    app_menu.append(&PredefinedMenuItem::quit(app, None)?)?;

    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;

    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;

    Menu::with_items(app, &[&app_menu, &edit, &window])
}

fn create_main_window(app: &AppHandle) -> tauri::Result<()> {
    let version = app.package_info().version.to_string();
    let init = format!(
        "window.__CLAUDIA_APP__ = Object.freeze({{ version: {}, platform: {} }});",
        serde_json::to_string(&version).unwrap_or_else(|_| "\"\"".into()),
        serde_json::to_string(platform_name()).unwrap_or_else(|_| "\"\"".into()),
    );
    let nav_app = app.clone();
    WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Claudia Securities")
        .inner_size(1440.0, 900.0)
        .min_inner_size(1000.0, 640.0)
        .initialization_script(init)
        .on_navigation(move |url| allow_navigation(&nav_app, url))
        .build()?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(SettingsState(Mutex::new(Settings::default())))
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            check_server,
            open_server
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let loaded = settings::read(&handle);
            *handle.state::<SettingsState>().0.lock().unwrap() = loaded;
            let menu = build_menu(&handle)?;
            app.set_menu(menu)?;
            create_main_window(&handle)?;
            updater::start(handle);
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_SETTINGS => show_connect_page(app, true),
            MENU_UPDATES => updater::check_now(app.clone()),
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running Claudia Securities");
}
