/* SPDX-License-Identifier: GPL-3.0-or-later */
(async () => {
    const native = globalThis.VencordNative;
    const status = document.getElementById("status");
    let oldSettings, oldCss;
    let changedSettings = false, changedCss = false;
    try {
        oldSettings = native.settings.get();
        oldCss = await native.quickCss.get();
        let events = 0;
        native.quickCss.addChangeListener(() => events++);
        changedSettings = true;
        await native.settings.set({ ...oldSettings, migrationProbe: "host-roundtrip" }, "migrationProbe");
        const stored = await (await fetch("settings")).json();
        if (stored.migrationProbe !== "host-roundtrip" || native.settings.get().migrationProbe !== "host-roundtrip") throw new Error("Settings roundtrip failed");
        changedCss = true;
        await native.quickCss.set("/* local host roundtrip */");
        if (await native.quickCss.get() !== "/* local host roundtrip */" || events !== 1) throw new Error("CSS/event roundtrip failed");
        const themes = await native.themes.getThemesList();
        if (!Array.isArray(themes)) throw new Error("Theme listing failed");
        const sample = themes.find(theme => theme.fileName === "migration-test.css");
        if (sample) {
            if (sample.name !== "Migration Theme" || sample.author !== "Test Author") throw new Error("Theme metadata failed");
            if (!(await native.themes.getThemeData(sample.fileName)).includes("Local theme fixture")) throw new Error("Theme content failed");
        }
        let traversalBlocked = false;
        try { await native.themes.getThemeData("../private.css"); } catch { traversalBlocked = true; }
        if (!traversalBlocked) throw new Error("Unsafe theme path accepted");
        let blocked = false;
        try { await native.native.openExternal("file:///etc/passwd"); } catch { blocked = true; }
        if (!blocked || typeof require !== "undefined" || typeof process !== "undefined") throw new Error("Unexpected host exposure");
        status.textContent = "Настройки: сохранение и чтение прошли.\nCSS: сохранение, чтение и событие прошли.\nТемы: чтение и проверка путей прошли.\nНеподдерживаемая операция отклонена.\nNode/Electron globals отсутствуют.";
        document.title = "Vencord host: PASS";
    } catch (error) {
        status.textContent = "Ошибка: " + error.message;
        document.title = "Vencord host: FAIL";
    } finally {
        try {
            if (changedSettings) await native.settings.set(oldSettings);
            if (changedCss) await native.quickCss.set(oldCss);
        } catch {
            status.textContent += "\nНе удалось восстановить тестовые значения.";
            document.title = "Vencord host: FAIL cleanup";
        }
    }
})();
