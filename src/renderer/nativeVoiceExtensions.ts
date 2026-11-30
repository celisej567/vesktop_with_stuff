/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// What only Vesktop's own voice engine (vesktop_media) can do, on top of the discord_voice API: camera capture
// options (resolution, frame rate, autofocus) and the device settings when streaming a camera.
// Everything here goes through vesktopVoice(), which is null with WebRTC and the official client's discord_voice

import type { NativeCameraOptions } from "shared/settings";

import { Settings } from "./settings";

export interface CameraFormat {
    width: number;
    height: number;
    frameRate: number;
}

export interface CameraCapabilities {
    guid: string;
    /** largest first */
    formats: CameraFormat[];
    /** null: the camera has no autofocus control */
    autofocus: boolean | null;
}

export interface VideoInputDevice {
    guid: string;
    name: string;
    index: number;
}

export interface AudioInputDevice {
    guid: string;
    name: string;
    index: number;
}

interface VesktopVoiceEngine {
    getVideoInputDevices(cb: (devices: VideoInputDevice[]) => void): void;
    getInputDevices(cb: (devices: AudioInputDevice[]) => void): void;
    getVideoInputDeviceCapabilities(deviceId: string, cb: (caps: CameraCapabilities) => void): void;
    setVideoInputDeviceOptions(deviceId: string, options: NativeCameraOptions): void;
    getNativeScreenSharePickedSource(): { sourceType: "screen" | "window"; appId: string } | null;
    setVideoEncoderPreference(preference: string): void;
    getCapturePipelineMode?(): string;
    setCapturePipelineMode?(mode: string): void;
    setVideoEncoderTuning?(tuning: { preset: string; aq: string; bufferMs: number }): void;
    getVideoEncoders(): {
        h264: string;
        h265: string;
        preference: string;
        /** every encoder that opens here, in order of preference */
        available?: { name: string; family: VideoEncoderFamily; codec: "h264" | "h265" }[];
    };
    NoiseModel: Record<NoiseModelName, number>;
    setNoiseModel(model: number): void;
    isRnNoiseSupported(): boolean;
    isDeepFilterSupported(): boolean;
    /** Windows: the apps with audio; null on Linux (Vesktop's main process lists PipeWire's clients) */
    vesktopListAudioApps?(): AudioApp[] | null;
    /** Windows: the app that owns a window (HWND); null on Linux */
    vesktopWindowAudioApp?(window: string): AudioApp | null;
    /** Windows 7 only (null elsewhere): the stream shares what plays into VB-CABLE, see soundshareCable */
    vesktopSoundshareCable?(): SoundshareCable | null;
}

/** installed: VB-CABLE is there; isDefault: "CABLE Input" is the default playback device */
export interface SoundshareCable {
    installed: boolean;
    isDefault: boolean;
}

export interface AudioApp {
    name: string;
    pid: number;
}

/** Who makes an encoder: NVIDIA (NVENC), AMD on Windows (AMF), AMD / Intel on Linux (VA-API), the CPU */
export type VideoEncoderFamily = "nvenc" | "amf" | "vaapi" | "software";

/** Which model answers Discord's noise cancellation flag (the slot of its Krisp) */
export type NoiseModelName = "STANDARD" | "RNNOISE" | "DEEPFILTERNET";

/** The features vesktop_media declares for these extensions */
const FEATURE = "vesktop_device_options";
const NOISE_FEATURE = "vesktop_noise_models";

/**
 * The engine, if Vesktop's own engine (vesktop_media, Settings: voiceEngine "vesktop") is the one loaded.
 * null with WebRTC and with the official discord_voice, which has none of these functions
 */
export function vesktopVoice(): VesktopVoiceEngine | null {
    const voice = window.VesktopDiscordVoice;
    if (voice?.engineKind !== "vesktop" || !voice.features.includes(FEATURE)) return null;
    return voice.engine as VesktopVoiceEngine;
}

/** What was picked in the system picker: a window's application id (desktop file name) when the compositor tells */
export function getPickedSource() {
    try {
        return vesktopVoice()?.getNativeScreenSharePickedSource?.() ?? null;
    } catch {
        return null;
    }
}

/** The apps whose audio a stream can share: from vesktop_media on Windows, from PipeWire on Linux */
export function listAudioApps(): Promise<AudioApp[] | null> {
    const own = vesktopVoice()?.vesktopListAudioApps?.();
    return own ? Promise.resolve(own) : VesktopNative.voice.listAudioApps();
}

/**
 * Windows 7 has no per-app audio capture: there the stream shares what plays into VB-CABLE, a virtual audio device.
 * null on every other system
 */
export function soundshareCable(): SoundshareCable | null {
    try {
        return vesktopVoice()?.vesktopSoundshareCable?.() ?? null;
    } catch {
        return null;
    }
}

/**
 * The audio app of the window being streamed. Windows: the process of the picked window (the Go Live source
 * "window:<HWND>:0"); Linux: the application the compositor names for the system picker's window
 */
export function findPickedWindowApp(goLiveSourceId: string | null): Promise<AudioApp | null> {
    const engine = vesktopVoice();
    const hwnd = /^window:(\d+)/.exec(goLiveSourceId ?? "")?.[1];
    if (hwnd && engine?.vesktopWindowAudioApp) return Promise.resolve(engine.vesktopWindowAudioApp(hwnd));
    const picked = getPickedSource();
    if (picked?.sourceType !== "window" || !picked.appId) return Promise.resolve(null);
    return VesktopNative.voice.findAudioApp(picked.appId);
}

export function listVideoInputDevices() {
    const engine = vesktopVoice();
    if (!engine) return Promise.resolve<VideoInputDevice[]>([]);
    return new Promise<VideoInputDevice[]>(resolve => engine.getVideoInputDevices(resolve));
}

export function listAudioInputDevices() {
    const engine = vesktopVoice();
    if (!engine) return Promise.resolve<AudioInputDevice[]>([]);
    return new Promise<AudioInputDevice[]>(resolve => engine.getInputDevices(resolve));
}

export function getCameraCapabilities(guid: string) {
    const engine = vesktopVoice();
    if (!engine) return Promise.resolve<CameraCapabilities | null>(null);
    return new Promise<CameraCapabilities | null>(resolve => engine.getVideoInputDeviceCapabilities(guid, resolve));
}

// The engine lives in the preload's isolated world: arguments cross the context bridge, which can't clone the
// Proxy objects of the settings store. Always hand it a plain copy
function plainOptions(options: NativeCameraOptions): NativeCameraOptions {
    return {
        width: options.width ?? 0,
        height: options.height ?? 0,
        frameRate: options.frameRate ?? 0,
        autofocus: options.autofocus ?? null
    };
}

/** Options for a camera, until applyStoredCameraOptions() restores the saved ones (eg. for one stream) */
export function setCameraOptions(guid: string, options: NativeCameraOptions) {
    vesktopVoice()?.setVideoInputDeviceOptions(guid, plainOptions(options));
}

export function getStoredCameraOptions(guid: string): NativeCameraOptions {
    return Settings.store.nativeVoiceDeviceOptions?.[guid] ?? {};
}

/** Saves the options of a camera (Voice & Video settings) and applies them */
export function storeCameraOptions(guid: string, options: NativeCameraOptions) {
    Settings.store.nativeVoiceDeviceOptions = {
        ...Settings.store.nativeVoiceDeviceOptions,
        [guid]: plainOptions(options)
    };
    setCameraOptions(guid, options);
}

export function applyCapturePipelineMode() {
    const mode = Settings.store.nativeVoiceCapturePipeline;
    if (mode) vesktopVoice()?.setCapturePipelineMode?.(mode);
}

/** H.264 / H.265 encoder preference (Settings: nativeVoiceVideoEncoder) */
export function applyVideoEncoderPreference() {
    vesktopVoice()?.setVideoEncoderPreference?.(Settings.store.nativeVoiceVideoEncoder ?? "auto");
}

/** H.264 / H.265 encoder tuning (Settings: nativeVoiceVideoTuning); a running stream takes it at once */
export function applyVideoEncoderTuning() {
    const { preset = "auto", aq = "auto", bufferMs = 0 } = Settings.store.nativeVoiceVideoTuning ?? {};
    vesktopVoice()?.setVideoEncoderTuning?.({ preset, aq, bufferMs });
}

function noiseEngine() {
    const voice = window.VesktopDiscordVoice;
    if (voice?.engineKind !== "vesktop" || !voice.features.includes(NOISE_FEATURE)) return null;
    return voice.engine as VesktopVoiceEngine;
}

/** Whether the engine has the noise models (vesktop_media only) */
export function hasNoiseModels() {
    return noiseEngine() != null;
}

export function isNoiseModelSupported(model: NoiseModelName) {
    const engine = noiseEngine();
    if (!engine) return false;
    if (model === "RNNOISE") return engine.isRnNoiseSupported();
    if (model === "DEEPFILTERNET") return engine.isDeepFilterSupported();
    return true;
}

/** The model Discord's noise cancellation flag runs (Settings: nativeVoiceNoiseModel, RNNoise by default) */
export function applyNoiseModel(model: NoiseModelName = Settings.store.nativeVoiceNoiseModel ?? "RNNOISE") {
    const engine = noiseEngine();
    if (engine) engine.setNoiseModel(engine.NoiseModel[model]);
}

export function getVideoEncoders() {
    try {
        return vesktopVoice()?.getVideoEncoders?.() ?? null;
    } catch {
        return null;
    }
}

/** Applies the saved options of every camera (at start-up, and after a stream used its own) */
export function applyStoredCameraOptions() {
    const engine = vesktopVoice();
    if (!engine) return;
    for (const [guid, options] of Object.entries(Settings.store.nativeVoiceDeviceOptions ?? {})) {
        try {
            engine.setVideoInputDeviceOptions(guid, plainOptions(options));
        } catch (e) {
            console.error("[VesktopNativeVoice] Failed to apply the options of camera", guid, e);
        }
    }
}

export function formatLabel(f: CameraFormat) {
    return `${f.width}×${f.height} @ ${f.frameRate} FPS`;
}

export function formatKey(f: { width?: number; height?: number; frameRate?: number }) {
    return f.width && f.height ? `${f.width}x${f.height}@${f.frameRate ?? 0}` : "auto";
}
