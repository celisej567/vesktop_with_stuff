/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2023 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { spawnSync } from "child_process";
import { existsSync } from "fs";
import { copyFile, mkdir, readdir, readFile, rename, rm } from "fs/promises";

import { BuildContext, BuildOptions, context, Plugin } from "esbuild";

import { fileImportPlugin } from "./fileImportPlugin.mts";
import { includeDirPlugin } from "./includeDirPlugin.mts";
import vencordDep from "./vencordDep.mjs";

const isDev = process.argv.includes("--dev");

const CommonOpts: BuildOptions = {
    minify: !isDev,
    bundle: true,
    sourcemap: "linked",
    logLevel: "info"
};

const NodeCommonOpts: BuildOptions = {
    ...CommonOpts,
    format: "cjs",
    platform: "node",
    external: ["electron"],
    target: ["esnext"],
    loader: {
        ".node": "file"
    },
    define: {
        IS_DEV: JSON.stringify(isDev)
    }
};

// Native modules are replaced, never overwritten: a running Vesktop has them mapped, and writing into the file under
// it crashed it (SIGSEGV / SIGBUS) whenever the app was rebuilt while open. Unchanged files are left alone
async function copyNative(from: string, to: string) {
    const data = await readFile(from);
    const current = await readFile(to).catch(() => null);
    if (current?.equals(data)) return;
    await copyFile(from, `${to}.tmp`);
    // Windows cannot replace a DLL a running Vesktop has loaded, but it can rename it: move the old one aside
    if (process.platform === "win32" && current) {
        await rm(`${to}.old`, { force: true }).catch(() => {});
        await rename(to, `${to}.old`).catch(() => {});
    }
    await rename(`${to}.tmp`, to);
    // gone once nothing has it loaded (it would end up in the package otherwise)
    if (process.platform === "win32") await rm(`${to}.old`, { force: true }).catch(() => {});
}

// uiohook-napi finds its binary with node-gyp-build, so point that at the copy in static/dist (see copyUiohook)
const uiohookBinaryPlugin: Plugin = {
    name: "uiohook-binary",
    setup(build) {
        build.onResolve({ filter: /^node-gyp-build$/ }, args => {
            if (args.importer.includes("uiohook-napi")) return { path: "uiohook-binary", namespace: "uiohook-binary" };
        });
        build.onLoad({ filter: /.*/, namespace: "uiohook-binary" }, () => ({
            contents: `
                const { join } = require("path");
                module.exports = () => require(join(__dirname, "../../static/dist/uiohook-napi-" + process.arch + ".node"));
            `,
            loader: "js"
        }));
    }
};

const contexts = [] as BuildContext[];
async function createContext(options: BuildOptions) {
    contexts.push(await context(options));
}

async function copyVenmic() {
    if (process.platform !== "linux") return;

    return Promise.all([
        copyNative(
            "./node_modules/@vencord/venmic/prebuilds/venmic-addon-linux-x64/node-napi-v7.node",
            "./static/dist/venmic-x64.node"
        ),
        copyNative(
            "./node_modules/@vencord/venmic/prebuilds/venmic-addon-linux-arm64/node-napi-v7.node",
            "./static/dist/venmic-arm64.node"
        )
    ]).catch(() => console.warn("Failed to copy venmic. Building without venmic support"));
}

async function copyUiohook() {
    const prebuilds = "./node_modules/uiohook-napi/prebuilds";

    return Promise.all(
        ["x64", "arm64"].map(arch =>
            copyNative(
                `${prebuilds}/${process.platform}-${arch}/uiohook-napi.node`,
                `./static/dist/uiohook-napi-${arch}.node`
            )
        )
    ).catch(() => console.warn("Failed to copy uiohook. Building without global keybind support"));
}

async function copyGameDetection() {
    const prebuilds = "./node_modules/@vencord/game-detection/prebuilds";

    return Promise.all(
        ["x64", "arm64"].map(arch =>
            copyNative(
                `${prebuilds}/${process.platform}-${arch}/rpc_native.node`,
                `./static/dist/game-detection-${arch}.node`
            )
        )
    ).catch(() => console.warn("Failed to copy game detection. Building without game detection support"));
}

async function copyLibVesktop() {
    if (process.platform !== "linux") return;

    try {
        await copyNative(
            "./packages/libvesktop/build/Release/vesktop.node",
            `./static/dist/libvesktop-${process.arch}.node`
        );
        console.log("Using local libvesktop build");
    } catch {
        console.log(
            "Using prebuilt libvesktop binaries. Run `pnpm buildLibVesktop` and build again to build from source - see README.md for more details"
        );
        return Promise.all([
            copyNative("./packages/libvesktop/prebuilds/vesktop-x64.node", "./static/dist/libvesktop-x64.node"),
            copyNative("./packages/libvesktop/prebuilds/vesktop-arm64.node", "./static/dist/libvesktop-arm64.node")
        ]).catch(() => console.warn("Failed to copy libvesktop. Building without libvesktop support"));
    }
}

// vesktop_media (packages/vesktop_media): Vesktop's own voice & video engine, a CMake build against the prebuilt
// libwebrtc. Goes to dist/vesktop_media next to the app's code. Needs clang, cmake, ninja (and downloads its
// dependencies on the first build); without them Vesktop is built without it. VESKTOP_SKIP_MEDIA=1 skips it
async function buildVesktopMedia() {
    const win = process.platform === "win32";
    const required = process.env.VESKTOP_REQUIRE_MEDIA === "1";
    if (required && ((process.platform !== "linux" && !win) || process.env.VESKTOP_SKIP_MEDIA === "1")) {
        throw new Error("VESKTOP_REQUIRE_MEDIA=1 needs a Linux or Windows build with VESKTOP_SKIP_MEDIA unset");
    }
    if ((process.platform !== "linux" && !win) || process.env.VESKTOP_SKIP_MEDIA === "1") return;

    const dir = "./packages/vesktop_media";
    const script = win ? `${dir}/scripts/build.ps1` : `${dir}/scripts/build.sh`;
    // a git submodule: empty until `git submodule update --init`
    if (!existsSync(script)) {
        if (required) throw new Error("Vesktop Media is required. Run git submodule update --init --recursive");
        console.warn("packages/vesktop_media is not checked out (git submodule update --init). Building without it");
        return;
    }
    console.log("Building vesktop_media...");
    const result = win
        ? spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], {
              stdio: "inherit",
              env: { ...process.env, BUILD_TYPE: isDev ? "RelWithDebInfo" : "Release" }
          })
        : spawnSync("sh", [script], {
              stdio: "inherit",
              env: { ...process.env, BUILD_TYPE: isDev ? "RelWithDebInfo" : "Release" }
          });
    if (result.status !== 0) {
        if (required) throw new Error("The Vesktop Media build failed", { cause: result.error });
        console.warn("Failed to build vesktop_media (see above). Building without Vesktop's own voice engine");
        return;
    }

    await mkdir("./dist/vesktop_media", { recursive: true });
    // + our FFmpeg (H.264 / H.265, x264 / x265 / NVENC), see packages/vesktop_media/scripts/build-ffmpeg.sh
    // + RNNoise and DeepFilterNet (noise suppression), see build-denoise.sh. Windows: the FFmpeg DLLs (avcodec, avutil,
    // swresample, see build-ffmpeg.ps1), vesktop_rnnoise.dll and vesktop_deepfilter.dll
    const libraries = win
        ? (await readdir(`${dir}/build/out`)).filter(f => f.endsWith(".dll"))
        : ["libvesktop_ffmpeg.so", "libvesktop_rnnoise.so", "libvesktop_deepfilter.so"];
    for (const file of ["vesktop_media.node", "index.js", ...libraries])
        await copyNative(`${dir}/build/out/${file}`, `./dist/vesktop_media/${file}`);
}

await Promise.all([
    copyVenmic(),
    copyLibVesktop(),
    buildVesktopMedia(),
    copyGameDetection(),
    copyUiohook(),
    createContext({
        ...NodeCommonOpts,
        entryPoints: ["src/main/index.ts"],
        plugins: [uiohookBinaryPlugin],
        outfile: "dist/js/main.js",
        footer: { js: "//# sourceURL=VesktopMain" }
    }),
    createContext({
        ...NodeCommonOpts,
        entryPoints: ["src/main/keybinds/hookProcess.ts"],
        plugins: [uiohookBinaryPlugin],
        outfile: "dist/js/hookProcess.js"
    }),
    createContext({
        ...NodeCommonOpts,
        entryPoints: ["src/preload/index.ts"],
        outfile: "dist/js/preload.js",
        footer: { js: "//# sourceURL=VesktopPreload" }
    }),
    createContext({
        ...NodeCommonOpts,
        entryPoints: ["src/preload/splash.ts"],
        outfile: "dist/js/splashPreload.js",
        footer: { js: "//# sourceURL=VesktopSplashPreload" }
    }),
    createContext({
        ...NodeCommonOpts,
        entryPoints: ["src/preload/updater.ts"],
        outfile: "dist/js/updaterPreload.js",
        footer: { js: "//# sourceURL=VesktopUpdaterPreload" }
    }),
    createContext({
        ...CommonOpts,
        globalName: "Vesktop",
        entryPoints: ["src/renderer/index.ts"],
        outfile: "dist/js/renderer.js",
        format: "iife",
        inject: ["./scripts/build/injectReact.mjs"],
        jsxFactory: "VencordCreateElement",
        jsxFragment: "VencordFragment",
        external: ["@vencord/types/*"],
        plugins: [vencordDep, fileImportPlugin, includeDirPlugin("patches", "src/renderer/patches")],
        footer: { js: "//# sourceURL=VesktopRenderer" }
    })
]);

const watch = process.argv.includes("--watch");

if (watch) {
    await Promise.all(contexts.map(ctx => ctx.watch()));
} else {
    await Promise.all(
        contexts.map(async ctx => {
            await ctx.rebuild();
            await ctx.dispose();
        })
    );
}
