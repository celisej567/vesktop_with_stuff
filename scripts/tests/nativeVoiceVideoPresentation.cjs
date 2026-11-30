/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { mkdtemp, rm } = require("node:fs/promises");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");
const { buildSync } = require("esbuild");

async function exercisePresentation() {
    const results = [];
    for (const format of ["I420", "NV12", "RGBX"]) {
        const width = 16;
        const height = 16;
        const lumaSize = width * height;
        const video = document.createElement("video");
        video.width = video.height = 128;
        video.muted = true;
        video.playsInline = true;
        document.body.append(video);
        const track = new MediaStreamTrackGenerator({ kind: "video" });
        const writer = track.writable.getWriter();
        video.srcObject = new MediaStream([track]);
        try {
            let deliver;
            let write;
            let credits = 0;
            const register = (_id, sink) => {
                deliver = sink;
            };
            const raw = {
                setVideoOutputSink: register,
                signalVideoOutputSinkReady: () => {
                    credits++;
                }
            };
            if (format !== "RGBX") raw.setPlanarVideoOutputSink = register;
            const { setDirectFrameConsumer } = testVideoSinks.hookVideoSinks(raw, true);
            setDirectFrameConsumer("stream", frame => {
                write = writer.write(frame);
            });
            raw.addDirectVideoOutputSink("stream");

            const presented = new Promise(resolve => video.requestVideoFrameCallback(resolve));
            const playing = video.play();
            for (let frame = 0; frame < 8; frame++) {
                let image;
                if (format === "RGBX") {
                    const data = new Uint8ClampedArray(lumaSize * 4);
                    for (let offset = 0; offset < data.length; offset += 4) data.set([255, 0, 0, 255], offset);
                    image = { width, height, data };
                } else {
                    const data = new Uint8Array((lumaSize * 3) / 2).fill(81);
                    if (format === "I420") {
                        data.fill(90, lumaSize, (lumaSize * 5) / 4);
                        data.fill(240, (lumaSize * 5) / 4);
                    } else {
                        for (let offset = lumaSize; offset < data.length; offset += 2) data.set([90, 240], offset);
                    }
                    image = {
                        width,
                        height,
                        data,
                        timestamp: Math.round(performance.now() * 1000),
                        format
                    };
                }
                write = undefined;
                deliver(image);
                if (!write) throw new Error(`${format} did not reach the track writer`);
                await write;
                await new Promise(resolve => setTimeout(resolve, 30));
            }
            let timer;
            try {
                await Promise.race([
                    Promise.all([playing, presented]),
                    new Promise((_, reject) => {
                        timer = setTimeout(
                            () =>
                                reject(new Error(`${format} did not present a frame (readyState ${video.readyState})`)),
                            3000
                        );
                    })
                ]);
            } finally {
                clearTimeout(timer);
            }
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const context = canvas.getContext("2d");
            context.drawImage(video, 0, 0);
            results.push({
                format,
                width: video.videoWidth,
                height: video.videoHeight,
                pixel: [...context.getImageData(width / 2, height / 2, 1, 1).data],
                credits
            });
        } finally {
            track.stop();
            writer.releaseLock();
            video.srcObject = null;
            video.remove();
        }
    }
    return results;
}

function livePresentation(format) {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    document.body.append(video);
    const track = new MediaStreamTrackGenerator({ kind: "video" });
    const writer = track.writable.getWriter();
    video.srcObject = new MediaStream([track]);
    const playing = video.play();

    let deliver;
    let write;
    let credits = 0;
    const register = (_id, sink) => {
        deliver = sink;
    };
    const raw = {
        setVideoOutputSink: register,
        setPlanarVideoOutputSink: register,
        signalVideoOutputSinkReady: () => {
            credits++;
        }
    };
    testVideoSinks.hookVideoSinks(raw, true).setDirectFrameConsumer("stream", frame => {
        write = writer.write(frame);
    });
    raw.addDirectVideoOutputSink("stream");

    return async image => {
        const enteredAt = performance.timeOrigin + performance.now();
        let callbackId;
        const presented = new Promise(resolve => {
            callbackId = video.requestVideoFrameCallback(() => resolve(performance.timeOrigin + performance.now()));
        });
        let timer;
        let callbackAt;
        try {
            write = undefined;
            deliver({ ...image, data: Uint8Array.fromBase64(image.data) });
            if (!write) throw new Error("Frame did not reach the track writer");
            [, callbackAt] = await Promise.race([
                Promise.all([write, presented, playing]),
                new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error("No live presentation callback within 3 seconds")), 3000);
                })
            ]);
        } finally {
            clearTimeout(timer);
            video.cancelVideoFrameCallback(callbackId);
        }
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const context = canvas.getContext("2d");
        context.drawImage(video, 0, 0);
        return {
            format,
            width: canvas.width,
            height: canvas.height,
            pixel: [...context.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data],
            credits,
            enteredAt,
            callbackAt
        };
    };
}

async function receiveDecodedFrames(window, codec, format) {
    const submodule = path.resolve(__dirname, "../../packages/vesktop_media");
    const cwd = await mkdtemp(path.join(app.getPath("temp"), "vesktop-presentation-"));
    return new Promise((resolve, reject) => {
        const frames = [];
        let inFlight;
        let failure;
        let skipped = 0;
        const child = fork(
            path.join(submodule, "tools/fake-sfu.js"),
            [
                path.join(submodule, "build/out/vesktop_media.node"),
                "--seconds",
                "3",
                "--recv-video",
                codec,
                "--verify-red",
                "--emit-packed-frames"
            ],
            {
                env: {
                    ...process.env,
                    ELECTRON_RUN_AS_NODE: "1",
                    VESKTOP_MEDIA_TEST_PACKED_FORMAT: format,
                    VESKTOP_MEDIA_SINK_TIMING: "1"
                },
                cwd,
                stdio: ["ignore", "inherit", "inherit", "ipc"]
            }
        );
        const timer = setTimeout(() => child.kill(), 15000);
        child.on("message", frame => {
            if (failure || inFlight) {
                skipped++;
                return;
            }
            const mainAt = performance.timeOrigin + performance.now();
            inFlight = window.webContents
                .executeJavaScript(`window.presentFrame(${JSON.stringify(frame)})`)
                .then(result => {
                    assert.equal(frame.format, format);
                    assert.ok(Number.isFinite(frame.sentAt), `Missing send time for RTP ${frame.rtpTimestamp}`);
                    assert.ok(result.callbackAt >= result.enteredAt, "Presentation callback clock moved backwards");
                    frames.push({
                        ...result,
                        rtpToSinkMs: frame.receivedAt - frame.sentAt,
                        testEncodingMs: frame.ipcSentAt - frame.receivedAt,
                        childToMainMs: mainAt - frame.ipcSentAt,
                        mainToRendererMs: result.enteredAt - mainAt,
                        rendererToCallbackMs: result.callbackAt - result.enteredAt,
                        totalMs: result.callbackAt - frame.sentAt
                    });
                })
                .catch(error => {
                    failure = error;
                    child.kill();
                })
                .finally(() => {
                    inFlight = undefined;
                });
        });
        child.once("error", error => {
            clearTimeout(timer);
            reject(error);
        });
        child.once("close", async (code, signal) => {
            clearTimeout(timer);
            await inFlight;
            if (failure) reject(failure);
            else if (code !== 0) reject(new Error(`fake SFU exited with ${code ?? signal}`));
            else if (frames.length < 8)
                reject(new Error(`Expected at least 8 live presentations, got ${frames.length}`));
            else resolve({ frames, skipped });
        });
    }).finally(() => rm(cwd, { recursive: true, force: true }));
}

app.whenReady()
    .then(async () => {
        const bundle = buildSync({
            entryPoints: [path.join(__dirname, "../../src/preload/nativeVoiceVideoSinks.ts")],
            format: "iife",
            globalName: "testVideoSinks",
            bundle: true,
            write: false
        }).outputFiles[0].text;
        const window = new BrowserWindow({ webPreferences: { backgroundThrottling: false } });
        await window.loadURL("data:text/html,<!doctype html><title>Video sink presentation test</title>");
        const codec = process.env.VV_PRESENTATION_DECODED;
        const format = process.env.VV_PRESENTATION_FORMAT ?? "I420";
        let results;
        let skipped = 0;
        if (codec) {
            await window.webContents.executeJavaScript(
                `${bundle}\nwindow.presentFrame = (${livePresentation})(${JSON.stringify(format)}); void 0`
            );
            ({ frames: results, skipped } = await receiveDecodedFrames(window, codec, format));
        } else {
            results = await window.webContents.executeJavaScript(`${bundle}\n(${exercisePresentation})()`);
            assert.deepEqual(
                results.map(result => result.format),
                ["I420", "NV12", "RGBX"]
            );
        }
        for (const [
            index,
            {
                format,
                width,
                height,
                pixel: [r, g, b, a],
                credits
            }
        ] of results.entries()) {
            assert.equal(width, codec ? 320 : 16, format);
            assert.equal(height, codec ? 240 : 16, format);
            if (codec) assert.equal(credits, index + 1, format);
            else assert.equal(credits, 8, format);
            assert.ok(r >= 220 && g <= 30 && b <= 30 && a === 255, `${format} presented ${[r, g, b, a]}`);
        }
        console.log(JSON.stringify({ results, skipped }));
        app.exit(0);
    })
    .catch(error => {
        console.error(error);
        app.exit(1);
    });
