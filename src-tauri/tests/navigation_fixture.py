#!/usr/bin/env python3
"""Exercise WebKit navigation and remote command denial against local HTTP only."""
import http.server
import os
import subprocess
import sys
import threading
import time
import urllib.parse
from pathlib import Path

root = Path(__file__).resolve().parents[2]
events = []
bundle = subprocess.check_output([
    str(root / 'node_modules/.bin/esbuild'),
    str(root / 'src/renderer/utils/canvasVideoStream.ts'),
    '--bundle', '--format=iife', '--global-name=CanvasFallback',
])

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.path == "/event":
            events.append(urllib.parse.parse_qs(parsed.query).get("name", [""])[0])
            self.send_response(204)
            self.end_headers()
        elif parsed.path == '/probe.js':
            body = (root / 'src-tauri/ui/probe.js').read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', 'application/javascript')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif parsed.path == '/canvas.js':
            self.send_response(200)
            self.send_header('Content-Type', 'application/javascript')
            self.send_header('Content-Length', str(len(bundle)))
            self.end_headers()
            self.wfile.write(bundle)
        elif parsed.path == "/start":
            body = b'''<!doctype html><script src="/canvas.js"></script><script src="/probe.js"></script><script>
async function report(name) { await fetch('/event?name=' + encodeURIComponent(name)); }
async function canvasTest() {
  try {
    let consume;
    const stream = CanvasFallback.createCanvasVideoStream(cb => consume = cb);
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = stream;
    const pixels = new Uint8Array(32 * 24 * 4);
    for (let i = 0; i < pixels.length; i += 4) { pixels[i] = 255; pixels[i + 3] = 255; }
    const loaded = new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = reject;
      setTimeout(() => reject(new Error('timeout')), 4000);
    });
    video.play().catch(() => {});
    consume(new VideoFrame(pixels, {format: 'RGBA', codedWidth: 32, codedHeight: 24, timestamp: 0}));
    await loaded;
    const canvas = document.createElement('canvas');
    canvas.width = 32; canvas.height = 24;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    consume(null);
    const ended = stream.getTracks().every(track => track.readyState === 'ended');
    await report(r > 240 && g < 15 && b < 15 && ended ? 'canvas-pass' : 'canvas-fail');
    video.srcObject = null;
  } catch (error) { await report('canvas-error-' + error.name); }
}
async function run() {
  await canvasTest();
  let probeResult = 'probe-timeout';
  for (let i = 0; i < 50; i++) {
    try {
      const result = JSON.parse(document.getElementById('results').textContent);
      probeResult = result.canvasStreamPlayback === 'red pixel received' ? 'probe-pass' : 'probe-fail';
      break;
    } catch (_) { await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  await report(probeResult);
  const frame = document.createElement('iframe');
  frame.src = 'http://localhost:' + location.port + '/forbidden-frame';
  document.body.appendChild(frame);
  const popup = window.open('/popup', '_blank');
  await report(popup === null ? 'popup-null' : 'popup-object');
  try {
    if (!window.__TAURI_INTERNALS__) await report('no-internals');
    else {
      const outcome = await Promise.race([
        window.__TAURI_INTERNALS__.invoke('fixture_sentinel').then(() => 'ipc-allowed', () => 'ipc-denied'),
        new Promise(resolve => setTimeout(() => resolve('ipc-timeout'), 2000))
      ]);
      await report(outcome);
    }
  } catch (_) { await report('ipc-error'); }
  await new Promise(resolve => setTimeout(resolve, 500));
  await report('redirecting');
  location.href = '/redirect';
}
window.onload = run;
</script><body>WebKit navigation fixture<pre id="results">waiting</pre></body>'''
            self.send_response(200)
            self.send_header('Content-Type', 'text/html')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif parsed.path == '/redirect':
            self.send_response(302)
            self.send_header('Location', f'http://localhost:{self.server.server_port}/forbidden-redirect')
            self.end_headers()
        else:
            events.append('requested:' + parsed.path)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'fixture unexpected path')

    def log_message(self, *_):
        pass

server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
env = os.environ.copy()
env.setdefault('GDK_BACKEND', 'x11')
process = subprocess.Popen([str(root / 'src-tauri/target/debug/examples/navigation_fixture'), str(server.server_port)],
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, env=env)
try:
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline and 'redirecting' not in events and process.poll() is None:
        time.sleep(0.1)
    time.sleep(1)
finally:
    process.terminate()
    try:
        _, stderr = process.communicate(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        _, stderr = process.communicate()
    server.shutdown()
print('events:', ', '.join(events))
print(stderr.strip())
checks = {
    'diagnostic stream pixel': 'probe-pass' in events,
    'canvas fallback pixel and teardown': 'canvas-pass' in events,
    'remote command rejected': 'ipc-denied' in events and 'FIXTURE_COMMAND_EXECUTED' not in stderr,
    'popup not loaded': 'popup-null' in events and 'requested:/popup' not in events,
    'iframe denied': f'FIXTURE_NAV deny http://localhost:{server.server_port}/forbidden-frame' in stderr and 'requested:/forbidden-frame' not in events,
    'redirect denied': f'FIXTURE_NAV deny http://localhost:{server.server_port}/forbidden-redirect' in stderr and 'requested:/forbidden-redirect' not in events,
    'fixture completed': 'redirecting' in events,
}
for label, passed in checks.items():
    print(f'{label}: {"PASS" if passed else "FAIL"}')
sys.exit(0 if all(checks.values()) else 1)
