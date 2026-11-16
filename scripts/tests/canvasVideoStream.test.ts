/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createCanvasVideoStream } from "../../src/renderer/utils/canvasVideoStream";

test("canvas stream resizes, closes frames, and stops on source teardown", () => {
    let stopped = 0;
    const drawn: unknown[] = [];
    const stream = { getTracks: () => [{ stop: () => stopped++ }] };
    const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: (frame: unknown) => drawn.push(frame) }),
        captureStream: (rate: number) => {
            assert.equal(rate, 60);
            return stream;
        }
    };
    const oldDocument = globalThis.document;
    Object.assign(globalThis, { document: { createElement: () => canvas } });
    try {
        let consumer!: (frame: VideoFrame | null) => void;
        assert.equal(createCanvasVideoStream(cb => (consumer = cb)), stream);
        let closed = 0;
        const frame = { displayWidth: 32, displayHeight: 24, close: () => closed++ } as VideoFrame;
        consumer(frame);
        assert.equal(canvas.width, 32);
        assert.equal(canvas.height, 24);
        assert.deepEqual(drawn, [frame]);
        assert.equal(closed, 1);
        consumer(null);
        consumer(null);
        consumer(frame);
        assert.equal(stopped, 1);
        assert.equal(closed, 2);
        assert.equal(drawn.length, 1);
    } finally {
        Object.assign(globalThis, { document: oldDocument });
    }
});

test("failed registration stops the capture track", () => {
    let stopped = 0;
    const oldDocument = globalThis.document;
    Object.assign(globalThis, {
        document: {
            createElement: () => ({
                getContext: () => ({}),
                captureStream: () => ({ getTracks: () => [{ stop: () => stopped++ }] })
            })
        }
    });
    try {
        assert.throws(() => createCanvasVideoStream(() => { throw new Error("register failed"); }), /register failed/);
        assert.equal(stopped, 1);
    } finally {
        Object.assign(globalThis, { document: oldDocument });
    }
});
