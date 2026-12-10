//! Signed updates from the configured server. Skipped when no public key is set.

use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Manager, Url};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

use crate::settings::SettingsState;

const FIRST_CHECK_DELAY: Duration = Duration::from_secs(10);
const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

fn pubkey_set(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
        .is_some_and(|k| !k.trim().is_empty())
}

/// Starts the background schedule: first check after 10 seconds, then every 6 hours.
pub fn start(app: AppHandle) {
    if !pubkey_set(&app) {
        eprintln!("updater: no public key in this build, update checks are off");
        return;
    }
    thread::spawn(move || {
        thread::sleep(FIRST_CHECK_DELAY);
        loop {
            if let Err(e) = tauri::async_runtime::block_on(run_check(&app)) {
                eprintln!("updater: {e}");
            }
            thread::sleep(CHECK_EVERY);
        }
    });
}

/// Runs a check the user asked for from the menu and reports the outcome.
pub fn check_now(app: AppHandle) {
    thread::spawn(move || {
        if !pubkey_set(&app) {
            app.dialog()
                .message("This build has no update key, so it cannot check for updates.")
                .title("Claudia Securities")
                .kind(MessageDialogKind::Info)
                .blocking_show();
            return;
        }
        match tauri::async_runtime::block_on(run_check(&app)) {
            Ok(true) => {}
            Ok(false) => {
                app.dialog()
                    .message("You're up to date.")
                    .title("Claudia Securities")
                    .kind(MessageDialogKind::Info)
                    .blocking_show();
            }
            Err(e) => {
                eprintln!("updater: {e}");
                app.dialog()
                    .message(format!("Could not check for updates.\n\n{e}"))
                    .title("Claudia Securities")
                    .kind(MessageDialogKind::Error)
                    .blocking_show();
            }
        }
    });
}

/// Returns Ok(true) when an update was found and installed.
async fn run_check(app: &AppHandle) -> Result<bool, String> {
    let (server, channel) = {
        let s = app.state::<SettingsState>();
        let s = s.0.lock().unwrap();
        (s.server_url.clone(), s.channel.clone())
    };
    let endpoint = format!(
        "{server}/desktop/update/{{{{target}}}}/{{{{arch}}}}/{{{{current_version}}}}?channel={channel}"
    );
    let endpoint = Url::parse(&endpoint).map_err(|e| e.to_string())?;
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(false);
    };
    let version = update.version.clone();
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;

    let restart = app
        .dialog()
        .message(format!("Version {version} is ready. Restart now?"))
        .title("Claudia Securities")
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom("Restart".into(), "Later".into()))
        .blocking_show();
    if restart {
        app.restart();
    }
    Ok(true)
}
