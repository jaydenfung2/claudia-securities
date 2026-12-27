//! The OS keychain (macOS Keychain, Windows Credential Manager, Secret Service on Linux).
//! Holds the Cloudflare Access sign-in token and the person's Twelve Data key. Nothing here is
//! ever written to settings.json or logged. Error text never includes a value.

use keyring::Entry;

pub const DEFAULT_SERVICE: &str = "com.jaydenfung.claudiasecurities";
pub const ACCESS_TOKEN: &str = "cf-authorization";
pub const TWELVE_DATA_KEY: &str = "twelvedata-api-key";
pub const FRED_KEY: &str = "fred-api-key";

fn entry(service: &str, name: &str) -> Result<Entry, String> {
    Entry::new(service, name).map_err(|_| "Could not open the system keychain.".to_string())
}

/// None when missing or when the keychain is unavailable.
pub fn get_for(service: &str, name: &str) -> Option<String> {
    entry(service, name).ok()?.get_password().ok().filter(|v| !v.is_empty())
}

pub fn set_for(service: &str, name: &str, value: &str) -> Result<(), String> {
    entry(service, name)?
        .set_password(value)
        .map_err(|_| "Could not save to the system keychain.".to_string())
}

/// Removing something that is not there counts as success.
pub fn delete_for(service: &str, name: &str) -> Result<(), String> {
    match entry(service, name)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("Could not remove it from the system keychain.".to_string()),
    }
}

#[allow(dead_code)]
pub fn get(name: &str) -> Option<String> {
    get_for(DEFAULT_SERVICE, name)
}

#[allow(dead_code)]
pub fn set(name: &str, value: &str) -> Result<(), String> {
    set_for(DEFAULT_SERVICE, name, value)
}

#[allow(dead_code)]
pub fn delete(name: &str) -> Result<(), String> {
    delete_for(DEFAULT_SERVICE, name)
}
