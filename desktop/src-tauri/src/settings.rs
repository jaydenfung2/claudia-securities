use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Url};

pub struct SettingsState(pub Mutex<Settings>);

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub server_url: String,
    /// "stable" or "beta"
    pub channel: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            server_url: "http://localhost:5173".into(),
            channel: "stable".into(),
        }
    }
}

impl Settings {
    /// Validates and normalises. The server address is reduced to its origin.
    pub fn validated(&self) -> Result<Settings, String> {
        let raw = self.server_url.trim();
        let url = Url::parse(raw).map_err(|_| "Enter a full address, like https://example.com".to_string())?;
        let host = url.host_str().ok_or("The address needs a host name")?;
        match url.scheme() {
            "https" => {}
            "http" => {
                if !matches!(host, "localhost" | "127.0.0.1" | "[::1]") {
                    return Err("Plain http is only allowed for localhost. Use https for other servers.".into());
                }
            }
            _ => return Err("The address must start with http:// or https://".into()),
        }
        if !url.username().is_empty() || url.password().is_some() {
            return Err("The address cannot contain a user name or password".into());
        }
        if !matches!(self.channel.as_str(), "stable" | "beta") {
            return Err("Channel must be stable or beta".into());
        }
        Ok(Settings {
            server_url: url.origin().ascii_serialization(),
            channel: self.channel.clone(),
        })
    }
}

fn path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

/// Loads saved settings, falling back to defaults when missing or invalid.
pub fn read(app: &AppHandle) -> Settings {
    path(app)
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<Settings>(&s).ok())
        .and_then(|s| s.validated().ok())
        .unwrap_or_default()
}

pub fn write(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let p = path(app)?;
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(p, json).map_err(|e| e.to_string())
}
