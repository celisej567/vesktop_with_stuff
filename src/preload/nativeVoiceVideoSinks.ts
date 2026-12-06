/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

type DirectFrameConsumer = (frame: VideoFrame | null) => void;

interface FrameImageData {
    width: number;
    height: number;
    data: Uint8ClampedArray;
}

/**
 * The official client renders remote video with `window.createDiscordStream`, a function only present in
 * Discord's patched Electron. It turns frames that discord_voice writes into shared memory into a MediaStream.
 *
 * We can't do that, so instead we hook the "direct" video sink functions and route them to the regular
 * frame callback sinks, which hand us NV12, I420 or RGBA frames. Those are turned into VideoFrames
 * and sent to the main world, where they are fed into a MediaStreamTrackGenerator (see renderer/patches/nativeVoice.ts)
 */
export function hookVideoSinks(raw: any, vesktopMedia: boolean) {
    const setVideoOutputSink = raw.setVideoOutputSink as (
        streamId: string,
        cb?: Function,
        useImageData?: boolean,
        deliverHiddenPreview?: boolean
    ) => void;
    const signalVideoOutputSinkReady = raw.signalVideoOutputSinkReady as (streamId: string) => void;

    // sinks registered by index.js (getNextVideoOutputFrame, used for previews & screenshots)
    const callbackSinks = new Map<string, (frame: FrameImageData) => void>();
    const directSinks = new Set<string>();
    const directConsumers = new Map<string, DirectFrameConsumer>();
    const previewOptions = (keepWhenHidden: boolean): [] | [boolean] =>
        vesktopMedia && typeof raw.setLocalPreviewVisible === "function" ? [keepWhenHidden] : [];

    type PlanarFrame = {
        width: number;
        height: number;
        data: Uint8Array<ArrayBuffer>;
        timestamp: number;
        format?: "I420" | "NV12";
    };
    type SetPlanarSink = (streamId: string, cb: (frame: PlanarFrame) => void, deliverHiddenPreview?: boolean) => void;
    const setI420VideoOutputSink = vesktopMedia ? (raw.setI420VideoOutputSink as SetPlanarSink | undefined) : undefined;
    const setPlanarVideoOutputSink = vesktopMedia
        ? ((raw.setPlanarVideoOutputSink ?? setI420VideoOutputSink) as SetPlanarSink | undefined)
        : undefined;
    const rejectedNv12 = new Set<string>();
    const planarFailures = new Set<string>();
    const sinkRegistrations = new Map<string, object>();

    function deliverDirectFrame(streamId: string, image: FrameImageData | PlanarFrame) {
        const consumer = directConsumers.get(streamId);
        if (!consumer) return;

        let frame: VideoFrame | undefined;
        try {
            const planar = "timestamp" in image;
            const init: VideoFrameBufferInit & { transfer?: ArrayBuffer[] } = {
                format: planar ? (image.format ?? "I420") : "RGBX",
                codedWidth: image.width,
                codedHeight: image.height,
                timestamp: planar && image.timestamp > 0 ? image.timestamp : Math.round(performance.now() * 1000),
                // Match the I420ToABGR path's default matrix and range.
                colorSpace: planar ? { matrix: "smpte170m", fullRange: false } : undefined,
                // Only the direct sink owns this buffer. Chromium can retain it as the frame backing store.
                transfer: planar ? [image.data.buffer] : undefined
            };
            frame = new VideoFrame(image.data, init);
            // The consumer takes ownership through contextBridge.
            consumer(frame);
        } catch (e) {
            frame?.close();
            if (!frame && "timestamp" in image) {
                if (image.format === "NV12" && setI420VideoOutputSink && !rejectedNv12.has(streamId))
                    rejectedNv12.add(streamId);
                else planarFailures.add(streamId);
                updateSink(streamId);
            }
            console.error("[NativeVoice] Failed to deliver video frame", e);
        }
    }

    function updateSink(streamId: string) {
        const callbackSink = callbackSinks.get(streamId);
        const isDirect = directSinks.has(streamId);

        if (!callbackSink && !isDirect) {
            sinkRegistrations.delete(streamId);
            setVideoOutputSink(streamId);
            return;
        }

        const registration = {};
        sinkRegistrations.set(streamId, registration);
        const isCurrent = () => sinkRegistrations.get(streamId) === registration;

        const setPlanarSink = rejectedNv12.has(streamId) ? setI420VideoOutputSink : setPlanarVideoOutputSink;
        if (!callbackSink && setPlanarSink && !planarFailures.has(streamId)) {
            setPlanarSink(
                streamId,
                image => {
                    if (!isCurrent()) return;
                    try {
                        deliverDirectFrame(streamId, image);
                    } finally {
                        if (isCurrent()) signalVideoOutputSinkReady(streamId);
                    }
                },
                ...previewOptions(false)
            );
            return;
        }

        setVideoOutputSink(
            streamId,
            (image: FrameImageData) => {
                if (!isCurrent()) return;
                if (isDirect) deliverDirectFrame(streamId, image);
                if (!isCurrent()) return;

                // index.js' callback signals readiness itself
                if (callbackSink) callbackSink(image);
                else signalVideoOutputSinkReady(streamId);
            },
            true,
            ...previewOptions(!!callbackSink)
        );
    }

    raw.setVideoOutputSink = (streamId: string, cb?: (frame: FrameImageData) => void) => {
        if (cb) callbackSinks.set(streamId, cb);
        else callbackSinks.delete(streamId);

        updateSink(streamId);
    };

    raw.addDirectVideoOutputSink = (streamId: string) => {
        directSinks.add(streamId);
        updateSink(streamId);
    };

    raw.removeDirectVideoOutputSink = (streamId: string) => {
        directSinks.delete(streamId);
        planarFailures.delete(streamId);
        rejectedNv12.delete(streamId);
        updateSink(streamId);

        const consumer = directConsumers.get(streamId);
        directConsumers.delete(streamId);
        consumer?.(null);
    };

    return {
        setDirectFrameConsumer(streamId: string, consumer: DirectFrameConsumer) {
            const old = directConsumers.get(streamId);
            directConsumers.set(streamId, consumer);
            if (old && old !== consumer) old(null);
        }
    };
}
