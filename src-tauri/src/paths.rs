// SPDX-License-Identifier: GPL-3.0-or-later
use std::path::{Path, PathBuf};
use tauri::Manager;

/// Finds the root of the Vesktop repository, searching relatively from
/// the current working directory, executable location, or compile-time manifest.
pub fn find_project_root() -> PathBuf {
    // 1. Current working directory
    if let Ok(cwd) = std::env::current_dir() {
        if cwd.join("scripts/tauri/build-renderer.mts").exists() {
            return cwd;
        }
    }
    // 2. Ancestor directories of the running executable
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent();
        while let Some(dir) = cur {
            if dir.join("scripts/tauri/build-renderer.mts").exists() {
                return dir.to_path_buf();
            }
            cur = dir.parent();
        }
    }
    // 3. Fallback to compile-time manifest dir parent
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Finds the src-tauri manifest directory relatively.
pub fn find_manifest_dir() -> PathBuf {
    if let Ok(cwd) = std::env::current_dir() {
        if cwd.join("media-sidecar").exists() {
            return cwd;
        }
        if cwd.join("src-tauri/media-sidecar").exists() {
            return cwd.join("src-tauri");
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent();
        while let Some(dir) = cur {
            if dir.join("media-sidecar").exists() {
                return dir.to_path_buf();
            }
            if dir.join("src-tauri/media-sidecar").exists() {
                return dir.join("src-tauri");
            }
            cur = dir.parent();
        }
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

/// Safely resolves the application configuration directory, falling back to
/// a temporary directory if the default path cannot be created or is read-only.
#[allow(dead_code)]
pub fn resolve_config_dir(app: &tauri::App) -> PathBuf {
    if let Ok(dir) = app.path().app_config_dir() {
        if std::fs::create_dir_all(&dir).is_ok() {
            return dir;
        }
    }
    let fallback = std::env::temp_dir().join("vesktop-migration-config");
    let _ = std::fs::create_dir_all(&fallback);
    fallback
}

/// Safely resolves the webview data directory, falling back to
/// a temporary directory if the default path cannot be created or is read-only.
#[allow(dead_code)]
pub fn resolve_webview_data_dir(app: &tauri::App) -> PathBuf {
    if let Ok(data_dir) = app.path().app_data_dir() {
        let dir = data_dir.join("discord-webview");
        if std::fs::create_dir_all(&dir).is_ok() {
            return dir;
        }
    }
    let fallback = std::env::temp_dir().join("vesktop-migration-webview");
    let _ = std::fs::create_dir_all(&fallback);
    fallback
}
