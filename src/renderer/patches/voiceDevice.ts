/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2023 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addPatch } from "./shared";

// Global desktop detection also enables startup code that requires the full
// DiscordNative bridge. Only opt into desktop UI in the tabs experiment.
addPatch({
    patches: [
        {
            find: "2026-12-desktop-channel-tabs",
            replacement: {
                match: /\(0,\i\.xl\)\(\)/g,
                replace: '($&||["win32","linux","darwin"].includes(VesktopNative.app.platform))'
            }
        },
        {
            find: 'formFactor:"browser",name:null',
            replacement: {
                match: /if\(!\(0,\i\.\i\)\(\)\)return(\{platform:"web",formFactor:"browser",name:null\})/,
                replace: "if(!window.DiscordNative)return VesktopNative.app.getVoiceDevice().catch(() => ($1))"
            }
        }
    ]
});
