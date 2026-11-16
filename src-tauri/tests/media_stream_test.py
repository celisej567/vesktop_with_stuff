#!/usr/bin/env python3
"""Real native fake-camera test: ACK gating, stale sessions and teardown."""
import json
import os
from pathlib import Path
import select
import subprocess
import time

root = Path(__file__).resolve().parents[2]
process = subprocess.Popen(['node', str(root / 'src-tauri/media-sidecar/fake-audio.cjs')],
                           stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
def send(request):
    process.stdin.write(json.dumps(request).encode() + b'\n')
    process.stdin.flush()
def exact(count):
    result = bytearray()
    deadline = time.monotonic() + 5
    while len(result) < count:
        remaining = deadline - time.monotonic()
        assert remaining > 0 and select.select([process.stdout], [], [], remaining)[0], 'response timeout'
        chunk = os.read(process.stdout.fileno(), count - len(result))
        assert chunk, 'unexpected EOF'
        result.extend(chunk)
    return result
def header():
    line = bytearray()
    while len(line) <= 8192:
        line += exact(1)
        if line[-1] == 10:
            return json.loads(line)
    raise AssertionError('oversize header')
def frame(request):
    send(request)
    response = header()
    assert response['id'] == request['id'] and response['ok'], response
    info = response['result']
    assert info['binary'] and 0 < info['bytes'] <= 16 * 1024 * 1024
    assert info['bytes'] == info['width'] * info['height'] * 4
    pixels = exact(info['bytes'])
    assert any(pixels[i] + pixels[i + 1] + pixels[i + 2] for i in range(0, len(pixels), 388))
    return info
try:
    send({'id': 1, 'op': 'initialize_fake'})
    assert header()['ok']
    previous_session = None
    for cycle in range(2):
        info = frame({'id': 10, 'op': 'camera_open'})
        assert info['session'] != previous_session
        assert not select.select([process.stdout], [], [], 0.2)[0], 'frame delivered without ACK'
        send({'id': 11, 'op': 'camera_next', 'session': info['session'], 'sequence': 0})
        assert header()['error'] == 'invalid_ack'
        for sequence in range(1, 4):
            next_frame = frame({'id': 20 + sequence, 'op': 'camera_next', 'session': info['session'], 'sequence': sequence})
            assert next_frame['sequence'] == sequence + 1
            info = next_frame
        send({'id': 30, 'op': 'camera_close', 'session': info['session']})
        assert header()['result']['stopped']
        assert not select.select([process.stdout], [], [], 0.2)[0], 'late frame after close'
        previous_session = info['session']
    send({'id': 40, 'op': 'camera_next', 'session': previous_session, 'sequence': 4})
    assert header()['error'] == 'invalid_ack'
    send({'id': 50, 'op': 'shutdown'})
    assert header()['result']['closing']
    assert process.wait(timeout=5) == 0
    print('PASS: eight native frames, ACK gating, invalid ACK, restart and teardown')
finally:
    if process.poll() is None:
        process.kill()
        process.wait()
