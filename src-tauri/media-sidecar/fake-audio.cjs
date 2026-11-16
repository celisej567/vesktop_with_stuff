/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Local development proof only: one fixed addon, fake devices, no network or
// generic dispatch. Protocol is bounded newline-delimited JSON on stdin/stdout.
const path = require("node:path");
const addon = require(path.resolve(__dirname, "../../packages/vesktop_media/build/out/vesktop_media.node"));
const MAX_LINE = 8192;
let pending = Buffer.alloc(0);
let initialized = false;
let closing = false;
let pendingCamera = null;
const stream = require("./camera-stream.cjs")(addon, reply);

function cancelCamera() {
    const pending = pendingCamera;
    pendingCamera = null;
    if (!pending) return;
    clearTimeout(pending.timer);
    if (pending.streamId) addon.setVideoOutputSink(pending.streamId);
}

function sampleFakeCamera(id, binary = false) {
    if (pendingCamera || stream.active()) return reply(id, false, "camera_busy");
    const sample = { streamId: null, timer: null };
    pendingCamera = sample;
    sample.timer = setTimeout(() => {
        if (pendingCamera !== sample) return;
        cancelCamera();
        if (!closing) reply(id, false, "camera_timeout");
    }, 5000);
    addon.getVideoInputDevices(devices => {
        if (pendingCamera !== sample || closing) return;
        const streamId = Array.isArray(devices) ? (devices[0]?.guid || devices[0]?.name) : null;
        if (typeof streamId !== "string" || !streamId) {
            cancelCamera();
            return reply(id, false, "fake_camera_unavailable");
        }
        sample.streamId = streamId;
        addon.setVideoOutputSink(streamId, image => {
            if (pendingCamera !== sample || closing) return;
            const width = image?.width;
            const height = image?.height;
            const bytes = image?.data?.byteLength;
            const valid = Number.isSafeInteger(width) && width > 0 && width <= 8192 &&
                Number.isSafeInteger(height) && height > 0 && height <= 8192 && bytes === width * height * 4 && bytes <= 16 * 1024 * 1024;
            let nonBlack = false;
            if (valid) {
                for (let i = 0; i < bytes && !nonBlack; i += 388) {
                    nonBlack = image.data[i] + image.data[i + 1] + image.data[i + 2] > 0;
                }
            }
            cancelCamera();
            if (!valid) return reply(id, false, "invalid_frame");
            reply(id, true, { width, height, bytes, nonBlack, binary });
            if (binary) {
                // Copy native-owned pixels before returning to the engine. This
                // one-shot diagnostic detaches its sink before writing the frame.
                const pixels = Buffer.from(image.data.buffer, image.data.byteOffset, bytes);
                process.stdout.write(Buffer.from(pixels));
            }
        }, true);
    });
}

function reply(id, ok, result) {
    process.stdout.write(JSON.stringify({ id, ok, ...(ok ? { result } : { error: result }) }) + "\n");
}

function handle(line) {
    let request;
    try {
        request = JSON.parse(line.toString("utf8"));
    } catch {
        reply(null, false, "invalid_json");
        return;
    }
    if (!request || typeof request !== "object" || Array.isArray(request) ||
        !Number.isSafeInteger(request.id) || request.id < 0 || typeof request.op !== "string") {
        reply(null, false, "invalid_request");
        return;
    }
    const keys = Object.keys(request);
    const allowed = request.op === "set_input_gain" ? ["id", "op", "gain"]
        : request.op === "camera_next" ? ["id", "op", "session", "sequence"]
        : request.op === "camera_close" ? ["id", "op", "session"] : ["id", "op"];
    if (keys.some(key => !allowed.includes(key))) {
        reply(request.id, false, "invalid_request");
        return;
    }
    try {
        switch (request.op) {
            case "info": {
                const info = addon.vesktopVoiceInfo();
                reply(request.id, true, { version: info.version, video: info.video === true });
                break;
            }
            case "initialize_fake":
                if (!initialized) {
                    addon.initialize({ useFakeAudioCapture: true, useFakeVideoCapture: true, logLevel: -1 });
                    initialized = true;
                }
                reply(request.id, true, { initialized: true });
                break;
            case "input_device_count":
                if (!initialized) return reply(request.id, false, "not_initialized");
                addon.getInputDevices(devices => {
                    if (closing) return;
                    if (!Array.isArray(devices)) return reply(request.id, false, "invalid_native_response");
                    reply(request.id, true, { count: devices.length });
                });
                break;
            case "camera_open":
                if (!initialized) return reply(request.id, false, "not_initialized");
                if (pendingCamera) return reply(request.id, false, "camera_busy");
                stream.open(request.id);
                break;
            case "camera_next": stream.next(request); break;
            case "camera_close": stream.close(request); break;
            case "fake_camera_binary":
                if (!initialized) return reply(request.id, false, "not_initialized");
                sampleFakeCamera(request.id, true);
                break;
            case "fake_camera_sample":
                if (!initialized) return reply(request.id, false, "not_initialized");
                sampleFakeCamera(request.id);
                break;
            case "set_input_gain":
                if (!initialized) return reply(request.id, false, "not_initialized");
                if (typeof request.gain !== "number" || !Number.isFinite(request.gain) || request.gain < 0 || request.gain > 4)
                    return reply(request.id, false, "invalid_gain");
                addon.setInputVolume(request.gain);
                reply(request.id, true, { accepted: true });
                break;
            case "shutdown":
                closing = true;
                cancelCamera();
                stream.stop();
                reply(request.id, true, { closing: true });
                process.stdout.end(() => process.exit(0));
                break;
            default:
                reply(request.id, false, "unknown_operation");
        }
    } catch {
        reply(request.id, false, "native_error");
    }
}

process.stdin.on("data", chunk => {
    if (closing) return;
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
        const end = pending.indexOf(10);
        if (end < 0) break;
        if (end > MAX_LINE) {
            reply(null, false, "message_too_large");
            process.exitCode = 1;
            process.stdin.destroy();
            return;
        }
        const line = pending.subarray(0, end);
        pending = pending.subarray(end + 1);
        handle(line);
        if (closing) return;
    }
    if (pending.length > MAX_LINE) {
        reply(null, false, "message_too_large");
        process.exitCode = 1;
        process.stdin.destroy();
    }
});
process.stdin.on("end", () => { if (!closing) process.exit(0); });
