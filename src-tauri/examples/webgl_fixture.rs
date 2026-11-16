// SPDX-License-Identifier: GPL-3.0-or-later
use std::time::Duration;
use tauri::{WebviewUrl, WebviewWindowBuilder};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    tauri::Builder::default()
        .setup(|app| {
            let window = WebviewWindowBuilder::new(
                app,
                "webgl-test",
                WebviewUrl::App("webgl-test.html".into()),
            )
            .title("WebGL & Canvas Test")
            .inner_size(400.0, 300.0)
            .on_document_title_changed(|_window, title| {
                if title.starts_with("ACCEL_TEST:") {
                    println!("{title}");
                    if title.contains("webgl1=true") && title.contains("canvas2d=true") {
                        std::process::exit(0);
                    } else {
                        eprintln!("FAIL: Acceleration test reported failure: {title}");
                        std::process::exit(1);
                    }
                }
            })
            .build()?;

            #[cfg(target_os = "linux")]
            {
                use webkit2gtk::{SettingsExt, WebViewExt};
                window.with_webview(|webview| {
                    let inner = webview.inner();
                    if let Some(settings) = inner.settings() {
                        settings.set_enable_developer_extras(true);
                        settings.set_enable_webgl(true);
                        #[allow(deprecated)]
                        settings.set_enable_accelerated_2d_canvas(true);
                        settings.set_hardware_acceleration_policy(
                            webkit2gtk::HardwareAccelerationPolicy::Always,
                        );
                        settings.set_enable_write_console_messages_to_stdout(true);
                    }
                })?;
            }

            // Timeout watchdog
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(10));
                eprintln!("FAIL: Acceleration test timed out after 10s");
                std::process::exit(2);
            });

            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}
