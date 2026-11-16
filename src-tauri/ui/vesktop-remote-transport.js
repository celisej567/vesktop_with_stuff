/* SPDX-License-Identifier: GPL-3.0-or-later */
// Browser-only host boundary for reusing the Vesktop renderer. Native methods
// fail explicitly until a separately authorized, typed host route is provided.
(function install(bootstrap) {
    const key = "VesktopTauri.AppSettings.v1";
    let settings = { ...bootstrap.appDefaults, nativeTitleBar: true, tray: false, minimizeToTray: false, arRPC: false, appBadge: false, enableSplashScreen: false, voiceEngine: "webrtc" };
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
        const saved = JSON.parse(storage.getItem(key) || "{}");
        if (saved && typeof saved === "object" && !Array.isArray(saved)) settings = { ...settings, ...saved };
    } catch { /* Browser storage may be disabled. */ }
    const reject = name => Promise.reject(new Error("Tauri experimental: unsupported native operation " + name));
    const callbacks = new Set();
    const tauriInvoke = typeof window !== "undefined" && window.__TAURI__?.core?.invoke;
    const native = {
        app: {
            getVersion: () => bootstrap.appVersion,
            getRendererCss: async () => bootstrap.appRendererCss || "",
            onRendererCssUpdate: () => {},
            isOutdated: async () => false,
            getEnableHardwareAcceleration: () => settings.hardwareAcceleration,
            supportsWindowsTransparency: () => false,
            getRuntimeCapabilities: () => ({ experimental: true, nativeMedia: false, nativeOS: false }),
            setBadgeCount: count => {
                if (tauriInvoke && count >= 0) return tauriInvoke("app_set_badge_count", { count });
                return (typeof navigator !== "undefined" && navigator.setAppBadge && count >= 0) ? navigator.setAppBadge(count) : reject("setBadgeCount");
            },
            relaunch: () => reject("relaunch"), openUpdater: () => reject("openUpdater")
        },
        settings: {
            get: () => structuredClone(settings),
            async set(value) {
                if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid app settings");
                const encoded = JSON.stringify(value);
                if (new TextEncoder().encode(encoded).length > 262144) throw new Error("App settings too large");
                storage.setItem(key, encoded); settings = JSON.parse(encoded);
                if (tauriInvoke) {
                    try { await tauriInvoke("settings_set", { settings: value }); } catch {}
                }
            }
        },
        autostart: {
            isEnabled: () => false,
            enable: () => (tauriInvoke ? tauriInvoke("autostart_enable") : reject("autostart")),
            disable: () => (tauriInvoke ? tauriInvoke("autostart_disable") : reject("autostart"))
        },
        fileManager: { isUsingCustomVencordDir: () => true, showCustomVencordDir: () => reject("open directory"), selectVencordDir: () => reject("select directory"), chooseUserAsset: () => reject("choose asset") },
        voice: { getEngines: () => ({ discord: null, vesktop: null, active: "webrtc" }), listAudioApps: async () => null, findAudioApp: async () => null },
        spellcheck: { getAvailableLanguages: () => [], onSpellcheckResult: callback => callbacks.add(callback), offSpellcheckResult: callback => callbacks.delete(callback), replaceMisspelling: () => reject("spellcheck"), addToDictionary: () => reject("dictionary") },
        win: {
            focus: async () => {
                if (tauriInvoke) { try { return await tauriInvoke("win_focus"); } catch {} }
                if (typeof window !== "undefined" && window.focus) window.focus();
            },
            close: async () => {
                if (tauriInvoke) { try { return await tauriInvoke("win_close"); } catch {} }
                if (typeof window !== "undefined" && window.close) window.close();
            },
            minimize: () => (tauriInvoke ? tauriInvoke("win_minimize") : reject("minimize")),
            maximize: () => (tauriInvoke ? tauriInvoke("win_maximize") : reject("maximize")),
            flashFrame: () => reject("flashFrame"),
            setDevtoolsCallbacks: () => {}
        },
        capturer: { getLargeThumbnail: () => reject("capture thumbnail") },
        virtmic: { list: async () => ({ ok: false, isGlibCxxOutdated: false }), start: () => reject("virtual microphone"), startSystem: () => reject("virtual microphone"), unmute: () => reject("virtual microphone"), stop: async () => {} },
        startupTiming: { log: () => {} },
        debug: { launchGpu: () => reject("Chromium diagnostics"), launchWebrtcInternals: () => reject("Chromium diagnostics") },
        commands: { onCommand: () => {}, respond: () => reject("renderer command response") }
    };
    Object.defineProperty(globalThis, "VesktopNative", { value: native, configurable: false, writable: false });
})
