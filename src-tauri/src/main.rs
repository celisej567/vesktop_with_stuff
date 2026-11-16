// SPDX-License-Identifier: GPL-3.0-or-later
mod native_media;
mod navigation;
pub mod paths;
mod probe_logger;
mod vencord_local;
mod vencord_remote;
mod vencord_snapshot;
mod vencord_store;
mod vesktop_host;

use tauri::{webview::NewWindowResponse, WebviewUrl, WebviewWindowBuilder};

fn main() {
    probe_logger::init();
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(index) = args.iter().position(|arg| arg == "--check-vencord") {
        let result = args
            .get(index + 1)
            .ok_or_else(|| "--check-vencord requires a directory".to_string())
            .and_then(|path| vencord_snapshot::load(std::path::Path::new(path)));
        match result {
            Ok(snapshot) => println!("Reviewed Vencord snapshot verified: renderer {} bytes, CSS {} bytes; host facade integration pending", snapshot.renderer_js.len(), snapshot.renderer_css.len()),
            Err(error) => { eprintln!("{error}"); std::process::exit(2); }
        }
        return;
    }
    if let Some(index) = args.iter().position(|arg| arg == "--vencord-test") {
        let directory = args
            .get(index + 1)
            .expect("--vencord-test requires a directory");
        vencord_local::run(std::path::Path::new(directory))
            .expect("Vencord local host diagnostic failed");
        return;
    }
    if let Some(index) = args.iter().position(|arg| arg == "--discord-vencord") {
        let directory = args
            .get(index + 1)
            .expect("--discord-vencord requires a directory");
        vencord_remote::run(std::path::Path::new(directory)).expect("Vencord remote mode failed");
        return;
    }
    if args.iter().any(|arg| arg == "--check-acceleration") {
        let auto_exit = std::env::var("VESKTOP_ACCEL_AUTO_EXIT").is_ok()
            || args.iter().any(|arg| arg == "--auto-exit");
        let app = tauri::Builder::default()
            .setup(move |app| {
                let window = WebviewWindowBuilder::new(
                    app,
                    "accel-check",
                    WebviewUrl::App("webgl-test.html".into()),
                )
                .title("3D WebGL Acceleration Viewer")
                .inner_size(720.0, 520.0)
                .on_document_title_changed(move |_window, title| {
                    if title.starts_with("ACCEL_TEST:") {
                        println!("{title}");
                        if auto_exit {
                            std::process::exit(if title.contains("ok") || title.contains("true") {
                                0
                            } else {
                                1
                            });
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

                if auto_exit {
                    std::thread::spawn(|| {
                        std::thread::sleep(std::time::Duration::from_secs(10));
                        eprintln!("FAIL: Acceleration test timed out");
                        std::process::exit(2);
                    });
                }
                Ok(())
            })
            .build(tauri::generate_context!())
            .expect("failed to build acceleration check");
        app.run(|_, _| {});
        return;
    }
    // Wayland compositor can reject DMA-BUF frames without the required explicit sync acquire point.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }

    if std::env::args().skip(1).any(|arg| arg == "--native-test") {
        native_media::run().expect("native video diagnostic failed");
        return;
    }

    // The remote shell is intentionally opt-in until it reaches parity. No
    // credentials or Electron profile are imported into this application.
    let discord_mode = std::env::args().skip(1).any(|arg| arg == "--discord");
    tauri::Builder::default()
        .setup(move |app| {
            let (title, url) = if discord_mode {
                (
                    "Vesktop Tauri — experimental",
                    WebviewUrl::External("https://discord.com/app".parse()?),
                )
            } else {
                (
                    "Vesktop Compatibility Probe",
                    WebviewUrl::App("index.html".into()),
                )
            };
            let mut builder = WebviewWindowBuilder::new(app, "main", url)
                .title(title)
                .inner_size(800.0, 600.0)
                .on_navigation(move |url| {
                    if discord_mode {
                        if !url.as_str().starts_with("data:") && !url.as_str().starts_with("about:") {
                            eprintln!("[NAV ALLOW] {url}");
                        }
                        true
                    } else {
                        // Local assets use Tauri's application URL on Linux.
                        url.scheme() == "tauri" && url.host_str() == Some("localhost")
                    }
                })
                .on_new_window(|url, _| {
                    let scheme = url.scheme();
                    if matches!(scheme, "http" | "https" | "mailto" | "spotify" | "steam") {
                        eprintln!("[OPEN EXTERNAL] {url}");
                        navigation::open_in_external_browser(url.as_str());
                    } else {
                        eprintln!("[NEW WINDOW BLOCKED] {url}");
                    }
                    NewWindowResponse::Deny
                });
            let mut discord_data_dir = None;
            if discord_mode {
                let init_js = format!(
                    r#"
{}
"#,
                    include_str!("../ui/telemetry-logger.js")
                );
                builder = builder
                    .user_agent(vencord_remote::CHROME_USER_AGENT)
                    .initialization_script(&init_js);
                let dir = paths::resolve_webview_data_dir(app);
                discord_data_dir = Some(dir.clone());
                builder = builder.data_directory(dir);
            }
            let window = builder.build()?;
            if discord_mode {
                #[cfg(target_os = "linux")]
                {
                    use webkit2gtk::{
                        CookieAcceptPolicy, CookieManagerExt, CookiePersistentStorage,
                        PermissionRequestExt, SettingsExt, URIRequestExt, WebContextExt,
                        WebResourceExt, WebViewExt, WebsiteDataManagerExt,
                    };
                    let cookie_path = discord_data_dir.map(|dir| dir.join("cookies.sqlite"));
                    window.with_webview(move |webview| {
                        let inner = webview.inner();
                        inner.connect_permission_request(|_, req| {
                            req.allow();
                            true
                        });
                        let verbose_net = std::env::var("VESKTOP_VERBOSE_NET").is_ok();
                        inner.connect_resource_load_started(move |_, resource, request| {
                            if let Some(uri) = request.uri() {
                                if !uri.starts_with("data:") && !uri.starts_with("blob:") {
                                    let is_ext = !uri.contains("discord.com")
                                        && !uri.contains("discordapp.com")
                                        && !uri.contains("discordapp.net")
                                        && !uri.contains("discord.gg")
                                        && !uri.contains("hcaptcha.com")
                                        && !uri.contains("hcaptcha.net")
                                        && !uri.contains("cloudflare.com");
                                    if is_ext {
                                        eprintln!("[NET EXTERNAL] {uri}");
                                    } else if verbose_net {
                                        eprintln!("[NET REQ] {uri}");
                                    }
                                }
                            }
                            resource.connect_failed(|res, err| {
                                eprintln!("[NET FAIL] {} ({})", res.uri().unwrap_or_default(), err);
                            });
                        });
                        if let Some(settings) = inner.settings() {
                            settings.set_enable_developer_extras(true);
                            settings.set_enable_webgl(true);
                            #[allow(deprecated)]
                            settings.set_enable_accelerated_2d_canvas(true);
                            settings.set_hardware_acceleration_policy(
                                webkit2gtk::HardwareAccelerationPolicy::Always,
                            );
                            settings.set_enable_write_console_messages_to_stdout(true);
                            settings.set_enable_html5_local_storage(true);
                            settings.set_enable_html5_database(true);
                            settings.set_enable_webrtc(true);
                            settings.set_enable_media_stream(true);
                            settings.set_enable_mediasource(true);
                            settings.set_enable_encrypted_media(true);
                            settings.set_media_playback_requires_user_gesture(false);
                            settings.set_media_playback_allows_inline(true);
                        }
                        if let Some(context) = inner.context() {
                            if let Some(cookie_manager) = context.cookie_manager() {
                                cookie_manager.set_accept_policy(CookieAcceptPolicy::Always);
                                if let Some(ref path) = cookie_path {
                                    if let Some(path_str) = path.to_str() {
                                        cookie_manager.set_persistent_storage(
                                            path_str,
                                            CookiePersistentStorage::Sqlite,
                                        );
                                    }
                                }
                            }
                            if let Some(website_data_manager) = context.website_data_manager() {
                                website_data_manager.set_itp_enabled(false);
                            }
                        }
                    })?;
                }
                navigation::install_main_frame_guard(&window, navigation::is_discord_navigation)?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to start the Tauri compatibility probe");
}
