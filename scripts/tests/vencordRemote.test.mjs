/* SPDX-License-Identifier: GPL-3.0-or-later */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { buildFacade } from "../tauri/build-vencord-facade.mjs";

const directory = process.env.VESKTOP_VENCORD_TEST_DIR;
test("remote facade uses browser storage and rejects native operations", { skip: !directory }, async () => {
    const data = new Map();
    let failWrites = false;
    const context = vm.createContext({ structuredClone, TextEncoder,
        console: { error() {} },
        localStorage: {
            getItem: key => data.get(key) ?? null,
            setItem(key, value) { if (failWrites) throw new Error("quota"); data.set(key, value); }
        }
    });
    const factory = vm.runInContext(await buildFacade(directory), context);
    const install = vm.runInContext(await readFile(new URL("../../src-tauri/ui/vencord-remote-transport.js", import.meta.url), "utf8"), context);
    const pluginMethods = JSON.parse(await readFile(new URL("../../src-tauri/vencord-plugin-methods.json", import.meta.url), "utf8"));
    install(factory, { rendererCss: "body{}", versions: { tauri: "2" }, pluginMethods, appVersion: "experimental" });
    const native = context.VencordNative;
    assert.equal(native.settings.get().autoUpdate, false);
    await native.settings.set({ plugin: { enabled: true } });
    const snapshot = native.settings.get();
    snapshot.plugin.enabled = false;
    assert.equal(native.settings.get().plugin.enabled, true);
    assert.equal(JSON.parse(data.get("VesktopTauri.VencordSettings.v1")).plugin.enabled, true);
    failWrites = true;
    await assert.rejects(native.settings.set({ changed: true }), /quota/);
    assert.equal(native.settings.get().plugin.enabled, true);
    failWrites = false;
    let events = 0;
    native.quickCss.addChangeListener(() => { events++; throw new Error("listener"); });
    await native.quickCss.set("body{color:red}");
    assert.equal(await native.quickCss.get(), "body{color:red}");
    assert.equal(events, 1);
    await assert.rejects(native.quickCss.set("x".repeat(524289)), /Invalid CSS/);
    await assert.rejects(native.native.openExternal("file:///etc/passwd"), /unsupported host operation/);
    await assert.rejects(native.updater.update(), /unsupported host operation/);
    const plugin = Object.keys(pluginMethods)[0], method = Object.keys(pluginMethods[plugin])[0];
    await assert.rejects(native.pluginHelpers[plugin][method](), /unsupported host operation/);
    assert.equal(vm.runInContext("typeof process", context), "undefined");
    assert.equal(vm.runInContext("typeof require", context), "undefined");
    assert.equal(native.invoke, undefined);
});
