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
    clientVersion: isWindows ? "1.0.9271" : "0.0.78", // fallback
    electronVersion: "44.11.5",
    chromeVersion: "152.0.7977.169",
    appState: "focused"
};

const SESSION_IDS = {
    client_launch_id: crypto.randomUUID(),
    launch_signature: crypto.randomUUID(),
    client_heartbeat_session_id: crypto.randomUUID()
};

// asking for a newer number version
export async function fetchLatestDiscordVersion(branch?: string): Promise<void> {
    const channel: ReleaseChannel = branch === "ptb" || branch === "canary" ? branch : "stable";
    try {
        const url = `https://discord.com/api/updates/${channel}?platform=${state.platform}`;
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

function setHeader(headers: Record<string, string>, name: string, value: string): void {
    const lower = name.toLowerCase();
    for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === lower) {
            delete headers[key];
        }
    }
    headers[name] = value;
}

function patchSuperProperties(headers: Record<string, string>): void {
    const key = Object.keys(headers).find(k => k.toLowerCase() === "x-super-properties");
    if (!key) return;

    try {
        const original = JSON.parse(Buffer.from(headers[key], "base64").toString("utf8"));

        const baseProps: Record<string, unknown> = {
            ...original,
            os: state.platform === "win" ? "Windows" : "Linux",
            browser: "Discord Client",
            client_version: state.clientVersion,
            os_arch: "x64",
            app_arch: "x64",
            has_client_mods: false,
            browser_user_agent: buildUserAgent(),
            browser_version: state.electronVersion,
            client_launch_id: original.client_launch_id ?? SESSION_IDS.client_launch_id,
            launch_signature: original.launch_signature ?? SESSION_IDS.launch_signature,
            client_heartbeat_session_id:
                original.client_heartbeat_session_id ?? SESSION_IDS.client_heartbeat_session_id,
            client_app_state: state.appState
        };

        if (state.platform === "win") {
            baseProps.os_version = "10.0.26300";
            baseProps.os_version_is_release = true;
            baseProps.os_sdk_version = "26300";
            baseProps.os_build_revision = "9974";
            baseProps.native_build_number = 99848;
        } else {
            baseProps.os_version = os.release();
            delete baseProps.os_version_is_release;
            delete baseProps.os_sdk_version;
            delete baseProps.os_build_revision;
            delete baseProps.native_build_number;
        }

        delete baseProps.referrer;
        delete baseProps.referring_domain;
        delete baseProps.referrer_current;
        delete baseProps.referring_domain_current;

        headers[key] = Buffer.from(JSON.stringify(baseProps), "utf8").toString("base64");
    } catch {
        // somehow not valid. dont touch it.
    }
}

export function applySpoofHeaders(details: OnBeforeSendHeadersListenerDetails): void {
    const headers = details.requestHeaders;
    const major = getChromeMajor();

    setHeader(headers, "User-Agent", buildUserAgent());

    // if this will change were screwed
    setHeader(headers, "Sec-CH-UA", `"Not?A_Brand";v="24", "Chromium";v="${major}"`);
    setHeader(headers, "Sec-CH-UA-Mobile", "?0");
    setHeader(headers, "Sec-CH-UA-Platform", state.platform === "win" ? '"Windows"' : '"Linux"');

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
