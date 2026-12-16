//! The OS keychain (macOS Keychain, Windows Credential Manager, Secret Service on Linux).
//! Holds the Cloudflare Access sign-in token and the person's Twelve Data key. Nothing here is
//! ever written to settings.json or logged. Error text never includes a value.

use keyring::Entry;

const SERVICE: &str = "com.jaydenfung.claudiasecurities";
pub const ACCESS_TOKEN: &str = "cf-authorization";
pub const TWELVE_DATA_KEY: &str = "twelvedata-api-key";
pub const FRED_KEY: &str = "fred-api-key";

fn entry(name: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, name).map_err(|_| "Could not open the system keychain.".to_string())
}

/// None when missing or when the keychain is unavailable.
pub fn get(name: &str) -> Option<String> {
    entry(name).ok()?.get_password().ok().filter(|v| !v.is_empty())
}

pub fn set(name: &str, value: &str) -> Result<(), String> {
    entry(name)?
        .set_password(value)
        .map_err(|_| "Could not save to the system keychain.".to_string())
}

/// Removing something that is not there counts as success.
pub fn delete(name: &str) -> Result<(), String> {
    match entry(name)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("Could not remove it from the system keychain.".to_string()),
    }
}
