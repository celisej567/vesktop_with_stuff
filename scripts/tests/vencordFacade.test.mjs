/* SPDX-License-Identifier: GPL-3.0-or-later */
import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { buildFacade } from "../tauri/build-vencord-facade.mjs";

const directory = process.env.VESKTOP_VENCORD_TEST_DIR;
test("reviewed Vencord facade works without Electron or Node globals", { skip: !directory }, async () => {
    const source = await buildFacade(directory);
    const context = vm.createContext({});
    const factory = vm.runInContext(source, context);
    const calls = [], events = new Map();
    const settings = { autoUpdate: false };
    let parseTheme, stripBOM;
    const facade = factory({
        prepareThemeParser(parser, strip) { parseTheme = parser; stripBOM = strip; },
        readSync(channel) {
            calls.push([channel]);
            if (channel === "VencordGetPluginIpcMethodMap") return {};
            if (channel === "VencordGetSettings") return settings;
            throw new Error("unsupported sync channel");
        },
        async invoke(channel, ...args) {
            calls.push([channel, ...args]);
            if (channel === "VencordSetSettings") return;
            throw new Error("unsupported host operation");
        },
        on(channel, callback) { events.set(channel, callback); }
    }, { versions: { tauri: "2" } });
    const metadata = parseTheme(stripBOM("\ufeff/**\n * @name Local Theme\n * @author Tester\n */\nbody{}"), "local.css");
    assert.equal(metadata.name, "Local Theme");
    assert.equal(metadata.author, "Tester");
    assert.equal(metadata.fileName, "local.css");
    assert.equal(facade.settings.get(), settings);
    await facade.settings.set({ autoUpdate: true }, "autoUpdate");
    assert.equal(calls.at(-1)[0], "VencordSetSettings");
    assert.equal(calls.at(-1)[2], "autoUpdate");
    let css;
    facade.quickCss.addChangeListener(value => { css = value; });
    events.get("VencordQuickCssUpdate")(null, "body{}");
    assert.equal(css, "body{}");
    assert.equal(facade.native.getVersions().tauri, "2");
    await assert.rejects(facade.native.openExternal("file:///etc/passwd"), /unsupported host operation/);
    assert.equal(vm.runInContext("typeof require", context), "undefined");
    assert.equal(vm.runInContext("typeof process", context), "undefined");
    assert.equal(facade.invoke, undefined);
    assert.deepEqual(Object.keys(facade), ["themes", "updater", "settings", "quickCss", "native", "csp", "pluginHelpers"]);
});

test("source-map mutation is rejected even with matching JS artifacts", { skip: !directory }, async () => {
    const scratch = await mkdtemp(resolve(tmpdir(), "vesktop-vencord-test-"));
    try {
        const manifest = JSON.parse(await readFile(new URL("../../src-tauri/vencord-compatibility.json", import.meta.url), "utf8"));
        for (const name of Object.keys({ ...manifest.files, ...manifest.build_sources })) {
            await copyFile(resolve(directory, name), resolve(scratch, name));
        }
        await writeFile(resolve(scratch, "vencordDesktopPreload.js.map"), "{}");
        await assert.rejects(buildFacade(scratch), /unreviewed snapshot/);
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
});
