import assert from "node:assert/strict";
import { test } from "node:test";

import { describeVoiceDevice } from "../../src/main/utils/voiceDevice.ts";

test("Windows hides generated names and uses the chassis before hostname heuristics", () => {
    assert.deepEqual(describeVoiceDevice("win32", "DESKTOP-ABC1234", [10]), {
        platform: "windows",
        formFactor: "laptop",
        name: null
    });
    assert.equal(describeVoiceDevice("win32", "LAPTOP-1234567", []).formFactor, "laptop");
    assert.equal(describeVoiceDevice("win32", "Studio", [3]).name, "Studio");
});

test("Linux uses SMBIOS and defaults to desktop when DMI is unavailable", () => {
    assert.deepEqual(describeVoiceDevice("linux", "Studio", []), {
        platform: "linux",
        formFactor: "desktop",
        name: "Studio"
    });
    assert.equal(describeVoiceDevice("linux", "Studio", [31]).formFactor, "laptop");
    assert.equal(describeVoiceDevice("linux", "Studio", [30]).formFactor, "tablet");
});
