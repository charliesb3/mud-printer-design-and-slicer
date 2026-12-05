"""ESP32 panel API: address persistence, busy/job refusals, update flow against a fake ESP32."""
import json

import pytest
from fastapi.testclient import TestClient

from app import config, esp32
from app.main import app


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(config, "CONTROLLER_LINK", "tcp")
    monkeypatch.setattr(config, "FLUIDNC_HOST", "192.168.0.1")
    with TestClient(app) as c:
        esp32._busy = None
        yield c


def test_status_and_host_saved(client):
    r = client.get("/api/esp32").json()
    assert r["link"] == "tcp" and r["host"] == "192.168.0.1"
    assert client.post("/api/esp32/host", json={"host": "192.168.1.60"}).status_code == 200
    assert json.loads(open("esp32.json").read())["host"] == "192.168.1.60"
    assert config.FLUIDNC_HOST == "192.168.1.60"


def test_refused_while_job_active(client, monkeypatch):
    monkeypatch.setattr(esp32, "_job_active", lambda: True)
    r = client.post("/api/esp32/update", json={"what": "settings"})
    assert r.status_code == 409 and "job is running" in r.json()["detail"]


def test_settings_update_uploads_then_restarts(client, monkeypatch):
    calls = []
    monkeypatch.setattr(esp32, "_download", lambda name: calls.append(("get", name)) or b"name: x\n")
    monkeypatch.setattr(esp32, "_upload", lambda path, fn, data, timeout=120.0: calls.append(("up", path, fn, data)) or "{}")
    monkeypatch.setattr(esp32, "_command", lambda cmd, host=None, timeout=5.0: calls.append(("cmd", cmd)) or "ok")
    r = client.post("/api/esp32/update", json={"what": "settings"})
    assert r.status_code == 200, r.text
    assert calls == [("get", "config.yaml"), ("up", "/files", "/config.yaml", b"name: x\n"), ("cmd", "$Bye")]


def test_wifi_join_sends_settings_not_stored(client, monkeypatch):
    sent = []
    monkeypatch.setattr(esp32, "_command", lambda cmd, host=None, timeout=5.0: sent.append(cmd) or "ok")
    r = client.post("/api/esp32/wifi", json={"ssid": "Shop", "password": "pw123"})
    assert r.status_code == 200
    assert sent[:4] == ["$Sta/SSID=Shop", "$Sta/Password=pw123", "$Sta/IPMode=DHCP", "$WiFi/Mode=STA>AP"]
    assert sent[-1] == "$Bye"
    assert "pw123" not in json.dumps(client.get("/api/esp32").json())
