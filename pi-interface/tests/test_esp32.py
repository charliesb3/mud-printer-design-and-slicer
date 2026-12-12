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


def test_update_all_installs_settings_then_firmware(client, monkeypatch):
    calls = []
    monkeypatch.setattr(esp32, "_download", lambda name: calls.append(("get", name)) or (b"name: x\n" if name == "config.yaml" else b"FW"))
    monkeypatch.setattr(esp32, "_upload", lambda path, fn, data, timeout=120.0: calls.append(("up", path, fn)) or "{}")
    monkeypatch.setattr(esp32, "_command", lambda cmd, host=None, timeout=5.0: calls.append(("cmd", cmd)) or "ok")
    r = client.post("/api/esp32/update", json={})
    assert r.status_code == 200, r.text
    assert calls == [("get", "config.yaml"), ("get", "firmware.bin"),
                     ("up", "/files", "/config.yaml"), ("up", "/updatefw", "firmware.bin")]


def test_update_all_firmware_fail_still_restarts_for_settings(client, monkeypatch):
    calls = []
    def up(path, fn, data, timeout=120.0):
        if path == "/updatefw":
            raise OSError("timed out")
        return "{}"
    monkeypatch.setattr(esp32, "_download", lambda name: b"name: x\n")
    monkeypatch.setattr(esp32, "_upload", up)
    monkeypatch.setattr(esp32, "_command", lambda cmd, host=None, timeout=5.0: calls.append(cmd) or "ok")
    r = client.post("/api/esp32/update", json={"what": "all"})
    assert r.status_code == 502 and "settings were installed" in r.json()["detail"]
    assert calls == ["$Bye"]


def test_wifi_join_sends_settings_not_stored(client, monkeypatch):
    sent = []
    monkeypatch.setattr(esp32, "_command", lambda cmd, host=None, timeout=5.0: sent.append(cmd) or "ok")
    r = client.post("/api/esp32/wifi", json={"ssid": "Shop", "password": "pw123"})
    assert r.status_code == 200
    assert sent[:4] == ["$Sta/SSID=Shop", "$Sta/Password=pw123", "$Sta/IPMode=DHCP", "$WiFi/Mode=STA>AP"]
    assert sent[-1] == "$Bye"
    assert "pw123" not in json.dumps(client.get("/api/esp32").json())


# ------------------------------------------------------------------ size and limits
def test_limit_commands_and_patch():
    from pathlib import Path
    import yaml
    from app.esp32 import _limit_commands, patch_config
    lim = {"x_in": 100, "y_in": 120.5, "soft": True, "hard": False}
    cmds = _limit_commands(lim)
    assert "$/axes/x/max_travel_mm=2540.000" in cmds
    assert "$/axes/y/max_travel_mm=3060.700" in cmds
    assert "$/axes/y/soft_limits=true" in cmds
    assert "$/axes/y/motor1/hard_limits=false" in cmds
    text = (Path(__file__).resolve().parents[2] / "esp32-fluidnc" / "config.yaml").read_text()
    d = yaml.safe_load(patch_config(text, lim))
    assert d["axes"]["x"]["max_travel_mm"] == 2540.0
    assert d["axes"]["y"]["max_travel_mm"] == 3060.7
    assert d["axes"]["x"]["soft_limits"] is True
    assert d["axes"]["x"]["motor0"]["hard_limits"] is False
    assert d["axes"]["y"]["motor1"]["hard_limits"] is False
    assert d["mud_z"]["timeout_ms"] == 400          # nothing else changed


def test_set_and_read_limits(client, monkeypatch):
    fake = {}

    def cmd(c, host=None, timeout=5.0):
        if "=" in c and c.startswith("$/"):
            k, v = c[1:].split("=", 1)
            fake[k] = v
            return "ok"
        if c.startswith("$/"):
            return f"{c}={fake.get(c[1:], '0')}\nok"
        sent_other.append(c)
        return "ok"
    sent_other = []
    monkeypatch.setattr(esp32, "_command", cmd)
    # the size form no longer sets the switches: they follow the switch toggle (off by default)
    r = client.post("/api/esp32/limits", json={"x_in": "96", "y_in": 120, "soft": True, "hard": True})
    assert r.status_code == 200, r.text
    assert sent_other == ["$CD=config.yaml"]
    assert fake["/axes/x/max_travel_mm"] == "2438.400"
    saved = json.loads(open("esp32.json").read())["limits"]
    assert saved == {"x_in": 96.0, "y_in": 120.0, "soft": True, "hard": False}
    live = client.get("/api/esp32/limits").json()["live"]
    assert live == {"x_in": 96.0, "y_in": 120.0, "soft": True, "hard": False}
    prof = json.loads(open("machine_profile.json").read())   # the job pre-check uses the same size
    assert prof["x_extent"] == 96.0 and prof["y_extent"] == 120.0

    # a settings update from GitHub keeps the tablet's choices
    ups = []
    monkeypatch.setattr(esp32, "_download", lambda name: b"axes:\n  x:\n    max_travel_mm: 3048\n    soft_limits: false\n")
    monkeypatch.setattr(esp32, "_upload", lambda path, fn, data, timeout=120.0: ups.append(data) or "{}")
    assert client.post("/api/esp32/update", json={"what": "settings"}).status_code == 200
    assert b"max_travel_mm: 2438.400" in ups[0] and b"soft_limits: true" in ups[0]


def test_limits_validation(client):
    r = client.post("/api/esp32/limits", json={"x_in": "", "y_in": 100})
    assert r.status_code == 400


# ------------------------------------------------------------------ limit-switch toggle (2026-12-11)
def test_limit_switches_toggle(client, monkeypatch):
    fake, other = {}, []

    def cmd(c, host=None, timeout=5.0):
        if "=" in c and c.startswith("$/"):
            k, v = c[1:].split("=", 1)
            fake[k] = v
            return "ok"
        if c.startswith("$/"):
            return f"{c}={fake.get(c[1:], 'false')}\nok"
        other.append(c)
        return "ok"
    monkeypatch.setattr(esp32, "_command", cmd)
    assert esp32.limit_switches_on() is False                     # off by default
    r = client.get("/api/esp32/limit-switches").json()
    assert r["on"] is False and r["live"] is False
    r = client.post("/api/esp32/limit-switches", json={"on": True})
    assert r.status_code == 200, r.text
    assert all(fake[p] == "true" for p in esp32._HARD)
    assert fake["/start/check_limits"] == "false"
    assert other == ["$CD=config.yaml"]
    assert esp32.limit_switches_on() is True
    assert client.get("/api/esp32/limit-switches").json() == {"on": True, "live": True, "error": None}
    client.post("/api/esp32/limit-switches", json={"on": False})
    assert esp32.limit_switches_on() is False
    assert fake["/axes/y/motor1/hard_limits"] == "false"


def test_phone_remote_page_and_address(client):
    r = client.get("/api/phone-remote")
    assert r.status_code == 200 and all(u.endswith("/remote.html") for u in r.json()["urls"])
    page = client.get("/remote.html")
    assert page.status_code == 200 and "z_heartbeat" in page.text and '"stop"' in page.text


def test_patch_switches():
    from pathlib import Path
    import yaml
    text = (Path(__file__).resolve().parents[2] / "esp32-fluidnc" / "config.yaml").read_text()
    d = yaml.safe_load(esp32.patch_switches(text, True))
    assert d["axes"]["y"]["motor1"]["hard_limits"] is True and d["start"]["check_limits"] is False
    d = yaml.safe_load(esp32.patch_switches(text, False))
    assert d["axes"]["x"]["motor0"]["hard_limits"] is False and d["start"]["check_limits"] is False


def test_switch_states(client, monkeypatch):
    monkeypatch.setattr(esp32, "_command", lambda c, host=None, timeout=5.0:
                        "[MSG:INFO: MUDLIM:X=0|Y1=1|Y2=0]\nok" if c == "$Mud/Limits" else "ok")
    r = client.get("/api/esp32/switch-states").json()
    assert r["switches"] == {"x": False, "y1": True, "y2": False} and r["error"] is None


def test_switch_states_pins_and_controller(client, monkeypatch):
    monkeypatch.setattr(esp32, "_command", lambda c, host=None, timeout=5.0:
                        "[MSG:INFO: MUDLIM:X=1|Y1=0|Y2=0|CX=0|CY1=0|CY2=0]\nok")
    r = client.get("/api/esp32/switch-states").json()
    assert r["switches"] == {"x": True, "y1": False, "y2": False}
    assert r["source"] == "pins" and "X" in r["mismatch"] and "Y1" not in r["mismatch"]


def test_switch_states_fallback_is_labelled(client, monkeypatch):
    monkeypatch.setattr(esp32, "_command", lambda c, host=None, timeout=5.0: "error:2\nok")
    r = client.get("/api/esp32/switch-states").json()
    assert r["merged_y"] and r["source"] == "status"


def test_switch_states_guard_counts(client, monkeypatch):
    monkeypatch.setattr(esp32, "_command", lambda c, host=None, timeout=5.0:
                        "[MSG:INFO: MUDLIM:X=0|Y1=0|Y2=0|CX=0|CY1=0|CY2=0|G=1/0/2/7]\nok")
    r = client.get("/api/esp32/switch-states").json()
    assert "stale" in r["guard"] and "7 switch glitch" in r["guard"] and "mismatch" not in r


def test_switch_read_refused_while_moving_falls_back_to_status(client, monkeypatch):
    import urllib.error
    from app.api import http as http_module

    def busy(cmd, host=None, timeout=5.0):
        raise urllib.error.HTTPError("http://x/command", 503, "Service Unavailable", {}, None)
    monkeypatch.setattr(esp32, "_command", busy)
    monkeypatch.setattr(http_module._state, "pins", "X", raising=False)
    r = client.get("/api/esp32/switch-states").json()
    assert r["switches"] == {"x": True, "y1": False, "y2": False}
    assert r["merged_y"] is True and r["moving_fallback"] is True


def test_share_wifi_saved_locally_and_qr_text(client):
    r = client.get("/api/share").json()
    assert r["wifi"] is None and all(u.endswith(":8000/") or u.startswith("http://") for u in r["controller_urls"])
    assert client.post("/api/share/wifi", json={"ssid": "Dirt;works", "password": "p:w"}).json()["saved"] is True
    w = client.get("/api/share").json()["wifi"]
    assert w["ssid"] == "Dirt;works" and w["qr"] == "WIFI:T:WPA;S:Dirt\;works;P:p\\:w;;"
    assert "password" not in w                      # only inside the QR payload
    assert client.post("/api/share/wifi", json={"ssid": ""}).json()["saved"] is False
    assert client.get("/api/share").json()["wifi"] is None
