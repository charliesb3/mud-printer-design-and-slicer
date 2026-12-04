"""
CUBIC BÉZIER CURVE in the real Designer page (headless Chrome, real mouse
events): four-click creation with a live cubic preview, both endpoints + both
handles when selected, independent handle drags (endpoints fixed), one undo
step per drag, an older quadratic elevated exactly when edited. Driver:
js/cubic_curve_ui.js.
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
def test_cubic_curve_create_and_edit(tmp_path, monkeypatch):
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
        script = os.path.join(os.path.dirname(__file__), 'js', 'cubic_curve_ui.js')
        p = subprocess.run(['node', script, f'http://127.0.0.1:{srv.server_port}/', str(port)],
                           capture_output=True, text=True, timeout=300)
    finally:
        ch.kill()
        srv.shutdown()
    print(p.stdout)
    assert p.returncode == 0 and 'CUBIC CURVE UI PASSED' in p.stdout, p.stdout + p.stderr
