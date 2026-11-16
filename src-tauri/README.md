# Vesktop Tauri migration target

Experimental parallel target. Electron is still the reference client; Vencord injection, real calls, packaging and full feature parity are incomplete.

## Build and modes

Linux needs Rust, GTK 3 and WebKitGTK 4.1. Development bridge modes also need local Node, installed repository dependencies and the existing native addon build.

```sh
cargo build --manifest-path src-tauri/Cargo.toml --locked --offline
```

- No arguments: visible synthetic video compatibility probe.
- `--discord`: restricted remote Discord shell without injection; login page loading verified.
- `--discord-vencord DIR`: inject the pinned Vencord renderer and the existing Vesktop renderer into Discord at document start. Remote settings/CSS use separate browser-storage keys. No native OS/filesystem/media bridge is exposed to this page yet.
- `--native-test`: native C++ fake camera → Node-API sidecar → Rust custom protocol → WebKit video. No real microphone or camera.
- `--check-vencord DIR`: verify reviewed cached runtime hashes without executing Electron main/preload.
- `--vencord-test DIR`: local VencordNative host test for settings, CSS/events and theme reads. Uses a separate Tauri config profile, never copies the Electron profile.

Example:

```sh
cargo run --manifest-path src-tauri/Cargo.toml --locked --offline -- --vencord-test /path/to/vencordFiles
```

The local host stores data in the application config directory under `dev.vencord.vesktop.migration-probe/vencord` (platform path resolution applies). For an isolated timed test, set `XDG_CONFIG_HOME=/tmp/vesktop-test-config` and `VESKTOP_NATIVE_TEST_SECONDS=6`. The host test restores its temporary settings/CSS values; it is not the full Vencord renderer.

Linux startup sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` before WebKit initialization to avoid the observed Wayland explicit-sync error. Its effect on real media performance remains unmeasured.

## Native video and process lifecycle

The shared native module owns a fixed development sidecar, serializes bounded binary frames, ACKs the previous frame before requesting another, and kills/reaps a failed or stalled child. Idle capture stops after 10 seconds without frame requests. The native protocol is only registered in the local native-test mode. Automatic restart and packaged runtime delivery remain pending.

```sh
python3 src-tauri/tests/media_sidecar_test.py
python3 src-tauri/tests/media_stream_test.py
timeout 15s cargo run --manifest-path src-tauri/Cargo.toml --example media_fixture --locked --offline
```

Optional older diagnostic paths, using a token-scoped loopback Python server:

```sh
cargo build --manifest-path src-tauri/Cargo.toml --example video_fixture --locked
GDK_BACKEND=wayland python3 src-tauri/tests/native_video_probe.py --seconds 8
python3 src-tauri/tests/ffmpeg_video_probe.py /path/to/video.mp4
```

The FFmpeg test uses MJPEG up to 640×360 at 30 fps without audio. These fixtures are not Discord calls or performance acceptance tests.

## Vencord compatibility boundary

`vencord-compatibility.json` pins the reviewed four runtime artifacts and facade build-source maps. Drift requires review and compatibility tests, not automatic acceptance. Electron auto-update settings are untouched.

```sh
node scripts/tauri/vencord-contract.mjs /path/to/vencordFiles /tmp/vencord-contract.json
node scripts/tauri/build-vencord-facade.mjs /path/to/vencordFiles /tmp/vencord-facade.js
VESKTOP_VENCORD_TEST_DIR=/path/to/vencordFiles node scripts/tests/vencordFacade.test.mjs
```

The builder compiles the upstream native facade with injected transport/version data, without introducing Node or Electron globals. The local Tauri transport implements settings read/write, quickCSS read/write and notifications, renderer CSS, and theme read/metadata parsing with the upstream parser. Unsupported OS, updater, CSP and plugin-native operations explicitly fail. File watcher updates and remote Discord transport are pending.

The store limits settings to a 256 KiB JSON object and CSS to 512 KiB, writes via temporary file/rename, and rejects unsafe/symlink theme paths. Settings files are created with mode 0600 on Unix. It is not designed to defend against a malicious local process replacing filesystem paths concurrently.

## Validation

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked --offline
node --import tsx scripts/tests/canvasVideoStream.test.ts
cargo build --manifest-path src-tauri/Cargo.toml --example navigation_fixture --locked --offline
xvfb-run -a python3 src-tauri/tests/navigation_fixture.py
```

The WebKit navigation fixture checks remote command denial, cross-host iframe/redirect rejection, and canvas video. Scripted popups were blocked before the Tauri popup callback; user-gesture popup behavior is unverified. No tests certify actual Discord login, calls, real device capture or release readiness.

## Remote renderer status

The `--discord-vencord` mode builds the Vesktop renderer directly from this repository with the existing esbuild plugins, without modifying `dist/` or rebuilding native libraries. The injected Vencord source is hash-verified first. Settings and CSS persist in browser storage for the migration profile; they are not synchronized with the local `--vencord-test` store or the Electron profile. Native-dependent operations fail explicitly; browser mode has no OS, updater, CSP override or plugin-native privileges.

Pre-login checks confirmed both renderers, React binding, style root and registration of the Vesktop settings entry in Xvfb and Wayland. The Vencord plugin manager waits for Discord `CONNECTION_OPEN`; authenticated menus and actual calls require a separate login test. The Vesktop settings page displays an experimental-capabilities notice.

## Authentication iframe policy (Linux)

Discord navigation also needs cross-origin hCaptcha iframes. The remote modes allow HTTPS `hcaptcha.com` and its subdomains for navigation decisions, while a WebKit >=2.40 main-frame response guard rejects non-Discord top-level documents before execution. Popups and native remote privileges stay disabled. No CSP/TLS exceptions or automated challenge solving are introduced.

```sh
cargo build --manifest-path src-tauri/Cargo.toml --example auth_frame_fixture --locked --offline
xvfb-run -a python3 src-tauri/tests/auth_frame_fixture.py
GDK_BACKEND=wayland python3 src-tauri/tests/auth_frame_fixture.py
```

This uses synthetic local pages: it verifies cross-origin iframe execution, lack of native command access and denial of a foreign top-level document. Actual CAPTCHA completion remains a user action. Provider domain guidance: https://docs.hcaptcha.com/#content-security-policy-settings .
