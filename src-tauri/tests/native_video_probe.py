#!/usr/bin/env python3
"""Local native fake-camera → ACK pipe → HTTP bytes → WebKit fixture."""
import argparse
import http.server
import json
import os
from pathlib import Path
import secrets
import select
import subprocess
import threading
import time
import urllib.parse

parser = argparse.ArgumentParser()
parser.add_argument('--seconds', type=int, default=0)
args = parser.parse_args()
root = Path(__file__).resolve().parents[2]
prefix = '/' + secrets.token_urlsafe(24) + '/'
bundle = subprocess.check_output([str(root / 'node_modules/.bin/esbuild'), str(root / 'src/renderer/utils/canvasVideoStream.ts'), '--bundle', '--format=iife', '--global-name=CanvasFallback'])
node = subprocess.Popen(['node', str(root / 'src-tauri/media-sidecar/fake-audio.cjs')], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
lock = threading.Lock()
last_frame = None
frames = 0
report = None

def exact(count):
    output = bytearray()
    deadline = time.monotonic() + 5
    while len(output) < count:
        wait = deadline - time.monotonic()
        if wait <= 0 or not select.select([node.stdout], [], [], wait)[0]:
            raise TimeoutError('native response timeout')
        chunk = os.read(node.stdout.fileno(), count - len(output))
        if not chunk:
            raise EOFError('native process ended')
        output.extend(chunk)
    return output

def call(request):
    node.stdin.write(json.dumps(request).encode() + b'\n')
    node.stdin.flush()
    line = bytearray()
    while len(line) <= 8192:
        line += exact(1)
        if line[-1] == 10:
            response = json.loads(line)
            if response.get('id') != request['id'] or response.get('ok') is not True:
                raise ValueError('native request rejected')
            return response['result']
    raise ValueError('native header too large')

HTML = '''<!doctype html><html lang="ru"><meta charset="utf-8"><style>
:root{color-scheme:dark;font-family:system-ui;background:#17191f;color:#f2f3f5}body{margin:24px}
h1{font-size:24px}.frames{display:flex;gap:20px}.frames>div{flex:1;min-width:0}canvas,video{width:100%;aspect-ratio:16/9;background:#000}p{color:#c4c8d1}
</style><h1>Нативный медиадвижок → WebKit</h1><p>Поддельная камера C++ движка. Реальная камера и микрофон не используются.</p>
<div class="frames"><div><p>Полученные RGBA-кадры</p><canvas id="source"></canvas></div><div><p>Видеопоток WebKit</p><video id="video" muted autoplay playsinline></video></div></div>
<p id="status">Загрузка…</p><script src="bundle.js"></script><script src="app.js"></script></html>'''
JS = '''const source=document.getElementById('source'), video=document.getElementById('video'), status=document.getElementById('status');
const ctx=source.getContext('2d');let consume, stopped=false, count=0;
video.srcObject=CanvasFallback.createCanvasVideoStream(cb=>consume=cb);video.play().catch(()=>{});
window.addEventListener('pagehide',()=>{stopped=true;consume(null);},{once:true});
async function run(){try{while(!stopped){
 const response=await fetch('frame',{cache:'no-store'});if(!response.ok)throw Error('native transport');
 const w=Number(response.headers.get('X-Width')),h=Number(response.headers.get('X-Height'));
 const pixels=new Uint8Array(await response.arrayBuffer());
 if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<=0||h<=0||w>8192||h>8192||pixels.length!==w*h*4||pixels.length>16777216)throw Error('frame bounds');
 source.width=w;source.height=h;ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer),w,h),0,0);
 consume(new VideoFrame(pixels,{format:'RGBA',codedWidth:w,codedHeight:h,timestamp:Math.round(performance.now()*1000)}));
 count++;status.textContent='Получено кадров из C++: '+count+'; видео: '+video.videoWidth+'×'+video.videoHeight;
 if(count%5===0&&video.readyState>=2){const c=document.createElement('canvas');c.width=32;c.height=18;const x=c.getContext('2d');x.drawImage(video,0,0,32,18);const p=x.getImageData(0,0,32,18).data;let nonBlack=false;for(let i=0;i<p.length;i+=4)if(p[i]+p[i+1]+p[i+2]>30)nonBlack=true;await fetch('report',{method:'POST',body:JSON.stringify({count,width:video.videoWidth,height:video.videoHeight,nonBlack})});}
 await new Promise(resolve=>setTimeout(resolve,50));
 }}catch(error){status.textContent='Ошибка: '+error.message;consume(null);}}
run();'''

class Handler(http.server.BaseHTTPRequestHandler):
    def respond(self, body, kind, extra=None):
        self.send_response(200)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        for key, value in (extra or {}).items():
            self.send_header(key, str(value))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        global last_frame, frames
        path = urllib.parse.urlsplit(self.path).path
        try:
            if path == prefix:
                self.respond(HTML.encode(), 'text/html; charset=utf-8')
            elif path == prefix + 'bundle.js':
                self.respond(bundle, 'application/javascript')
            elif path == prefix + 'app.js':
                self.respond(JS.encode(), 'application/javascript')
            elif path == prefix + 'frame':
                if not lock.acquire(blocking=False):
                    self.send_error(409)
                    return
                try:
                    request = {'id': frames + 10, 'op': 'camera_open'} if last_frame is None else {'id': frames + 10, 'op': 'camera_next', 'session': last_frame['session'], 'sequence': last_frame['sequence']}
                    frame = call(request)
                    w, h, size = frame['width'], frame['height'], frame['bytes']
                    if not isinstance(w, int) or not isinstance(h, int) or not 0 < w <= 8192 or not 0 < h <= 8192 or size != w*h*4 or size > 16777216 or frame.get('binary') is not True:
                        raise ValueError('invalid frame')
                    pixels = exact(size)
                    last_frame = frame
                    frames += 1
                    self.respond(pixels, 'application/octet-stream', {'X-Width': w, 'X-Height': h})
                finally:
                    lock.release()
            else:
                self.send_error(404)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            self.send_error(500, 'native transport failed')

    def do_POST(self):
        global report
        length = int(self.headers.get('Content-Length', '0'))
        if self.path != prefix + 'report' or not 0 < length <= 1024:
            self.send_error(400)
            return
        try:
            report = json.loads(self.rfile.read(length))
            self.respond(b'', 'text/plain')
        except ValueError:
            self.send_error(400)

    def log_message(self, *_):
        pass

server = None
app = None
try:
    call({'id':1, 'op':'initialize_fake'})
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    env = os.environ.copy()
    env.setdefault('GDK_BACKEND', 'wayland')
    app = subprocess.Popen([str(root / 'src-tauri/target/debug/examples/video_fixture'), str(server.server_port), prefix.strip('/')], env=env)
    if args.seconds:
        deadline = time.monotonic() + args.seconds
        while time.monotonic() < deadline and app.poll() is None:
            time.sleep(0.1)
        assert report and report.get('count', 0) >= 5 and report.get('nonBlack') is True and report.get('width') == 1280 and report.get('height') == 720, report
        print('PASS: native RGBA reached WebKit video; frames:', frames, flush=True)
    else:
        print('Native fake-camera video window started.', flush=True)
        app.wait()
finally:
    if app is not None and app.poll() is None:
        app.terminate()
        app.wait(timeout=5)
    if server:
        server.shutdown()
        server.server_close()
    node.kill()
    node.wait()
