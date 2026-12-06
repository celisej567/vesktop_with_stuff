/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { readFile, stat, writeFile } from "fs/promises";

import type { DetectableGame, RunningGame } from "@vencord/game-detection";

import { listProcessCandidates, type ProcessCandidate } from "./candidates";
export type { ProcessCandidate } from "./candidates";

const DATABASE_URL = "https://discord.com/api/v9/applications/detectable";
const DATABASE_MAX_AGE = 24 * 60 * 60 * 1000;
const SCAN_INTERVAL = 5000;

// Used to toggle streamer mode, not a real application
export const STREAMER_MODE_ID = "STREAMERMODE";
const OBS: DetectableGame = {
    id: STREAMER_MODE_ID,
    name: "OBS",
    executables: [
        { is_launcher: false, name: "obs", os: "linux" },
        { is_launcher: false, name: "obs.exe", os: "win32" }
    ]
};

// Discord lists Firefox separately in non-games-v1.json. Keep its non-game ID
// so the renderer can classify it with the other observed desktop applications.
const FIREFOX_ID = "1491208267928703226";

export function withFirefox(database: DetectableGame[], platform: NodeJS.Platform): DetectableGame[] {
    if (platform !== "linux" && platform !== "win32") return database;
    const name = platform === "win32" ? "firefox.exe" : "firefox";
    const rule = { name, os: platform, is_launcher: false };
    const firefox = database.find(app => app.id === FIREFOX_ID);
    if (!firefox) return [...database, { id: FIREFOX_ID, name: "Firefox", executables: [rule] }];
    if (firefox.executables?.some(exe => exe.os === platform && exe.name === name)) return database;
    return database.map(app => (app === firefox ? { ...app, executables: [...(app.executables ?? []), rule] } : app));
}

export type { RunningGame as DetectedGame } from "@vencord/game-detection";

export interface GameDetectionOptions {
    // Path of the native addon. It can't be bundled, so the host decides where it lives
    nativePath: string;
    cachePath: string;
    onCandidates(processes: ProcessCandidate[]): void;
    onChange(game: RunningGame, running: boolean): void;
}

async function loadDatabase(cachePath: string): Promise<DetectableGame[]> {
    const stats = await stat(cachePath).catch(() => null);

    if (!stats || Date.now() - stats.mtimeMs > DATABASE_MAX_AGE) {
        try {
            const res = await fetch(DATABASE_URL, {
                headers: stats ? { "If-Modified-Since": stats.mtime.toUTCString() } : {}
            });

            if (res.ok) await writeFile(cachePath, await res.text());
            else if (res.status !== 304) throw new Error(`HTTP ${res.status}`);
        } catch (e) {
            console.warn("[RPC:Games] Failed to update database, continuing with cached one:", e);
        }
    }

    return JSON.parse(await readFile(cachePath, "utf8"));
}

export function startGameDetection({ nativePath, cachePath, onCandidates, onChange }: GameDetectionOptions) {
    const games = new Map<string, RunningGame>();
    let candidates: ProcessCandidate[] = [];
    let stopped = false;
    const timers = new Set<NodeJS.Timeout>();

    // Local candidates stay available even when the catalog or native detector is unavailable.
    async function poll(scan: () => Promise<void>) {
        try {
            await scan();
        } catch (e) {
            console.error("[RPC:Games] Scan failed:", e);
        }
        if (stopped) return;
        const timer = setTimeout(() => {
            timers.delete(timer);
            void poll(scan);
        }, SCAN_INTERVAL);
        timers.add(timer);
    }

    void poll(async () => {
        const next = await listProcessCandidates();
        if (stopped || JSON.stringify(next) === JSON.stringify(candidates)) return;
        candidates = next;
        onCandidates(next);
    });

    async function init() {
        const native: typeof import("@vencord/game-detection") = require(nativePath);
        const database = await loadDatabase(cachePath);
        if (stopped) return;
        const applications = withFirefox(database, process.platform);
        native.setDetectableDatabase([...applications, OBS]);

        await poll(async () => {
            const running = await native.getRunningGames();
            if (stopped) return;
            for (const game of running) {
                const prev = games.get(game.id);
                if (prev?.pid === game.pid && prev.path === game.path) continue;
                games.set(game.id, game);
                onChange(game, true);
            }
            for (const game of games.values()) {
                if (running.some(g => g.id === game.id)) continue;
                games.delete(game.id);
                onChange(game, false);
            }
        });
    }

    init().catch(e => console.error("[RPC:Games] Game detection unavailable:", e));

    return {
        getCandidates: () => candidates,
        getGames: () => [...games.values()],
        stop() {
            stopped = true;
            for (const timer of timers) clearTimeout(timer);
            timers.clear();
        }
    };
}
