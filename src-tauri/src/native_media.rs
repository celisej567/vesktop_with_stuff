// SPDX-License-Identifier: GPL-3.0-or-later
// Linux diagnostic: Tauri owns native process, byte transport and teardown.
#[path = "media_protocol.rs"]
mod media_protocol;
use serde_json::{json, Value};
use std::io::{BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc, Mutex,
};
use std::time::Duration;
use tauri::{http::Response, webview::NewWindowResponse, WebviewUrl, WebviewWindowBuilder};

struct Frame {
    width: u64,
    height: u64,
    pixels: Vec<u8>,
}
type Request = mpsc::SyncSender<Result<Frame, String>>;
struct Bridge {
    sender: mpsc::SyncSender<Request>,
    child: Arc<Mutex<Child>>,
    busy: AtomicBool,
}
impl Bridge {
    fn stop(&self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    fn read_frame(&self, timeout: Duration) -> Result<Frame, ()> {
        let (sender, receiver) = mpsc::sync_channel(1);
        let result = self
            .sender
            .try_send(sender)
            .map_err(|_| ())
            .and_then(|_| receiver.recv_timeout(timeout).map_err(|_| ()))
            .and_then(|value| value.map_err(|_| ()));
        if result.is_err() {
            self.stop();
        }
        result
    }
    fn spawn() -> Result<Arc<Self>, Box<dyn std::error::Error>> {
        let root = crate::paths::find_manifest_dir();
        let mut command = Command::new("node");
        command.arg(root.join("media-sidecar/fake-audio.cjs"));
        Self::spawn_command(command, Duration::from_secs(10))
    }
    fn spawn_command(
        mut command: Command,
        idle_timeout: Duration,
    ) -> Result<Arc<Self>, Box<dyn std::error::Error>> {
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let mut input = child.stdin.take().ok_or("missing stdin")?;
        let mut output = BufReader::new(child.stdout.take().ok_or("missing stdout")?);
        let (sender, receiver) = mpsc::sync_channel::<Request>(1);
        let child = Arc::new(Mutex::new(child));
        let worker_child = child.clone();
        std::thread::spawn(move || {
            let mut previous: Option<Value> = None;
            let mut id = 1_u64;
            let result = (|| -> Result<(), Box<dyn std::error::Error>> {
                writeln!(input, "{}", json!({"id":0,"op":"initialize_fake"}))?;
                input.flush()?;
                let initialized = media_protocol::read_header(&mut output)?;
                if initialized["id"] != 0 || initialized["ok"] != true {
                    return Err("native initialization failed".into());
                }
                while let Ok(reply) = receiver.recv_timeout(idle_timeout) {
                    let request = match &previous {
                        None => json!({"id":id,"op":"camera_open"}),
                        Some(frame) => {
                            json!({"id":id,"op":"camera_next","session":frame["session"],"sequence":frame["sequence"]})
                        }
                    };
                    let frame = (|| -> Result<Frame, Box<dyn std::error::Error>> {
                        writeln!(input, "{request}")?;
                        input.flush()?;
                        let response = media_protocol::read_header(&mut output)?;
                        if response["id"] != id || response["ok"] != true {
                            return Err("native frame failed".into());
                        }
                        let info = &response["result"];
                        if let Some(old) = &previous {
                            if info["session"] != old["session"]
                                || info["sequence"].as_u64()
                                    != old["sequence"].as_u64().and_then(|v| v.checked_add(1))
                            {
                                return Err("invalid stream sequence".into());
                            }
                        }
                        let pixels = media_protocol::read_rgba(&mut output, info)?;
                        let result = Frame {
                            width: info["width"].as_u64().unwrap(),
                            height: info["height"].as_u64().unwrap(),
                            pixels,
                        };
                        previous = Some(info.clone());
                        id += 1;
                        Ok(result)
                    })();
                    let failed = frame.is_err();
                    let _ = reply.send(frame.map_err(|_| "native frame failed".into()));
                    if failed {
                        break;
                    }
                }
                Ok(())
            })();
            if result.is_err() {
                for reply in receiver.try_iter() {
                    let _ = reply.send(Err("native initialization failed".into()));
                }
            }
            drop(input);
            drop(output);
            if let Ok(mut child) = worker_child.lock() {
                let _ = child.kill();
                let _ = child.wait();
            }
        });
        Ok(Arc::new(Self {
            sender,
            child,
            busy: AtomicBool::new(false),
        }))
    }
}
impl Drop for Bridge {
    fn drop(&mut self) {
        self.stop();
    }
}
fn response(status: u16, content_type: &str, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder().status(status).header("Content-Type",content_type)
        .header("Cache-Control","no-store")
        .header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; frame-src 'none'")
        .body(body).unwrap()
}
pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "linux")]
    std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    let root = crate::paths::find_project_root();
    let esbuild_bin = if cfg!(windows) {
        root.join("node_modules/.bin/esbuild.cmd")
    } else {
        root.join("node_modules/.bin/esbuild")
    };
    let bundle = Command::new(esbuild_bin)
        .arg(root.join("src/renderer/utils/canvasVideoStream.ts"))
        .args(["--bundle", "--format=iife", "--global-name=CanvasFallback"])
        .output()?;
    if !bundle.status.success() {
        return Err("could not build canvas adapter".into());
    }
    let bridge = Bridge::spawn()?;
    let owned = bridge.clone();
    let outcome = tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("native-test", move |ctx, request, responder| {
            if ctx.webview_label() != "native-test"
                || request.method() != "GET"
                || request.uri().host() != Some("localhost")
            {
                responder.respond(response(403, "text/plain", Vec::new()));
                return;
            }
            if request
                .headers()
                .get("Origin")
                .is_some_and(|v| v != "native-test://localhost")
            {
                responder.respond(response(403, "text/plain", Vec::new()));
                return;
            }
            match request.uri().path() {
                "/" => responder.respond(response(
                    200,
                    "text/html; charset=utf-8",
                    include_bytes!("../ui/native.html").to_vec(),
                )),
                "/app.js" => responder.respond(response(
                    200,
                    "application/javascript",
                    include_bytes!("../ui/native.js").to_vec(),
                )),
                "/bundle.js" => responder.respond(response(
                    200,
                    "application/javascript",
                    bundle.stdout.clone(),
                )),
                "/frame" => {
                    if owned.busy.swap(true, Ordering::AcqRel) {
                        responder.respond(response(409, "text/plain", Vec::new()));
                        return;
                    }
                    let bridge = owned.clone();
                    std::thread::spawn(move || {
                        let result = bridge.read_frame(Duration::from_secs(6));
                        let reply = match result {
                            Ok(frame) => {
                                let mut reply =
                                    response(200, "application/octet-stream", frame.pixels);
                                reply
                                    .headers_mut()
                                    .insert("X-Width", frame.width.to_string().parse().unwrap());
                                reply
                                    .headers_mut()
                                    .insert("X-Height", frame.height.to_string().parse().unwrap());
                                reply
                            }
                            Err(_) => {
                                bridge.stop();
                                response(503, "text/plain", b"native transport failed".to_vec())
                            }
                        };
                        bridge.busy.store(false, Ordering::Release);
                        responder.respond(reply);
                    });
                }
                _ => responder.respond(response(404, "text/plain", Vec::new())),
            }
        })
        .setup(|app| {
            WebviewWindowBuilder::new(
                app,
                "native-test",
                WebviewUrl::External("native-test://localhost/".parse()?),
            )
            .title("Vesktop — нативное видео через Tauri")
            .inner_size(1100.0, 650.0)
            .on_navigation(|url| {
                url.scheme() == "native-test" && url.host_str() == Some("localhost")
            })
            .on_document_title_changed(|_, title| {
                if title.starts_with("Native frames: ") {
                    eprintln!("{title}");
                }
            })
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .build()?;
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
        .run(tauri::generate_context!());
    bridge.stop();
    outcome?;
    Ok(())
}

#[cfg(test)]
mod lifecycle_tests {
    use super::*;
    fn child(script: &str, idle: Duration) -> Arc<Bridge> {
        let mut command = Command::new("node");
        command.args(["-e", script]);
        Bridge::spawn_command(command, idle).unwrap()
    }
    #[test]
    fn stalled_child_is_killed_on_response_timeout() {
        let bridge = child("setInterval(()=>{},1000)", Duration::from_secs(1));
        assert!(bridge.read_frame(Duration::from_millis(100)).is_err());
        assert!(bridge.child.lock().unwrap().try_wait().unwrap().is_some());
    }
    #[test]
    fn crashed_child_does_not_hang_reader() {
        let bridge = child("process.exit(3)", Duration::from_secs(1));
        assert!(bridge.read_frame(Duration::from_secs(2)).is_err());
        assert!(bridge.child.lock().unwrap().try_wait().unwrap().is_some());
    }
    #[test]
    fn initialized_idle_child_is_reaped() {
        let started = std::time::Instant::now();
        let bridge = child(
            "process.stdout.write(JSON.stringify({id:0,ok:true})+'\\n');setInterval(()=>{},1000)",
            Duration::from_millis(100),
        );
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        loop {
            if bridge.child.lock().unwrap().try_wait().unwrap().is_some() {
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "idle child not reaped"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(
            started.elapsed() >= Duration::from_millis(100),
            "child exited before idle deadline"
        );
    }
}
