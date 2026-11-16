/* SPDX-License-Identifier: GPL-3.0-or-later */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import test from "node:test";
import vm from "node:vm";

test("Vesktop remote adapter persists preferences without native privileges", async () => {
    const data = new Map();
    const context = vm.createContext({ structuredClone, TextEncoder, navigator: {}, window: { focus() {}, close() {} },
        localStorage: { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }
    });
    const install = vm.runInContext(await readFile(new URL("../../src-tauri/ui/vesktop-remote-transport.js", import.meta.url), "utf8"), context);
    install({ appVersion: "experimental", appRendererCss: "body{}", appDefaults: { hardwareAcceleration: true, nativeTitleBar: false } });
    const host = context.VesktopNative;
    assert.equal(host.settings.get().nativeTitleBar, true);
    assert.equal(host.settings.get().arRPC, false);
    assert.equal(host.settings.get().appBadge, false);
    await host.settings.set({ nativeTitleBar: true, staticTitle: true });
    const copy = host.settings.get(); copy.staticTitle = false;
    assert.equal(host.settings.get().staticTitle, true);
    assert.equal(JSON.parse(data.get("VesktopTauri.AppSettings.v1")).staticTitle, true);
    await assert.rejects(host.settings.set([]), /Invalid app settings/);
    await assert.rejects(host.settings.set({ huge: "x".repeat(262144) }), /too large/);
    assert.equal(host.voice.getEngines().active, "webrtc");
    assert.equal(host.voice.getEngines().vesktop, null);
    assert.equal(host.app.getRuntimeCapabilities().nativeMedia, false);
    await assert.rejects(host.autostart.enable(), /unsupported native operation/);
    await assert.rejects(host.fileManager.selectVencordDir(), /unsupported native operation/);
    await assert.rejects(host.debug.launchGpu(), /unsupported native operation/);
    assert.equal(context.VesktopDiscordVoice, undefined);
    assert.equal(vm.runInContext("typeof require", context), "undefined");
    assert.equal(host.invoke, undefined);
    // Every direct host method used by the reused renderer must exist. This
    // checks the actual source boundary, not just the adapter's own layout.
    async function inspect(directory) {
        for (const entry of await readdir(directory, { withFileTypes: true })) {
            const path = new URL(entry.name + (entry.isDirectory() ? "/" : ""), directory);
            if (entry.isDirectory()) { await inspect(path); continue; }
            if (!/\.tsx?$/.test(entry.name)) continue;
            const source = ts.createSourceFile(fileURLToPath(path), await readFile(path, "utf8"), ts.ScriptTarget.Latest, true);
            function visit(node) {
                if (ts.isPropertyAccessExpression(node) && ts.isPropertyAccessExpression(node.expression)
                    && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "VesktopNative") {
                    const category = node.expression.name.text, name = node.name.text;
                    assert.equal(typeof host[category]?.[name], "function", `${entry.name}: missing ${category}.${name}`);
                }
                ts.forEachChild(node, visit);
            }
            visit(source);
        }
    }
    await inspect(new URL("../../src/renderer/", import.meta.url));
});
