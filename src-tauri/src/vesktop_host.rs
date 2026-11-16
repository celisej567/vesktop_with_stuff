// SPDX-License-Identifier: GPL-3.0-or-later
//! Typed Tauri commands that implement the VesktopNative contract.
//! Each command validates its arguments and restricts the caller to the
//! expected webview label. No blanket native access.

use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use crate::vencord_store::HostStore;

const APP_VERSION: &str = "1.6.7 (Tauri experimental)";
const SETTINGS_LIMIT: usize = 256 * 1024;

/// Application settings stored separately from Electron profile.
pub struct AppState {
    pub settings: Mutex<Value>,
    settings_path: PathBuf,
    pub vencord_store: Mutex<HostStore>,
}

impl AppState {
    pub fn new(config_dir: PathBuf) -> Result<Self, String> {
        let settings_path = config_dir.join("vesktop-settings.json");
        let settings = match fs::read(&settings_path) {
            Ok(bytes) => {
                let value: Value = serde_json::from_slice(&bytes)
                    .map_err(|_| "invalid settings file".to_string())?;
                if !value.is_object() {
                    return Err("settings must be an object".to_string());
                }
                value
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                serde_json::json!({})
            }
            Err(_) => return Err("failed to read settings".to_string()),
        };
        let vencord_store = HostStore::new(config_dir.join("vencord"))?;
        Ok(Self {
            settings: Mutex::new(settings),
            settings_path,
            vencord_store: Mutex::new(vencord_store),
        })
    }

    fn save_settings(&self, value: &Value) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(value)
            .map_err(|_| "serialization failed".to_string())?;
        if bytes.len() > SETTINGS_LIMIT {
            return Err("settings too large".to_string());
        }
        if let Some(parent) = self.settings_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        fs::write(&self.settings_path, &bytes)
            .map_err(|_| "failed to write settings".to_string())
    }
}

// --- App commands ---

#[tauri::command]
pub fn app_get_version() -> String {
    APP_VERSION.to_string()
}

#[tauri::command]
pub fn app_get_enable_hardware_acceleration(
    state: tauri::State<'_, AppState>,
) -> bool {
    state.settings.lock().map_or(true, |s| {
        s.get("hardwareAcceleration")
            .and_then(Value::as_bool)
            .unwrap_or(true)
    })
}

#[tauri::command]
pub fn app_supports_windows_transparency() -> bool {
    false // Linux-only target
}

#[tauri::command]
pub fn app_get_runtime_capabilities() -> Value {
    serde_json::json!({
        "experimental": true,
        "nativeMedia": false,
        "nativeOS": false,
    })
}

#[tauri::command]
pub async fn app_is_outdated() -> bool {
    false // Updater not yet implemented
}

#[tauri::command]
pub async fn app_set_badge_count(
    _app: tauri::AppHandle,
    count: i32,
) -> Result<(), String> {
    if count < 0 {
        return Err("invalid badge count".to_string());
    }
    // Linux badge support is DE-dependent; defer until packaging
    Ok(())
}

// --- Settings commands ---

#[tauri::command]
pub fn settings_get(
    state: tauri::State<'_, AppState>,
) -> Result<Value, String> {
    let guard = state.settings.lock()
        .map_err(|_| "state lock failed".to_string())?;
    Ok(guard.clone())
}

#[tauri::command]
pub async fn settings_set(
    state: tauri::State<'_, AppState>,
    settings: Value,
    _path: Option<String>,
) -> Result<(), String> {
    if !settings.is_object() {
        return Err("settings must be an object".to_string());
    }
    let encoded = serde_json::to_vec(&settings)
        .map_err(|_| "invalid settings".to_string())?;
    if encoded.len() > SETTINGS_LIMIT {
        return Err("settings too large".to_string());
    }
    let mut guard = state.settings.lock()
        .map_err(|_| "state lock failed".to_string())?;
    *guard = settings;
    state.save_settings(&guard)?;
    Ok(())
}

// --- Window commands ---

#[tauri::command]
pub async fn win_focus(window: tauri::WebviewWindow) -> Result<(), String> {
    window.set_focus().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn win_close(window: tauri::WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn win_minimize(window: tauri::WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn win_maximize(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.is_maximized().unwrap_or(false) {
        window.unmaximize().map_err(|e| e.to_string())
    } else {
        window.maximize().map_err(|e| e.to_string())
    }
}

// --- Vencord settings commands ---

#[tauri::command]
pub fn vencord_settings_get(
    state: tauri::State<'_, AppState>,
) -> Result<Value, String> {
    state.vencord_store.lock()
        .map_err(|_| "store lock failed".to_string())?
        .settings()
}

#[tauri::command]
pub async fn vencord_settings_set(
    state: tauri::State<'_, AppState>,
    value: Value,
) -> Result<(), String> {
    state.vencord_store.lock()
        .map_err(|_| "store lock failed".to_string())?
        .set_settings(&value)
}

#[tauri::command]
pub fn vencord_quick_css_get(
    state: tauri::State<'_, AppState>,
) -> Result<String, String> {
    state.vencord_store.lock()
        .map_err(|_| "store lock failed".to_string())?
        .quick_css()
}

#[tauri::command]
pub async fn vencord_quick_css_set(
    state: tauri::State<'_, AppState>,
    css: String,
) -> Result<(), String> {
    state.vencord_store.lock()
        .map_err(|_| "store lock failed".to_string())?
        .set_quick_css(&css)
}

#[tauri::command]
pub fn vencord_themes_list(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<String>, String> {
    state.vencord_store.lock()
        .map_err(|_| "store lock failed".to_string())?
        .themes()
}

#[tauri::command]
pub fn vencord_theme_get(
    state: tauri::State<'_, AppState>,
    name: String,
) -> Result<String, String> {
    state.vencord_store.lock()
        .map_err(|_| "store lock failed".to_string())?
        .theme(&name)
}

// --- Spellcheck stubs (WebKit handles this differently) ---

#[tauri::command]
pub fn spellcheck_get_available_languages() -> Vec<String> {
    Vec::new() // WebKit spellcheck is separate from Electron's
}

// --- Autostart ---

fn autostart_desktop_path() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("VESKTOP_AUTOSTART_DIR") {
        return Some(PathBuf::from(dir).join("vesktop.desktop"));
    }
    let config_dir = std::env::var("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|_| std::env::var("HOME").map(|h| PathBuf::from(h).join(".config")))
        .ok()?;
    Some(config_dir.join("autostart/vesktop.desktop"))
}

#[tauri::command]
pub fn autostart_is_enabled() -> bool {
    autostart_desktop_path().map_or(false, |p| p.is_file())
}

#[tauri::command]
pub fn autostart_enable() -> Result<(), String> {
    let path = autostart_desktop_path().ok_or("cannot determine autostart path")?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let exe = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .into_owned();
    let content = format!(
        "[Desktop Entry]\nType=Application\nName=Vesktop\nComment=Vesktop autostart\nExec=\"{}\"\nTerminal=false\nIcon=vesktop\n",
        exe
    );
    fs::write(&path, content).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn autostart_disable() -> Result<(), String> {
    let path = autostart_desktop_path().ok_or("cannot determine autostart path")?;
    if path.exists() {
        fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

// --- Voice stubs ---

#[tauri::command]
pub fn voice_get_engines() -> Value {
    serde_json::json!({
        "discord": null,
        "vesktop": null,
        "active": "webrtc"
    })
}

// --- Clipboard ---

#[tauri::command]
pub async fn clipboard_copy_image(
    _buf: Vec<u8>,
    _src: String,
) -> Result<(), String> {
    // TODO: implement via wl-copy or xclip
    Err("clipboard image copy not yet implemented".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn app_state_defaults() {
        let dir = std::env::temp_dir().join(format!(
            "vesktop-host-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        let state = AppState::new(dir.clone()).unwrap();
        assert_eq!(*state.settings.lock().unwrap(), json!({}));
        let new_settings = json!({"tray": true, "discordBranch": "stable"});
        *state.settings.lock().unwrap() = new_settings.clone();
        state.save_settings(&new_settings).unwrap();

        let reopened = AppState::new(dir.clone()).unwrap();
        assert_eq!(*reopened.settings.lock().unwrap(), new_settings);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_oversized_settings() {
        let dir = std::env::temp_dir().join(format!(
            "vesktop-host-size-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        let state = AppState::new(dir.clone()).unwrap();
        let big = json!({"x": "x".repeat(SETTINGS_LIMIT)});
        assert!(state.save_settings(&big).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn version_and_capabilities() {
        assert!(!app_get_version().is_empty());
        assert!(!app_supports_windows_transparency());
        let caps = app_get_runtime_capabilities();
        assert_eq!(caps["experimental"], true);
        assert_eq!(caps["nativeMedia"], false);
    }

    #[test]
    fn autostart_lifecycle() {
        let dir = std::env::temp_dir().join(format!("vesktop-autostart-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        std::env::set_var("VESKTOP_AUTOSTART_DIR", &dir);
        assert!(!autostart_is_enabled());
        assert!(autostart_enable().is_ok());
        assert!(autostart_is_enabled());
        let content = fs::read_to_string(dir.join("vesktop.desktop")).unwrap();
        assert!(content.contains("[Desktop Entry]"));
        assert!(content.contains("Name=Vesktop"));
        assert!(autostart_disable().is_ok());
        assert!(!autostart_is_enabled());
        std::env::remove_var("VESKTOP_AUTOSTART_DIR");
        let _ = fs::remove_dir_all(&dir);
    }
}
