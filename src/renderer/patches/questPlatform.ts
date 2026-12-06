/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addPatch } from "./shared";

// The quest panel asks DiscordNative for the OS. Use the Electron preload's OS
// for its web and macOS messages, including the macOS streaming restriction.
addPatch({
    patches: [
        {
            find: "lastPlatformProgress:null,selectedPlatform:",
            replacement: {
                match: /\(0,\i\.\i\)\(\)(&&\i&&!\(0,\i\.\i\)\(\i\),\i=)\(0,\i\.\i\)\(\)(?=&&\i\.taskType===\i\.\i\.STREAM_ON_DESKTOP)/,
                replace:
                    '(!["linux","darwin","win32"].includes(VesktopNative.app.platform))$1(VesktopNative.app.platform==="darwin")'
            }
        }
    ]
});
