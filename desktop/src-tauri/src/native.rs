//! The native network layer. The bundled screens call these commands (through IPC) instead of
//! using fetch, so every request is built here: the server address, the sign-in token, the SEC
//! User-Agent and the Twelve Data key are added on this side and never reach the page.

use std::collections::HashMap;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use reqwest::header::{HeaderName, HeaderValue, ACCEPT, CONNECTION, CONTENT_TYPE, COOKIE, USER_AGENT};
use reqwest::redirect::Policy;
use reqwest::Method;
use serde::Serialize;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

use crate::secrets;
use crate::settings::SettingsState;

const TIMEOUT: Duration = Duration::from_secs(20);
const YAHOO_SESSION_TTL: Duration = Duration::from_secs(30 * 60);
const BROWSER_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ACCESS_COOKIE: &str = "CF_Authorization";
pub const SIGNED_IN_PATH: &str = "/desktop/signed-in";
pub const SIGNED_IN_EVENT: &str = "claudia://signed-in";
const SIGNIN_LABEL: &str = "signin";

/// Runtime state for the network layer.
pub struct NativeState {
    keychain_service: String,
    server_client: reqwest::Client,
    external_client: reqwest::Client,
    token: Mutex<Option<String>>,
    twelve_data_key: Mutex<Option<String>>,
    fred_key: Mutex<Option<String>>,
    contact_email: Mutex<Option<String>>,
    yahoo_session: Mutex<Option<(String, String, Instant)>>,
    yahoo_session_lock: tauri::async_runtime::Mutex<()>,
}

impl NativeState {
    /// Loads saved secrets from the default keychain service (used by tests).
    #[allow(dead_code)]
    pub fn load() -> Result<Self, String> {
        Self::load_for(secrets::DEFAULT_SERVICE)
    }

    /// Loads saved secrets scoped to the given app identifier (blocking; call from setup).
    /// API keys fall back to the default service on read so side-by-side experimental builds
    /// inherit configured keys, while `ACCESS_TOKEN` stays strictly isolated per app identifier.
    pub fn load_for(service: impl Into<String>) -> Result<Self, String> {
        let keychain_service = service.into();
        let server_client = reqwest::Client::builder()
            .redirect(Policy::none())
            .timeout(TIMEOUT)
            .build()
            .map_err(|e| e.to_string())?;
        // Outside sources may redirect within their own host only.
        let external_client = reqwest::Client::builder()
            .redirect(Policy::custom(|attempt| {
                let same_host = attempt
                    .previous()
                    .last()
                    .is_some_and(|prev| prev.host_str() == attempt.url().host_str());
                if same_host && attempt.url().scheme() == "https" && attempt.previous().len() < 3 {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .timeout(TIMEOUT)
            .build()
            .map_err(|e| e.to_string())?;
        let load_api_key = |name: &str| {
            secrets::get_for(&keychain_service, name).or_else(|| {
                if keychain_service != secrets::DEFAULT_SERVICE {
                    secrets::get_for(secrets::DEFAULT_SERVICE, name)
                } else {
                    None
                }
            })
        };
        Ok(Self {
            server_client,
            external_client,
            token: Mutex::new(secrets::get_for(&keychain_service, secrets::ACCESS_TOKEN).filter(|t| valid_token(t))),
            twelve_data_key: Mutex::new(load_api_key(secrets::TWELVE_DATA_KEY)),
            fred_key: Mutex::new(load_api_key(secrets::FRED_KEY)),
            keychain_service,
            contact_email: Mutex::new(None),
            yahoo_session: Mutex::new(None),
            yahoo_session_lock: tauri::async_runtime::Mutex::new(()),
        })
    }

    pub fn signed_in(&self) -> bool {
        self.token.lock().unwrap().is_some()
    }

    pub fn has_twelve_data_key(&self) -> bool {
        self.twelve_data_key.lock().unwrap().is_some()
    }

    pub fn has_fred_key(&self) -> bool {
        self.fred_key.lock().unwrap().is_some()
    }

    pub fn set_twelve_data_key(&self, key: &str) -> Result<(), String> {
        let key = key.trim();
        if !valid_api_key(key) {
            return Err("That does not look like a Twelve Data key.".into());
        }
        secrets::set_for(&self.keychain_service, secrets::TWELVE_DATA_KEY, key)?;
        *self.twelve_data_key.lock().unwrap() = Some(key.to_string());
        Ok(())
    }

    pub fn clear_twelve_data_key(&self) -> Result<(), String> {
        secrets::delete_for(&self.keychain_service, secrets::TWELVE_DATA_KEY)?;
        *self.twelve_data_key.lock().unwrap() = None;
        Ok(())
    }

    pub fn set_fred_key(&self, key: &str) -> Result<(), String> {
        let key = key.trim();
        if !valid_api_key(key) {
            return Err("That does not look like a FRED key.".into());
        }
        secrets::set_for(&self.keychain_service, secrets::FRED_KEY, key)?;
        *self.fred_key.lock().unwrap() = Some(key.to_string());
        Ok(())
    }

    pub fn clear_fred_key(&self) -> Result<(), String> {
        secrets::delete_for(&self.keychain_service, secrets::FRED_KEY)?;
        *self.fred_key.lock().unwrap() = None;
        Ok(())
    }

    fn store_token(&self, token: &str) {
        if let Err(e) = secrets::set_for(&self.keychain_service, secrets::ACCESS_TOKEN, token) {
            eprintln!("sign-in: {e} The sign-in will last until the app closes.");
        }
        *self.token.lock().unwrap() = Some(token.to_string());
    }

    fn clear_token(&self) {
        *self.token.lock().unwrap() = None;
        if let Err(e) = secrets::delete_for(&self.keychain_service, secrets::ACCESS_TOKEN) {
            eprintln!("sign-out: {e}");
        }
    }
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RawResponse {
    pub status: u16,
    pub body: String,
    pub content_type: Option<String>,
}

#[derive(Serialize)]
pub struct ExternalStatus {
    pub twelvedata: bool,
    pub fred: bool,
}

// ---------------------------------------------------------------------------------------------
// Pure helpers (unit tested below)
// ---------------------------------------------------------------------------------------------

fn has_control_or_space(s: &str) -> bool {
    s.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\')
}

/// True when the text has a ".." path segment, also when percent-encoded.
fn has_dot_dot(s: &str) -> bool {
    let lower = s.to_ascii_lowercase().replace("%2e", ".");
    lower.contains("..")
}

/// Server paths are API calls only: /api/..., no scheme, no climbing out of the prefix.
pub fn validate_server_path(path: &str) -> Result<(), String> {
    if !path.starts_with("/api/") {
        return Err("Server calls must start with /api/".into());
    }
    if path.contains("://") || has_dot_dot(path) || has_control_or_space(path) || path.contains('#') {
        return Err("That server path is not allowed".into());
    }
    Ok(())
}

pub fn parse_method(method: &str) -> Result<Method, String> {
    match method.to_ascii_uppercase().as_str() {
        "GET" => Ok(Method::GET),
        "POST" => Ok(Method::POST),
        "PUT" => Ok(Method::PUT),
        "PATCH" => Ok(Method::PATCH),
        "DELETE" => Ok(Method::DELETE),
        _ => Err("That request method is not allowed".into()),
    }
}

/// Headers the page may not set: the native layer owns them.
pub fn header_blocked(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    matches!(
        n.as_str(),
        "cookie" | "host" | "content-length" | "transfer-encoding" | "connection" | "authorization" | "user-agent" | "origin" | "referer"
    ) || n.starts_with("x-app-")
        || n.starts_with("cf-")
        || n.starts_with("proxy-")
        || n.starts_with("sec-")
}

/// The fixed https base for each outside source.
pub fn external_base(source: &str) -> Option<&'static str> {
    match source {
        "sec-data" => Some("https://data.sec.gov"),
        "sec-www" => Some("https://www.sec.gov"),
        "twelvedata" => Some("https://api.twelvedata.com"),
        "nasdaqtrader" => Some("https://www.nasdaqtrader.com"),
        "polymarket-gamma" => Some("https://gamma-api.polymarket.com"),
        "polymarket-clob" => Some("https://clob.polymarket.com"),
        "polymarket-data" => Some("https://data-api.polymarket.com"),
        "cboe" => Some("https://cdn-api.cboe.com"),
        "nasdaq-api" => Some("https://api.nasdaq.com"),
        "google-news" => Some("https://news.google.com"),
        "treasury" => Some("https://home.treasury.gov"),
        "fiscaldata" => Some("https://api.fiscaldata.treasury.gov"),
        "fred" => Some("https://api.stlouisfed.org"),
        "yahoo" => Some("https://query2.finance.yahoo.com"),
        "ecb" => Some("https://data-api.ecb.europa.eu"),
        "boe" => Some("https://www.bankofengland.co.uk"),
        "mof-jp" => Some("https://www.mof.go.jp"),
        "boc" => Some("https://www.bankofcanada.ca"),
        _ => None,
    }
}

fn is_sec(source: &str) -> bool {
    matches!(source, "sec-data" | "sec-www")
}

pub fn validate_external_path(path: &str) -> Result<(), String> {
    if !path.starts_with('/') {
        return Err("The path must start with /".into());
    }
    if path.contains("://") || has_dot_dot(path) || has_control_or_space(path) || path.contains('#') {
        return Err("That path is not allowed".into());
    }
    Ok(())
}

/// A JWT in cookie form: letters, digits and . _ - only.
pub fn valid_token(t: &str) -> bool {
    !t.is_empty() && t.len() <= 8192 && t.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '~' | '+' | '/' | '='))
}

fn valid_api_key(k: &str) -> bool {
    !k.is_empty() && k.len() <= 200 && k.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
}

pub fn valid_email(e: &str) -> bool {
    let e = e.trim();
    let Some((local, domain)) = e.split_once('@') else {
        return false;
    };
    e.len() <= 254
        && !local.is_empty()
        && domain.contains('.')
        && !domain.contains('@')
        && !e.chars().any(|c| c.is_control() || c.is_whitespace() || c == '<' || c == '>')
}

/// Joins the configured server origin and an /api/ path, and checks the origin did not change.
pub fn build_server_url(server: &str, path: &str) -> Result<Url, String> {
    validate_server_path(path)?;
    let base = Url::parse(server).map_err(|_| "The server address is not valid".to_string())?;
    let url = Url::parse(&format!("{}{}", base.origin().ascii_serialization(), path)).map_err(|_| "That server path is not allowed".to_string())?;
    if url.origin() != base.origin() {
        return Err("That server path is not allowed".into());
    }
    Ok(url)
}

/// Builds the outside URL. For keyed sources (twelvedata, fred), any caller key is dropped and ours is added.
pub fn build_external_url(source: &str, path: &str, api_key: Option<&str>) -> Result<Url, String> {
    let base = external_base(source).ok_or("Unknown data source")?;
    validate_external_path(path)?;
    let mut url = Url::parse(&format!("{base}{path}")).map_err(|_| "That path is not allowed".to_string())?;
    let base_url = Url::parse(base).map_err(|e| e.to_string())?;
    if url.origin() != base_url.origin() {
        return Err("That path is not allowed".into());
    }
    let key_param = match source {
        "twelvedata" => Some(("apikey", "Add your Twelve Data key in Settings first.")),
        "fred" => Some(("api_key", "Add your FRED API key in Settings first.")),
        _ => None,
    };
    if let Some((param, missing_msg)) = key_param {
        let key = api_key.ok_or(missing_msg)?;
        let kept: Vec<(String, String)> = url
            .query_pairs()
            .filter(|(k, _)| !k.eq_ignore_ascii_case(param))
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        url.set_query(None);
        let mut q = url.query_pairs_mut();
        for (k, v) in &kept {
            q.append_pair(k, v);
        }
        q.append_pair(param, key);
        drop(q);
    }
    Ok(url)
}

/// Removes anything that looks like apikey=... or api_key=... from a message.
pub fn strip_apikey(msg: &str) -> String {
    let mut current = msg.to_string();
    for pat in ["apikey=", "api_key="] {
        let lower = current.to_ascii_lowercase();
        let mut out = String::with_capacity(current.len());
        let mut i = 0;
        while let Some(pos) = lower[i..].find(pat) {
            let start = i + pos;
            out.push_str(&current[i..start]);
            out.push_str(pat);
            out.push_str("***");
            let rest = start + pat.len();
            let end = current[rest..]
                .find(['&', ' ', '"', '\'', ')', '>', '\n'])
                .map_or(current.len(), |e| rest + e);
            i = end;
        }
        out.push_str(&current[i..]);
        current = out;
    }
    current
}

fn sec_user_agent(email: &str) -> String {
    format!("Claudia Securities {email}")
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

async fn read_response(res: reqwest::Response) -> Result<RawResponse, String> {
    let status = res.status().as_u16();
    let content_type = res
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let body = res.text().await.map_err(|_| "network".to_string())?;
    Ok(RawResponse { status, body, content_type })
}

#[tauri::command]
pub async fn server_request(
    native: State<'_, NativeState>,
    settings: State<'_, SettingsState>,
    method: String,
    path: String,
    body: Option<String>,
    headers: Option<HashMap<String, String>>,
    app: AppHandle,
) -> Result<RawResponse, String> {
    let method = parse_method(&method)?;
    let server = settings.0.lock().unwrap().server_url.clone();
    let url = build_server_url(&server, &path)?;
    let mut req = native
        .server_client
        .request(method, url)
        .header("X-App-Version", app.package_info().version.to_string())
        .header("X-App-Platform", crate::platform_name());
    for (name, value) in headers.unwrap_or_default() {
        if header_blocked(&name) {
            return Err(format!("The header {name} is not allowed"));
        }
        let n = HeaderName::from_bytes(name.as_bytes()).map_err(|_| "Invalid header name".to_string())?;
        let v = HeaderValue::from_str(&value).map_err(|_| "Invalid header value".to_string())?;
        req = req.header(n, v);
    }
    let token = native.token.lock().unwrap().clone();
    if let Some(token) = token {
        // Built from a validated token (letters, digits and a few symbols), so it cannot inject.
        req = req.header(COOKIE, format!("{ACCESS_COOKIE}={token}"));
    }
    if let Some(body) = body {
        req = req.body(body);
    }
    let res = req.send().await.map_err(|_| "network".to_string())?;
    if res.status().is_redirection() {
        // Access answers an expired or missing sign-in with a redirect to its login page.
        return Ok(RawResponse { status: 401, body: String::new(), content_type: None });
    }
    read_response(res).await
}

fn apply_external_headers(mut req: reqwest::RequestBuilder, source: &str, contact_email: Option<&str>) -> Result<reqwest::RequestBuilder, String> {
    if is_sec(source) {
        let email = contact_email.ok_or("SEC data needs a contact email. Sign in first, or set one in Settings.")?;
        req = req.header(USER_AGENT, sec_user_agent(email));
    } else if source == "cboe" {
        // Cboe's CDN API requires a cboe.com Referer header to pass Cloudflare WAF cleanly.
        req = req
            .header("Referer", "https://www.cboe.com/")
            .header(ACCEPT, "application/json");
    } else if matches!(source, "ecb" | "boe" | "mof-jp" | "boc") {
        req = req
            .header(USER_AGENT, "Claudia Securities")
            .header(ACCEPT, "*/*");
    } else if source == "nasdaq-api" {
        // Akamai on api.nasdaq.com tarpits HTTP/1.1 requests missing Accept-Encoding, Sec-Fetch-Mode, or Connection: keep-alive.
        req = req
            .header(
                USER_AGENT,
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            )
            .header(ACCEPT, "application/json, text/plain, */*")
            .header("Accept-Language", "en-US,en;q=0.9")
            .header("Accept-Encoding", "gzip, deflate, br")
            .header("Sec-Fetch-Mode", "cors")
            .header(CONNECTION, "keep-alive");
    }
    Ok(req)
}

fn valid_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

fn next_day_iso(date: &str) -> Option<String> {
    if !valid_iso_date(date) {
        return None;
    }
    let y: i32 = date[0..4].parse().ok()?;
    let m: u32 = date[5..7].parse().ok()?;
    let d: u32 = date[8..10].parse().ok()?;
    let max_d = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0) {
                29
            } else {
                28
            }
        }
        _ => return None,
    };
    if d < 1 || d > max_d {
        return None;
    }
    let (ny, nm, nd) = if d < max_d {
        (y, m, d + 1)
    } else if m < 12 {
        (y, m + 1, 1)
    } else {
        (y + 1, 1, 1)
    };
    Some(format!("{ny:04}-{nm:02}-{nd:02}"))
}

async fn get_yahoo_session(native: &NativeState, force_refresh: bool) -> Result<(String, String), String> {
    if !force_refresh {
        if let Some((cookie, crumb, at)) = native.yahoo_session.lock().unwrap().clone() {
            if at.elapsed() < YAHOO_SESSION_TTL {
                return Ok((cookie, crumb));
            }
        }
    }
    let _guard = native.yahoo_session_lock.lock().await;
    if !force_refresh {
        if let Some((cookie, crumb, at)) = native.yahoo_session.lock().unwrap().clone() {
            if at.elapsed() < YAHOO_SESSION_TTL {
                return Ok((cookie, crumb));
            }
        }
    }
    let r1 = native
        .external_client
        .get("https://fc.yahoo.com/")
        .header(USER_AGENT, BROWSER_UA)
        .send()
        .await
        .map_err(|_| "network".to_string())?;
    let cookie = r1
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .filter_map(|s| s.split(';').next())
        .collect::<Vec<_>>()
        .join("; ");
    if cookie.is_empty() {
        return Err("Yahoo session cookie missing".into());
    }
    let r2 = native
        .external_client
        .get("https://query1.finance.yahoo.com/v1/test/getcrumb")
        .header(USER_AGENT, BROWSER_UA)
        .header(COOKIE, &cookie)
        .send()
        .await
        .map_err(|_| "network".to_string())?;
    let crumb = r2.text().await.map_err(|_| "network".to_string())?.trim().to_string();
    if crumb.is_empty() || crumb.len() > 64 || crumb.contains('{') {
        return Err("Yahoo crumb unavailable".into());
    }
    *native.yahoo_session.lock().unwrap() = Some((cookie.clone(), crumb.clone(), Instant::now()));
    Ok((cookie, crumb))
}

async fn yahoo_external_get(native: &NativeState, path: &str) -> Result<RawResponse, String> {
    validate_external_path(path)?;
    let parsed = Url::parse(&format!("https://query2.finance.yahoo.com{path}"))
        .map_err(|_| "That path is not allowed".to_string())?;

    for attempt in 0..2 {
        let (cookie, crumb) = get_yahoo_session(native, attempt > 0).await?;
        let res = if parsed.path() == "/v1/finance/visualization" {
            let start = parsed
                .query_pairs()
                .find(|(k, _)| k == "date")
                .map(|(_, v)| v.into_owned())
                .filter(|d| valid_iso_date(d))
                .ok_or_else(|| "Yahoo calendar requires date=YYYY-MM-DD".to_string())?;
            let end = parsed
                .query_pairs()
                .find(|(k, _)| k == "end")
                .map(|(_, v)| v.into_owned())
                .filter(|d| valid_iso_date(d))
                .or_else(|| next_day_iso(&start))
                .ok_or_else(|| "Invalid calendar end date".to_string())?;
            let mut url = Url::parse("https://query1.finance.yahoo.com/v1/finance/visualization")
                .map_err(|e| e.to_string())?;
            url.query_pairs_mut()
                .append_pair("crumb", &crumb)
                .append_pair("lang", "en-US")
                .append_pair("region", "US");
            let payload = serde_json::json!({
                "size": 100,
                "offset": 0,
                "sortField": "intradaymarketcap",
                "sortType": "DESC",
                "entityIdType": "earnings",
                "includeFields": [
                    "ticker",
                    "companyshortname",
                    "startdatetime",
                    "startdatetimetype",
                    "epsestimate",
                    "epsactual",
                    "epssurprisepct"
                ],
                "query": {
                    "operator": "AND",
                    "operands": [
                        { "operator": "gte", "operands": ["startdatetime", start] },
                        { "operator": "lt", "operands": ["startdatetime", end] },
                        { "operator": "eq", "operands": ["region", "us"] }
                    ]
                }
            });
            native
                .external_client
                .post(url)
                .header(USER_AGENT, BROWSER_UA)
                .header(COOKIE, &cookie)
                .header(CONTENT_TYPE, "application/json")
                .header(ACCEPT, "application/json")
                .body(payload.to_string())
                .send()
                .await
                .map_err(|_| "network".to_string())?
        } else {
            let mut url = parsed.clone();
            let kept: Vec<(String, String)> = url
                .query_pairs()
                .filter(|(k, _)| !k.eq_ignore_ascii_case("crumb"))
                .map(|(k, v)| (k.into_owned(), v.into_owned()))
                .collect();
            url.set_query(None);
            {
                let mut q = url.query_pairs_mut();
                for (k, v) in &kept {
                    q.append_pair(k, v);
                }
                q.append_pair("crumb", &crumb);
            }
            native
                .external_client
                .get(url)
                .header(USER_AGENT, BROWSER_UA)
                .header(COOKIE, &cookie)
                .header(ACCEPT, "application/json")
                .send()
                .await
                .map_err(|_| "network".to_string())?
        };
        if res.status().as_u16() == 401 && attempt == 0 {
            continue;
        }
        return read_response(res).await;
    }
    Err("Yahoo request failed".into())
}

#[tauri::command]
pub async fn external_get(native: State<'_, NativeState>, source: String, path: String) -> Result<RawResponse, String> {
    if source == "yahoo" {
        return yahoo_external_get(&native, &path).await;
    }
    let key = match source.as_str() {
        "twelvedata" => native.twelve_data_key.lock().unwrap().clone(),
        "fred" => native.fred_key.lock().unwrap().clone(),
        _ => None,
    };
    let url = build_external_url(&source, &path, key.as_deref())?;
    let email = if is_sec(&source) {
        native.contact_email.lock().unwrap().clone()
    } else {
        None
    };
    let req = apply_external_headers(native.external_client.get(url), &source, email.as_deref())?;
    let res = match req.send().await {
        Ok(r) => r,
        Err(_) => return Err("network".into()),
    };
    read_response(res).await.map_err(|e| strip_apikey(&e))
}

#[tauri::command]
pub fn external_status(native: State<'_, NativeState>) -> ExternalStatus {
    ExternalStatus {
        twelvedata: native.has_twelve_data_key(),
        fred: native.has_fred_key(),
    }
}

#[tauri::command]
pub fn set_contact_email(native: State<'_, NativeState>, email: String) -> Result<(), String> {
    let email = email.trim().to_string();
    if !valid_email(&email) {
        return Err("That email address is not valid".into());
    }
    *native.contact_email.lock().unwrap() = Some(email);
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Sign in and sign out
// ---------------------------------------------------------------------------------------------

#[tauri::command]
pub async fn sign_in(app: AppHandle) -> Result<(), String> {
    start_sign_in(&app)
}

#[tauri::command]
pub async fn sign_out(app: AppHandle) -> Result<(), String> {
    finish_sign_out(&app);
    Ok(())
}

fn server_url(app: &AppHandle) -> Result<Url, String> {
    let s = app.state::<SettingsState>().0.lock().unwrap().server_url.clone();
    Url::parse(&s).map_err(|_| "The server address is not valid".to_string())
}

/// Opens the sign-in window on the server. Cloudflare Access shows its login there, then lands on
/// /desktop/signed-in, and we read the CF_Authorization cookie.
pub fn start_sign_in(app: &AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(SIGNIN_LABEL) {
        let _ = w.set_focus();
        return Ok(());
    }
    let server = server_url(app)?;
    let target = server.join(SIGNED_IN_PATH).map_err(|e| e.to_string())?;
    let nav_app = app.clone();
    let load_app = app.clone();
    let load_server = server.clone();
    WebviewWindowBuilder::new(app, SIGNIN_LABEL, WebviewUrl::External(target))
        .title("Sign in to Claudia Securities")
        .inner_size(520.0, 700.0)
        .on_navigation(move |url| crate::allow_navigation(&nav_app, crate::NavKind::SignIn, url))
        .on_page_load(move |window, payload| {
            if payload.event() == PageLoadEvent::Finished && is_signed_in_url(payload.url(), &load_server) {
                capture_token(load_app.clone(), window, load_server.clone());
            }
        })
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn is_signed_in_url(url: &Url, server: &Url) -> bool {
    url.origin() == server.origin() && url.path() == SIGNED_IN_PATH
}

/// Picks the Access token out of a cookie list.
fn pick_token<'a>(cookies: impl IntoIterator<Item = (&'a str, &'a str)>) -> Option<String> {
    cookies
        .into_iter()
        .find(|(n, v)| *n == ACCESS_COOKIE && valid_token(v))
        .map(|(_, v)| v.to_string())
}

fn capture_token(app: AppHandle, window: WebviewWindow, server: Url) {
    // Cookie reads must not run on the thread that services the webview.
    thread::spawn(move || {
        let cookies = match window.cookies_for_url(server) {
            Ok(c) => c,
            Err(e) => {
                eprintln!("sign-in: could not read cookies: {e}");
                return;
            }
        };
        let Some(token) = pick_token(cookies.iter().map(|c| (c.name(), c.value()))) else {
            eprintln!("sign-in: no Access cookie after sign-in");
            return;
        };
        app.state::<NativeState>().store_token(&token);
        let _ = window.close();
        let _ = app.emit(SIGNED_IN_EVENT, ());
    });
}

/// Forgets the token, tells the page to drop its signed-in data, and reloads it.
pub fn finish_sign_out(app: &AppHandle) {
    app.state::<NativeState>().clear_token();
    let app = app.clone();
    thread::spawn(move || {
        if let Some(main) = app.get_webview_window("main") {
            // Also drop the Access cookie the sign-in window left in the shared cookie jar, so the next
            // sign-in asks again. Best effort.
            if let Ok(server) = server_url(&app) {
                if let Ok(cookies) = main.cookies_for_url(server) {
                    for c in cookies.into_iter().filter(|c| c.name() == ACCESS_COOKIE) {
                        let _ = main.delete_cookie(c);
                    }
                }
            }
            let _ = main.eval("Promise.resolve().then(() => window.__CLAUDIA_SIGN_OUT__?.()).catch(() => {}).finally(() => location.reload());");
        }
        let _ = app.emit("claudia://signed-out", ());
    });
}

/// Opens an http(s) link in the system browser.
pub fn open_external(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

#[tauri::command]
pub fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    let parsed = Url::parse(url.trim()).map_err(|_| "That link is not a valid URL.".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http and https links can be opened.".into());
    }
    open_external(&app, &parsed);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_paths() {
        assert!(validate_server_path("/api/meta").is_ok());
        assert!(validate_server_path("/api/securities?q=a%20b").is_ok());
        for bad in ["/api", "api/x", "/apix/y", "/desktop/signed-in", "/api/../admin", "/api/%2e%2e/x", "/api/x://y", "/api/a b", "/api/a\\b", "/api/x#f", "https://evil.test/api/x", "/api/\n"] {
            assert!(validate_server_path(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn server_url_keeps_origin() {
        let u = build_server_url("https://pm.example.com", "/api/x?y=1").unwrap();
        assert_eq!(u.as_str(), "https://pm.example.com/api/x?y=1");
        let u = build_server_url("http://localhost:5173/", "/api/x").unwrap();
        assert_eq!(u.as_str(), "http://localhost:5173/api/x");
        assert!(build_server_url("https://pm.example.com", "//evil.test/api/x").is_err());
    }

    #[test]
    fn methods_and_headers() {
        assert_eq!(parse_method("get").unwrap(), Method::GET);
        assert!(parse_method("CONNECT").is_err());
        for h in ["Cookie", "cookie", "Host", "X-App-Version", "cf-access-jwt-assertion", "Authorization", "Sec-Fetch-Mode"] {
            assert!(header_blocked(h), "{h}");
        }
        for h in ["Content-Type", "Accept", "If-None-Match", "X-Request-Id"] {
            assert!(!header_blocked(h), "{h}");
        }
    }

    #[test]
    fn source_bases() {
        assert_eq!(external_base("sec-data"), Some("https://data.sec.gov"));
        assert_eq!(external_base("sec-www"), Some("https://www.sec.gov"));
        assert_eq!(external_base("twelvedata"), Some("https://api.twelvedata.com"));
        assert_eq!(external_base("nasdaqtrader"), Some("https://www.nasdaqtrader.com"));
        assert_eq!(external_base("polymarket-gamma"), Some("https://gamma-api.polymarket.com"));
        assert_eq!(external_base("polymarket-clob"), Some("https://clob.polymarket.com"));
        assert_eq!(external_base("polymarket-data"), Some("https://data-api.polymarket.com"));
        assert_eq!(external_base("cboe"), Some("https://cdn-api.cboe.com"));
        assert_eq!(external_base("nasdaq-api"), Some("https://api.nasdaq.com"));
        assert_eq!(external_base("google-news"), Some("https://news.google.com"));
        assert_eq!(external_base("treasury"), Some("https://home.treasury.gov"));
        assert_eq!(external_base("fiscaldata"), Some("https://api.fiscaldata.treasury.gov"));
        assert_eq!(external_base("fred"), Some("https://api.stlouisfed.org"));
        assert_eq!(external_base("yahoo"), Some("https://query2.finance.yahoo.com"));
        assert_eq!(external_base("example"), None);
        assert_eq!(external_base(""), None);
        assert!(is_sec("sec-data") && is_sec("sec-www") && !is_sec("twelvedata"));
    }

    #[test]
    fn external_paths() {
        assert!(validate_external_path("/submissions/CIK0000320193.json").is_ok());
        assert!(validate_external_path("/time_series?symbol=AAPL&interval=1day").is_ok());
        for bad in ["submissions/x", "", "/a/../b", "/a/%2E%2e/b", "/a/.%2e/b", "/x?u=https://evil.test", "/a b", "/a\\b", "/a#b", "/a\r\nHost: x"] {
            assert!(validate_external_path(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn external_urls() {
        let u = build_external_url("sec-data", "/api/xbrl/frames/x.json", None).unwrap();
        assert_eq!(u.as_str(), "https://data.sec.gov/api/xbrl/frames/x.json");
        assert!(build_external_url("nope", "/x", None).is_err());
        assert!(build_external_url("sec-www", "/x/../y", None).is_err());
        // "//evil.test" stays a path under the fixed host.
        let u = build_external_url("nasdaqtrader", "//evil.test/x", None).unwrap();
        assert_eq!(u.host_str(), Some("www.nasdaqtrader.com"));
    }

    #[test]
    fn twelvedata_key_is_ours() {
        assert!(build_external_url("twelvedata", "/quote?symbol=AAPL", None).is_err());
        let u = build_external_url("twelvedata", "/quote?symbol=AAPL&apikey=theirs&APIKEY=x", Some("ourkey")).unwrap();
        assert_eq!(u.as_str(), "https://api.twelvedata.com/quote?symbol=AAPL&apikey=ourkey");
        let u = build_external_url("twelvedata", "/price", Some("k")).unwrap();
        assert_eq!(u.as_str(), "https://api.twelvedata.com/price?apikey=k");
        // FRED key is injected as api_key and caller values are dropped.
        assert!(build_external_url("fred", "/fred/series/observations?series_id=CPIAUCSL", None).is_err());
        let u = build_external_url("fred", "/fred/series/observations?series_id=CPIAUCSL&api_key=theirs", Some("fk")).unwrap();
        assert_eq!(u.as_str(), "https://api.stlouisfed.org/fred/series/observations?series_id=CPIAUCSL&api_key=fk");
        // Other sources never get a key.
        let u = build_external_url("sec-data", "/x?a=1", Some("k")).unwrap();
        assert_eq!(u.as_str(), "https://data.sec.gov/x?a=1");
    }

    #[test]
    fn apikey_is_stripped_from_messages() {
        assert_eq!(strip_apikey("error sending request for url (https://api.twelvedata.com/q?a=1&apikey=SECRET&b=2)"), "error sending request for url (https://api.twelvedata.com/q?a=1&apikey=***&b=2)");
        assert_eq!(strip_apikey("x ApiKey=SECRET"), "x apikey=***");
        assert_eq!(strip_apikey("https://api.stlouisfed.org/x?api_key=MYFRED&file_type=json"), "https://api.stlouisfed.org/x?api_key=***&file_type=json");
        assert_eq!(strip_apikey("nothing here"), "nothing here");
    }

    #[test]
    fn token_email_and_user_agent() {
        assert!(valid_token("eyJhbGciOi.abc_def-ghi.sig"));
        assert!(!valid_token("a; b=c"));
        assert!(!valid_token(""));
        assert!(valid_email("jayden@example.com"));
        for bad in ["", "a@b", "a b@c.com", "@c.com", "a@b@c.com", "<a@b.com>"] {
            assert!(!valid_email(bad), "{bad}");
        }
        assert_eq!(sec_user_agent("a@b.com"), "Claudia Securities a@b.com");
    }

    #[test]
    fn signed_in_page_and_cookie() {
        let server = Url::parse("https://pm.example.com").unwrap();
        assert!(is_signed_in_url(&Url::parse("https://pm.example.com/desktop/signed-in").unwrap(), &server));
        assert!(!is_signed_in_url(&Url::parse("https://pm.example.com/other").unwrap(), &server));
        assert!(!is_signed_in_url(&Url::parse("https://evil.test/desktop/signed-in").unwrap(), &server));
        assert_eq!(pick_token([("a", "b"), ("CF_Authorization", "abc.def")]), Some("abc.def".into()));
        assert_eq!(pick_token([("CF_Authorization", "bad value")]), None);
    }

    #[test]
    #[ignore = "hits live cdn-api.cboe.com; run via verify:live or cargo test -- --ignored"]
    fn live_cboe_options_chain_via_reqwest() {
        let state = NativeState::load().expect("NativeState::load");
        for sym in ["NVDA", "SPY"] {
            let path = format!("/api/global/delayed_quotes/options/{sym}.json");
            let url = build_external_url("cboe", &path, None).expect("url");
            let req = apply_external_headers(state.external_client.get(url), "cboe", None).expect("headers");
            let resp = tauri::async_runtime::block_on(async {
                let res = req.send().await.expect("cboe request failed");
                read_response(res).await.expect("read_response failed")
            });
            assert_eq!(resp.status, 200, "unexpected HTTP status for {sym}: {}", resp.status);
            let parsed: serde_json::Value = serde_json::from_str(&resp.body).expect("invalid JSON from cboe");
            let opts = parsed["data"]["options"].as_array().expect("missing data.options");
            assert!(opts.len() > 100, "expected >100 options for {sym}, got {}", opts.len());
        }
    }

    #[test]
    #[ignore = "hits live query2.finance.yahoo.com; run via verify:live or cargo test -- --ignored"]
    fn live_yahoo_api_via_reqwest() {
        let state = NativeState::load().expect("NativeState::load");
        let resp = tauri::async_runtime::block_on(async {
            yahoo_external_get(
                &state,
                "/v10/finance/quoteSummary/NVDA?modules=earningsHistory,earningsTrend,institutionOwnership,defaultKeyStatistics,calendarEvents",
            )
            .await
            .expect("yahoo quoteSummary failed")
        });
        assert_eq!(resp.status, 200, "unexpected HTTP status from Yahoo: {}", resp.status);
        let parsed: serde_json::Value = serde_json::from_str(&resp.body).expect("invalid JSON from Yahoo");
        let r = &parsed["quoteSummary"]["result"][0];
        assert!(r["earningsHistory"]["history"].as_array().is_some_and(|a| !a.is_empty()), "missing earningsHistory");
        assert!(r["institutionOwnership"]["ownershipList"].as_array().is_some_and(|a| !a.is_empty()), "missing institutionOwnership");
        assert!(r["defaultKeyStatistics"]["shortRatio"]["raw"].is_number(), "missing shortRatio");
    }

    #[test]
    #[ignore = "hits live api.nasdaq.com; Akamai tarpits non-browser JA4 TLS fingerprints"]
    fn live_nasdaq_api_via_reqwest() {
        let state = NativeState::load().expect("NativeState::load");
        for path in [
            "/api/company/NVDA/earnings-surprise",
            "/api/analyst/NVDA/earnings-forecast",
            "/api/company/NVDA/institutional-holdings?limit=5&type=TOTAL&sortColumn=marketValue&sortOrder=DESC",
            "/api/quote/NVDA/short-interest?assetclass=stocks",
            "/api/calendar/earnings?date=2026-12-21",
        ] {
            let url = build_external_url("nasdaq-api", path, None).expect("url");
            let req = apply_external_headers(state.external_client.get(url), "nasdaq-api", None).expect("headers");
            let resp = tauri::async_runtime::block_on(async {
                let res = req.send().await.expect("nasdaq request failed");
                read_response(res).await.expect("read_response failed")
            });
            assert_eq!(resp.status, 200, "unexpected HTTP status for {path}: {}", resp.status);
            let parsed: serde_json::Value = serde_json::from_str(&resp.body).expect("invalid JSON from nasdaq");
            assert!(parsed.get("data").is_some(), "missing data key for {path}");
        }
    }
}

