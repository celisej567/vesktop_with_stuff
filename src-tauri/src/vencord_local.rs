// SPDX-License-Identifier: GPL-3.0-or-later
use crate::{vencord_snapshot, vencord_store::HostStore};
use serde_json::{json, Value};
use std::{path::Path, process::Command, sync::Mutex, time::Duration};
use tauri::{
    http::Response, webview::NewWindowResponse, Manager, WebviewUrl, WebviewWindowBuilder,
};

struct LocalStore(Mutex<HostStore>);
fn response(status: u16, mime: &str, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder().status(status).header("Content-Type",mime).header("Cache-Control","no-store")
        .header("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'none'; object-src 'none'")
        .body(body).unwrap()
}
fn json_response(value: Value) -> Response<Vec<u8>> {
    response(200, "application/json", serde_json::to_vec(&value).unwrap())
}

pub fn run(directory: &Path) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "linux")]
    std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    let snapshot = vencord_snapshot::load(directory)?;
    let root = crate::paths::find_project_root();
    let built = Command::new("node")
        .arg(root.join("scripts/tauri/build-vencord-facade.mjs"))
        .arg(directory)
        .arg("-")
        .output()?;
    if !built.status.success() {
        return Err("failed to build reviewed browser facade".into());
    }
    let factory = String::from_utf8(built.stdout)?;
    tauri::Builder::default()
        .register_uri_scheme_protocol("vencord-host",move |ctx, request| {
            if ctx.webview_label() != "vencord-local" || request.uri().host() != Some("localhost") ||
                request.headers().get("Origin").is_some_and(|v|v != "vencord-host://localhost") {
                return response(403,"text/plain",Vec::new());
            }
            let Some(state) = ctx.app_handle().try_state::<LocalStore>() else { return response(503,"text/plain",Vec::new()); };
            let Ok(store) = state.0.lock() else { return response(503,"text/plain",Vec::new()); };
            let result = (|| -> Result<Response<Vec<u8>>,String> {
                match (request.method().as_str(),request.uri().path()) {
                    ("GET","/") => Ok(response(200,"text/html; charset=utf-8",include_bytes!("../ui/vencord-local.html").to_vec())),
                    ("GET","/test.js") => Ok(response(200,"application/javascript",include_bytes!("../ui/vencord-local-test.js").to_vec())),
                    ("GET","/bootstrap.js") => {
                        let bootstrap = json!({"settings":store.settings()?,"rendererCss":snapshot.renderer_css,"versions":{"tauri":"2"}});
                        let literal = serde_json::to_string(&bootstrap).map_err(|_|"bootstrap serialization failed")?;
                        // JSON.parse preserves keys such as __proto__ as data.
                        let encoded = serde_json::to_string(&literal).map_err(|_|"bootstrap serialization failed")?;
                        let code = format!("{}(({}), JSON.parse({}));",include_str!("../ui/vencord-transport.js"),factory,encoded);
                        Ok(response(200,"application/javascript",code.into_bytes()))
                    },
                    ("GET","/themes") => {
                        let names = store.themes()?;
                        if names.len() > 512 { return Err("too many themes".into()); }
                        Ok(json_response(json!(names)))
                    },
                    ("GET","/theme") => {
                        let url = tauri::Url::parse(&request.uri().to_string()).map_err(|_|"invalid URL")?;
                        let names:Vec<_> = url.query_pairs().filter(|(key,_)| key == "name").map(|(_,name)|name.into_owned()).collect();
                        if names.len() != 1 { return Err("invalid theme query".into()); }
                        Ok(json_response(json!({"css":store.theme(&names[0])?})))
                    },
                    ("GET","/settings") => Ok(json_response(store.settings()?)),
                    ("GET","/quickcss") => Ok(json_response(json!({"css":store.quick_css()?}))),
                    ("POST","/settings") => {
                        if request.body().len() > 256*1024 { return Err("request too large".into()); }
                        let value:Value = serde_json::from_slice(request.body()).map_err(|_|"invalid JSON")?;
                        store.set_settings(&value)?;
                        Ok(json_response(store.settings()?))
                    },
                    ("POST","/quickcss") => {
                        if request.body().len() > 512*1024+1024 { return Err("request too large".into()); }
                        let value:Value = serde_json::from_slice(request.body()).map_err(|_|"invalid JSON")?;
                        let css = value["css"].as_str().ok_or("missing CSS")?;
                        store.set_quick_css(css)?;
                        Ok(json_response(json!({"css":store.quick_css()?})))
                    },
                    _ => Ok(response(404,"text/plain",Vec::new())),
                }
            })();
            result.unwrap_or_else(|_|response(400,"text/plain",b"host operation failed".to_vec()))
        })
        .setup(|app| {
            app.manage(LocalStore(Mutex::new(HostStore::new(app.path().app_config_dir()?.join("vencord"))?)));
            WebviewWindowBuilder::new(app,"vencord-local",WebviewUrl::External("vencord-host://localhost/".parse()?))
                .title("Vesktop — проверка VencordNative").inner_size(900.0,600.0)
                .on_navigation(|url|url.scheme()=="vencord-host" && url.host_str()==Some("localhost"))
                .on_new_window(|_,_|NewWindowResponse::Deny)
                .on_document_title_changed(|_,title|{if title.starts_with("Vencord host:"){eprintln!("{title}");}})
                .build()?;
            if let Ok(seconds) = std::env::var("VESKTOP_NATIVE_TEST_SECONDS") {
                let seconds:u64 = seconds.parse()?;
                if seconds==0 || seconds>60 {return Err("invalid test duration".into());}
                let handle = app.handle().clone();
                std::thread::spawn(move ||{std::thread::sleep(Duration::from_secs(seconds));handle.exit(0);});
            }
            Ok(())
        }).run(tauri::generate_context!())?;
    Ok(())
}
