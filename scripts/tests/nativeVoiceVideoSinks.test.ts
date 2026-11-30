import assert from "node:assert/strict";
import { test } from "node:test";

import { hookVideoSinks } from "../../src/preload/nativeVoiceVideoSinks.ts";

test("rejecting NV12 and I420 selects RGBX without crediting a replaced sink", t => {
    const registered = new Map<string, { format: string; callback: (frame: any) => void }>();
    const credits: string[] = [];
    const consumed: (string | null)[] = [];
    const originalVideoFrame = Object.getOwnPropertyDescriptor(globalThis, "VideoFrame");
    class TestFrame {
        format: string;
        constructor(_data: unknown, options: VideoFrameBufferInit) {
            this.format = options.format;
            if (this.format !== "RGBX") throw new Error("Frame format unavailable");
        }
    }
    Object.defineProperty(globalThis, "VideoFrame", { configurable: true, value: TestFrame });
    t.after(() => {
        if (originalVideoFrame) Object.defineProperty(globalThis, "VideoFrame", originalVideoFrame);
        else Reflect.deleteProperty(globalThis, "VideoFrame");
    });
    t.mock.method(console, "error", () => {});
    const set = (format: string) => (id: string, callback?: (frame: any) => void) => {
        if (callback) registered.set(id, { format, callback });
        else registered.delete(id);
    };
    const raw: any = {
        setPlanarVideoOutputSink: set("planar"),
        setI420VideoOutputSink: set("I420"),
        setVideoOutputSink: set("RGBX"),
        signalVideoOutputSinkReady: (id: string) => credits.push(id)
    };
    const { setDirectFrameConsumer } = hookVideoSinks(raw, true);
    setDirectFrameConsumer("stream", frame => consumed.push(frame?.format ?? null));
    raw.addDirectVideoOutputSink("stream");

    const planar = registered.get("stream")!;
    assert.equal(planar.format, "planar");
    planar.callback({ width: 2, height: 2, data: new Uint8Array(6), timestamp: 1, format: "NV12" });

    const i420 = registered.get("stream")!;
    assert.equal(i420.format, "I420");
    i420.callback({ width: 2, height: 2, data: new Uint8Array(6), timestamp: 2 });

    const rgba = registered.get("stream")!;
    assert.equal(rgba.format, "RGBX");
    planar.callback({ width: 2, height: 2, data: new Uint8Array(6), timestamp: 3, format: "NV12" });
    assert.deepEqual(credits, []);
    rgba.callback({ width: 2, height: 2, data: new Uint8ClampedArray(16) });
    assert.deepEqual(credits, ["stream"]);
    assert.deepEqual(consumed, ["RGBX"]);
    raw.removeDirectVideoOutputSink("stream");
    assert.deepEqual(consumed, ["RGBX", null]);
    raw.addDirectVideoOutputSink("stream");
    assert.equal(registered.get("stream")?.format, "planar");
});

test("direct previews may pause while hidden, but explicit frame callbacks stay subscribed", () => {
    const flags: Array<[string, boolean | undefined]> = [];
    const raw = {
        setLocalPreviewVisible() {},
        setPlanarVideoOutputSink(_id: string, _cb: unknown, keepWhenHidden?: boolean) {
            flags.push(["planar", keepWhenHidden]);
        },
        setVideoOutputSink(_id: string, _cb: unknown, _useImageData?: boolean, keepWhenHidden?: boolean) {
            flags.push(["rgba", keepWhenHidden]);
        },
        addDirectVideoOutputSink(_id: string) {},
        signalVideoOutputSinkReady() {}
    };
    hookVideoSinks(raw, true);
    raw.addDirectVideoOutputSink("screen");
    raw.setVideoOutputSink("screen", () => {});
    raw.setVideoOutputSink("screen", undefined);
    assert.deepEqual(flags, [["planar", false], ["rgba", true], ["planar", false]]);
});

test("official discord_voice keeps the callback sink and legacy arguments", () => {
    const calls: unknown[][] = [];
    const raw = {
        setLocalPreviewVisible() {},
        setPlanarVideoOutputSink() {
            assert.fail("Vesktop Media planar sink used for discord_voice");
        },
        setI420VideoOutputSink() {
            assert.fail("Vesktop Media I420 sink used for discord_voice");
        },
        setVideoOutputSink(...args: unknown[]) {
            calls.push(args);
        },
        addDirectVideoOutputSink(_id: string) {},
        signalVideoOutputSinkReady() {}
    };
    hookVideoSinks(raw, false);
    raw.addDirectVideoOutputSink("stream");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].length, 3);
    assert.equal(calls[0][0], "stream");
    assert.equal(typeof calls[0][1], "function");
    assert.equal(calls[0][2], true);
});
