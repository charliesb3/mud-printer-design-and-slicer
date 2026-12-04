"""
CURVED-HOST OPENING PICKING in the real page (headless Chrome, real mouse
events): one wall concept — hovering any wall (line, circle, ellipse, Bézier
curve) highlights it, clicking creates the self-supporting opening on it; the
UI never asks for a straight / curved category. Driver: js/curved_opening_picking.js.
"""
import os
import shutil
import socket
import subprocess
import sys
import threading
import time

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', 'design_proto')))

CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'


@pytest.mark.skipif(not os.path.exists(CHROME) or shutil.which('node') is None, reason='Chrome / node not installed')
def test_any_wall_is_picked_by_hover_and_click(tmp_path, monkeypatch):
    monkeypatch.setenv('LAYER_ASSEMBLY_WORKERS', '0')
    from werkzeug.serving import make_server
    from app import app
    srv = make_server('127.0.0.1', 0, app, threaded=True)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close()
    ch = subprocess.Popen([CHROME, '--headless=new', f'--remote-debugging-port={port}', f'--user-data-dir={tmp_path / "c"}',
                           '--window-size=1600,1000', 'about:blank'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        import urllib.request
        for _ in range(60):
            try:
                urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list', timeout=1)
                break
            except Exception:
                time.sleep(0.5)
        script = os.path.join(os.path.dirname(__file__), 'js', 'curved_opening_picking.js')
        p = subprocess.run(['node', script, f'http://127.0.0.1:{srv.server_port}/', str(port)],
                           capture_output=True, text=True, timeout=300)
    finally:
        ch.kill()
        srv.shutdown()
    print(p.stdout)
    assert p.returncode == 0 and 'CURVED OPENING PICKING PASSED' in p.stdout, p.stdout + p.stderr
