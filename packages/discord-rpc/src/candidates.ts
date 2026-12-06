/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import { execFile } from "node:child_process";
import { readlink, readdir, stat } from "node:fs/promises";
import { basename } from "node:path";
import { promisify } from "node:util";

export interface ProcessCandidate {
    pid: number;
    path: string;
}

const run = promisify(execFile);

// Candidates are local choices for "Add it", separate from recognized activity.
// Only read executable paths, never process arguments or environments.
export async function listProcessCandidates(): Promise<ProcessCandidate[]> {
    let processes: ProcessCandidate[];
    if (process.platform === "linux") {
        processes = [];
        const uid = process.getuid!();
        for (const entry of await readdir("/proc")) {
            if (!/^\d+$/.test(entry)) continue;
            try {
                const dir = "/proc/" + entry;
                if ((await stat(dir)).uid !== uid) continue;
                const path = await readlink(dir + "/exe");
                if (path.startsWith("/") && !path.endsWith(" (deleted)")) processes.push({ pid: Number(entry), path });
            } catch {
                // Processes can exit or become inaccessible between readdir and readlink.
            }
        }
    } else if (process.platform === "win32") {
        const { stdout } = await run(
            "powershell.exe",
            [
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Path } | ForEach-Object { [string]$_.Id + [char]9 + $_.Path }"
            ],
            { windowsHide: true, timeout: 5000 }
        );
        processes = parseRows(stdout);
    } else if (process.platform === "darwin") {
        const { stdout } = await run("/bin/ps", ["-U", String(process.getuid!()), "-o", "pid=,comm="], {
            timeout: 5000
        });
        processes = parseRows(stdout).filter(p => p.path.includes(".app/Contents/MacOS/"));
    } else return [];

    // Multiple renderer/helper processes using the same executable need just one entry.
    const paths = new Set<string>();
    return processes
        .sort((a, b) => a.pid - b.pid)
        .filter(p => {
            if (!basename(p.path) || paths.has(p.path)) return false;
            paths.add(p.path);
            return true;
        });
}

function parseRows(output: string): ProcessCandidate[] {
    return output.split(/\r?\n/).flatMap(line => {
        const row = /^\s*(\d+)\s+(.+)$/.exec(line);
        return row ? [{ pid: Number(row[1]), path: row[2].replaceAll("\\", "/") }] : [];
    });
}
