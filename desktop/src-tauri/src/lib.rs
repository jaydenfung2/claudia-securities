//! Claudia Securities desktop shell.
//!
//! The terminal screens are bundled in the app. Every network call the screens make goes through
//! the native commands in `native` (our server, plus SEC, Twelve Data and Nasdaq Trader), so the
//! sign-in token and keys stay on this side. Only the app's own local windows can call commands.

mod native;
mod secrets;
mod settings;
mod updater;

use std::sync::Mutex;

use serde::Serialize;
use settings::{Settings, SettingsState};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, State, Url, WebviewUrl, WebviewWindowBuilder};

use native::NativeState;

const MENU_SETTINGS: &str = "settings";
const MENU_SIGN_IN: &str = "sign-in";
const MENU_SIGN_OUT: &str = "sign-out";
const MENU_UPDATES: &str = "check-updates";
const SETTINGS_LABEL: &str = "settings";
/// Where the bundled settings page lives (desktop/ui is copied here in the bundle and served by Vite in dev).
const SETTINGS_PAGE: &str = "desktop-ui/index.html";

pub(crate) fn platform_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

/// True for the app's own bundled origin (and the Vite dev server in debug builds).
pub(crate) fn is_local_origin(url: &Url, dev_url: Option<&Url>) -> bool {
    let host = url.host_str().unwrap_or("");
    match url.scheme() {
        "tauri" if host == "localhost" => return true,
        "http" | "https" if host == "tauri.localhost" => return true,
        _ => {}
    }
    cfg!(debug_assertions) && dev_url.is_some_and(|d| d.origin() == url.origin())
}

pub(crate) fn is_access_host(url: &Url) -> bool {
    let host = url.host_str().unwrap_or("");
    url.scheme() == "https" && (host == "cloudflareaccess.com" || host.ends_with(".cloudflareaccess.com"))
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum NavKind {
    /// The main and settings windows: local origin only.
    Local,
    /// The sign-in window: our server and Cloudflare Access.
    SignIn,
}

/// Pure navigation rule. Anything not allowed is handed to the system browser by the caller.
pub(crate) fn nav_allowed(kind: NavKind, url: &Url, dev_url: Option<&Url>, server: Option<&Url>) -> bool {
    if url.as_str() == "about:blank" {
        return true;
    }
    match kind {
        NavKind::Local => is_local_origin(url, dev_url),
        NavKind::SignIn => server.is_some_and(|s| s.origin() == url.origin()) || is_access_host(url),
    }
}

pub(crate) fn allow_navigation(app: &AppHandle, kind: NavKind, url: &Url) -> bool {
    let server = app
        .state::<SettingsState>()
        .0
        .lock()
        .unwrap()
        .server_url
        .clone();
    let server = Url::parse(&server).ok();
    if nav_allowed(kind, url, app.config().build.dev_url.as_ref(), server.as_ref()) {
        return true;
    }
    native::open_external(app, url);
    false
}

/// What the Settings page sees. Keys themselves are never included.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SettingsView {
    #[serde(flatten)]
    settings: Settings,
    has_twelve_data_key: bool,
    has_fred_key: bool,
    signed_in: bool,
}

fn view(app: &AppHandle) -> SettingsView {
    let settings = app.state::<SettingsState>().0.lock().unwrap().clone();
    let native = app.state::<NativeState>();
    SettingsView {
        settings,
        has_twelve_data_key: native.has_twelve_data_key(),
        has_fred_key: native.has_fred_key(),
        signed_in: native.signed_in(),
    }
}

#[tauri::command]
fn get_settings(app: AppHandle) -> SettingsView {
    view(&app)
}

#[tauri::command]
fn save_settings(app: AppHandle, state: State<'_, SettingsState>, settings: Settings) -> Result<SettingsView, String> {
    let clean = settings.validated()?;
    let server_changed = state.0.lock().unwrap().server_url != clean.server_url;
    settings::write(&app, &clean)?;
    *state.0.lock().unwrap() = clean;
    if server_changed {
        // A different server means a different sign-in. Forget the old one and reload the terminal.
        native::finish_sign_out(&app);
    }
    Ok(view(&app))
}

#[tauri::command]
async fn set_twelve_data_key(app: AppHandle, native: State<'_, NativeState>, key: String) -> Result<SettingsView, String> {
    native.set_twelve_data_key(&key)?;
    Ok(view(&app))
}

#[tauri::command]
async fn clear_twelve_data_key(app: AppHandle, native: State<'_, NativeState>) -> Result<SettingsView, String> {
    native.clear_twelve_data_key()?;
    Ok(view(&app))
}

#[tauri::command]
async fn set_fred_key(app: AppHandle, native: State<'_, NativeState>, key: String) -> Result<SettingsView, String> {
    native.set_fred_key(&key)?;
    Ok(view(&app))
}

#[tauri::command]
async fn clear_fred_key(app: AppHandle, native: State<'_, NativeState>) -> Result<SettingsView, String> {
    native.clear_fred_key()?;
    Ok(view(&app))
}

fn open_settings(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(SETTINGS_LABEL) {
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let nav_app = app.clone();
    let result = WebviewWindowBuilder::new(app, SETTINGS_LABEL, WebviewUrl::App(SETTINGS_PAGE.into()))
        .title("Settings")
        .inner_size(520.0, 720.0)
        .min_inner_size(420.0, 520.0)
        .initialization_script(init_script(app))
        .on_navigation(move |url| allow_navigation(&nav_app, NavKind::Local, url))
        .build();
    if let Err(e) = result {
        eprintln!("settings window: {e}");
    }
}

fn product_name(app: &AppHandle) -> &str {
    app.config()
        .product_name
        .as_deref()
        .unwrap_or("Claudia Securities")
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let settings = MenuItem::with_id(app, MENU_SETTINGS, "Settings...", true, None::<&str>)?;
    let sign_in = MenuItem::with_id(app, MENU_SIGN_IN, "Sign in", true, None::<&str>)?;
    let sign_out = MenuItem::with_id(app, MENU_SIGN_OUT, "Sign out", true, None::<&str>)?;
    let updates = MenuItem::with_id(app, MENU_UPDATES, "Check for updates", true, None::<&str>)?;

    let app_menu = Submenu::new(app, product_name(app), true)?;
    if cfg!(target_os = "macos") {
        app_menu.append(&PredefinedMenuItem::about(app, None, None)?)?;
        app_menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    app_menu.append(&settings)?;
    app_menu.append(&sign_in)?;
    app_menu.append(&sign_out)?;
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

fn init_script(app: &AppHandle) -> String {
    let version = app.package_info().version.to_string();
    let experimental = app.config().identifier.ends_with(".experimental");
    format!(
        "window.__CLAUDIA_APP__ = Object.freeze({{ version: {}, platform: {}, bundled: true, experimental: {} }});",
        serde_json::to_string(&version).unwrap_or_else(|_| "\"\"".into()),
        serde_json::to_string(platform_name()).unwrap_or_else(|_| "\"\"".into()),
        if experimental { "true" } else { "false" },
    )
}

fn is_valid_popout_label(label: &str) -> bool {
    if !label.starts_with("popout-") || label.len() <= 7 || label.len() > 64 {
        return false;
    }
    label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_valid_popout_path(path: &str) -> bool {
    if !path.starts_with("/popout/") || path.starts_with("//") {
        return false;
    }
    if path.contains("..") || path.contains("://") || path.contains('\\') {
        return false;
    }
    if path.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return false;
    }
    true
}

#[tauri::command]
fn open_popout_window(
    app: AppHandle,
    label: String,
    title: String,
    path: String,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<(), String> {
    if !is_valid_popout_label(&label) {
        return Err("Invalid pop-out window label".into());
    }
    if !is_valid_popout_path(&path) {
        return Err("Invalid pop-out window path".into());
    }
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }
    let clean_title = if title.trim().is_empty() {
        product_name(&app).to_string()
    } else {
        title.trim().chars().take(120).collect()
    };
    let w = width.unwrap_or(920.0).clamp(400.0, 3840.0);
    let h = height.unwrap_or(640.0).clamp(300.0, 2160.0);
    let nav_app = app.clone();
    let route_script = format!(
        "{}\nwindow.history.replaceState(null, \"\", {});",
        init_script(&app),
        serde_json::to_string(&path).map_err(|e| e.to_string())?,
    );
    WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .title(clean_title)
        .inner_size(w, h)
        .min_inner_size(400.0, 300.0)
        .disable_drag_drop_handler()
        .initialization_script(route_script)
        .on_navigation(move |url| allow_navigation(&nav_app, NavKind::Local, url))
        .build()
        .map_err(|e| format!("pop-out window: {e}"))?;
    Ok(())
}

fn create_main_window(app: &AppHandle) -> tauri::Result<()> {
    let nav_app = app.clone();
    WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title(product_name(app))
        .inner_size(1440.0, 900.0)
        .min_inner_size(1000.0, 640.0)
        .disable_drag_drop_handler()
        .initialization_script(init_script(app))
        .on_navigation(move |url| allow_navigation(&nav_app, NavKind::Local, url))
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
            native::server_request,
            native::external_get,
            native::external_status,
            native::set_contact_email,
            native::sign_in,
            native::sign_out,
            native::open_url,
            open_popout_window,
            get_settings,
            save_settings,
            set_twelve_data_key,
            clear_twelve_data_key,
            set_fred_key,
            clear_fred_key,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let loaded = settings::read(&handle);
            *handle.state::<SettingsState>().0.lock().unwrap() = loaded;
            app.manage(NativeState::load_for(app.config().identifier.clone())?);
            let menu = build_menu(&handle)?;
            app.set_menu(menu)?;
            create_main_window(&handle)?;
            updater::start(handle);
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_SETTINGS => open_settings(app),
            MENU_SIGN_IN => {
                if let Err(e) = native::start_sign_in(app) {
                    eprintln!("sign-in: {e}");
                }
            }
            MENU_SIGN_OUT => native::finish_sign_out(app),
            MENU_UPDATES => updater::check_now(app.clone()),
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running Claudia Securities");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn local_windows_stay_local() {
        let dev = u("http://localhost:5173");
        for ok in ["tauri://localhost/index.html", "http://tauri.localhost/x", "about:blank"] {
            assert!(nav_allowed(NavKind::Local, &u(ok), None, None), "{ok}");
        }
        for bad in ["https://pm.example.com/", "https://evil.test/", "https://x.cloudflareaccess.com/", "file:///etc/passwd"] {
            assert!(!nav_allowed(NavKind::Local, &u(bad), Some(&dev), Some(&u("https://pm.example.com"))), "{bad}");
        }
        assert_eq!(cfg!(debug_assertions), nav_allowed(NavKind::Local, &u("http://localhost:5173/x"), Some(&dev), None));
    }

    #[test]
    fn sign_in_window_reaches_server_and_access_only() {
        let server = u("https://pm.example.com");
        for ok in ["https://pm.example.com/desktop/signed-in", "https://team.cloudflareaccess.com/cdn-cgi/access/login", "https://cloudflareaccess.com/x"] {
            assert!(nav_allowed(NavKind::SignIn, &u(ok), None, Some(&server)), "{ok}");
        }
        for bad in ["https://evil.test/", "https://cloudflareaccess.com.evil.test/", "http://team.cloudflareaccess.com/", "tauri://localhost/index.html", "https://pm.example.com:8443/"] {
            assert!(!nav_allowed(NavKind::SignIn, &u(bad), None, Some(&server)), "{bad}");
        }
    }

    #[test]
    fn popout_label_and_path_validation() {
        assert!(is_valid_popout_label("popout-w1"));
        assert!(is_valid_popout_label("popout-PORT_123-abc"));
        for bad in ["", "main", "settings", "signin", "popout-", "popout-bad label", "popout-a/b", "popout-a.b"] {
            assert!(!is_valid_popout_label(bad), "label should fail: {bad}");
        }
        let too_long = format!("popout-{}", "a".repeat(60));
        assert!(!is_valid_popout_label(&too_long));

        assert!(is_valid_popout_path("/popout/"));
        assert!(is_valid_popout_path("/popout/?w=%7B%7D"));
        for bad in ["", "/", "/index.html", "//evil.com/popout/", "/popout/../index.html", "/popout/\\x", "/popout/?u=https://evil.com", "/popout/\n"] {
            assert!(!is_valid_popout_path(bad), "path should fail: {bad}");
        }
    }
}
