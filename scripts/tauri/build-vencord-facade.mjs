/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export async function buildFacade(directory) {
    const manifest = JSON.parse(await readFile(resolve(root, "src-tauri/vencord-compatibility.json"), "utf8"));
    for (const [name, expected] of Object.entries({ ...manifest.files, ...manifest.build_sources })) {
        const bytes = await readFile(resolve(directory, name));
        if (createHash("sha256").update(bytes).digest("hex") !== expected) throw new Error(`${name}: unreviewed snapshot`);
    }
    const map = JSON.parse(await readFile(resolve(directory, "vencordDesktopPreload.js.map"), "utf8"));
    const mainMap = JSON.parse(await readFile(resolve(directory, "vencordDesktopMain.js.map"), "utf8"));
    const sources = new Map([...mainMap.sources.map((name, index) => [name, mainMap.sourcesContent[index]]), ...map.sources.map((name, index) => [name, map.sourcesContent[index]])]);
    function source(suffix) {
        const matches = [...sources].filter(([name]) => name.endsWith(suffix));
        if (matches.length !== 1 || typeof matches[0][1] !== "string") throw new Error(`Missing source: ${suffix}`);
        return matches[0][1];
    }
    const compiled = await build({
        stdin: { contents: source("/src/VencordNative.ts") + '\nexport { getThemeInfo, stripBOM } from "cached-theme-parser";', loader: "ts", resolveDir: directory },
        bundle: true, write: false, format: "iife", globalName: "VencordFacade",
        platform: "browser", define: { IS_DEV: "false", "process.versions": "bootstrap.versions" },
        plugins: [{ name: "vencord-browser-boundary", setup(builder) {
            builder.onResolve({ filter: /^@shared\/IpcEvents$/ }, () => ({ path: "events", namespace: "bridge" }));
            builder.onResolve({ filter: /^cached-theme-parser$/ }, () => ({ path: "theme-parser", namespace: "bridge" }));
            builder.onResolve({ filter: /^electron\/renderer$/ }, () => ({ path: "transport", namespace: "bridge" }));
            builder.onLoad({ filter: /.*/, namespace: "bridge" }, args => args.path === "events"
                ? { contents: source("/src/shared/IpcEvents.ts"), loader: "ts" }
                : args.path === "theme-parser" ? { contents: source("/src/main/themes/index.ts"), loader: "ts" }
                : { contents: `export const ipcRenderer = {
                    invoke: (channel, ...args) => transport.invoke(channel, ...args),
                    sendSync: (channel, ...args) => transport.readSync(channel, ...args),
                    on: (channel, callback) => transport.on(channel, callback)
                };`, loader: "js" });
        } }]
    });
    // A factory for trusted host initialization. No Electron or Node globals are
    // introduced into the page. The host must provide validated domain routing.
    return `/* Vencord native facade adapter. Copyright (c) 2023 Vendicated and contributors. SPDX-License-Identifier: GPL-3.0-or-later. */\n` +
        `(function(transport, bootstrap) {\n${compiled.outputFiles[0].text}\ntransport.prepareThemeParser?.(VencordFacade.getThemeInfo, VencordFacade.stripBOM);\nreturn VencordFacade.default;\n})`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    if (process.argv.length !== 4) throw new Error("Usage: build-vencord-facade.mjs VENCORD_DIR OUTPUT_JS");
    const code = await buildFacade(resolve(process.argv[2]));
    if (process.argv[3] === "-") process.stdout.write(code);
    else await writeFile(resolve(process.argv[3]), code);
}
