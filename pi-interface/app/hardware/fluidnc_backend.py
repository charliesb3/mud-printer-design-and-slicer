"""
FluidNC Z backend: the Z output stage lives on the ESP32 (MudZ module,
esp32-fluidnc/firmware/MudZ.cpp), not on local GPIO.

The ZController here keeps every rule it has today (sources, contradiction,
max run, interlocks). This backend only forwards its resolved command:

    set_z(duty > 0, dir)  ->  $Z/Duty=<percent> (when it changed), $Z/Hold=UP|DOWN
    set_z(0, ...)         ->  $Z/Release
    keepalive()           ->  $Z/Hold again every HEARTBEAT_S while moving

The ESP32 enforces its own dead-man (no $Z/Hold for timeout_ms -> STOP), so a
lost Wi-Fi link, a crashed app or a closed tablet always stops Z.

The remote Z buttons are read by the ESP32 itself, and REMOTE STOP is
FluidNC's feed-hold input, so this backend has no remote inputs: they read
released here.
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Awaitable, Callable, Optional

from . import pins
from .backend import HardwareBackend

log = logging.getLogger(__name__)

HEARTBEAT_S = 0.1

Sender = Callable[[str], Awaitable[str]]


class FluidNCZBackend(HardwareBackend):
    name = "fluidnc"
    has_gpio = False
    has_z = True

    def __init__(self, send: Optional[Sender] = None) -> None:
        self._send = send
        self._duty = 0.0
        self._dir_level = False
        self._sent_percent: Optional[int] = None
        self._last_hold = 0.0
        self._inflight: Optional[asyncio.Task] = None
        self._queue: list[str] = []

    def attach(self, send: Sender) -> None:
        self._send = send

    # -- HardwareBackend --------------------------------------------------
    def read_levels(self) -> dict:
        return {c.bcm: True for c in pins.REMOTE_CHANNELS}        # released (remote is on the ESP32)

    def set_z(self, duty: float, dir_level: bool) -> None:
        if self._send is None:
            if duty > 0:
                raise RuntimeError("Not connected to the ESP32 (FluidNC)")
            return
        self._duty, self._dir_level = duty, dir_level
        if duty <= 0:
            self._queue = ["$Z/Release"]
        else:
            pct = round(duty * 100)
            cmds = []
            if pct != self._sent_percent:
                cmds.append(f"$Z/Duty={pct}")
                self._sent_percent = pct
            cmds.append(self._hold_cmd())
            self._queue = cmds
            self._last_hold = time.monotonic()
        self._kick()

    def z_outputs(self) -> dict:
        return {"duty": self._duty, "dir_level": self._dir_level}

    def close(self) -> None:
        if self._send is not None:
            self._queue = ["$Z/Stop"]
            self._kick()

    # -- heartbeat ----------------------------------------------------------
    def keepalive(self) -> None:
        if self._duty > 0 and self._send is not None and time.monotonic() - self._last_hold >= HEARTBEAT_S:
            self._last_hold = time.monotonic()
            if not self._queue:
                self._queue = [self._hold_cmd()]
            self._kick()

    def _hold_cmd(self) -> str:
        up = self._dir_level == pins.Z_DIR_LEVEL_UP
        return "$Z/Hold=UP" if up else "$Z/Hold=DOWN"

    def _kick(self) -> None:
        if self._inflight is not None and not self._inflight.done():
            return                       # the running sender picks up the newest queue
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._inflight = loop.create_task(self._drain(), name="fluidnc-z")

    async def _drain(self) -> None:
        while self._queue and self._send is not None:
            cmd = self._queue.pop(0)
            try:
                reply = await self._send(cmd)
                if reply != "ok":
                    log.warning("ESP32 refused %s: %s", cmd, reply)
            except Exception as exc:
                # nothing to undo: without a refreshed hold the ESP32 stops Z by itself
                log.warning("Z command %s not delivered: %s", cmd, exc)
                self._queue.clear()
