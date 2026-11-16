// SPDX-License-Identifier: GPL-3.0-or-later
// Loading a reviewed snapshot never executes Electron main or preload code.
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::Path;

const LIMIT: usize = 8 * 1024 * 1024;
const FILES: [&str; 4] = [
    "vencordDesktopMain.js",
    "vencordDesktopPreload.js",
    "vencordDesktopRenderer.js",
    "vencordDesktopRenderer.css",
];
#[derive(Debug)]
pub struct VerifiedSnapshot {
    pub renderer_js: String,
    pub renderer_css: String,
}
fn checked_bytes(reader: impl Read, expected: &str) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    reader
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "could not read artifact")?;
    if bytes.len() > LIMIT {
        return Err("artifact exceeds size limit".into());
    }
    if format!("{:x}", Sha256::digest(&bytes)) != expected {
        return Err("artifact differs from reviewed snapshot".into());
    }
    Ok(bytes)
}

pub fn load(directory: &Path) -> Result<VerifiedSnapshot, String> {
    let manifest: serde_json::Value =
        serde_json::from_str(include_str!("../vencord-compatibility.json"))
            .map_err(|_| "invalid compatibility manifest")?;
    let mut renderer_js = String::new();
    let mut renderer_css = String::new();
    for name in FILES {
        let expected = manifest["files"][name]
            .as_str()
            .ok_or("incomplete manifest")?;
        let file = std::fs::File::open(directory.join(name))
            .map_err(|_| format!("missing or unreadable {name}"))?;
        if !file
            .metadata()
            .map_err(|_| "metadata unavailable")?
            .is_file()
        {
            return Err(format!("{name} must be a regular file"));
        }
        let bytes = checked_bytes(file, expected).map_err(|error| format!("{name}: {error}"))?;
        match name {
            "vencordDesktopRenderer.js" => {
                renderer_js = String::from_utf8(bytes).map_err(|_| "invalid renderer UTF-8")?
            }
            "vencordDesktopRenderer.css" => {
                renderer_css = String::from_utf8(bytes).map_err(|_| "invalid CSS UTF-8")?
            }
            _ => (),
        }
    }
    Ok(VerifiedSnapshot {
        renderer_js,
        renderer_css,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_modified_artifact() {
        let hash = format!("{:x}", Sha256::digest(b"original"));
        assert!(checked_bytes(&b"modified"[..], &hash).is_err());
        assert_eq!(checked_bytes(&b"original"[..], &hash).unwrap(), b"original");
    }
    #[test]
    fn rejects_oversize_before_hashing() {
        let error = checked_bytes(std::io::repeat(0).take((LIMIT + 2) as u64), "").unwrap_err();
        assert_eq!(error, "artifact exceeds size limit");
    }
    #[test]
    fn missing_snapshot_is_error() {
        assert!(load(Path::new("/nonexistent-vesktop-snapshot")).is_err());
    }
}
