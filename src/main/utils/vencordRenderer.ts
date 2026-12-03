/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export function suppressVesktopStartupUpdatePrompt(source: string) {
    // Vencord's required VesktopPatches plugin checks the upstream version at startup.
    // Suppress its standalone prompt for this manually updated build.
    return source.replace(
        /(\bname:\s*["']VesktopPatches["'][^{}]{0,512}\b)start\s*\(\s*\)\s*\{\s*(?:[\w$]+\s*&&\s*|if\s*\(\s*[\w$]+\s*\)\s*)([\w$]+)\s*\(\s*\)\s*;?\s*\}/,
        (match, prefix: string, dialog: string) => {
            const name = dialog.replaceAll("$", "\\$");
            // The warning can build its modal inside a nested callback and use default arguments.
            // Stop at the next function so a different startup handler cannot match the warning.
            const handlerStart = new RegExp(`\\bfunction\\s+${name}\\s*\\([^)]*\\)\\s*\\{`).exec(source);
            if (!handlerStart) return match;

            const handler = source
                .slice(handlerStart.index + handlerStart[0].length, handlerStart.index + 2048)
                .split(/\bfunction\s+[\w$]+\s*\(/, 1)[0];
            const isUpdateDialog = /\btitle:\s*["']Outdated Vesktop["']/.test(handler);
            return isUpdateDialog ? `${prefix}start(){}` : match;
        }
    );
}
