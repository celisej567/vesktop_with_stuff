// SPDX-License-Identifier: GPL-3.0-or-later
#[path = "../src/paths.rs"]
mod paths;
#[path = "../src/native_media.rs"]
mod native_media;
fn main() -> Result<(), Box<dyn std::error::Error>> {
    native_media::run()
}
