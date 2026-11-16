/* SPDX-License-Identifier: GPL-3.0-or-later */
// Trusted local initializer only. The adapter has no generic IPC/OS command.
(function install(factory, bootstrap) {
    let settings = bootstrap.settings;
    const listeners = new Map();
    let parseTheme, stripBOM;
    const emit = (channel, data) => {
        for (const callback of listeners.get(channel) || []) {
            try { callback(null, data); } catch { console.error("Host event listener failed"); }
        }
    };
    async function request(path, body) {
        const response = await fetch(path, body === undefined ? {} : {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
        });
        if (!response.ok) throw new Error("Host operation failed");
        return response.json();
    }
    const transport = {
        prepareThemeParser(parser, strip) { parseTheme = parser; stripBOM = strip; },
        readSync(channel) {
            switch (channel) {
                case "VencordGetPluginIpcMethodMap": return {};
                case "VencordGetSettings": return structuredClone(settings);
                case "VencordGetMonacoTheme": return "vs-dark";
                case "VencordSupportsWindowsMaterial": return false;
                default: throw new Error("Unsupported synchronous host operation");
            }
        },
        async invoke(channel, ...args) {
            switch (channel) {
                case "VencordSetSettings": {
                    const result = await request("settings", args[0]);
                    settings = result;
                    return;
                }
                case "VencordGetThemesList": {
                    const names = await request("themes");
                    const metadata = await Promise.all(names.map(async name => {
                        try { return parseTheme(stripBOM((await request("theme?name=" + encodeURIComponent(name))).css), name); }
                        catch { return null; }
                    }));
                    return metadata.filter(Boolean);
                }
                case "VencordGetThemeData": {
                    if (typeof args[0] !== "string") throw new Error("Invalid theme name");
                    const name = args[0].replace(/\?v=\d+$/, "");
                    return (await request("theme?name=" + encodeURIComponent(name))).css;
                }
                case "VencordGetQuickCss": return (await request("quickcss")).css;
                case "VencordSetQuickCss": {
                    const result = await request("quickcss", { css: args[0] });
                    emit("VencordQuickCssUpdate", result.css);
                    return;
                }
                case "VencordGetRendererCss": return bootstrap.rendererCss;
                default: throw new Error("Unsupported host operation: " + channel);
            }
        },
        on(channel, callback) {
            if (!["VencordQuickCssUpdate", "VencordThemeUpdate"].includes(channel)) throw new Error("Unsupported host event");
            if (!listeners.has(channel)) listeners.set(channel, new Set());
            listeners.get(channel).add(callback);
        }
    };
    const facade = factory(transport, bootstrap);
    Object.defineProperty(globalThis, "VencordNative", { value: facade, writable: false, configurable: false });
})
