import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { build } from "esbuild";

// Execute the actual patch entry points, with the Discord boundary replaced by test doubles.
test("only WebRTC installs browser capture hooks and encoded-frame patches", async () => {
    const { outputFiles } = await build({
        stdin: {
            contents: ["screenShareFixes", "vaapiH264", "fixStreamConstraints", "hideVenmicInput"]
                .map(name => `import "./src/renderer/patches/${name}";`)
                .join("\n"),
            resolveDir: process.cwd()
        },
        bundle: true,
        write: false,
        format: "iife",
        plugins: [
            {
                name: "mock-discord",
                setup(build) {
                    build.onResolve(
                        {
                            filter: /^(?:@vencord\/|file:\/\/|renderer\/(?:settings|utils|components\/)|\.\/settings$|\.\/shared$)/
                        },
                        args => ({
                            path: args.path,
                            namespace: "mock"
                        })
                    );
                    build.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
                        contents: `export const Settings = {store: {voiceEngine: globalThis.engine}};
                        export const isLinux = true, Logger = class {}, State = {}, FluxDispatcher = {}, MediaEngineStore = {};
                        export const currentSettings = {}, addPatch = p => globalThis.registered.push(p);
                        export default "";`
                    }));
                }
            }
        ]
    });
    for (const engine of ["webrtc", "discord", "vesktop"]) {
        const original = () => {};
        const devices = { getDisplayMedia: original, getUserMedia: original };
        const track = { prototype: { applyConstraints: original } };
        const registered: unknown[] = [];
        runInNewContext(outputFiles[0].text, {
            engine,
            window: {},
            navigator: { mediaDevices: devices },
            MediaStreamTrack: track,
            registered
        });
        const enabled = engine === "webrtc";
        assert.equal(devices.getDisplayMedia !== original, enabled, engine);
        assert.equal(devices.getUserMedia !== original, enabled, engine);
        assert.equal(track.prototype.applyConstraints !== original, enabled, engine);
        assert.equal(registered.length, enabled ? 3 : 0, engine);
    }
});
