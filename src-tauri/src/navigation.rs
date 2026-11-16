// SPDX-License-Identifier: GPL-3.0-or-later
use tauri::Url;

/// Only the three Discord application origins may be top-level destinations.
/// This is the main-document policy, not authorization for privileged IPC.
pub fn is_discord_navigation(url: &Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port_or_known_default() == Some(443)
        && matches!(
            url.host_str(),
            Some("discord.com" | "canary.discord.com" | "ptb.discord.com")
        )
}

/// Tauri's navigation callback also receives iframe requests on Linux. The
/// response guard below separately protects the top-level document.
#[allow(dead_code)]
pub fn is_discord_or_auth_frame(url: &Url) -> bool {
    is_discord_navigation(url) || (cfg!(target_os = "linux") && is_auth_frame(url))
}
fn is_auth_frame(url: &Url) -> bool {
    let scheme = url.scheme();
    if scheme == "about" {
        return url.as_str() == "about:blank" || url.path() == "blank";
    }
    if scheme == "data" || scheme == "blob" {
        return true;
    }
    if scheme != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port_or_known_default() != Some(443)
    {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    host == "hcaptcha.com"
        || host.ends_with(".hcaptcha.com")
        || host == "hcaptcha.net"
        || host.ends_with(".hcaptcha.net")
        || host == "challenges.cloudflare.com"
        || host.ends_with(".cloudflare.com")
        || host == "hmt.im"
        || host.ends_with(".hmt.im")
        || host == "discord.gg"
        || host.ends_with(".discord.gg")
        || host == "discordapp.com"
        || host.ends_with(".discordapp.com")
        || host == "discordapp.net"
        || host.ends_with(".discordapp.net")
        // Embedded media iframes (YouTube, Twitch, Spotify, SoundCloud, Tenor, Giphy, Streamable, Vimeo)
        || host == "youtube.com"
        || host.ends_with(".youtube.com")
        || host == "youtube-nocookie.com"
        || host.ends_with(".youtube-nocookie.com")
        || host == "youtu.be"
        || host == "twitch.tv"
        || host.ends_with(".twitch.tv")
        || host == "spotify.com"
        || host.ends_with(".spotify.com")
        || host == "soundcloud.com"
        || host.ends_with(".soundcloud.com")
        || host == "tenor.com"
        || host.ends_with(".tenor.com")
        || host == "giphy.com"
        || host.ends_with(".giphy.com")
        || host == "streamable.com"
        || host.ends_with(".streamable.com")
        || host == "vimeo.com"
        || host.ends_with(".vimeo.com")
}

pub fn open_in_external_browser(url: &str) {
    #[cfg(target_os = "linux")]
    {
        let spawned = std::process::Command::new("gio")
            .args(["open", url])
            .spawn()
            .or_else(|_| std::process::Command::new("xdg-open").arg(url).spawn());
        if let Err(err) = spawned {
            eprintln!("[OPEN BROWSER FAILED] {url}: {err}");
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = url;
    }
}

/// NavigationAction does not reliably identify the main frame in this API.
/// WebKit >= 2.40 does identify main-document responses, before their content
/// executes. Never infer frame identity from a user-controlled frame name.
#[cfg(target_os = "linux")]
pub fn install_main_frame_guard<F>(window: &tauri::WebviewWindow, allowed: F) -> tauri::Result<()>
where
    F: Fn(&Url) -> bool + Send + 'static,
{
    use webkit2gtk::{
        glib::prelude::*, PolicyDecisionExt, PolicyDecisionType, ResponsePolicyDecision,
        ResponsePolicyDecisionExt, URIRequestExt, WebViewExt,
    };
    window.with_webview(move |webview| {
        webview
            .inner()
            .connect_decide_policy(move |_, decision, kind| {
                if kind != PolicyDecisionType::Response {
                    return false;
                }
                let Some(response) = decision.dynamic_cast_ref::<ResponsePolicyDecision>() else {
                    return false;
                };
                if !response.is_main_frame_main_resource() {
                    return false;
                }
                let permit = response
                    .request()
                    .and_then(|request| request.uri())
                    .and_then(|uri| Url::parse(&uri).ok())
                    .is_some_and(|url| allowed(&url));
                if permit {
                    return false;
                }
                if let Some(uri) = response.request().and_then(|r| r.uri()) {
                    if let Ok(url) = Url::parse(&uri) {
                        if matches!(url.scheme(), "http" | "https" | "mailto" | "spotify" | "steam") {
                            eprintln!("[OPEN EXTERNAL FROM NAV] {url}");
                            open_in_external_browser(url.as_str());
                        }
                    }
                }
                decision.ignore();
                true
            });
    })
}
#[cfg(not(target_os = "linux"))]
pub fn install_main_frame_guard<F>(_: &tauri::WebviewWindow, _: F) -> tauri::Result<()>
where
    F: Fn(&Url) -> bool + Send + 'static,
{
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captcha_origins_are_not_top_level_destinations() {
        for value in [
            "https://hcaptcha.com/",
            "https://newassets.hcaptcha.com/widget",
            "https://assets.hcaptcha.net/c/abc",
            "https://a.b.hcaptcha.com/",
            "https://challenges.cloudflare.com/turnstile/v0/api.js",
            "about:blank",
            "data:text/html,test",
        ] {
            let url = Url::parse(value).unwrap();
            assert!(!is_discord_navigation(&url));
            assert_eq!(is_discord_or_auth_frame(&url), cfg!(target_os = "linux"));
        }
        for value in [
            "https://hcaptcha.com.evil.example/",
            "https://evil-hcaptcha.com/",
            "https://hcaptcha.net.evil.example/",
            "http://hcaptcha.com/",
            "https://hcaptcha.com:444/",
            "https://user@hcaptcha.com/",
            "https://challenges.cloudflare.com.evil.example/",
        ] {
            assert!(!is_discord_or_auth_frame(&Url::parse(value).unwrap()));
        }
    }
    #[test]
    fn accepts_only_expected_discord_https_origins() {
        for url in [
            "https://discord.com/app",
            "https://canary.discord.com/channels/@me",
            "https://ptb.discord.com:443/login",
        ] {
            assert!(is_discord_navigation(&Url::parse(url).unwrap()), "{url}");
        }
        for url in [
            "http://discord.com/app",
            "https://discord.com:444/app",
            "https://discord.com.evil.example/app",
            "https://evil.example/?redirect=discord.com",
            "https://discord.com@evil.example/app",
            "https://user@discord.com/app",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "about:blank",
        ] {
            assert!(!is_discord_navigation(&Url::parse(url).unwrap()), "{url}");
        }
    }
}
