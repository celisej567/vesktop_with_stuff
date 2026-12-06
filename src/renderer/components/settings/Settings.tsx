/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2023 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./settings.css";
import { classNameFactory } from "@vencord/types/api/Styles";
import { Divider, ErrorBoundary, Text } from "@vencord/types/components";
import { Alerts, useEffect } from "@vencord/types/webpack/common";
import { ComponentType } from "react";
import { WebRTCIPHandlingPolicyPicker } from "renderer/components/settings/WebRTCIPHandlingPolicyPicker";
import { KeybindsButton } from "renderer/globalShortcuts/ShortcutSettings";
import { getValueAndOnChange, Settings, useSettings } from "renderer/settings";
import { isMac } from "renderer/utils";

import { AutoStartToggle } from "./AutoStartToggle";
import { DeveloperOptionsButton } from "./DeveloperOptions";
import { DiscordBranchPicker } from "./DiscordBranchPicker";
import { NativeVoiceToggle } from "./NativeVoiceToggle";
import { NotificationBadgeToggle } from "./NotificationBadgeToggle";
import { OutdatedVesktopWarning } from "./OutdatedVesktopWarning";
import { UserAssetsButton } from "./UserAssets";
import { VesktopSettingsSwitch } from "./VesktopSettingsSwitch";
import { WindowsTransparencyControls } from "./WindowsTransparencyControls";

interface BooleanSetting {
    key: keyof typeof Settings.store;
    title: string;
    description: string;
    disabled?(): boolean;
    invisible?(): boolean;
}

export const cl = classNameFactory("vcd-settings-");

export type SettingsComponent = ComponentType<{ settings: typeof Settings.store }>;

const SettingsOptions: Record<string, Array<BooleanSetting | SettingsComponent>> = {
    "Discord Branch": [DiscordBranchPicker],
    "System Startup & Performance": [
        AutoStartToggle,
        {
            key: "hardwareAcceleration",
            title: "Hardware Acceleration",
            description: "Enable hardware acceleration"
        },
        {
            key: "hardwareVideoAcceleration",
            title: "Video Hardware Decoding",
            description:
                "Use your GPU to decode video, like streams you watch. This can improve performance, but may cause graphical glitches.",
            disabled: () => !Settings.store.hardwareAcceleration
        },
        {
            key: "hardwareVideoEncoding",
            invisible: () => (Settings.store.voiceEngine ?? "webrtc") !== "webrtc",
            title: "Video Hardware Encoding",
            description:
                "Use your GPU to encode your screenshare. This lowers CPU usage, but on some drivers (for example AMD with Mesa 24.3 or newer) viewers will be stuck loading your stream forever.",
            disabled: () => !Settings.store.hardwareAcceleration
        }
    ],
    "Voice & Video": [NativeVoiceToggle],
    "User Interface": [
        {
            key: "nativeTitleBar",
            title: "Native Titlebar",
            description: "Enable the system titlebar in addition to Discord's custom one. Requires a full restart."
        },
        {
            key: "staticTitle",
            title: "Static Title",
            description: 'Makes the window title "Vesktop" instead of changing to the current page'
        },
        {
            key: "enableMenu",
            title: "Enable Menu Bar",
            description: "Enables the application menu bar. Press ALT to toggle visibility.",
            disabled: () => !Settings.store.nativeTitleBar
        },
        {
            key: "enableShadow",
            title: "Enable Window Shadow",
            description: "Enables the window shadow. Requires a full restart.",
            disabled: () => Settings.store.nativeTitleBar
        },
        {
            key: "enableRoundedCorners",
            title: "Enable Rounded Corners",
            description: "Enables rounded corners. Requires a full restart.",
            disabled: () => Settings.store.nativeTitleBar
        },
        {
            key: "enableSplashScreen",
            title: "Enable Splash Screen",
            description:
                "Shows a small splash screen while Vesktop is loading. Disabling this option will show the main window earlier while it's still loading."
        },
        {
            key: "splashTheming",
            title: "Splash theming",
            description: "Adapt the splash window colors to your custom theme"
        },
        WindowsTransparencyControls,
        UserAssetsButton
    ],
    Behaviour: [
        {
            key: "tray",
            title: "Tray Icon",
            description: "Add a tray icon for Vesktop",
            invisible: () => isMac
        },
        {
            key: "minimizeToTray",
            title: "Minimize to tray",
            description: "Hitting X will make Vesktop minimize to the tray instead of closing",
            invisible: () => isMac,
            disabled: () => !Settings.store.tray
        },
        {
            key: "clickTrayToShowHide",
            title: "Hide/Show on tray click",
            description: "Left clicking tray icon will toggle the vesktop window visibility."
        },
        {
            key: "disableMinSize",
            title: "Disable minimum window size",
            description: "Allows you to make the window as small as your heart desires"
        },
        {
            key: "disableSmoothScroll",
            title: "Disable smooth scrolling",
            description: "Disables smooth scrolling"
        },
        KeybindsButton
    ],
    Notifications: [
        NotificationBadgeToggle,
        {
            key: "enableTaskbarFlashing",
            title: "Enable Taskbar Flashing",
            description: "Flashes the app in your taskbar when you have new notifications."
        }
    ],
    Miscellaneous: [
        {
            key: "arRPC",
            title: "Rich Presence",
            description: "Lets games and apps connect to Vesktop for Rich Presence and game detection"
        },

        {
            key: "openLinksWithElectron",
            title: "Open Links in app (experimental)",
            description: "Opens links in a new Vesktop window instead of your web browser"
        },

        WebRTCIPHandlingPolicyPicker
    ],

    "Developer Options": [DeveloperOptionsButton]
};

// Custom components don't have a title we can read, so list what they are about here
const CustomSearchTerms = ["Native Voice Engine", "discord_voice", "Voice", "Video", "Go Live", "Krisp"];

/** Lets Discord's settings search find the Vesktop page by the names of its options */
export function getSettingsSearchTerms() {
    const terms = Object.entries(SettingsOptions).flatMap(([section, settings]) => [
        section,
        ...settings.flatMap(s => (typeof s === "function" ? [] : [s.title]))
    ]);

    return [...terms, ...CustomSearchTerms];
}

function SettingsSections() {
    const Settings = useSettings();

    const sections = Object.entries(SettingsOptions).map(([title, settings], i, arr) => (
        <div key={title} className={cl("category")}>
            <Text size="lg" weight="semibold" tag="h3" className={cl("category-title")}>
                {title}
            </Text>

            <div className={cl("category-content")}>
                {settings.map((Setting, i) => {
                    if (typeof Setting === "function") return <Setting key={`Custom-${i}`} settings={Settings} />;

                    const { title, description, key, disabled, invisible } = Setting;
                    if (invisible?.()) return null;

                    return (
                        <VesktopSettingsSwitch
                            title={title}
                            description={description}
                            disabled={disabled?.()}
                            {...getValueAndOnChange(key)}
                            key={key}
                        />
                    );
                })}
            </div>

            {i < arr.length - 1 && <Divider className={cl("category-divider")} />}
        </div>
    ));

    return <>{sections}</>;
}

// Chromium reads these from the command line at start-up (main.ts), so a change only applies after a restart
const RestartRequiredKeys = ["hardwareAcceleration", "hardwareVideoAcceleration", "hardwareVideoEncoding"] as const;
const LaunchValues = RestartRequiredKeys.map(key => Settings.store[key]);

function promptRestartIfNeeded() {
    if (RestartRequiredKeys.every((key, i) => Settings.store[key] === LaunchValues[i])) return;

    Alerts.show({
        title: "Restart required",
        body: "Vesktop needs to be restarted to apply the hardware acceleration settings.",
        confirmText: "Restart now",
        cancelText: "Later",
        onConfirm: () => VesktopNative.app.relaunch()
    });
}

export default ErrorBoundary.wrap(
    function SettingsUI() {
        // Asked when leaving the page, so toggling both switches gives one prompt
        useEffect(() => promptRestartIfNeeded, []);

        return (
            <section>
                <OutdatedVesktopWarning />
                <SettingsSections />
            </section>
        );
    },
    {
        message:
            "Failed to render the Vesktop Settings tab. If this issue persists, try to right click the Vesktop tray icon, then click 'Repair Vencord'. And make sure your Vesktop is up to date."
    }
);
