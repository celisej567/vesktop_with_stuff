import assert from "node:assert/strict";
import { test } from "node:test";

import { suppressVesktopStartupUpdatePrompt } from "../../src/main/utils/vencordRenderer.ts";

const warning =
    'function warn(){show({title:"Outdated Vesktop",onConfirm(){openExternal("https://vesktop.dev/install")}})}';
const plugin = '{name:"VesktopPatches",required:!0,start(){outdated&&warn()},patches:[{find:"example"}]}';

test("suppresses the startup dialog and preserves the support warning and plugin patches", () => {
    const source = warning + plugin;
    const adapted = suppressVesktopStartupUpdatePrompt(source);
    assert.equal(adapted, warning + plugin.replace("start(){outdated&&warn()}", "start(){}"));
});

test("preserves startup logic that does not call the update warning", () => {
    const source = warning + plugin.replace("outdated&&warn()", "enabled&&initialize()");
    assert.equal(suppressVesktopStartupUpdatePrompt(source), source);
});

test("suppresses the startup warning after Vencord adds dismissal settings", () => {
    const dismissibleWarning =
        'function warn(force=!1){if(!force&&settings.dismissedOutdatedVesktopWarning)return;let render=props=>show({...props,title:"Outdated Vesktop",checkboxProps:{label:"Don\'t show this again"},onConfirm(){openExternal("https://vesktop.dev/install")}});open(render)}';
    const source = dismissibleWarning + plugin;
    assert.equal(
        suppressVesktopStartupUpdatePrompt(source),
        dismissibleWarning + plugin.replace("start(){outdated&&warn()}", "start(){}")
    );
});

test("does not mistake a later function for the handler called at startup", () => {
    const source =
        "function initialize(){setup()}" + warning + plugin.replace("outdated&&warn()", "enabled&&initialize()");
    assert.equal(suppressVesktopStartupUpdatePrompt(source), source);
});
