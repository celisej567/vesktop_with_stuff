import { existsSync } from "node:fs";
import { access } from "node:fs/promises";
import { join } from "node:path";

import { addAssetsCar } from "./addAssetsCar.mjs";

export default async function afterPack(context) {
    if (
        context.electronPlatformName === "win32" &&
        process.env.VESKTOP_SKIP_MEDIA !== "1" &&
        (process.env.VESKTOP_REQUIRE_MEDIA === "1" ||
            existsSync(join(context.packager.projectDir, "packages/vesktop_media/scripts/build.ps1")))
    ) {
        const media = join(context.appOutDir, "resources/app.asar.unpacked/dist/vesktop_media");
        for (const file of [
            "vesktop_media.node",
            "index.js",
            "avcodec-62.dll",
            "avutil-60.dll",
            "swresample-6.dll",
            "vesktop_hw_decode.dll",
            "vesktop_rnnoise.dll",
            "vesktop_deepfilter.dll"
        ]) {
            try {
                await access(join(media, file));
            } catch {
                throw new Error(
                    `Incomplete Windows package: missing ${join(media, file)}. Check the vesktop_media build output.`
                );
            }
        }
    }
    await addAssetsCar(context);
}
