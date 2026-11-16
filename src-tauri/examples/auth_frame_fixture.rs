// SPDX-License-Identifier: GPL-3.0-or-later
#[path = "../src/navigation.rs"]
mod navigation;
use tauri::{webview::NewWindowResponse, WebviewUrl, WebviewWindowBuilder};
#[tauri::command]
fn fixture_sentinel() {
    eprintln!("AUTH_PRIVILEGED_COMMAND_EXECUTED");
}
fn main() {
    std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    let port: u16 = std::env::args().nth(1).unwrap().parse().unwrap();
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![fixture_sentinel])
        .setup(move |app| {
            let window = WebviewWindowBuilder::new(
                app,
                "auth-fixture",
                WebviewUrl::External(format!("http://127.0.0.1:{port}/").parse()?),
            )
            .on_navigation(move |url| {
                url.scheme() == "http"
                    && matches!(url.host_str(), Some("127.0.0.1" | "localhost"))
                    && url.port() == Some(port)
            })
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .build()?;
            navigation::install_main_frame_guard(&window, move |url| {
                url.scheme() == "http"
                    && url.host_str() == Some("127.0.0.1")
                    && url.port() == Some(port)
            })?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .unwrap();
}
