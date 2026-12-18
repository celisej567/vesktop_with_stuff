/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Loads the official client's discord_voice module into this (non-sandboxed) renderer, exactly like
// Discord desktop does, and exposes it to the main world. See main/discordVoice.ts

import { ipcRenderer } from "electron/renderer";
import type { DiscordVoiceInfo } from "main/discordVoice";
import { IpcEvents } from "shared/IpcEvents";

import { hookVideoSinks } from "./nativeVoiceVideoSinks";
import { invoke, sendSync } from "./typedIpc";

function createDiscordNativeShim(info: DiscordVoiceInfo, features: Set<string>) {
    const appSettings = sendSync<Record<string, unknown>>(IpcEvents.NATIVE_VOICE_GET_SETTINGS);

    // The subset of window.DiscordNative that discord_voice's index.js uses
    return {
        isRenderer: true,
        process: { platform: process.platform },
        settings: {
            getSync: (key: string, defaultValue?: unknown) => (key in appSettings ? appSettings[key] : defaultValue),
            get: async (key: string, defaultValue?: unknown) => (key in appSettings ? appSettings[key] : defaultValue),
            set: (key: string, value: unknown) => {
                appSettings[key] = value;
                invoke(IpcEvents.NATIVE_VOICE_SET_SETTING, key, value);
            }
        },
        features: {
            declareSupported: (feature: string) => void features.add(feature),
            supports: (feature: string) => features.has(feature)
        },
        processUtils: {
            getMainArgvSync: () => [] as string[]
        },
        fileManager: {
            getModuleDataPathSync: () => info.dataDir,
            getAndCreateLogDirectorySync: () => info.logDir
        },
        nativeModules: {
            getModulePath: (name: string) => (name === "discord_krisp" ? info.krispPath : null)
        },
        app: {
            relaunch: () => invoke(IpcEvents.RELAUNCH)
        }
    };
}

/**
 * discord_voice keeps the mic test loopback attached to the device that was active when it started, so
 * after switching the input device the test goes silent. Restart the loopback whenever the device changes
 */
function hookLoopback(raw: any) {
    const { setLoopback, setInputDevice } = raw;
    if (typeof setLoopback !== "function" || typeof setInputDevice !== "function") return;

    let loopback: { options: unknown; rest: unknown[] } | null = null;

    raw.setLoopback = (enabled: boolean, options: unknown, ...rest: unknown[]) => {
        loopback = enabled ? { options, rest } : null;
        return setLoopback(enabled, options, ...rest);
    };

    raw.setInputDevice = (...args: unknown[]) => {
        const res = setInputDevice(...args);

        if (loopback) {
            const { options, rest } = loopback;
            setLoopback(false, options, ...rest);
            setLoopback(true, options, ...rest);
        }

        return res;
    };
}

export function loadDiscordVoice() {
    const info = sendSync<DiscordVoiceInfo | null>(IpcEvents.NATIVE_VOICE_GET_INFO);
    if (!info) return null;

    if (process.sandboxed) {
        console.error("[NativeVoice] Can't load discord_voice in a sandboxed renderer");
        return null;
    }

    const features = new Set<string>();
    const shim = createDiscordNativeShim(info, features);

    // index.js reads window.DiscordNative while it is being evaluated. Due to context isolation this
    // only exists in the preload's world, Discord's code never sees it
    const w = window as any;
    w.DiscordNative = shim;
    try {
        // Node modules like "path" can't be imported at the top of this file: the preload also runs
        // sandboxed (native voice disabled), where only a few electron modules are available
        const { join } = require("path") as typeof import("path");
        const raw = require(join(info.modulePath, info.nodeFile));
        if (info.engine === "vesktop" && typeof raw.setLocalPreviewVisible === "function") {
            const visibilityEvent = IpcEvents.NATIVE_VOICE_PREVIEW_VISIBILITY;
            ipcRenderer.on(visibilityEvent, (_, visible: boolean) => raw.setLocalPreviewVisible(visible));
            raw.setLocalPreviewVisible(sendSync<boolean>(visibilityEvent));
        }
        const sinks = hookVideoSinks(raw, info.engine === "vesktop");
        hookLoopback(raw);
        const engine = require(join(info.modulePath, "index.js"));

        console.log(`[NativeVoice] Loaded ${info.nodeFile} from ${info.modulePath}`);

        return {
            /** "discord" (the official discord_voice) or "vesktop" (vesktop_media) */
            engineKind: info.engine,
            modulePath: info.modulePath,
            engine,
            features: [...features],
            setDirectFrameConsumer: sinks.setDirectFrameConsumer
        };
    } catch (e) {
        console.error("[NativeVoice] Failed to load discord_voice", e);
        return null;
    } finally {
        delete w.DiscordNative;
    }
}
