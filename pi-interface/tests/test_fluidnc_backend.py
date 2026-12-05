"""FluidNCZBackend forwards the ZController's command to the ESP32 (MudZ)."""
import asyncio

from app.hardware import pins
from app.hardware.fluidnc_backend import FluidNCZBackend, HEARTBEAT_S


async def _settle():
    for _ in range(5):
        await asyncio.sleep(0)


async def test_hold_heartbeat_release():
    sent = []

    async def send(cmd):
        sent.append(cmd)
        return "ok"

    b = FluidNCZBackend(send)
    b.set_z(0.75, pins.Z_DIR_LEVEL_UP)
    await _settle()
    assert sent == ["$Z/Duty=75", "$Z/Hold=UP"]

    await asyncio.sleep(HEARTBEAT_S + 0.02)
    b.keepalive()
    await _settle()
    assert sent[-1] == "$Z/Hold=UP"

    b.set_z(0.75, not pins.Z_DIR_LEVEL_UP)       # same duty: no new $Z/Duty
    await _settle()
    assert sent[-1] == "$Z/Hold=DOWN" and sent.count("$Z/Duty=75") == 1

    b.set_z(0.0, False)
    await _settle()
    assert sent[-1] == "$Z/Release"
    n = len(sent)
    await asyncio.sleep(HEARTBEAT_S + 0.02)
    b.keepalive()                                 # stopped: no heartbeat
    await _settle()
    assert len(sent) == n


async def test_not_connected_refuses_motion():
    b = FluidNCZBackend()
    try:
        b.set_z(0.5, True)
    except RuntimeError:
        pass
    else:
        raise AssertionError("expected RuntimeError")
    b.set_z(0.0, True)                            # STOP is always fine


async def test_send_failure_drops_queue():
    async def send(cmd):
        raise RuntimeError("Not connected to GRBL")

    b = FluidNCZBackend(send)
    b.set_z(0.6, True)
    await _settle()                               # no exception escapes
    assert b._queue == []
