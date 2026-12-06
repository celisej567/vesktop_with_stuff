/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2023 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Settings } from "./settings";

// Engine changes take effect after restart, just like the native preload bridge.
export const useWebRtcEngine = (Settings.store.voiceEngine ?? "webrtc") === "webrtc" && !window.VesktopDiscordVoice;
