/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2023 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import crypto from "crypto";
import os from "os";

import { BrowserWindow, net, OnBeforeSendHeadersListenerDetails } from "electron";

type TargetPlatform = "win" | "linux";
type ReleaseChannel = "stable" | "ptb" | "canary";

interface SpoofState {
    platform: TargetPlatform;
    clientVersion: string;
    electronVersion: string;
    chromeVersion: string;
    appState: "focused" | "unfocused";
}

const isWindows = process.platform === "win32";

// X-Super-Properties and CDP. Dont forget to change it here in case
const state: SpoofState = {
    platform: isWindows ? "win" : "linux",
    clientVersion: isWindows ? "1.0.9271" : "1.0.172", // fallback
    electronVersion: process.versions.electron || "45.5.0",
    chromeVersion: process.versions.chrome || "156.0.8078.109",
    appState: "focused"
};

const SESSION_IDS = {
    client_launch_id: crypto.randomUUID(),
    launch_signature: crypto.randomUUID(),
    client_heartbeat_session_id: crypto.randomUUID()
};

export interface SpoofPropertiesPayload {
    properties: Record<string, unknown>;
    deleteKeys: string[];
}

// asking for a newer number version
export async function fetchLatestDiscordVersion(branch?: string): Promise<void> {
    const channel: ReleaseChannel = branch === "ptb" || branch === "canary" ? branch : "stable";
    try {
        if (state.platform === "win") {
            // /api/updates/stable?platform=win returns legacy 0.0.311; modern Windows host version is in the distro manifest
            const url = `https://updates.discord.com/distributions/app/manifests/latest?channel=${channel}&platform=win&arch=x64`;
            const res = await net.fetch(url, { signal: AbortSignal.timeout(4000) });
            if (!res.ok) return;

            const data = (await res.json()) as { full?: { host_version?: number[] } };
            const parts = data.full?.host_version;
            if (Array.isArray(parts) && parts.length === 3 && parts.every(n => Number.isInteger(n) && n >= 0)) {
                state.clientVersion = parts.join(".");
            }
            return;
        }

        const url = `https://discord.com/api/updates/${channel}?platform=linux`;
        const res = await net.fetch(url, { signal: AbortSignal.timeout(4000) });
        if (!res.ok) return;

        const data = (await res.json()) as { name?: string };
        if (data.name && /^\d+\.\d+\.\d+$/.test(data.name)) {
            state.clientVersion = data.name;
        }
    } catch {
        // fallback
    }
}

function getChromeMajor(): string {
    return state.chromeVersion.split(".")[0];
}

export function buildUserAgent(): string {
    const osToken = state.platform === "win" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64";

    return (
        `Mozilla/5.0 (${osToken}) AppleWebKit/537.36 (KHTML, like Gecko) ` +
        `discord/${state.clientVersion} Chrome/${state.chromeVersion} ` +
        `Electron/${state.electronVersion} Safari/537.36`
    );
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
    const lower = name.toLowerCase();
    return Object.keys(headers).some(key => key.toLowerCase() === lower);
}

function setHeader(headers: Record<string, string>, name: string, value: string): void {
    const lower = name.toLowerCase();
    for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === lower) {
            delete headers[key];
        }
    }
    headers[name] = value;
}

export function getSpoofPropertiesPayload(): SpoofPropertiesPayload {
    const properties: Record<string, unknown> = {
        os: state.platform === "win" ? "Windows" : "Linux",
        browser: "Discord Client",
        client_version: state.clientVersion,
        os_arch: "x64",
        app_arch: "x64",
        has_client_mods: false,
        browser_user_agent: buildUserAgent(),
        browser_version: state.electronVersion,
        client_launch_id: SESSION_IDS.client_launch_id,
        launch_signature: SESSION_IDS.launch_signature,
        client_heartbeat_session_id: SESSION_IDS.client_heartbeat_session_id,
        client_app_state: state.appState
    };

    const deleteKeys = ["referrer", "referring_domain", "referrer_current", "referring_domain_current"];

    if (state.platform === "win") {
        properties.os_version = "10.0.26300";
        properties.os_version_is_release = true;
        properties.os_sdk_version = "26300";
        properties.os_build_revision = "9974";
        properties.native_build_number = 99848;
    } else {
        properties.os_version = os.release();
        deleteKeys.push("os_version_is_release", "os_sdk_version", "os_build_revision", "native_build_number");
    }

    return { properties, deleteKeys };
}

function patchSuperProperties(headers: Record<string, string>): void {
    const payload = getSpoofPropertiesPayload();

    for (const key of Object.keys(headers)) {
        const lower = key.toLowerCase();
        if (lower !== "x-super-properties" && lower !== "x-track") continue;

        try {
            const original = JSON.parse(Buffer.from(headers[key], "base64").toString("utf8"));

            const baseProps: Record<string, unknown> = {
                ...original,
                ...payload.properties,
                client_launch_id: original.client_launch_id ?? payload.properties.client_launch_id,
                launch_signature: original.launch_signature ?? payload.properties.launch_signature,
                client_heartbeat_session_id:
                    original.client_heartbeat_session_id ?? payload.properties.client_heartbeat_session_id
            };

            for (const delKey of payload.deleteKeys) {
                delete baseProps[delKey];
            }

            headers[key] = Buffer.from(JSON.stringify(baseProps), "utf8").toString("base64");
        } catch {
            // somehow not valid. dont touch it.
        }
    }
}

export function applySpoofHeaders(details: OnBeforeSendHeadersListenerDetails): void {
    const headers = details.requestHeaders;
    const major = getChromeMajor();

    setHeader(headers, "User-Agent", buildUserAgent());

    if (hasHeader(headers, "Sec-CH-UA")) {
        setHeader(headers, "Sec-CH-UA", `"Not?A_Brand";v="24", "Chromium";v="${major}"`);
        setHeader(headers, "Sec-CH-UA-Mobile", "?0");
        setHeader(headers, "Sec-CH-UA-Platform", state.platform === "win" ? '"Windows"' : '"Linux"');
    }

    if (/^https:\/\/(ptb\.|canary\.)?discord\.com\/api\//.test(details.url)) {
        patchSuperProperties(headers);
    }
}

export function initWindowSpoof(win: BrowserWindow): void {
    const ua = buildUserAgent();
    win.webContents.session.setUserAgent(ua);
    win.webContents.setUserAgent(ua);
}

export function bindWindowStateTracking(win: BrowserWindow): void {
    state.appState = win.isFocused() ? "focused" : "unfocused";
    win.on("focus", () => {
        state.appState = "focused";
    });
    win.on("blur", () => {
        state.appState = "unfocused";
    });
}

export async function applyCdpSpoof(win: BrowserWindow): Promise<void> {
    if (win.isDestroyed()) return;
    const { debugger: dbg } = win.webContents;
    const major = getChromeMajor();

    try {
        if (!dbg.isAttached()) dbg.attach("1.3");

        await dbg.sendCommand("Emulation.setUserAgentOverride", {
            userAgent: buildUserAgent(),
            platform: state.platform === "win" ? "Win32" : "Linux x86_64",
            userAgentMetadata: {
                brands: [
                    { brand: "Not?A_Brand", version: "24" },
                    { brand: "Chromium", version: major }
                ],
                fullVersionList: [
                    { brand: "Not?A_Brand", version: "24.0.0.0" },
                    { brand: "Chromium", version: state.chromeVersion }
                ],
                platform: state.platform === "win" ? "Windows" : "Linux",
                platformVersion: state.platform === "win" ? "10.0.0" : "",
                architecture: "x86",
                model: "",
                mobile: false
            }
        });
    } catch (err) {
        console.error("[Spoof] CDP attach failed:", err);
    }
}
