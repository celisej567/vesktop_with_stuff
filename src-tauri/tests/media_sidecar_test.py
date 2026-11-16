#!/usr/bin/env python3
"""Exercise the local fake-device Node-API adapter without Discord or real devices."""
import json
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[2]
sidecar = root / 'src-tauri/media-sidecar/fake-audio.cjs'
requests = [
    {'id': 1, 'op': 'info'},
    {'id': 2, 'op': 'set_input_gain', 'gain': 1},
    {'id': 3, 'op': 'initialize_fake'},
    {'id': 4, 'op': 'set_input_gain', 'gain': 0.5},
    {'id': 5, 'op': 'set_input_gain', 'gain': 5},
    {'id': 6, 'op': 'info', 'extra': 1},
    {'id': 7, 'op': 'anything'},
    {'id': 8, 'op': 'shutdown'},
]
input_data = ''.join(json.dumps(request) + '\n' for request in requests)
result = subprocess.run(['node', str(sidecar)], input=input_data, text=True, capture_output=True, timeout=20, check=True)
responses = [json.loads(line) for line in result.stdout.splitlines()]
assert [r['id'] for r in responses] == list(range(1, 9)), responses
assert responses[0]['ok'] and isinstance(responses[0]['result']['version'], str)
assert responses[1]['error'] == 'not_initialized'
assert responses[2]['result']['initialized'] is True
assert responses[3]['result']['accepted'] is True
assert responses[4]['error'] == 'invalid_gain'
assert responses[5]['error'] == 'invalid_request'
assert responses[6]['error'] == 'unknown_operation'
assert responses[7]['result']['closing'] is True
oversize = subprocess.run(['node', str(sidecar)], input='x' * 8193 + '\n', text=True, capture_output=True, timeout=10)
assert oversize.returncode != 0
assert json.loads(oversize.stdout)['error'] == 'message_too_large'
malformed = subprocess.run(['node', str(sidecar)], input='{bad json}\n', text=True, capture_output=True, timeout=10, check=True)
assert json.loads(malformed.stdout)['error'] == 'invalid_json'
print('PASS: native info, fake initialization, gain command, validation, malformed input, size limit and shutdown')
