// SPDX-License-Identifier: GPL-3.0-or-later
// Local-only video fixture; never registers application commands.
use tauri::{webview::NewWindowResponse, WebviewUrl, WebviewWindowBuilder};

fn main() {
    #[cfg(target_os = "linux")]
    std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    let mut args = std::env::args().skip(1);
    let port: u16 = args.next().expect("fixture port").parse().unwrap();
    let token = args.next().expect("fixture token");
    assert!(token
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
    let path = format!("/{token}/");
    let url = format!("http://127.0.0.1:{port}{path}").parse().unwrap();
    tauri::Builder::default()
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "video-fixture", WebviewUrl::External(url))
                .title("Vesktop — проверка видеопотока")
                .inner_size(1100.0, 650.0)
                .on_navigation(move |url| {
                    url.scheme() == "http"
                        && url.host_str() == Some("127.0.0.1")
                        && url.port() == Some(port)
                        && url.path().starts_with(&path)
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to start video fixture");
}
