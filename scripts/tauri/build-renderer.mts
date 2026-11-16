/* SPDX-License-Identifier: GPL-3.0-or-later */
// Reuse the Electron renderer source and existing build plugins, without
// rebuilding Electron or native libraries and without touching dist/.
import { build } from "esbuild";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vencordDep from "../build/vencordDep.mts";
import { includeDirPlugin } from "../build/includeDirPlugin.mts";
import { DefaultVesktopSettings } from "../../src/shared/defaultSettings";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const result = await build({
    absWorkingDir: root,
    entryPoints: ["src/renderer/index.ts"],
    outdir: "src-tauri/generated", bundle: true, write: false,
    platform: "browser", format: "iife", globalName: "Vesktop", minify: true,
    inject: ["./scripts/build/injectReact.mjs"], jsxFactory: "VencordCreateElement", jsxFragment: "VencordFragment",
    external: ["@vencord/types/*"], define: { IS_DEV: "false" },
    plugins: [vencordDep, includeDirPlugin("patches", resolve(root,"src/renderer/patches"))],
});
const js = result.outputFiles.find(file => file.path.endsWith(".js"))?.text;
const css = result.outputFiles.find(file => file.path.endsWith(".css"))?.text ?? "";
if (!js) throw new Error("Renderer bundle missing");
process.stdout.write(JSON.stringify({ js, css, defaults: DefaultVesktopSettings }));
