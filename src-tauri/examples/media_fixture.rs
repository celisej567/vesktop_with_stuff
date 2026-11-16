// SPDX-License-Identifier: GPL-3.0-or-later
// Development-only Rust → Node-API fake audio control proof. No Tauri IPC.
use serde_json::{json, Value};
use std::io::{BufReader, Write};
#[path = "../src/media_protocol.rs"]
mod media_protocol;
use std::process::{Child, Command, Stdio};

struct ChildGuard(Child);
impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let script =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("media-sidecar/fake-audio.cjs");
    let mut child = ChildGuard(
        Command::new("node")
            .arg(script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?,
    );
    let mut input = child.0.stdin.take().ok_or("no sidecar stdin")?;
    let mut output = BufReader::new(child.0.stdout.take().ok_or("no sidecar stdout")?);
    for (id, op, gain) in [
        (1, "info", None),
        (2, "initialize_fake", None),
        (3, "set_input_gain", Some(0.5)),
        (4, "input_device_count", None),
        (5, "fake_camera_sample", None),
        (6, "fake_camera_sample", None),
        (7, "fake_camera_binary", None),
        (8, "fake_camera_binary", None),
    ] {
        let request = if let Some(gain) = gain {
            json!({ "id": id, "op": op, "gain": gain })
        } else {
            json!({ "id": id, "op": op })
        };
        writeln!(input, "{request}")?;
        input.flush()?;
        let response: Value = media_protocol::read_header(&mut output)?;
        if response["id"] != id || response["ok"] != true {
            return Err(format!("sidecar operation {op} failed").into());
        }
        if op == "input_device_count" && response["result"]["count"].as_u64().is_none() {
            return Err("invalid native device count".into());
        }
        if op == "fake_camera_sample" || op == "fake_camera_binary" {
            let frame = &response["result"];
            let width = frame["width"].as_u64().ok_or("invalid frame width")?;
            let height = frame["height"].as_u64().ok_or("invalid frame height")?;
            if width == 0
                || height == 0
                || width > 8192
                || height > 8192
                || frame["bytes"].as_u64() != Some(width * height * 4)
                || frame["nonBlack"] != true
            {
                return Err("invalid fake camera frame".into());
            }
        }
        if op == "fake_camera_binary" {
            let pixels = media_protocol::read_rgba(&mut output, &response["result"])?;
            if !pixels
                .chunks_exact(4)
                .any(|pixel| pixel[0..3].iter().any(|v| *v != 0))
            {
                return Err("binary frame is black".into());
            }
        }
        println!("{op}: ok");
    }
    for cycle in 0..2 {
        let mut request = json!({"id": 100 + cycle * 10, "op": "camera_open"});
        let mut session = Value::Null;
        for sequence in 1..=4 {
            writeln!(input, "{request}")?;
            input.flush()?;
            let response = media_protocol::read_header(&mut output)?;
            if response["ok"] != true
                || response["id"] != request["id"]
                || response["result"]["sequence"] != sequence
            {
                return Err("invalid stream response".into());
            }
            let frame = &response["result"];
            if sequence > 1 && frame["session"] != session {
                return Err("stream session changed".into());
            }
            session = frame["session"].clone();
            let pixels = media_protocol::read_rgba(&mut output, frame)?;
            if !pixels
                .chunks_exact(4)
                .any(|p| p[0..3].iter().any(|v| *v != 0))
            {
                return Err("stream frame is black".into());
            }
            request = json!({"id": 100 + cycle * 10 + sequence, "op": "camera_next",
                             "session": session, "sequence": sequence});
        }
        writeln!(
            input,
            "{}",
            json!({"id":200,"op":"camera_close","session":session})
        )?;
        input.flush()?;
        let response = media_protocol::read_header(&mut output)?;
        if response["id"] != 200 || response["result"]["stopped"] != true {
            return Err("camera close failed".into());
        }
    }
    writeln!(input, "{}", json!({"id":300,"op":"shutdown"}))?;
    input.flush()?;
    if media_protocol::read_header(&mut output)?["result"]["closing"] != true {
        return Err("shutdown failed".into());
    }
    println!("ACK stream: eight frames, two sessions passed");
    drop(input);
    if !child.0.wait()?.success() {
        return Err("sidecar exited unsuccessfully".into());
    }
    Ok(())
}
