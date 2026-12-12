"""Homing: $H squares the gantry and makes the homed corner the print origin;
with HOME_EACH_LIFT a building job homes before every lift."""
from __future__ import annotations

import asyncio

import pytest

from app import config
from app.api import http as http_module
from app.api.ws import ConnectionManager
from app.grbl.communicator import GRBLCommunicator
from app.state import AppState
from .mock_transport import MockTransport, wait_for, wait_until_sent
from .test_setup import FakeWS, building, idle_at, msg


class HomingTransport(MockTransport):
    """auto-ok, except "$H" answers error:9 when fail_home is set."""
    fail_home = False

    async def write_line(self, line: str) -> None:
        if self.fail_home and line.strip() == "$H":
            self._tx_lines.append("$H")
            await self._queue().put("error:9")
            return
        await super().write_line(line)


@pytest.fixture
async def env(monkeypatch):
    monkeypatch.setattr(config, "STATUS_POLL_INTERVAL_S", 0.02)
    monkeypatch.setattr(config, "GRBL_UNRESPONSIVE_S", 0.4)
    monkeypatch.setattr(config, "JOG_SPEED_MM_MIN", 254.0)
    monkeypatch.setattr(config, "HOME_EACH_LIFT", True)
    from app import esp32 as _esp32
    monkeypatch.setattr(_esp32, "limit_switches_on", lambda: True)   # switches turned on (tablet setting)
    transport = HomingTransport(auto_ok=True, status_reply=idle_at(0, 0))
    transport.replies["$$"] = ["$10=1", "$13=0", "$110=5000.000"]
    state = AppState()
    comm = GRBLCommunicator(state)
    await comm.start(transport)
    http_module.init(state, comm, ConnectionManager())
    http_module._current_job = None
    http_module._runner_task = None
    await wait_for(lambda: state.grbl_state == "Idle", timeout=2.0)
    yield comm, transport, state
    await http_module._stop_job()
    await http_module._stop_jog()
    http_module._current_job = None
    http_module._runner_task = None
    http_module._state = None
    http_module._comm = None
    await comm.stop()


async def test_home_button_sets_origin(env):
    comm, transport, state = env
    assert not state.setup.origin_set
    ws = await msg({"type": "home"})
    assert ws.sent == []
    await http_module._position_task          # homing runs in the background (STOP stays live)
    assert "$H" in transport.sent_lines
    assert "G10 L2 P1 X0.000 Y0.000" in transport.sent_lines
    assert state.setup.origin_set and state.setup.origin_mpos == (0.0, 0.0)
    assert state.setup.homed
    assert state.setup.moving is None


async def test_place_job_sets_origin_from_home_and_homing_keeps_it(env, tmp_path):
    from app.jobs.current_job import load_job_from_file
    comm, transport, state = env
    f = tmp_path / "sq.nc"
    f.write_text("G20 G90\nG1 X1 Y0 F10\nG1 X1 Y2\n")
    http_module._current_job = load_job_from_file(f)
    # before homing it is planned, and Home & square applies it
    r = await http_module.place_job({"x_in": 12, "y_in": 2})
    assert r["success"] is True and r["pending"] is True
    assert not any(l.startswith("G10") for l in transport.sent_lines)
    assert state.to_dict()["setup"]["bed_origin_in"] == [12, 2]
    await msg({"type": "home"})
    await http_module._position_task
    assert "G10 L2 P1 X304.800 Y50.800" in transport.sent_lines
    assert state.setup.planned_place is None
    r = await http_module.place_job({"x_in": 12, "y_in": 2, "rotation_deg": 90})
    assert r["success"] is True, r
    assert "G10 L2 P1 X304.800 Y50.800" in transport.sent_lines
    job = http_module._current_job
    assert job.rotation_deg == 90
    assert job.lines[1].startswith("G1X0Y1")          # (1, 0) turned 90° -> (0, 1)
    ox, oy = state.origin_in()
    assert abs(ox - 12) < 1e-9 and abs(oy - 2) < 1e-9
    # homing again (e.g. before the next lift) keeps the placement
    transport.sent_lines.clear()
    await msg({"type": "home"})
    await http_module._position_task
    assert "G10 L2 P1 X304.800 Y50.800" in transport.sent_lines


async def test_home_error_reported(env):
    comm, transport, state = env
    transport.fail_home = True
    await msg({"type": "home"})
    await http_module._position_task
    assert "Homing failed" in (state.setup.note or "")
    assert not state.setup.origin_set


async def test_stop_during_homing_resets(env):
    """2026-12-11 trial: STOP must abort homing at once with a reset."""
    comm, transport, state = env
    sent = []
    orig = comm.send_realtime

    async def spy(b):
        sent.append(b)
        return await orig(b)
    comm.send_realtime = spy
    state.setup.moving = "home"
    await http_module._stop_job()
    assert sent[0] == b"\x18"
    state.setup.moving = None


async def test_job_homes_before_each_lift(env):
    comm, transport, state = env
    http_module._current_job = building(["G1 X1"], ["G1 X2"])
    ws = await msg({"type": "job_start"})
    assert ws.sent == [], ws.sent
    job = http_module._current_job
    await wait_for(lambda: job.state == "awaiting_reposition", timeout=3.0)
    assert transport.sent_lines.count("$H") == 1
    first_home = transport.sent_lines.index("$H")
    assert first_home < transport.sent_lines.index("G1 X1")
    await msg({"type": "confirm_reposition", "lift": 1})
    await wait_for(lambda: job.state == "completed", timeout=3.0)
    assert transport.sent_lines.count("$H") == 2
    assert transport.sent_lines.index("G1 X2") > len(transport.sent_lines) - 1 - transport.sent_lines[::-1].index("$H")


async def test_job_fails_when_homing_fails(env):
    comm, transport, state = env
    transport.fail_home = True
    http_module._current_job = building(["G1 X1"])
    await msg({"type": "job_start"})
    job = http_module._current_job
    await wait_for(lambda: job.state == "error", timeout=3.0)
    assert "Homing failed" in job.error
    assert "G1 X1" not in transport.sent_lines


async def test_no_homing_when_switches_off(env, monkeypatch):
    """Charlie, 2026-12-11: with the limit switches off, jobs do not home and
    the origin is set by hand."""
    from app import esp32 as _esp32
    from app.api import http
    monkeypatch.setattr(_esp32, "limit_switches_on", lambda: False)
    assert http._home_each_lift() is False


async def test_unlock_sends_dollar_x(env):
    """Alarm badge → Clear alarm (Unlock) sends $X (Charlie, 2026-12-11)."""
    comm, transport, state = env
    await msg({"type": "unlock"})
    assert "$X" in transport.sent_lines


async def test_jog_refusal_says_why_in_alarm(env):
    comm, transport, state = env
    state.grbl_state = "Alarm"
    ws = await msg({"type": "jog_start", "axis": "X", "direction": 1})
    assert any("Unlock" in m.get("message", "") for m in ws.sent)


def test_alarm_info():
    from app.state import AppState as MachineState
    s = MachineState()
    s.grbl_state = "Idle"
    assert s.alarm_info() is None
    s.note_alarm("ALARM:9")
    assert "search distance" in s.alarm_info()["detail"]
    s2 = MachineState()
    s2.grbl_state = "Alarm"
    assert s2.alarm_info()["code"] is None


async def test_start_refused_when_placed_job_is_off_the_bed(env, tmp_path):
    from app.jobs.current_job import load_job_from_file
    comm, transport, state = env
    f = tmp_path / "sq.nc"
    f.write_text("G20 G90\nG1 X1 Y0 F10\nG1 X1 Y2\n")
    http_module._current_job = load_job_from_file(f)
    await msg({"type": "home"})
    await http_module._position_task
    r = await http_module.place_job({"x_in": -5, "y_in": 2})
    assert r["success"] is True
    why = await http_module._start_job()
    assert why and "off the bed" in why
