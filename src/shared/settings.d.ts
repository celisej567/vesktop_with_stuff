/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2023 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Rectangle } from "electron";

import type { KeyBind } from "./utils/keybind";

export interface Settings {
    discordBranch: "stable" | "canary" | "ptb";
    transparencyOption: "none" | "mica" | "tabbed" | "acrylic";
    webRTCIPHandlingPolicy:
        | "default"
        | "default_public_interface_only"
        | "default_public_and_private_interfaces"
        | "disable_non_proxied_udp";
    tray: boolean;
    minimizeToTray: boolean;
    autoStartMinimized: boolean;
    openLinksWithElectron: boolean;
    staticTitle: boolean;
    enableMenu: boolean;
    enableShadow: boolean;
    enableRoundedCorners: boolean;
    disableSmoothScroll: boolean;
    hardwareAcceleration: boolean;
    hardwareVideoAcceleration: boolean;
    hardwareVideoEncoding: boolean;
    arRPC: boolean;
    appBadge: boolean;
    enableTaskbarFlashing: boolean;
    disableMinSize: boolean;
    clickTrayToShowHide: boolean;
    nativeTitleBar: boolean;

    enableSplashScreen: boolean;
    splashTheming: boolean;
    splashPixelated: boolean;
    splashColor?: string;
    splashBackground?: string;

    spellCheckLanguages?: string[];

    /**
     * Voice & video engine: Chromium's WebRTC (the web app's own), the official client's discord_voice (when
     * installed) or Vesktop's own vesktop_media. See main/discordVoice.ts
     */
    voiceEngine?: "webrtc" | "discord" | "vesktop";
    /** @deprecated replaced by voiceEngine (migrated on start-up) */
    nativeVoice?: boolean;
    /** Custom path to a directory containing discord_voice's index.js and discord_voice.node (Discord engine) */
    nativeVoiceModulePath?: string;
    /** @deprecated replaced by voiceEngine "vesktop" (migrated on start-up) */
    nativeVoiceOwnEngine?: boolean;
    /**
     * vesktop_media: H.264 / H.265 encoder. "auto" (hardware first), "hardware" (any GPU encoder), "software"
     * (x264 / x265), or a GPU encoder first: "nvenc" (NVIDIA), "amf" (AMD, Windows), "vaapi" (AMD / Intel, Linux)
     */
    nativeVoiceCapturePipeline?: "auto" | "hybrid" | "gpu-resident";
    nativeVoiceVideoEncoder?: "auto" | "hardware" | "software" | "nvenc" | "amf" | "vaapi";
    /**
     * vesktop_media: tuning of the H.264 / H.265 encoder. preset: "auto" (ours), "speed", "balanced", "quality";
     * aq (adaptive quantization): "auto" (the encoder's default), "on", "off"; bufferMs: the rate control buffer in
     * ms, 0 = ours (500)
     */
    nativeVoiceVideoTuning?: { preset?: string; aq?: string; bufferMs?: number };
    /** vesktop_media: the model behind Discord's noise cancellation flag: RNNoise (default) or DeepFilterNet */
    nativeVoiceNoiseModel?: "RNNOISE" | "DEEPFILTERNET";
    /** vesktop_media: capture options per camera (by device guid), see renderer/nativeVoiceExtensions.ts */
    nativeVoiceDeviceOptions?: Record<string, NativeCameraOptions>;
    /** Settings persisted by discord_voice itself */
    nativeVoiceAppSettings?: Record<string, unknown>;

    audio?: {
        workaround?: boolean;

        deviceSelect?: boolean;
        granularSelect?: boolean;

        ignoreVirtual?: boolean;
        ignoreDevices?: boolean;
        ignoreInputMedia?: boolean;

        mute?: boolean;
        onlySpeakers?: boolean;
        onlyDefaultSpeakers?: boolean;
    };

    keyBinds?: KeyBind[];
    /** Wayland only. Whether to register our actions with the GlobalShortcuts portal */
    globalShortcutsPortal?: boolean;
}

export interface State {
    maximized?: boolean;
    minimized?: boolean;
    windowBounds?: Rectangle;

    firstLaunch?: boolean;

    steamOSLayoutVersion?: number;
    linuxAutoStartEnabled?: boolean;

    vencordDir?: string;

    updater?: {
        ignoredVersion?: string;
        snoozeUntil?: number;
    };
}

export interface NativeCameraOptions {
    /** 0 / missing: whatever Discord asks for */
    width?: number;
    height?: number;
    frameRate?: number;
    /** null / missing: leave the camera's setting alone */
    autofocus?: boolean | null;
}
