/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2023 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { contextBridge, ipcRenderer, webFrame } from "electron/renderer";

import { IpcEvents } from "../shared/IpcEvents";
import { loadDiscordVoice } from "./discordVoice";
import { VesktopNative } from "./VesktopNative";

// Patch Gateway OP 2 IDENTIFY properties in the page world before Discord opens the WebSocket,
// keeping WS properties consistent with X-Super-Properties patched in main.
function installGatewayIdentifySpoof(spoof: { properties: Record<string, unknown>; deleteKeys: string[] }) {
    const origSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data: Parameters<WebSocket["send"]>[0]) {
        if (
            typeof data === "string" &&
            data.includes('"properties"') &&
            this.url &&
            /gateway.*\.discord\.gg/i.test(this.url)
        ) {
            try {
                const parsed = JSON.parse(data);
                if (
                    parsed?.op === 2 &&
                    parsed.d &&
                    typeof parsed.d.properties === "object" &&
                    parsed.d.properties !== null
                ) {
                    const orig = parsed.d.properties;
                    const merged = Object.assign({}, orig, spoof.properties, {
                        client_launch_id: orig.client_launch_id ?? spoof.properties.client_launch_id,
                        launch_signature: orig.launch_signature ?? spoof.properties.launch_signature,
                        client_heartbeat_session_id:
                            orig.client_heartbeat_session_id ?? spoof.properties.client_heartbeat_session_id,
                        client_app_state: document.hasFocus() ? "focused" : "unfocused"
                    });
                    for (const key of spoof.deleteKeys) {
                        delete merged[key];
                    }
                    parsed.d.properties = merged;
                    data = JSON.stringify(parsed);
                }
            } catch {
                // ignore non-JSON payloads
            }
        }
        return origSend.call(this, data);
    };
}

try {
    const spoofPayload = ipcRenderer.sendSync(IpcEvents.GET_SPOOF_PROPERTIES);
    if (spoofPayload) {
        void webFrame.executeJavaScript(`(${installGatewayIdentifySpoof.toString()})(${JSON.stringify(spoofPayload)})`);
    }
} catch (error) {
    console.error("Failed to install Gateway IDENTIFY spoof:", error);
}

contextBridge.exposeInMainWorld("VesktopNative", VesktopNative);

const discordVoice = loadDiscordVoice();
if (discordVoice) contextBridge.exposeInMainWorld("VesktopDiscordVoice", discordVoice);

function watchDiscordStartup() {
    return new Promise<string | undefined>(resolve => {
        let startupError: string | undefined;
        let startupTimeout: number | undefined;

        function finish(message: string | undefined) {
            window.clearTimeout(startupTimeout);
            document.removeEventListener("DOMContentLoaded", onDomReady);
            window.removeEventListener("error", onError);
            window.removeEventListener("unhandledrejection", onUnhandledRejection);
            resolve(message);
        }

        function recordError(message: string, filename: string, error: unknown) {
            const detail = error instanceof Error ? error.message : message.replace(/^Uncaught Error: /, "");
            if (
                detail === "Sentry successfully disabled" ||
                detail === "ResizeObserver loop completed with undelivered notifications." ||
                detail === "ResizeObserver loop limit exceeded"
            ) {
                return;
            }

            const stack = error instanceof Error ? error.stack : undefined;
            if (!filename && !stack) {
                return;
            }

            const origin = stack?.split("\n").find(line => line.trimStart().startsWith("at ")) ?? filename;
            const fromMod = /file:\/\/\/(?:Vencord(?:Desktop)?Renderer\b|WebpackModule\d+\b)|\bVesktopRenderer\b/.test(
                origin
            );
            if (fromMod) {
                finish(message);
            } else {
                startupError ??= message;
            }
        }

        function onError(event: ErrorEvent) {
            recordError(event.message, event.filename, event.error);
        }

        function onUnhandledRejection(event: PromiseRejectionEvent) {
            if (event.reason instanceof Error) {
                recordError(event.reason.message, "", event.reason);
            }
        }

        function onDomReady() {
            startupTimeout = window.setTimeout(() => {
                const appMount = document.getElementById("app-mount");
                finish(appMount?.childElementCount === 0 ? (startupError ?? "Discord failed to mount") : undefined);
            }, 10_000);
        }

        window.addEventListener("error", onError);
        window.addEventListener("unhandledrejection", onUnhandledRejection);

        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", onDomReady, { once: true });
        } else {
            onDomReady();
        }
    });
}

async function loadRenderer() {
    // While sandboxed, Electron "polyfills" these APIs as local variables.
    // We have to pass them as arguments as they are not global
    Function(
        "require",
        "Buffer",
        "process",
        "clearImmediate",
        "setImmediate",
        ipcRenderer.sendSync(IpcEvents.GET_VENCORD_PRELOAD_SCRIPT)
    )(
        require,
        typeof Buffer !== "undefined" ? Buffer : process.sandboxed ? undefined : require("buffer").Buffer,
        process,
        typeof clearImmediate === "undefined" ? undefined : clearImmediate,
        typeof setImmediate === "undefined" ? undefined : setImmediate
    );

    const vencordScript = ipcRenderer.sendSync(IpcEvents.GET_VENCORD_RENDERER_SCRIPT);
    const hasVencord = await webFrame.executeJavaScript(`${vencordScript}\n;window.Vencord != null`);
    if (!hasVencord) {
        throw new Error("Vencord did not initialize window.Vencord");
    }

    await webFrame.executeJavaScript(ipcRenderer.sendSync(IpcEvents.GET_VESKTOP_RENDERER_SCRIPT));
}

async function checkDiscordStartup() {
    // The watcher runs in Discord's JavaScript world so it can read the original error stack.
    const error = await webFrame.executeJavaScript(`(${watchDiscordStartup.toString()})()`).catch(error => {
        console.error("Failed to check Discord startup:", error);
    });
    if (error) {
        throw new Error(error);
    }
}

Promise.all([checkDiscordStartup(), loadRenderer()]).catch(error => {
    console.error("Failed to initialize the Vesktop renderer:", error);
    return ipcRenderer.invoke(IpcEvents.RENDERER_STARTUP_ERROR, String(error));
});
