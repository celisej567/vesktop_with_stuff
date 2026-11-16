/* SPDX-License-Identifier: GPL-3.0-or-later */
(function installTelemetry() {
    try {
        // Critical: NEVER instrument iframes!
        // Third-party iframes (e.g. hCaptcha, Cloudflare) run aggressive anti-bot
        // software workers (like hCaptcha's hsw.js) that inspect Function.prototype.toString
        // and object descriptors on window.fetch, XMLHttpRequest, and WebSocket.
        // Instrumenting iframes flags the session as an automated bot, causing
        // backend siteverify to reject solved captchas with 'invalid-response'.
        if (window !== window.top) {
            return;
        }

        const host = window.location.hostname || "";
        if (!host.endsWith("discord.com")) {
            return;
        }

        // Helper to keep patched functions looking native
        const makeNative = (fn, name) => {
            try {
                Object.defineProperty(fn, "name", { value: name, configurable: true });
                fn.toString = () => `function ${name}() { [native code] }`;
            } catch (_) {}
            return fn;
        };

        // 1. Global JS Errors
        window.addEventListener("error", event => {
            console.error(`[JS ERROR] ${event.message} (${event.filename || "inline"}:${event.lineno}:${event.colno})`);
        });

        // 2. Unhandled Promise Rejections
        window.addEventListener("unhandledrejection", event => {
            const reason = event.reason;
            const msg = reason?.stack || reason?.message || String(reason);
            console.error(`[JS REJECTION] ${msg}`);
        });

        // 3. Network: Fetch
        if (typeof window.fetch === "function") {
            const origFetch = window.fetch;
            const wrappedFetch = async function (input, init) {
                const url = typeof input === "string" ? input : (input?.url || String(input));
                const method = init?.method || input?.method || "GET";
                const isExt = !url.includes("discord.com") && !url.includes("discordapp.net") && !url.includes("discordapp.com") && !url.includes("hcaptcha.com") && !url.includes("cloudflare.com");
                if (isExt) console.info(`[NET EXT FETCH] ${method} ${url}`);
                if (url.includes("/api/")) {
                    const hdrs = {};
                    try {
                        const h = init?.headers || input?.headers;
                        if (h instanceof Headers) {
                            h.forEach((v, k) => {
                                const lk = k.toLowerCase();
                                hdrs[k] = (lk === "authorization" || lk === "cookie") ? "[REDACTED]" : v;
                            });
                        } else if (h && typeof h === "object") {
                            for (const [k, v] of Object.entries(h)) {
                                const lk = k.toLowerCase();
                                hdrs[k] = (lk === "authorization" || lk === "cookie") ? "[REDACTED]" : v;
                            }
                        }
                    } catch (_) {}
                    console.info(`[FETCH SEND] ${method} ${url} (headers: ${JSON.stringify(hdrs)})`);
                }
                try {
                    const res = await origFetch.apply(this, arguments);
                    if (!res.ok && res.status >= 400) {
                        let bodyClone = "";
                        try {
                            const clone = res.clone();
                            bodyClone = await clone.text();
                        } catch (_) {}
                        console.warn(`[HTTP ${res.status}] ${method} ${url} -> ${bodyClone.slice(0, 300)}`);
                    }
                    return res;
                } catch (err) {
                    console.error(`[FETCH FAILED] ${method} ${url}: ${err?.message || err}`);
                    throw err;
                }
            };
            window.fetch = makeNative(wrappedFetch, "fetch");
        }

        // 4. Network: XHR
        if (typeof window.XMLHttpRequest === "function") {
            const OrigXHR = window.XMLHttpRequest;
            const origOpen = OrigXHR.prototype.open;
            const origSend = OrigXHR.prototype.send;
            const origSetHeader = OrigXHR.prototype.setRequestHeader;

            OrigXHR.prototype.open = makeNative(function (method, url) {
                this._method = method;
                this._url = url;
                this._headers = {};
                return origOpen.apply(this, arguments);
            }, "open");

            OrigXHR.prototype.setRequestHeader = makeNative(function (header, value) {
                try {
                    if (!this._headers) this._headers = {};
                    this._headers[header] = value;
                } catch (_) {}
                return origSetHeader.apply(this, arguments);
            }, "setRequestHeader");

            OrigXHR.prototype.send = makeNative(function (body) {
                const url = String(this._url || "");
                const method = this._method || "GET";
                const payload = typeof body === "string" ? body.slice(0, 200) : (body ? "[Binary/Object]" : "[Empty]");
                if (url.includes("/api/")) {
                    const safeHeaders = {};
                    try {
                        for (const [k, v] of Object.entries(this._headers || {})) {
                            const lk = k.toLowerCase();
                            if (lk === "authorization" || lk === "cookie") {
                                safeHeaders[k] = "[REDACTED]";
                            } else {
                                safeHeaders[k] = v;
                            }
                        }
                    } catch (_) {}
                    console.info(`[XHR SEND] ${method} ${url} (headers: ${JSON.stringify(safeHeaders)}, sent: ${payload})`);
                }
                this.addEventListener("error", () => console.error(`[XHR ERROR] ${method} ${url}`));
                this.addEventListener("load", () => {
                    if (this.status >= 400) {
                        let resp = "";
                        try { resp = this.responseText ? this.responseText.slice(0, 400) : ""; } catch (_) {}
                        console.warn(`[HTTP ${this.status} XHR] ${method} ${url} -> response: ${resp}`);
                    }
                });
                return origSend.apply(this, arguments);
            }, "send");
        }

        // 5. Network: WebSocket
        if (typeof window.WebSocket === "function") {
            const OrigWS = window.WebSocket;
            const WrappedWS = function (url, protocols) {
                console.info(`[WS CONNECT] ${url}`);
                const ws = protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
                ws.addEventListener("error", () => console.error(`[WS ERROR] ${url}`));
                ws.addEventListener("close", ev => console.info(`[WS CLOSE] ${url} (code=${ev.code}, reason="${ev.reason}", clean=${ev.wasClean})`));
                return ws;
            };
            WrappedWS.prototype = OrigWS.prototype;
            WrappedWS.CONNECTING = OrigWS.CONNECTING;
            WrappedWS.OPEN = OrigWS.OPEN;
            WrappedWS.CLOSING = OrigWS.CLOSING;
            WrappedWS.CLOSED = OrigWS.CLOSED;
            window.WebSocket = makeNative(WrappedWS, "WebSocket");
        }

        // 6. Captcha postMessage observer
        window.addEventListener("message", ev => {
            const origin = ev.origin || "";
            if (origin.includes("hcaptcha") || origin.includes("cloudflare")) {
                let summary = "";
                try {
                    summary = typeof ev.data === "string" ? ev.data.slice(0, 300) : JSON.stringify(ev.data).slice(0, 300);
                } catch (_) {}
                console.info(`[CAPTCHA MSG] from ${origin}: ${summary}`);
            }
        });
    } catch (_) {}
})();
