# Vesktop (with Vesktop Media)

[Vesktop](https://github.com/Vencord/Vesktop) plus its own voice and video engine for Linux and Windows. Everything of regular
Vesktop is still here.

## TODO

- AMD / Intel hardware encoding (now NVIDIA NVENC or the CPU)
- AV1 / VP9 encoding (only decoded now)
- stream bitrate above ~4.2 Mbit/s: the server's limit, not verified whether it can be raised
- occasional missing voice in a call: cause unknown
- builds for older distributions (now needs the build machine's glibc)
- Windows: try in a real call (built and tested in a VM only), camera autofocus, a smaller FFmpeg
- macOS

## What is added

**Vesktop Media**, an own native media engine (built on libwebrtc, `packages/vesktop_media`). Pick it in Vesktop's
settings → Voice & Video → engine: WebRTC (regular Vesktop), Discord's module (if a Discord client is installed) or
Vesktop Media.

With Vesktop Media:

- **Go Live**
  - Source resolution (the window's or screen's own size)
  - any video and audio bitrate
  - stream settings also while streaming
- **Stream audio**
  - the picked window's app found by itself (KWin; on Windows the window's process), Steam games too
  - sound of the app's child processes included
  - audio source changeable while streaming
- **Cameras**
  - resolution, fps, autofocus (Linux) per camera
  - camera (+ microphone) as a Go Live source
- **H.264 / H.265**: encoding via NVIDIA NVENC or the CPU (selectable), and decoding
- **Noise suppression**: RNNoise, DeepFilterNet; quick switch on the call panel

**Also**: no auto-updater (rebuild to update), `pnpm package --linux pacman` works.

x86-64 only: Linux, Windows 10 (2004 or newer) and 11. Without Vesktop Media (no submodule or no build tools) it builds and works as regular Vesktop.

See the [Vesktop Media screen sharing guide](packages/vesktop_media/README.md#linux-screen-share-capture-modes) for Linux capture modes and their requirements.

## Building

Use Node.js 22.12 or newer and the pnpm version declared in `package.json`.

```sh
git clone --recurse-submodules https://git.raphmap.ru/celisej567/vesktop_with_stuff.git Vesktop
cd Vesktop
pnpm install --frozen-lockfile
pnpm exec install-electron               # fetch Electron before running the addon tests
VESKTOP_REQUIRE_MEDIA=1 pnpm build          # fail if the native engine cannot be built
pnpm start                                # builds Vesktop Media too
pnpm package --linux pacman --x64         # a package (the engine is x86-64 only)
```

Windows: the same commands; Vesktop Media then needs Visual Studio 2022 (or its Build Tools) with the C++ workload,
LLVM 22, CMake, Ninja and Rust ([details](packages/vesktop_media/docs/11-windows.md)).
In PowerShell set `$env:VESKTOP_REQUIRE_MEDIA = '1'` before `pnpm build`. The build copies the native engine to
`dist/vesktop_media` on both platforms.

For an existing checkout, run `git submodule update --init --recursive` before building. The first Linux build
downloads and compiles dependencies. For the Linux toolchain and system packages see [packages/vesktop_media/README.md](packages/vesktop_media/README.md),
[docs](packages/vesktop_media/docs/README.md). `VESKTOP_SKIP_MEDIA=1` builds without it.

On Linux, the Chromium presentation smoke test uses Xvfb and the Electron binary from the install above:

```sh
timeout 35 xvfb-run -a env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 \
    node_modules/electron/dist/electron --ozone-platform=x11 --disable-gpu scripts/tests/nativeVoiceVideoPresentation.cjs
```

After building the native addon, prefix the same command with
`VV_PRESENTATION_DECODED=H264 VESKTOP_MEDIA_DECODER=software` to test frames from fake SFU.
On hosts with CUDA decoding, use `VV_PRESENTATION_DECODED=H264 VV_PRESENTATION_FORMAT=NV12 VESKTOP_MEDIA_DECODER=cuda`.

Original Vesktop README: [orig_readme.md](orig_readme.md).
