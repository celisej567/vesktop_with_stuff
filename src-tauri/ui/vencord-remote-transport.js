/* SPDX-License-Identifier: GPL-3.0-or-later */
// Remote-page adapter: host route when available, browser storage fallback, no filesystem API.
(function install(factory, bootstrap) {
    const settingsKey = "VesktopTauri.VencordSettings.v1";
    const cssKey = "VesktopTauri.QuickCSS.v1";
    let settings = { autoUpdate: false, autoUpdateNotification: false };
    const storage = (() => {
        let captured = null;
        try {
            if (typeof window !== "undefined" && window.localStorage) captured = window.localStorage;
            else if (typeof globalThis !== "undefined" && globalThis.localStorage) captured = globalThis.localStorage;
        } catch (_) {}
        const mem = new Map();
        return {
            getItem: (k) => {
                if (captured) {
                    try { return captured.getItem(k); } catch (_) {}
                }
                return mem.has(k) ? mem.get(k) : null;
            },
            setItem: (k, v) => {
                if (captured) {
                    captured.setItem(k, v);
                } else {
                    mem.set(k, String(v));
                }
            },
            removeItem: (k) => {
                if (captured) {
                    try { captured.removeItem(k); } catch (_) {}
                }
                mem.delete(k);
            }
        };
    })();
    try {
        const saved = JSON.parse(storage.getItem(settingsKey) || "{}");
        if (saved && typeof saved === "object" && !Array.isArray(saved)) settings = { ...settings, ...saved };
    } catch { /* Keep explicit defaults when browser storage is unavailable. */ }
    const listeners = new Map();
    const unsupported = channel => Promise.reject(new Error("Tauri experimental: unsupported host operation " + channel));
    const emit = (channel, data) => {
        for (const cb of listeners.get(channel) || []) {
            try { cb(null, data); } catch { console.error("Vencord host listener failed"); }
        }
    };
    const tauriInvoke = typeof window !== "undefined" && window.__TAURI__?.core?.invoke;
    const transport = {
        readSync(channel) {
            switch (channel) {
                case "VencordGetPluginIpcMethodMap": return structuredClone(bootstrap.pluginMethods);
                case "VencordGetSettings": return structuredClone(settings);
                case "VencordGetMonacoTheme": return "vs-dark";
                case "VencordSupportsWindowsMaterial": return false;
                default: throw new Error("Unsupported synchronous Vencord host read");
            }
        },
        async invoke(channel, ...args) {
            switch (channel) {
                case "VencordGetRendererCss": return bootstrap.rendererCss;
                case "VencordSetSettings": {
                    if (!args[0] || typeof args[0] !== "object" || Array.isArray(args[0])) throw new Error("Invalid settings");
                    const encoded = JSON.stringify(args[0]);
                    if (new TextEncoder().encode(encoded).length > 262144) throw new Error("Settings too large");
                    storage.setItem(settingsKey, encoded);
                    settings = JSON.parse(encoded);
                    if (tauriInvoke) {
                        try { await tauriInvoke("vencord_settings_set", { settings: args[0] }); } catch (_) {}
                    }
                    return;
                }
                case "VencordGetQuickCss": {
                    if (tauriInvoke) {
                        try {
                            const res = await tauriInvoke("vencord_quick_css_get");
                            if (typeof res === "string") return res;
                        } catch (_) {}
                    }
                    return storage.getItem(cssKey) || "";
                }
                case "VencordSetQuickCss": {
                    if (typeof args[0] !== "string" || new TextEncoder().encode(args[0]).length > 524288) throw new Error("Invalid CSS");
                    storage.setItem(cssKey, args[0]);
                    if (tauriInvoke) {
                        try { await tauriInvoke("vencord_quick_css_set", { css: args[0] }); } catch (_) {}
                    }
                    emit("VencordQuickCssUpdate", args[0]);
                    return;
                }
                case "VencordGetThemesList": {
                    if (tauriInvoke) {
                        try {
                            const list = await tauriInvoke("vencord_themes_list");
                            if (Array.isArray(list)) return list;
                        } catch (_) {}
                    }
                    return [];
                }
                case "VencordGetThemeSystemValues": {
                    if (tauriInvoke && typeof args[0] === "string") {
                        try {
                            const theme = await tauriInvoke("vencord_theme_get", { name: args[0] });
                            if (theme) return theme;
                        } catch (_) {}
                    }
                    return {};
                }
                case "VencordGetRepo": return { ok: true, value: "https://github.com/Vendicated/Vencord" };
                default: return unsupported(channel);
            }
        },
        on(channel, callback) {
            if (!["VencordQuickCssUpdate", "VencordThemeUpdate"].includes(channel)) throw new Error("Unsupported Vencord event");
            if (!listeners.has(channel)) listeners.set(channel, new Set());
            listeners.get(channel).add(callback);
        }
    };
    Object.defineProperty(globalThis, "VencordNative", { value: factory(transport, bootstrap), configurable: false, writable: false });
})
