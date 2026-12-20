fn main() {
    // Every app command needs an explicit permission (allow-<name>), granted only to the app's own
    // local windows in capabilities/. A remote page, such as the sign-in window, can call none of them.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "server_request",
            "external_get",
            "external_status",
            "set_contact_email",
            "sign_in",
            "sign_out",
            "open_url",
            "open_popout_window",
            "get_settings",
            "save_settings",
            "set_twelve_data_key",
            "clear_twelve_data_key",
            "set_fred_key",
            "clear_fred_key",
        ])),
    )
    .expect("failed to run tauri-build");
}
