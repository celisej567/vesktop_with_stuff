// SPDX-License-Identifier: GPL-3.0-or-later
// Local-only WebKit policy fixture. This executable is not shipped as the app.
use tauri::{webview::NewWindowResponse, WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
fn fixture_sentinel() -> &'static str {
    eprintln!("FIXTURE_COMMAND_EXECUTED");
    "fixture sentinel"
}

fn main() {
    #[cfg(target_os = "linux")]
    std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    let port: u16 = std::env::args()
        .nth(1)
        .expect("fixture port")
        .parse()
        .unwrap();
    let start = format!("http://127.0.0.1:{port}/start").parse().unwrap();
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![fixture_sentinel])
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "fixture", WebviewUrl::External(start))
                .on_navigation(move |url| {
                    let allowed = url.scheme() == "http"
                        && url.host_str() == Some("127.0.0.1")
                        && url.port() == Some(port);
                    eprintln!(
                        "FIXTURE_NAV {} {}",
                        if allowed { "allow" } else { "deny" },
                        url
                    );
                    allowed
                })
                .on_new_window(|_, _| {
                    eprintln!("FIXTURE_POPUP_DENIED");
                    NewWindowResponse::Deny
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("fixture failed");
}
