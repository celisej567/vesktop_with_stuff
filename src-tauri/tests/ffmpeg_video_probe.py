#!/usr/bin/env python3
"""Play one explicitly selected file through FFmpeg and the WebKit canvas fallback."""
import http.server
import os
from pathlib import Path
import secrets
import subprocess
import sys
import threading
import urllib.parse

ROOT = Path(__file__).resolve().parents[2]
if len(sys.argv) != 2:
    raise SystemExit('Usage: python3 src-tauri/tests/ffmpeg_video_probe.py /path/to/video')
video_path = Path(sys.argv[1]).expanduser().resolve(strict=True)
if not video_path.is_file():
    raise SystemExit('Video path must name a file')
token = secrets.token_urlsafe(24)
prefix = '/' + token + '/'
bundle = subprocess.check_output([
    str(ROOT / 'node_modules/.bin/esbuild'),
    str(ROOT / 'src/renderer/utils/canvasVideoStream.ts'),
    '--bundle', '--format=iife', '--global-name=CanvasFallback',
])
children = set()
lock = threading.Lock()

HTML = '''<!doctype html><html lang="ru"><meta charset="utf-8"><title>Тест видео FFmpeg</title>
<style>
:root{color-scheme:dark;font-family:system-ui,sans-serif;background:#17191f;color:#f2f3f5}
body{margin:0;padding:24px} h1{font-size:24px;margin:0 0 8px} p{color:#c4c8d1}
.frames{display:flex;gap:18px;flex-wrap:wrap}.frame{flex:1 1 400px;min-width:0}
img,video{width:100%;aspect-ratio:16/9;object-fit:contain;background:#000;border-radius:8px}
label{display:block;font-weight:600;margin:12px 0 8px} #status{color:#eee;font-weight:600}
</style><h1>Тест видеопотока FFmpeg → WebKit</h1>
<p>FFmpeg декодирует выбранный файл; справа — кадры после передачи через MediaStream.</p>
<div class="frames"><div class="frame"><label>Кадры FFmpeg</label><img id="source" alt="Кадры видео из FFmpeg"></div>
<div class="frame"><label>Кадры из видеопотока</label><video id="output" muted autoplay playsinline></video></div></div>
<p id="status">Запускаем видеопоток…</p><p>Локальный тест без звука; видео повторяется. Закройте окно, чтобы остановить FFmpeg.</p>
<script src="bundle.js"></script><script src="app.js"></script></html>'''

JS = '''const source = document.getElementById('source');
const output = document.getElementById('output');
const status = document.getElementById('status');
let consume, count = 0, last = 0, stopped = false;
try {
  output.srcObject = CanvasFallback.createCanvasVideoStream(cb => consume = cb);
  output.play().catch(error => { status.textContent = 'Ошибка воспроизведения: ' + error.name; });
  output.onplaying = () => { status.textContent = 'Видеопоток работает; передано кадров: ' + count; };
  source.onerror = () => { status.textContent = 'Не удалось получить кадры от FFmpeg.'; };
  source.src = 'stream.mjpg';
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  function draw(now) {
    if (stopped) return;
    if (source.naturalWidth && now - last >= 1000 / 30) {
      last = now;
      if (canvas.width !== source.naturalWidth || canvas.height !== source.naturalHeight) {
        canvas.width = source.naturalWidth; canvas.height = source.naturalHeight;
      }
      try {
        context.drawImage(source, 0, 0);
        consume(new VideoFrame(canvas, {timestamp: Math.round(now * 1000)}));
        count++;
        if (output.readyState >= 2) status.textContent = 'Видеопоток работает; передано кадров: ' + count;
      } catch (error) { status.textContent = 'Ошибка передачи кадра: ' + error.name; stopped = true; }
    }
    if (!stopped) requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
  window.addEventListener('pagehide', () => { stopped = true; consume(null); }, {once:true});
} catch (error) { status.textContent = 'Ошибка запуска теста: ' + error.message; }
'''

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == prefix:
            self.send_bytes(HTML.encode(), 'text/html; charset=utf-8')
        elif path == prefix + 'bundle.js':
            self.send_bytes(bundle, 'application/javascript')
        elif path == prefix + 'app.js':
            self.send_bytes(JS.encode(), 'application/javascript')
        elif path == prefix + 'stream.mjpg':
            self.stream_video()
        else:
            self.send_error(404)

    def send_bytes(self, data, content_type):
        self.send_response(200)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)

    def stream_video(self):
        command = ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-re', '-stream_loop', '-1',
                   '-i', str(video_path), '-an', '-vf', 'scale=640:360:force_original_aspect_ratio=decrease,fps=30',
                   '-c:v', 'mjpeg', '-threads', '2', '-q:v', '5', '-f', 'mpjpeg', 'pipe:1']
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        with lock:
            children.add(process)
        try:
            self.send_response(200)
            self.send_header('Content-Type', 'multipart/x-mixed-replace; boundary=ffmpeg')
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            while True:
                chunk = process.stdout.read1(65536)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            process.terminate()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
            with lock:
                children.discard(process)

    def log_message(self, *_):
        pass

server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
server.daemon_threads = True
threading.Thread(target=server.serve_forever, daemon=True).start()
env = os.environ.copy()
env.setdefault('GDK_BACKEND', 'wayland')
app = None
try:
    app = subprocess.Popen([str(ROOT / 'src-tauri/target/debug/examples/video_fixture'), str(server.server_port), token], env=env)
    print('Локальный видеотест запущен. Закройте окно, чтобы остановить тест.', flush=True)
    app.wait()
finally:
    if app is not None and app.poll() is None:
        app.terminate()
        app.wait(timeout=5)
    server.shutdown()
    with lock:
        for process in list(children):
            process.terminate()
    server.server_close()
