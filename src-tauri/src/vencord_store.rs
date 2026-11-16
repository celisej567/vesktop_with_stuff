// SPDX-License-Identifier: GPL-3.0-or-later
use serde_json::Value;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const SETTINGS_LIMIT: usize = 256 * 1024;
const CSS_LIMIT: usize = 512 * 1024;
static TEMP_ID: AtomicU64 = AtomicU64::new(0);

pub struct HostStore {
    root: PathBuf,
}

impl HostStore {
    pub fn new(root: PathBuf) -> Result<Self, String> {
        if let Err(e) = fs::create_dir_all(&root) {
            if e.kind() == std::io::ErrorKind::ReadOnlyFilesystem {
                let fallback = std::env::temp_dir().join("vencord-store");
                let _ = fs::create_dir_all(&fallback);
                return Ok(Self { root: fallback });
            }
            return Err("failed to create store".to_string());
        }
        Ok(Self { root })
    }

    pub fn settings(&self) -> Result<Value, String> {
        let Some(bytes) = read_file(&self.root.join("settings.json"), SETTINGS_LIMIT)? else {
            return Ok(serde_json::json!({}));
        };
        let value: Value =
            serde_json::from_slice(&bytes).map_err(|_| "invalid settings".to_string())?;
        if !value.is_object() {
            return Err("invalid settings".to_string());
        }
        Ok(value)
    }

    pub fn set_settings(&self, value: &Value) -> Result<(), String> {
        if !value.is_object() {
            return Err("settings must be an object".to_string());
        }
        let bytes = serde_json::to_vec(value).map_err(|_| "invalid settings".to_string())?;
        write_file(&self.root, "settings.json", &bytes, SETTINGS_LIMIT)
    }

    pub fn quick_css(&self) -> Result<String, String> {
        match read_file(&self.root.join("quickCss.css"), CSS_LIMIT)? {
            Some(bytes) => String::from_utf8(bytes).map_err(|_| "invalid CSS".to_string()),
            None => Ok(String::new()),
        }
    }

    pub fn set_quick_css(&self, css: &str) -> Result<(), String> {
        write_file(&self.root, "quickCss.css", css.as_bytes(), CSS_LIMIT)
    }

    pub fn themes(&self) -> Result<Vec<String>, String> {
        let dir = self.root.join("themes");
        match fs::symlink_metadata(&dir) {
            Ok(meta) if meta.file_type().is_dir() => {}
            Ok(_) => return Err("invalid themes directory".to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(_) => return Err("failed to read themes".to_string()),
        }
        let entries = fs::read_dir(dir).map_err(|_| "failed to read themes".to_string())?;
        let mut names = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|_| "failed to read themes".to_string())?;
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if safe_theme_name(&name)
                && entry
                    .file_type()
                    .map_err(|_| "failed to read themes".to_string())?
                    .is_file()
            {
                names.push(name);
            }
        }
        names.sort();
        Ok(names)
    }

    pub fn theme(&self, name: &str) -> Result<String, String> {
        if !safe_theme_name(name) {
            return Err("invalid theme name".to_string());
        }
        let dir = self.root.join("themes");
        let meta = fs::symlink_metadata(&dir).map_err(|_| "theme unavailable".to_string())?;
        if !meta.file_type().is_dir() {
            return Err("theme unavailable".to_string());
        }
        let path = dir.join(name);
        let meta = fs::symlink_metadata(&path).map_err(|_| "theme unavailable".to_string())?;
        if !meta.file_type().is_file() {
            return Err("theme unavailable".to_string());
        }
        let bytes = read_file(&path, CSS_LIMIT)?.ok_or_else(|| "theme unavailable".to_string())?;
        String::from_utf8(bytes).map_err(|_| "invalid CSS".to_string())
    }
}

fn safe_theme_name(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".css") else {
        return false;
    };
    !stem.is_empty()
        && stem != "."
        && stem != ".."
        && !name.contains(['/', '\\', '\0'])
        && !name.chars().any(char::is_control)
}

fn read_file(path: &Path, limit: usize) -> Result<Option<Vec<u8>>, String> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("failed to read store".to_string()),
    };
    let mut bytes = Vec::new();
    file.take((limit + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "failed to read store".to_string())?;
    if bytes.len() > limit {
        return Err("store content exceeds size limit".to_string());
    }
    Ok(Some(bytes))
}

fn write_file(root: &Path, name: &str, bytes: &[u8], limit: usize) -> Result<(), String> {
    if bytes.len() > limit {
        return Err("store content exceeds size limit".to_string());
    }
    for _ in 0..100 {
        let id = TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let temp = root.join(format!(".vencord-{}-{id}.tmp", std::process::id()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = match options.open(&temp) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("failed to write store".to_string()),
        };
        let result = file
            .write_all(bytes)
            .and_then(|_| file.sync_all())
            .and_then(|_| {
                drop(file);
                fs::rename(&temp, root.join(name))
            });
        if result.is_err() {
            let _ = fs::remove_file(&temp);
            return Err("failed to write store".to_string());
        }
        return Ok(());
    }
    Err("failed to create temporary file".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct TestDir(PathBuf);
    impl TestDir {
        fn new() -> Self {
            for _ in 0..100 {
                let path = std::env::temp_dir().join(format!(
                    "vencord-store-test-{}-{}",
                    std::process::id(),
                    TEMP_ID.fetch_add(1, Ordering::Relaxed)
                ));
                match fs::create_dir(&path) {
                    Ok(()) => return Self(path),
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(e) => panic!("cannot create test directory: {e}"),
                }
            }
            panic!("cannot allocate test directory")
        }
        fn store(&self) -> HostStore {
            HostStore::new(self.0.clone()).unwrap()
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn defaults_and_persistence() {
        let dir = TestDir::new();
        let store = dir.store();
        assert_eq!(store.settings().unwrap(), json!({}));
        assert_eq!(store.quick_css().unwrap(), "");
        assert!(store.themes().unwrap().is_empty());
        store.set_settings(&json!({"enabled": true})).unwrap();
        store.set_quick_css("body {} ").unwrap();
        fs::create_dir(dir.0.join("themes")).unwrap();
        fs::write(dir.0.join("themes/a.css"), "a{}").unwrap();
        let reopened = dir.store();
        assert_eq!(reopened.settings().unwrap(), json!({"enabled": true}));
        assert_eq!(reopened.quick_css().unwrap(), "body {} ");
        assert_eq!(reopened.themes().unwrap(), vec!["a.css"]);
        assert_eq!(reopened.theme("a.css").unwrap(), "a{}");
    }

    #[test]
    fn invalid_settings_are_preserved() {
        let dir = TestDir::new();
        let store = dir.store();
        assert!(store.set_settings(&json!([])).is_err());
        fs::write(dir.0.join("settings.json"), "{private").unwrap();
        let error = store.settings().unwrap_err();
        assert!(!error.contains("private"));
        assert_eq!(fs::read(dir.0.join("settings.json")).unwrap(), b"{private");
        fs::write(dir.0.join("settings.json"), "[]").unwrap();
        assert!(store.settings().is_err());
    }

    #[test]
    fn size_limits_apply_to_reads_and_writes() {
        let dir = TestDir::new();
        let store = dir.store();
        assert!(store
            .set_settings(&json!({"x": "x".repeat(SETTINGS_LIMIT)}))
            .is_err());
        assert!(store.set_quick_css(&"x".repeat(CSS_LIMIT + 1)).is_err());
        store.set_quick_css(&"x".repeat(CSS_LIMIT)).unwrap();
        assert_eq!(store.quick_css().unwrap().len(), CSS_LIMIT);
        fs::write(dir.0.join("settings.json"), vec![b' '; SETTINGS_LIMIT + 1]).unwrap();
        assert!(store.settings().is_err());
        fs::write(dir.0.join("quickCss.css"), vec![b'x'; CSS_LIMIT + 1]).unwrap();
        assert!(store.quick_css().is_err());
        fs::create_dir(dir.0.join("themes")).unwrap();
        fs::write(dir.0.join("themes/big.css"), vec![b'x'; CSS_LIMIT + 1]).unwrap();
        assert!(store.theme("big.css").is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn rejects_unsafe_and_symlink_themes() {
        use std::os::unix::fs::symlink;
        let dir = TestDir::new();
        let store = dir.store();
        fs::create_dir(dir.0.join("themes")).unwrap();
        fs::write(dir.0.join("secret.css"), "secret").unwrap();
        symlink(dir.0.join("secret.css"), dir.0.join("themes/link.css")).unwrap();
        for name in [
            "../secret.css",
            "a/../secret.css",
            "a\\b.css",
            ".css",
            "link.css",
        ] {
            assert!(store.theme(name).is_err(), "{name}");
        }
        assert!(store.themes().unwrap().is_empty());
        fs::remove_dir_all(dir.0.join("themes")).unwrap();
        symlink(&dir.0, dir.0.join("themes")).unwrap();
        assert!(store.themes().is_err());
        assert!(store.theme("secret.css").is_err());
    }
}
