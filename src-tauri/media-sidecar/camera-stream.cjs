/* SPDX-License-Identifier: GPL-3.0-or-later */
// One native frame in flight. A matching client ACK grants the next frame.
module.exports = function cameraStream(addon, reply) {
    let current = null;
    let generation = 0;
    function stop() {
        const old = current;
        current = null;
        if (!old) return;
        clearTimeout(old.timer);
        if (old.streamId) addon.setVideoOutputSink(old.streamId);
    }
    function deadline(state) {
        clearTimeout(state.timer);
        state.timer = setTimeout(() => {
            if (current !== state) return;
            const id = state.requestId;
            stop();
            if (id !== null) reply(id, false, "camera_timeout");
        }, 5000);
    }
    function ready(state) {
        if (current === state && state.flushed && state.requestId !== null && state.streamId) {
            addon.signalVideoOutputSinkReady(state.streamId);
        }
    }
    function open(id) {
        if (current) return reply(id, false, "camera_busy");
        const state = { session: ++generation, sequence: 0, requestId: id, streamId: null, flushed: true, timer: null };
        current = state;
        deadline(state);
        addon.getVideoInputDevices(devices => {
            if (current !== state) return;
            const streamId = devices?.[0]?.guid || devices?.[0]?.name;
            if (typeof streamId !== "string") { stop(); return reply(id, false, "fake_camera_unavailable"); }
            state.streamId = streamId;
            addon.setVideoOutputSink(streamId, image => {
                if (current !== state || state.requestId === null) return;
                const { width, height, data } = image;
                const bytes = data?.byteLength;
                if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 ||
                    width > 8192 || height > 8192 || bytes !== width * height * 4 || bytes > 16 * 1024 * 1024) {
                    const requestId = state.requestId; stop(); return reply(requestId, false, "invalid_frame");
                }
                clearTimeout(state.timer);
                const requestId = state.requestId;
                state.requestId = null;
                state.flushed = false;
                state.sequence++;
                const pixels = Buffer.from(new Uint8Array(data.buffer, data.byteOffset, bytes));
                reply(requestId, true, { width, height, bytes, binary: true, session: state.session, sequence: state.sequence });
                process.stdout.write(pixels, () => {
                    state.flushed = true;
                    ready(state);
                });
            }, true);
        });
    }
    function next(request) {
        const state = current;
        if (!state || request.session !== state.session || request.sequence !== state.sequence || state.sequence === 0)
            return reply(request.id, false, "invalid_ack");
        if (state.requestId !== null) return reply(request.id, false, "frame_pending");
        state.requestId = request.id;
        deadline(state);
        ready(state);
    }
    function close(request) {
        if (!current || request.session !== current.session) return reply(request.id, false, "invalid_session");
        stop(); reply(request.id, true, { stopped: true });
    }
    return { open, next, close, stop, active: () => current !== null };
};
