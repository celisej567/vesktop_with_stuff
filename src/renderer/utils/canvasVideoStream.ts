/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** A WebKit fallback for browsers without MediaStreamTrackGenerator. */
export function createCanvasVideoStream(register: (consumer: (frame: VideoFrame | null) => void) => void): MediaStream {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (!context || typeof canvas.captureStream !== "function") {
        throw new Error("Canvas video capture is unavailable");
    }

    const stream = canvas.captureStream(60);
    let ended = false;
    let lastFrameAt: number | undefined;
    // WebKit can miss the first canvas update while capture is starting. Keep
    // the most recent image alive when the native source is temporarily still.
    const refresh = setInterval(() => {
        if (lastFrameAt !== undefined && performance.now() - lastFrameAt >= 200) {
            context.drawImage(canvas, 0, 0);
        }
    }, 250);
    const stop = () => {
        if (ended) return;
        ended = true;
        clearInterval(refresh);
        stream.getTracks().forEach(track => track.stop());
    };

    try {
        register(frame => {
            if (frame === null) {
                stop();
                return;
            }

            try {
                if (ended) return;
                if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
                    canvas.width = frame.displayWidth;
                    canvas.height = frame.displayHeight;
                }
                context.drawImage(frame, 0, 0);
                lastFrameAt = performance.now();
            } finally {
                frame.close();
            }
        });
    } catch (error) {
        stop();
        throw error;
    }

    return stream;
}
