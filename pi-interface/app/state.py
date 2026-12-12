"""
Application-wide state shared between the GRBL communicator,
job runner, and WebSocket broadcaster.

All mutations occur inside the asyncio event loop — no threading locks needed
provided the SerialTransport reader thread only touches its asyncio.Queue via
call_soon_threadsafe (which it does).
"""
from __future__ import annotations

import time
from collections import deque
from typing import TYPE_CHECKING, Optional

from . import config
from .grbl.parser import StatusReport

from .grbl.codes import PINS, SETTINGS, describe_alarm
from . import machine_profile as _mp


def _ui_version() -> str:
    """Fingerprint of the web page files this server is serving. Open browser tabs
    reload themselves when it changes (after an app update), so a computer or
    phone never keeps showing an old page (Charlie, 2026-12-11)."""
    import hashlib
    from pathlib import Path
    h = hashlib.sha1()
    static = Path(__file__).parent / "static"
    for name in ("index.html", "app.js", "esp32.js", "style.css", "remote.html"):
        try:
            h.update((static / name).read_bytes())
        except OSError:
            pass
    return h.hexdigest()[:12]


UI_VERSION = _ui_version()

if TYPE_CHECKING:
    from .jobs.current_job import CurrentJob


def _code(line: str) -> Optional[int]:
    """The number in 'ALARM:1' / 'error:22'."""
    try:
        return int(line.split(":", 1)[1])
    except (IndexError, ValueError):
        return None


MM_PER_IN = 25.4


def mm_min_to_in_s(mm_min: float) -> float:
    """mm/min → in/s (positive magnitudes; direction handled separately)."""
    return mm_min / MM_PER_IN / 60.0


def in_s_to_mm_min(in_s: float) -> float:
    """in/s → mm/min."""
    return in_s * MM_PER_IN * 60.0


class MachineSetup:
    """
    The operator-established XY references (Pi-owned, in memory; 2026-10-14).

    - ORIGIN: the print origin = work XY zero (G54), established by the
      operator with "Set Origin" (the Pi sends `G10 L20 P1 X0 Y0`). The
      `.mudjob` building toolpath is in these work coordinates.
    - PRIME position: a nearby XY location the operator chose with "Set Prime
      Position", stored in WORK coordinates (inches) — so it moves with the
      origin when the operator re-zeroes. Priming is machine operation, never
      part of the building toolpath.

    Cleared (`invalidate`) when machine position can no longer be trusted:
    a GRBL disconnect (incl. the Uno's reset on serial reconnect) or any GRBL
    ALARM. A GRBL soft reset while Idle keeps position and keeps the origin.
    The prime position is kept (it is relative to the origin) but is only
    usable while the origin is set.
    """

    def __init__(self) -> None:
        self.origin_set: bool = False
        self.origin_mpos: Optional[tuple] = None    # machine position at Set Origin (report units)
        # True after Home & square: machine XY 0 is the home corner, so positions
        # "from home" (bed view, placement) mean something. Cleared with the origin.
        self.homed: bool = False
        # Placement chosen before homing (inches from home): applied by the next
        # Home & square. Kept when the origin is cleared.
        self.planned_place: Optional[tuple] = None
        self.prime: Optional[tuple] = None          # (x, y) work coordinates, inches
        self.moving: Optional[str] = None           # "prime" while a positioning move runs
        self.note: Optional[str] = None             # why the origin was cleared / last setup error

    def invalidate(self, reason: str) -> None:
        if self.origin_set:
            self.note = f"Origin cleared: {reason}. Re-establish it with Set Origin."
        self.origin_set = False
        self.origin_mpos = None
        self.homed = False


class RemoteStop:
    """
    REMOTE STOP latch (Kaleinavi CH1) — an OPERATIONAL software stop, NOT an
    E-stop (the hardwired mains-side mushroom is the only safety stop).

    Latched by the remote; releasing the RF button does NOT clear it. While
    latched no new machine motion is accepted (jog, Z, job start / resume /
    reposition confirm, prime, outline, console, lift changes). Cleared only by
    a deliberate UI action, and only once the CH1 contact reads released.
    Clearing never starts motion: a held job stays held until RESUME.
    """

    def __init__(self) -> None:
        self.latched: bool = False
        self.since: Optional[float] = None
        self.cause: Optional[str] = None
        self.actions: list = []          # what the stop did (for the operator)
        self.count: int = 0

    def latch(self, cause: str) -> bool:
        """Latch; False if it already was."""
        if self.latched:
            return False
        self.latched, self.since, self.cause, self.actions = True, time.time(), cause, []
        self.count += 1
        return True

    def clear(self) -> None:
        self.latched, self.since, self.cause, self.actions = False, None, None, []

    def refusal(self) -> Optional[str]:
        if self.latched:
            return "REMOTE STOP is latched — clear it on the screen once the problem is corrected."
        return None

    def to_dict(self) -> dict:
        return {"latched": self.latched, "since": self.since, "cause": self.cause,
                "actions": list(self.actions)}


class StopFault:
    """
    Fifteenth-pass safety correction. Latched when a touchscreen STOP's
    controlled decel does NOT confirm a motion-stopped state (GRBL
    Idle or Hold:0) within the finalize window. Previously the code
    sent a soft reset (`0x18`) on timeout, which could race the decel
    (ALARM:3 "Reset while in motion", WCO lost — exactly the tenth-pass
    printtest incident). Now: on timeout we DO NOT reset, we latch, we
    inhibit all motion, and we require a deliberate operator action to
    recover.

    This is distinct from REMOTE STOP (`RemoteStop`): REMOTE STOP is
    operator-initiated and holds the job as resumable; this latch is a
    *diagnostic* latch for an untrustworthy GRBL state after a STOP.
    """

    def __init__(self) -> None:
        self.latched: bool = False
        self.since: Optional[float] = None
        self.cause: Optional[str] = None
        self.count: int = 0

    def latch(self, cause: str) -> bool:
        """Latch; False if it already was."""
        if self.latched:
            return False
        self.latched, self.since, self.cause = True, time.time(), cause
        self.count += 1
        return True

    def clear(self) -> None:
        self.latched, self.since, self.cause = False, None, None

    def refusal(self) -> Optional[str]:
        if self.latched:
            return ("STOP motion-stopped confirmation timed out — motion inhibited "
                    "until the operator clears the fault.")
        return None

    def to_dict(self) -> dict:
        return {"latched": self.latched, "since": self.since, "cause": self.cause}


class AppState:
    def __init__(self) -> None:
        self.connected: bool = False
        self.grbl_state: str = "Disconnected"
        self.mpos_x: float = 0.0
        self.mpos_y: float = 0.0
        self.feed_rate: float = 0.0
        self.grbl_version: Optional[str] = None
        # The loaded job (CurrentJob). Shared by reference with the HTTP layer
        # and the runner, so every broadcast reflects the live job state.
        self.job: Optional["CurrentJob"] = None
        # Incremented on every status report / GRBL welcome (reset). The job
        # runner uses them to wait for a FRESH Idle report after draining a lift
        # and to notice a reset or disconnect while awaiting a frame reposition.
        self.status_seq: int = 0
        self.reset_seq: int = 0
        # Work position (only if GRBL reports WPos instead of MPos: $10).
        self.wpos_x: Optional[float] = None
        self.wpos_y: Optional[float] = None
        self.pos_kind: Optional[str] = None          # "mpos" | "wpos" — what reports carry
        # GRBL `$N=value` settings seen in `$$` listings (read only — never written).
        self.grbl_settings: dict[int, str] = {}
        # Status-report extras (GRBL 1.1): overrides (feed, rapid, spindle %),
        # triggered pins, planner/RX buffer, work offset, line number.
        self.overrides: Optional[tuple] = None
        self.pins: str = ""
        self.last_alarm: Optional[dict] = None   # the ALARM:n behind the current Alarm state
        self.unlock_note: str = ""               # outcome of the last Unlock, shown in the alarm box
        self.buffer: Optional[tuple] = None
        self.wco: Optional[tuple] = None
        self.line_number: Optional[int] = None
        # Diagnostics (read-only queries / history)
        self.parser_state: Optional[str] = None        # $G → [GC:…]
        self.offsets: dict[str, str] = {}             # $# → [G54:…] … [PRB:…]
        self.events: deque = deque(maxlen=30)         # alarms, errors, resets, messages
        self.setup = MachineSetup()
        self.build_info: dict = {}                    # $I → [VER:…], [OPT:…]
        self.remote_stop = RemoteStop()
        self.stop_fault = StopFault()
        # app/hardware HardwareService (GPIO, remote, Z) — attached at startup
        self.hardware = None
        self.hw_events: deque = deque(maxlen=60)      # remote / Z / GRBL link events
        # THIS controller's machine profile (loaded from MACHINE_PROFILE_PATH at
        # startup; authoritative for job preflight) + a load problem, if any
        self.machine_profile: dict = _mp.default_profile()
        self.machine_profile_problem: Optional[str] = None
        # Automatic Z between layers (sixteenth pass). Loaded from
        # Z_CALIBRATION_PATH / Z_MODE_PATH at startup.
        # z_estimate_in: estimated Z position in inches above the operator-
        #   set origin; None when origin unknown (e.g. just after restart).
        # z_origin_set: True iff the operator deliberately established the
        #   origin at the current estimated position (= 0).
        # z_mode: "manual" (default) | "auto_confirm" | "auto".
        # z_calibration: {up_in_per_s, down_in_per_s, pwm_duty, calibrated_at}.
        # z_fault: a latch for an interrupted auto-Z move (operator-clear only).
        # The origin is NEVER restored across restarts — the operator must
        # re-establish it so a drifting estimate does not survive a reboot.
        self.z_mode: str = "manual"
        self.z_origin_set: bool = False
        self.z_estimate_in: Optional[float] = None
        self.z_calibration: dict = {"version": 1, "up_in_per_s": None,
                                     "down_in_per_s": None, "pwm_duty": None,
                                     "calibrated_at": None}
        self.z_fault: dict = {"latched": False, "cause": None, "since": None}
        # Last manual Z move the http layer observed (for tracking estimate
        # updates). Tuple (direction, started_at_monotonic) while a move is in
        # progress; None otherwise.
        self.z_move_in_flight: Optional[tuple] = None
        # Operator-adjustable jog speed. Starts at the configured default
        # (`JOG_SPEED_MM_MIN`); clamped to `[JOG_SPEED_FLOOR_MM_MIN,
        # JOG_SPEED_MAX_MM_MIN]` from the UI. None ⇒ jogging disabled.
        # Sixteenth-pass floor-clamp also applies to the startup default:
        # a .env value above 0 but below the floor is bumped up to the
        # floor, so a configuration left over from before the
        # physical-floor pass does not produce an unreliably slow jog.
        _init_jog = config.JOG_SPEED_MM_MIN
        if _init_jog is not None and 0 < _init_jog < config.JOG_SPEED_FLOOR_MM_MIN:
            _init_jog = config.JOG_SPEED_FLOOR_MM_MIN
        self.current_jog_speed_mm_min: Optional[float] = _init_jog
        self._console: deque = deque(maxlen=config.CONSOLE_MAX_LINES)

    # --- GRBL state updates ---

    def update_from_status(self, report: StatusReport) -> None:
        """Apply a parsed GRBL status report to the current state."""
        self.connected = True
        self.status_seq += 1
        state = report.state
        if report.sub_state:
            self.grbl_state = f"{state}:{report.sub_state}"
        else:
            self.grbl_state = state

        if report.mpos_x is not None:
            self.mpos_x = report.mpos_x
            self.pos_kind = "mpos"
        if report.mpos_y is not None:
            self.mpos_y = report.mpos_y
        if report.wpos_x is not None and report.wpos_y is not None:
            self.wpos_x, self.wpos_y = report.wpos_x, report.wpos_y
            self.pos_kind = "wpos"
        if report.feed_rate is not None:
            self.feed_rate = report.feed_rate
        if report.overrides is not None:
            self.overrides = report.overrides
        self.pins = report.pins
        if report.buffer is not None:
            self.buffer = report.buffer
        if report.wco is not None:
            self.wco = report.wco
        self.line_number = report.line_number
        if state.lower().startswith("alarm"):
            self.setup.invalidate("GRBL alarm (machine position may be lost)")
        else:
            self.last_alarm = None              # cleared (Unlock / reset)
            self.unlock_note = ""

    def note_alarm(self, line: str) -> None:
        """An `ALARM:n` message from GRBL."""
        self.grbl_state = line
        self.setup.invalidate(f"GRBL {line} (machine position may be lost)")
        code = _code(line)
        self.last_alarm = {"line": line, "code": code,
                           "detail": describe_alarm(code) if code is not None else "", "t": time.time()}
        self.add_event("alarm", line, describe_alarm(code) if code is not None else "")

    def alarm_info(self) -> Optional[dict]:
        """What the operator sees when tapping the Alarm badge (2026-12-11)."""
        if not str(self.grbl_state or "").lower().startswith("alarm"):
            return None
        if self.last_alarm:
            return dict(self.last_alarm, unlock_note=self.unlock_note)
        code = _code(str(self.grbl_state))
        if code is not None:
            return {"line": self.grbl_state, "code": code, "detail": describe_alarm(code),
                    "unlock_note": self.unlock_note}
        return {"line": "Alarm", "code": None, "unlock_note": self.unlock_note,
                "detail": "The controller is in alarm but its alarm number wasn't received (it was raised "
                          "before this app connected, e.g. after a reset, a crash or failed homing)."}

    def add_event(self, kind: str, text: str, detail: str = "") -> None:
        """Diagnostics history: alarms, errors, resets, GRBL messages."""
        self.events.append({"t": time.time(), "kind": kind, "text": text, "detail": detail})

    def add_hw_event(self, kind: str, text: str) -> None:
        """Hardware / link event history (remote, Z, REMOTE STOP, GRBL connect)."""
        self.hw_events.append({"t": time.time(), "kind": kind, "text": text})

    def mark_link_up(self) -> None:
        if not self.connected:
            self.add_hw_event("grbl", "GRBL serial link connected")
        self.connected = True

    def mark_disconnected(self) -> None:
        if self.connected:
            self.add_hw_event("grbl", "GRBL disconnected")
        self.connected = False
        self.grbl_state = "Disconnected"
        self.setup.invalidate("GRBL disconnected")

    # --- Work coordinates ---

    @property
    def report_units(self) -> Optional[str]:
        """Units of GRBL's position reports ($13: 0 = mm, 1 = inch), if known."""
        v = self.grbl_settings.get(13)
        if v is None:
            return None
        return "in" if v.strip() == "1" else "mm"

    def origin_in(self) -> Optional[tuple]:
        """Where the print origin sits from the home corner (inches), once homed."""
        units = self.report_units
        s = self.setup
        if not (s.homed and s.origin_set and s.origin_mpos is not None and units and self.pos_kind == "mpos"):
            return None
        f = 1.0 if units == "in" else 1.0 / MM_PER_IN
        return (s.origin_mpos[0] * f, s.origin_mpos[1] * f)

    def work_position_in(self) -> Optional[tuple]:
        """Current XY in WORK coordinates (inches) relative to the established origin, if knowable."""
        units = self.report_units
        if not self.setup.origin_set or units is None:
            return None
        f = 1.0 if units == "in" else 1.0 / MM_PER_IN
        if self.pos_kind == "wpos" and self.wpos_x is not None:
            return (self.wpos_x * f, self.wpos_y * f)
        if self.pos_kind == "mpos" and self.setup.origin_mpos is not None:
            ox, oy = self.setup.origin_mpos
            return ((self.mpos_x - ox) * f, (self.mpos_y - oy) * f)
        return None

    def mark_connected_idle(self) -> None:
        """GRBL welcome message: a (re)start or reset of the controller."""
        self.connected = True
        self.grbl_state = "Idle"
        self.reset_seq += 1
        self.overrides = None          # GRBL resets overrides to 100 %; known again at the next Ov report

    # --- Jog speed control ---

    def set_jog_speed_mm_min(self, speed_mm_min: float) -> float:
        """Clamp and store a new current jog speed. Returns the stored value in mm/min.

        Sixteenth-pass floor: `JOG_SPEED_FLOOR_MM_MIN` (0.25 in/s). A
        positive request below the floor is clamped UP to the floor
        (motion was unreliable below it on the physical gantry). A
        request of exactly 0 still disables jogging — the operator can
        still set zero deliberately, which is distinct from "too slow."
        """
        max_speed = config.JOG_SPEED_MAX_MM_MIN
        if max_speed is None or max_speed <= 0:
            # No ceiling configured → jogging stays disabled.
            return 0.0
        if speed_mm_min < 0:
            speed_mm_min = 0.0
        elif 0 < speed_mm_min < config.JOG_SPEED_FLOOR_MM_MIN:
            speed_mm_min = config.JOG_SPEED_FLOOR_MM_MIN
        if speed_mm_min > max_speed:
            speed_mm_min = max_speed
        self.current_jog_speed_mm_min = speed_mm_min if speed_mm_min > 0 else None
        return speed_mm_min

    # --- Console ---

    def console_add(self, direction: str, line: str) -> None:
        """Record a TX or RX line in the rolling console buffer."""
        self._console.append({
            "direction": direction,
            "line": line,
            "t": time.time(),
        })

    @property
    def console_recent(self) -> list:
        return list(self._console)

    # --- Serialisation ---

    def to_dict(self) -> dict:
        jog_warning: Optional[str]
        if config.JOG_SPEED_MM_MIN is None:
            jog_warning = (
                "Jogging disabled: JOG_SPEED_MM_MIN is not set. "
                "Set a safe value in .env after validating on the physical machine."
            )
        else:
            jog_warning = (
                "Jog speed configured but not yet validated on the physical machine. "
                "Use with caution."
            )

        max_jog = config.JOG_SPEED_MAX_MM_MIN or 0.0
        cur_jog = self.current_jog_speed_mm_min
        # Planned feed = reported feed ÷ feed-override%, computed from the
        # existing hardware-integrated `overrides` tuple so we don't shadow it.
        feed_ov_pct = 100
        if self.overrides and self.overrides[0]:
            feed_ov_pct = int(self.overrides[0])
        planned_feed = self.feed_rate / (feed_ov_pct / 100.0) if feed_ov_pct > 0 else self.feed_rate

        # Machine position (MPos) in INCHES for the UI. GRBL reports in mm by
        # default (`$13=0`); the twelfth-pass incident started when the UI
        # showed those raw mm values with no unit label and the operator read
        # them as inches, panicked, and E-stopped. Always display inches here
        # — the units of the loaded `.mudjob` are inches, so the status bar
        # must match.
        mpos_units = self.report_units                       # 'mm' / 'in' / None
        if mpos_units == "in":
            mpos_x_in = self.mpos_x
            mpos_y_in = self.mpos_y
        else:                                                # mm (or unknown — assume mm, GRBL default)
            mpos_x_in = self.mpos_x / MM_PER_IN
            mpos_y_in = self.mpos_y / MM_PER_IN

        return {
            "type": "state",
            "ui_version": UI_VERSION,
            "connected": self.connected,
            "grbl_state": self.grbl_state,
            "alarm": self.alarm_info(),
            # Legacy fields kept for existing callers / tests; raw mm (as GRBL
            # reports) with the units reported alongside in `grbl.report_units`.
            "x": round(self.mpos_x, 3),
            "y": round(self.mpos_y, 3),
            # Inches, which is what the UI shows. Independent of the GRBL
            # `$13` setting.
            "x_in": round(mpos_x_in, 4),
            "y_in": round(mpos_y_in, 4),
            "feed_rate": round(self.feed_rate, 1),
            "feed_rate_in_s": round(mm_min_to_in_s(self.feed_rate), 3),
            "planned_feed_rate": round(planned_feed, 1),
            "planned_feed_rate_in_s": round(mm_min_to_in_s(planned_feed), 3),
            "grbl_version": self.grbl_version,
            "jog_enabled": config.JOG_SPEED_MM_MIN is not None and max_jog > 0,
            "jog_warning": jog_warning,
            "jog_speed_mm_min": round(cur_jog, 1) if cur_jog else 0.0,
            "jog_speed_in_s": round(mm_min_to_in_s(cur_jog), 3) if cur_jog else 0.0,
            "jog_speed_max_mm_min": round(max_jog, 1),
            "jog_speed_max_in_s": round(mm_min_to_in_s(max_jog), 3) if max_jog else 0.0,
            # Sixteenth-pass physical floor: UI slider minimum, below which
            # the gantry stalls. The server also clamps.
            "jog_speed_floor_mm_min": round(config.JOG_SPEED_FLOOR_MM_MIN, 1),
            "jog_speed_floor_in_s": round(mm_min_to_in_s(config.JOG_SPEED_FLOOR_MM_MIN), 3),
            "job": self._job_dict(),
            "setup": self._setup_dict(),
            "remote_stop": self.remote_stop.to_dict(),
            "stop_fault": self.stop_fault.to_dict(),
            "hardware": self._hardware_dict(),
            "machine": {"profile": self.machine_profile, "envelope": _mp.envelope(self.machine_profile),
                        "problem": self.machine_profile_problem},
            "auto_z": {
                "mode": self.z_mode,
                "origin_set": self.z_origin_set,
                "estimate_in": self.z_estimate_in,
                "calibration": dict(self.z_calibration),
                "fault": dict(self.z_fault),
            },
            "grbl": {
                "overrides": ({"feed": self.overrides[0], "rapid": self.overrides[1], "spindle": self.overrides[2]}
                              if self.overrides else None),
                "pins": self.pins,
                "pins_named": [PINS.get(c, c) for c in self.pins],
                "buffer": list(self.buffer) if self.buffer else None,
                "wco": list(self.wco) if self.wco else None,
                "line_number": self.line_number,
                "report_units": self.report_units,
            },
            "diag": {
                "settings": [{"n": n, "value": v, "name": SETTINGS.get(n, "")}
                             for n, v in sorted(self.grbl_settings.items())],
                "parser_state": self.parser_state,
                "offsets": dict(self.offsets),
                "events": list(self.events),
                "build_info": dict(self.build_info),
            },
        }

    def _hardware_dict(self) -> dict:
        hw = self.hardware.to_dict() if self.hardware is not None else {"backend": "none", "gpio": False,
                                                                         "remote": [], "z": None}
        hw["events"] = list(self.hw_events)
        return hw

    def _job_dict(self) -> Optional[dict]:
        if not self.job:
            return None
        self.job.origin_offset_in = self.origin_in()   # preflight checks the placed job against the bed
        return self.job.to_dict()

    def _setup_dict(self) -> dict:
        s = self.setup
        work = self.work_position_in()
        org = self.origin_in()
        return {
            "homed": s.homed,
            "origin_in": [round(org[0], 4), round(org[1], 4)] if org else None,
            # where the bed view draws the print origin: the real one once homed,
            # else the placement waiting for Home & square (default the home corner)
            "bed_origin_in": ([round(org[0], 4), round(org[1], 4)] if org else
                              [round(v, 4) for v in (s.planned_place or (0.0, 0.0))]),
            "placement_pending": org is None,
            "origin_set": s.origin_set,
            "prime": [round(v, 4) for v in s.prime] if s.prime else None,
            "prime_ready": bool(s.origin_set and s.prime),
            "work_x": round(work[0], 4) if work else None,
            "work_y": round(work[1], 4) if work else None,
            "report_units": self.report_units,
            "moving": s.moving,
            "note": s.note,
            "positioning_enabled": config.JOG_SPEED_MM_MIN is not None,
        }
