#!/usr/bin/env python3
"""Synthetic auth iframe regression. Does not load or solve a real CAPTCHA."""
import http.server
import os
from pathlib import Path
import subprocess
import threading
import time
root=Path(__file__).resolve().parents[2]
events=[]
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path=='/':
            page='''<body>Auth iframe test<script>
window.addEventListener('message', async event=>{
 if(event.origin!=='http://localhost:'+location.port)return;
 if(event.data==='frame-loaded'||event.data==='frame-ipc-denied'||event.data==='frame-no-internals') await fetch('/event/'+event.data);
});
const frame=document.createElement('iframe');frame.src='http://localhost:'+location.port+'/auth-frame';document.body.append(frame);
setTimeout(()=>{location.href='http://localhost:'+location.port+'/foreign-main';},1500);
</script>'''
        elif self.path=='/auth-frame':
            page='''<script>
parent.postMessage('frame-loaded','*');
if(window.__TAURI_INTERNALS__)window.__TAURI_INTERNALS__.invoke('fixture_sentinel').then(()=>parent.postMessage('frame-ipc-allowed','*'),()=>parent.postMessage('frame-ipc-denied','*'));
else parent.postMessage('frame-no-internals','*');
</script>'''
        elif self.path=='/foreign-main':
            page="<script>fetch('/event/foreign-main-executed')</script>"
        elif self.path.startswith('/event/'):
            events.append(self.path[len('/event/'):]);page='ok'
        else:page='not found'
        raw=page.encode();self.send_response(200);self.send_header('Content-Type','text/html');self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
    def log_message(self,*_):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
env=os.environ.copy();env.setdefault('GDK_BACKEND','x11')
p=subprocess.Popen([str(root/'src-tauri/target/debug/examples/auth_frame_fixture'),str(server.server_port)],stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,text=True,env=env)
try:time.sleep(4)
finally:
 p.terminate()
 try:_,stderr=p.communicate(timeout=5)
 except subprocess.TimeoutExpired:p.kill();_,stderr=p.communicate()
 server.shutdown()
checks={'auth iframe executed':'frame-loaded' in events,
 'iframe has no native privilege':('frame-ipc-denied' in events or 'frame-no-internals' in events) and 'AUTH_PRIVILEGED_COMMAND_EXECUTED' not in stderr,
 'foreign top-level response blocked':'Vesktop navigation: blocked top-level response' in stderr and 'foreign-main-executed' not in events}
print('events:',events)
for label,result in checks.items():print(label,'PASS' if result else 'FAIL')
raise SystemExit(0 if all(checks.values()) else 1)
