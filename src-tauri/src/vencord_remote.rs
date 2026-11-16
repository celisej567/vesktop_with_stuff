// SPDX-License-Identifier: GPL-3.0-or-later
// Experimental remote mode with bounded Tauri IPC commands for settings and
// window management. No blanket native access.
use crate::{navigation, vencord_snapshot, vesktop_host};
use serde_json::{json, Value};
use std::{path::Path, process::Command, time::Duration};
use tauri::{webview::NewWindowResponse, Manager, WebviewUrl, WebviewWindowBuilder};

fn safe_status(title: &str) -> Option<String> {
    let suffix = title.strip_prefix("Vencord migration: ")?;
    if suffix.starts_with("initialization failed") {
        return Some("Vencord migration: initialization failed".into());
    }
    let mut fields = Vec::new();
    for field in suffix.split("; ") {
        let (key, value) = field.split_once('=')?;
        let valid = match key {
            "facade" | "renderer" | "React" | "styles" | "Settings" | "Vesktop" | "menu" => {
                matches!(value, "true" | "false")
            }
            "started" => value.parse::<u32>().is_ok_and(|count| count <= 10000),
            _ => false,
        };
        if !valid {
            return None;
        }
        fields.push(format!("{key}={value}"));
    }
    if fields.is_empty() {
        None
    } else {
        Some(format!("Vencord migration: {}", fields.join("; ")))
    }
}

pub const CHROME_USER_AGENT: &str =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

pub fn run(directory: &Path) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        // WebKitGTK DMA-BUF renderer causes black video frames, video flicker
        // on scroll, and UI SVG clip-path artifacts on NVIDIA GPUs and Wayland sessions.
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    let snapshot = vencord_snapshot::load(directory)?;
    let root = crate::paths::find_project_root();
    let built = Command::new("node")
        .arg(root.join("scripts/tauri/build-vencord-facade.mjs"))
        .arg(directory)
        .arg("-")
        .output()?;
    if !built.status.success() {
        return Err("browser facade build failed".into());
    }
    let factory = String::from_utf8(built.stdout)?;
    let app_build = Command::new("node")
        .args(["--import", "tsx"])
        .arg(root.join("scripts/tauri/build-renderer.mts"))
        .current_dir(root)
        .output()?;
    if !app_build.status.success() {
        return Err("Vesktop renderer build failed".into());
    }
    let app_bundle: Value = serde_json::from_slice(&app_build.stdout)?;
    let app_js = app_bundle["js"].as_str().ok_or("missing app renderer JS")?;
    let app_css = app_bundle["css"]
        .as_str()
        .ok_or("missing app renderer CSS")?;

    let plugins: Value = serde_json::from_str(include_str!("../vencord-plugin-methods.json"))?;
    let bootstrap = json!({"rendererCss":snapshot.renderer_css,"pluginMethods":plugins,"versions":{"tauri":"2"},"appVersion":"1.6.7 (Tauri experimental)","appDefaults":app_bundle["defaults"],"appRendererCss":app_css});
    let encoded = serde_json::to_string(&serde_json::to_string(&bootstrap)?)?;
    let script = format!(
        r#"
{}
if (window === window.top && location.protocol === 'https:' && ['discord.com','canary.discord.com','ptb.discord.com'].includes(location.hostname) && !globalThis.VencordNative) {{
    let stage = 'host';
    try {{
        {}(JSON.parse({}));
        {}(({}),JSON.parse({}));
        stage = 'vencord';
        {}
        globalThis.Vencord = Vencord;
        stage = 'vesktop';
        {}
        globalThis.Vesktop = Vesktop;
        const report = () => {{
            document.title = 'Vencord migration: facade=' + Boolean(globalThis.VencordNative) + '; renderer=' + Boolean(globalThis.Vencord?.Plugins) + '; React=' + Boolean(globalThis.Vencord?.Webpack?.Common?.React) + '; styles=' + Boolean(document.querySelector('vencord-root')) + '; Settings=' + Boolean(globalThis.Vencord?.Plugins?.plugins?.Settings?.started) + '; Vesktop=' + Boolean(globalThis.Vesktop?.Settings) + '; menu=' + Boolean(globalThis.Vencord?.Plugins?.plugins?.Settings?.customEntries?.some(entry=>entry.key==='vesktop')) + '; started=' + Object.values(globalThis.Vencord?.Plugins?.plugins || {{}}).filter(plugin => plugin.started).length;
        }};
        setTimeout(report,8000);
        globalThis.Vencord?.Webpack?.onceReady?.then(() => setTimeout(report,1000));
    }} catch (error) {{ document.addEventListener('DOMContentLoaded',()=>{{document.title='Vencord migration: initialization failed at '+stage+'; '+error.name;}},{{once:true}}); }}
}}
"#,
        include_str!("../ui/telemetry-logger.js"),
        include_str!("../ui/vesktop-remote-transport.js"),
        encoded,
        include_str!("../ui/vencord-remote-transport.js"),
        factory,
        encoded,
        snapshot.renderer_js,
        app_js
    );
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            vesktop_host::app_get_version,
            vesktop_host::app_get_enable_hardware_acceleration,
            vesktop_host::app_supports_windows_transparency,
            vesktop_host::app_get_runtime_capabilities,
            vesktop_host::app_is_outdated,
            vesktop_host::app_set_badge_count,
            vesktop_host::settings_get,
            vesktop_host::settings_set,
            vesktop_host::win_focus,
            vesktop_host::win_close,
            vesktop_host::win_minimize,
            vesktop_host::win_maximize,
            vesktop_host::vencord_settings_get,
            vesktop_host::vencord_settings_set,
            vesktop_host::vencord_quick_css_get,
            vesktop_host::vencord_quick_css_set,
            vesktop_host::vencord_themes_list,
            vesktop_host::vencord_theme_get,
            vesktop_host::spellcheck_get_available_languages,
            vesktop_host::autostart_is_enabled,
            vesktop_host::autostart_enable,
            vesktop_host::autostart_disable,
            vesktop_host::voice_get_engines,
            vesktop_host::clipboard_copy_image,
        ])
        .setup(move |app| {
            let config_dir = crate::paths::resolve_config_dir(app);
            let state = vesktop_host::AppState::new(config_dir)
                .map_err(std::io::Error::other)?;
            app.manage(state);
            let data_dir = crate::paths::resolve_webview_data_dir(app);
            let window = WebviewWindowBuilder::new(
                app,
                "discord-vencord",
                WebviewUrl::External("https://discord.com/app".parse()?),
            )
            .title("Vesktop Tauri — Vencord experimental")
            .inner_size(1100.0, 720.0)
            .user_agent(CHROME_USER_AGENT)
            .data_directory(data_dir.clone())
            .initialization_script(&script)
            .on_navigation(|url| {
                if !url.as_str().starts_with("data:") && !url.as_str().starts_with("about:") {
                    eprintln!("[NAV ALLOW] {url}");
                }
                true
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
            })
            .on_document_title_changed(|_, title| {
                if let Some(status) = safe_status(&title) {
                    eprintln!("{status}");
                }
            })
            .build()?;
            #[cfg(target_os = "linux")]
            {
                use webkit2gtk::{
                    CookieAcceptPolicy, CookieManagerExt, CookiePersistentStorage,
                    PermissionRequestExt, SettingsExt, URIRequestExt, WebContextExt,
                    WebResourceExt, WebViewExt, WebsiteDataManagerExt,
                };
                let cookie_path = data_dir.join("cookies.sqlite");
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
                        settings.set_hardware_acceleration_policy(webkit2gtk::HardwareAccelerationPolicy::Always);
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
                            if let Some(path_str) = cookie_path.to_str() {
                                cookie_manager.set_persistent_storage(
                                    path_str,
                                    CookiePersistentStorage::Sqlite,
                                );
                            }
                        }
                        if let Some(website_data_manager) = context.website_data_manager() {
                            website_data_manager.set_itp_enabled(false);
                        }
                    }
                })?;
            }
            navigation::install_main_frame_guard(&window, navigation::is_discord_navigation)?;
            if let Ok(seconds) = std::env::var("VESKTOP_NATIVE_TEST_SECONDS") {
                let seconds: u64 = seconds.parse()?;
                if seconds == 0 || seconds > 60 {
                    return Err("invalid test duration".into());
                }
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(seconds));
                    handle.exit(0);
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn status_log_accepts_only_boolean_and_counter_fields() {
        assert!(
            safe_status("Vencord migration: facade=true; Vesktop=true; menu=true; started=2")
                .is_some()
        );
        assert!(safe_status("private message title").is_none());
        assert!(safe_status("Vencord migration: private=secret").is_none());
        assert!(safe_status("Vencord migration: renderer=private title").is_none());
        assert!(safe_status("Vencord migration: started=999999999").is_none());
    }
    #[test]
    fn initialization_error_details_are_not_logged() {
        assert_eq!(
            safe_status("Vencord migration: initialization failed at host; private error").unwrap(),
            "Vencord migration: initialization failed"
        );
    }
}
