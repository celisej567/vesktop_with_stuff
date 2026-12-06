import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { build } from "esbuild";

test("RPC keeps unregistered processes local and preserves catalog IDs across observer reloads", async () => {
    const { outputFiles } = await build({
        entryPoints: ["src/renderer/rpc.ts"],
        bundle: true,
        write: false,
        format: "iife",
        globalName: "rpc",
        plugins: [
            {
                name: "discord-boundaries",
                setup(build) {
                    build.onResolve({ filter: /^(?:@vencord\/|\.\/ipcCommands$)/ }, args => ({
                        path: args.path,
                        namespace: "mock"
                    }));
                    build.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
                        contents: `export const onIpcCommand = (key, fn) => globalThis.handlers.set(key, fn);
                    export const FluxDispatcher = {dispatch: e => globalThis.events.push(e)};
                    export const StreamerModeStore = {}, onceReady = new Promise(()=>{});
                    export const findByPropsLazy = () => ({}), findByCodeLazy = () => () => {};`
                    }));
                }
            }
        ]
    });
    type Game = { pid: number; id: string | null; name: string; hidden?: boolean; exePath: string };
    const events: { type: string; games: Game[] }[] = [];
    const handlers = new Map<string, (payload?: unknown) => void>();
    const ctx = { events, handlers, rpc: {} as { setObservedGamesCallback(fn: (games: Game[]) => void): void } };
    runInNewContext(outputFiles[0].text, ctx);
    const game = { id: "356879032584896512", name: "Garry's Mod", pid: 13, path: "/games/gmod" };
    const firefox = { pid: 12, path: "/usr/lib/firefox/firefox" };
    handlers.get("rpc:candidates")!([firefox, { pid: game.pid, path: game.path }]);
    handlers.get("rpc:game")!({ game, running: true });
    let observed: Game[] = [];
    ctx.rpc.setObservedGamesCallback(games => {
        observed = games;
    });
    assert.equal(observed.length, 1);
    assert.equal(observed[0].id, game.id);
    assert.equal(observed[0].name, game.name);
    assert.equal(observed[0].exePath, game.path);
    assert.ok(events.every(e => e.type === "CANDIDATE_GAMES_CHANGE"));
    const candidates = events.at(-1)!.games;
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].id, null);
    assert.equal(candidates[0].hidden, true);
    assert.equal(candidates[0].exePath, firefox.path);
    handlers.get("rpc:reset")!();
    assert.equal(observed.length, 0);
    assert.equal(events.at(-1)!.games.length, 0);
});

test("Linux Firefox augments the non-game catalog entry and preserves upstream rules", async () => {
    const { withFirefox } = await import("../../packages/discord-rpc/src/games");
    const game = { id: "1442729602559643668", name: "Firefox", executables: [] };
    const source = [
        { id: "1491208267928703226", name: "Firefox", executables: [{ os: "win32", name: "firefox.exe" }] },
        game
    ];
    const patched = withFirefox(source, "linux");
    assert.deepEqual(
        patched[0].executables?.map(rule => rule.os),
        ["win32", "linux"]
    );
    assert.equal(patched[1], game);
    assert.equal(source[0].executables.length, 1);
    assert.equal(withFirefox(patched, "linux"), patched);
    assert.equal(withFirefox([game], "linux")[1].id, source[0].id);
    const windows = withFirefox([game], "win32");
    assert.equal(windows[1].id, source[0].id);
    assert.deepEqual(windows[1].executables, [{ name: "firefox.exe", os: "win32", is_launcher: false }]);
    assert.equal(withFirefox(source, "win32"), source);
});
