/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2023 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { execFile } from "child_process";
import { readFile } from "fs/promises";
import { hostname } from "os";
import { join } from "path";
import { promisify } from "util";

// SMBIOS System Enclosure types, also exposed by Win32_SystemEnclosure.
const portable = new Set([8, 9, 10, 14, 31, 32]);
const desktop = new Set([3, 4, 5, 6, 7, 13, 15, 16, 24, 35, 36]);

async function readChassis() {
    if (process.platform === "linux") return [Number(await readFile("/sys/class/dmi/id/chassis_type", "utf8"))];
    if (process.platform === "win32" && process.env.SystemRoot) {
        const exe = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
        const { stdout } = await promisify(execFile)(
            exe,
            ["-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_SystemEnclosure).ChassisTypes"],
            { windowsHide: true, timeout: 3000 }
        );
        return stdout.trim().split(/\s+/).map(Number);
    }
    return [];
}

let chassis: Promise<number[]> | undefined;

export async function getVoiceDevice() {
    return describeVoiceDevice(process.platform, hostname().trim(), await (chassis ??= readChassis().catch(() => [])));
}

export function describeVoiceDevice(os: NodeJS.Platform, name: string, types: number[]) {
    const windows = os === "win32";
    const platform = windows ? "windows" : os === "darwin" ? "mac" : "linux";
    const generated = windows && /^(DESKTOP|LAPTOP)-[A-Z0-9]{7}$/i.test(name);
    let formFactor = generated && /^LAPTOP-/i.test(name) ? "laptop" : "desktop";
    if (types.some(t => portable.has(t))) formFactor = "laptop";
    else if (types.includes(30)) formFactor = "tablet";
    else if (types.some(t => desktop.has(t))) formFactor = "desktop";
    return { platform, formFactor, name: generated || !name ? null : name };
}
