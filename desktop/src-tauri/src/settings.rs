use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Url};

const STABLE_IDENTIFIER: &str = "com.jaydenfung.claudiasecurities";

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

fn read_file(p: &Path) -> Option<Settings> {
    fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str::<Settings>(&s).ok())
        .and_then(|s| s.validated().ok())
}

/// Reads settings from `primary`, falling back to `fallback` (sibling stable settings for
/// experimental builds) before returning `Settings::default()`.
pub(crate) fn read_from_paths(primary: Option<&Path>, fallback: Option<&Path>) -> Settings {
    if let Some(p) = primary {
        if let Some(s) = read_file(p) {
            return s;
        }
    }
    if let Some(f) = fallback {
        if let Some(s) = read_file(f) {
            return s;
        }
    }
    Settings::default()
}

/// Loads saved settings, falling back to the sibling stable server configuration on
/// first launch of Experimental so server-backed features (IC, AUDIT, MEET) work cleanly.
pub fn read(app: &AppHandle) -> Settings {
    let primary = path(app).ok();
    let fallback = if app.config().identifier.ends_with(".experimental") {
        primary
            .as_ref()
            .and_then(|p| p.parent())
            .and_then(|dir| dir.parent())
            .map(|root| root.join(STABLE_IDENTIFIER).join("settings.json"))
    } else {
        None
    };
    read_from_paths(primary.as_deref(), fallback.as_deref())
}

pub fn write(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let p = path(app)?;
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(p, json).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("claudia_settings_{label}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn reads_primary_then_sibling_fallback_then_default() {
        let dir = temp_dir("fallback");
        let primary = dir.join("experimental").join("settings.json");
        let fallback = dir.join("stable").join("settings.json");
        fs::create_dir_all(primary.parent().unwrap()).unwrap();
        fs::create_dir_all(fallback.parent().unwrap()).unwrap();

        // Both missing -> default localhost
        let def = read_from_paths(Some(&primary), Some(&fallback));
        assert_eq!(def.server_url, "http://localhost:5173");

        // Primary missing, fallback exists -> inherits stable URL
        fs::write(
            &fallback,
            r#"{"serverUrl":"https://pm-terminal.claudiasecurities.workers.dev","channel":"stable"}"#,
        )
        .unwrap();
        let from_fb = read_from_paths(Some(&primary), Some(&fallback));
        assert_eq!(from_fb.server_url, "https://pm-terminal.claudiasecurities.workers.dev");

        // Primary exists -> primary wins
        fs::write(
            &primary,
            r#"{"serverUrl":"https://custom.example.com","channel":"beta"}"#,
        )
        .unwrap();
        let from_pri = read_from_paths(Some(&primary), Some(&fallback));
        assert_eq!(from_pri.server_url, "https://custom.example.com");
        assert_eq!(from_pri.channel, "beta");

        let _ = fs::remove_dir_all(&dir);
    }
}
