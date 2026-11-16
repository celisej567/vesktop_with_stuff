// SPDX-License-Identifier: GPL-3.0-or-later
const capabilities = {
    secureContext: globalThis.isSecureContext,
    webSocket: typeof WebSocket !== "undefined",
    webAssembly: typeof WebAssembly !== "undefined",
    worker: typeof Worker !== "undefined",
    mediaDevices: typeof navigator.mediaDevices !== "undefined",
    videoFrame: typeof VideoFrame !== "undefined",
    mediaStreamTrackGenerator: typeof MediaStreamTrackGenerator !== "undefined",
    canvasCaptureStream: typeof HTMLCanvasElement.prototype.captureStream === "function",
};

function probeVideoFrameToCanvas() {
    if (!capabilities.videoFrame) return "unavailable";
    const pixels = new Uint8Array(32 * 24 * 4);
    for (let i = 0; i < pixels.length; i += 4) {
        pixels[i] = 255;
        pixels[i + 3] = 255;
    }
    let frame;
    try {
        frame = new VideoFrame(pixels, { format: "RGBA", codedWidth: 32, codedHeight: 24, timestamp: 0 });
        const canvas = document.createElement("canvas");
        canvas.width = 32;
        canvas.height = 24;
        const context = canvas.getContext("2d");
        context.drawImage(frame, 0, 0);
        const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
        return red === 255 && green === 0 && blue === 0 && alpha === 255 ? "RGBA pixel matched" : "pixel mismatch";
    } catch (error) {
        return `error: ${error.name}`;
    } finally {
        frame?.close();
    }
}

async function probeCanvasStream() {
    if (!capabilities.canvasCaptureStream) return "unavailable";
    const canvas = document.getElementById("source-frame") || document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 24;
    const context = canvas.getContext("2d");
    if (!context) return "no 2d context";
    context.fillStyle = "red";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const stream = canvas.captureStream(10);
    const redraw = setInterval(() => context.fillRect(0, 0, canvas.width, canvas.height), 100);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    try {
        const result = await Promise.race([
            new Promise((resolve, reject) => {
                video.onloadeddata = () => {
                    if (video.videoWidth !== 32 || video.videoHeight !== 24) return resolve("unexpected dimensions");
                    const received = document.getElementById("received-frame") || document.createElement("canvas");
                    received.width = 32;
                    received.height = 24;
                    const receivedContext = received.getContext("2d");
                    receivedContext.drawImage(video, 0, 0);
                    const [red, green, blue, alpha] = receivedContext.getImageData(0, 0, 1, 1).data;
                    resolve(red > 240 && green < 15 && blue < 15 && alpha === 255 ? "red pixel received" : "pixel mismatch");
                };
                video.onerror = () => reject(new Error("video error"));
                video.play().catch(reject);
            }),
            new Promise(resolve => setTimeout(() => resolve("timeout"), 4000))
        ]);
        return result;
    } catch (error) {
        return `error: ${error.name}`;
    } finally {
        clearInterval(redraw);
        stream.getTracks().forEach(track => track.stop());
        video.srcObject = null;
    }
}

(async () => {
    capabilities.videoFrameToCanvas = probeVideoFrameToCanvas();
    capabilities.canvasStreamPlayback = await probeCanvasStream();
    const status = document.getElementById("status");
    if (status) {
        status.textContent = capabilities.canvasStreamPlayback === "red pixel received"
            ? "Кадр получен: цвета должны совпадать."
            : `Кадр не получен: ${capabilities.canvasStreamPlayback}.`;
    }
    document.getElementById("results").textContent = JSON.stringify(capabilities, null, 2);
})();
