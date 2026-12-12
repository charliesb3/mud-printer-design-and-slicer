"""
HTTP and WebSocket routes.

WebSocket (/ws):
  Handles the real-time bidirectional control channel between the browser
  and the server. Messages are JSON objects with a 'type' field.

  Client → Server message types:
    jog_start      {axis: "X"|"Y", direction: 1|-1}
    jog_heartbeat  {}  — sent every ~100 ms while button held
    jog_set_speed  {speed_in_s: float} OR {speed_mm_min: float} — adjust live
    jog_stop       {}
    hold           {}
    resume         {}  — resumes a feed hold; never confirms a reposition
    stop           {}  — terminates the current job + sends GRBL soft reset
    job_start      {}
    confirm_reposition {lift: int}  — 0-based index of the lift about to start
    set_origin     {}  — print origin = current XY (work XY zero, G54)
    home           {}  — $H (X, then each Y to its own switch = squared);
                         the homed corner becomes the print origin
    set_prime      {}  — prime position = current XY (work coordinates)
    prime          {}  — move to the prime position (operator then runs the pump)
    outline        {}  — trace the loaded job's XY bounds at jog speed (preview in state)
    feed_override  {step: -10|-1|1|10|"reset"}  — GRBL real-time feed override
    adjust_lift_end {lift: int, at: int}  — move the end of the adjustable lift to a clean cut
    set_observed_layer {thickness: float}  — operator-observed physical layer thickness (in)
    measure_lift_height {height: float}  — measured height of the completed layers of this lift (in)
    apply_lift_parameters {lift: int, target: float, thickness: float}  — operator target lift
                   height + layer thickness → the safe lift end (Hold to Apply)
    restore_planned_lifts {}
    read_grbl      {what: "settings"|"parser"|"offsets"|"info"}  — read-only $$ / $G / $# / $I
    set_machine_profile {profile}  — THIS printer's machine profile (saved locally;
                   not while a job runs / holds / awaits a reposition)
    console_send   {command: str}
    z_start        {direction: "up"|"down"}  — manual Z, held (dead-man, like jog)
    z_heartbeat    {}  — sent every ~100 ms while a Z button is held
    z_stop         {}
    remote_stop_clear {}  — deliberate operator recovery from a latched REMOTE STOP

  Server → Client message types:
    state          — full machine/job state (broadcast every 200 ms, and
                     immediately after any job/control action)
    console        {direction, line} — individual TX/RX console lines
    notice         {level, message} — sent only to the client whose request
                     was refused (e.g. a stale reposition confirmation)

Synchronized clients:
  Every client (laptop browser, Pi touchscreen kiosk, …) is an equal view of
  the one server-owned machine/job state. Any client's action changes that
  state and the change is broadcast to all. Connecting or disconnecting a
  client never affects the job.

HTTP:
  POST /upload   — multipart file upload, sets the current job
  GET  /api/job/path — the loaded job's XY path (2D live view), from its G-code
  GET  /         — serves the static frontend

Dead-man jogging:
  The jog_start message activates jogging for a single axis/direction.
  The browser must send jog_heartbeat every ~100 ms while the button is held.
  If no heartbeat arrives within JOG_TIMEOUT_S, the backend sends a GRBL jog
  cancel (0x85) and stops the jog loop. This ensures that motion stops if the
  browser disconnects, the page is closed, or the network drops.

  Each iteration of the jog loop sends ONE small incremental jog command and
  waits for GRBL's 'ok' before sending the next. At most one jog command is
  queued in GRBL's buffer beyond the currently executing one, bounding runaway.

  GRBL 1.1+ is required for jog mode ($J=). The installed version must be
  verified during physical hardware acceptance testing.

Manual Z (app/hardware/z.py): z_start / z_heartbeat / z_stop drive the ONE
  Z controller — the RF remote's Z UP / Z DOWN use the same controller. Each
  browser client is its own dead-man source; Z is allowed while a job runs
  (Z is manual during printing) but never while REMOTE STOP is latched.

REMOTE STOP (Kaleinavi CH1, `remote_stop()` below): an OPERATIONAL stop,
  never an E-stop. Stops Z, cancels any jog (0x85), feed-holds GRBL (`!`)
  and holds the job (resumable), then LATCHES: new motion is refused until an
  operator clears it on a screen (`remote_stop_clear`, CH1 released). Clearing
  never moves anything — a held job continues only with RESUME.
"""
from __future__ import annotations

import asyncio
import logging
import time
from pathlib import Path
from typing import Optional

from ..jobs.motion import MM_PER_IN

from fastapi import APIRouter, File, UploadFile, WebSocket, WebSocketDisconnect

# Starlette raises TWO distinct exception classes on disconnect:
#   - WebSocketDisconnect: client sent close message mid-receive. Routine.
#   - WebSocketDisconnected: receive_json / receive_text / receive_bytes
#     was called when application_state wasn't CONNECTED. ALSO routine
#     after a client-initiated close — but the message is "Need to call
#     accept first", which is misleading. Catch both quietly.
try:
    from starlette.websockets import WebSocketDisconnected as _StarletteWSDisconnected
except ImportError:          # older starlette versions don't expose it
    class _StarletteWSDisconnected(Exception):   # pragma: no cover - stub
        pass

from .. import config
from ..grbl.communicator import GRBLCommunicator
from ..jobs.current_job import CurrentJob, JobFormatError, load_job_from_file
from ..jobs.motion import path_payload
from .. import machine_profile as machine_profile_mod
from .. import z_calibration
from .. import z_mode as z_mode_mod
from ..jobs import auto_z
from ..jobs.runner import DRAIN_COMMAND, JobRunner
from ..state import AppState
from .ws import ConnectionManager

log = logging.getLogger(__name__)

router = APIRouter()

# ------------------------------------------------------------------ #
# Module-level references — set by main.py at startup                 #
# ------------------------------------------------------------------ #

_state: Optional[AppState] = None
_comm: Optional[GRBLCommunicator] = None
_ws_manager: Optional[ConnectionManager] = None
_current_job: Optional[CurrentJob] = None
_runner_task: Optional[asyncio.Task] = None

# Jog state — last heartbeat time and active axis/direction
_jog_axis: Optional[str] = None
_jog_direction: int = 1
_jog_last_heartbeat: float = 0.0
_jog_task: Optional[asyncio.Task] = None
# True from the moment a release is requested until the task has exited.
# The loop checks this before every write so no further $J= steps are queued
# into GRBL after a release.
_jog_stopping: bool = False

# Positioning move (Prime) in progress
_position_task: Optional[asyncio.Task] = None


def _latched() -> Optional[str]:
    """
    All motion interlocks (None: motion may be commanded).

    Latches checked, in order:
    1. REMOTE STOP (operator-initiated, resumable-held).
    2. STOP fault (fifteenth-pass): a touchscreen STOP whose
       controlled decel did not confirm motion-stopped within the
       timeout. Requires deliberate operator recovery via
       `stop_fault_clear`.
    """
    if _state is None:
        return None
    return _state.remote_stop.refusal() or _state.stop_fault.refusal()


def init(
    state: AppState,
    comm: GRBLCommunicator,
    ws_manager: ConnectionManager,
) -> None:
    """Called from main.py after all objects are created."""
    global _state, _comm, _ws_manager
    _state = state
    _comm = comm
    _ws_manager = ws_manager


# ------------------------------------------------------------------ #
# Jog management                                                       #
# ------------------------------------------------------------------ #

def _current_jog_speed_mm_min() -> float:
    """
    Operator-selected jog speed (read fresh each iteration from AppState).

    Falls back to `config.JOG_SPEED_MM_MIN` when the operator hasn't set a
    live value (startup, or a test that only configured the default).
    Returns 0 when jogging is disabled. The ceiling is enforced defensively.
    """
    speed: Optional[float] = None
    if _state is not None:
        speed = _state.current_jog_speed_mm_min
    if speed is None or speed <= 0:
        speed = config.JOG_SPEED_MM_MIN
    if speed is None or speed <= 0:
        return 0.0
    max_speed = config.JOG_SPEED_MAX_MM_MIN
    if max_speed is not None and speed > max_speed:
        return max_speed
    return speed


async def _jog_loop(axis: str, direction: int) -> None:
    """
    SINGLE-SHOT JOG MODEL (2026-10-25, replaces incremental streaming).

    On jog_start the loop sends ONE `$J=G21 G91 <axis><distance> F<speed>`
    line to GRBL with a conservative long distance (`JOG_SINGLE_DISTANCE_IN`,
    default 10 in). GRBL executes that single move and stops naturally at
    its end. While the operator holds the button, this task does NOT send
    anything more — it only polls the heartbeat timer and the stop flag.
    On release / heartbeat-timeout / cancel, the finally clause sends GRBL's
    `0x85` jog-cancel real-time byte, which decelerates the single in-flight
    jog at $120 / $121 and clears GRBL's planner.

    Why single-shot:
    - Incremental streaming filled GRBL's 15-block planner with queued $J=
      lines, so on release a 0x85 had to flush several buffered steps.
    - Concurrent `write_line($J=…)` and `write_raw(0x85)` could interleave
      at the serial byte level (asyncio.to_thread uses multiple workers,
      pyserial's write is not thread-safe). GRBL processes real-time bytes
      mid-line, so an interleaved 0x85 would cancel the current jog AND then
      the rest of the parsed $J= would start a NEW jog — the "second burst"
      observed on hardware. SerialTransport now holds a threading.Lock, and
      this loop no longer writes multiple $J= lines, so the interleave race
      cannot occur.

    Safety:
    - Dead-man heartbeat: if browser disconnects or heartbeats stop, finally
      runs and 0x85 cancels within one JOG_SEND_INTERVAL_S (default 50 ms)
      + decel at $120.
    - Stop flag (`_jog_stopping`) short-circuits BEFORE the single $J= write
      if a release arrived during startup.
    - On GRBL error / connection loss, finally still sends 0x85.
    """
    global _jog_axis, _jog_direction, _jog_last_heartbeat

    speed = _current_jog_speed_mm_min()
    if speed <= 0:
        log.warning("Jog not started — current jog speed is zero")
        return

    # One long jog line — distance in mm, feed in mm/min.
    distance_mm = direction * (config.JOG_SINGLE_DISTANCE_IN * 25.4)
    cmd = f"$J=G21 G91 {axis}{distance_mm:.3f} F{speed:.0f}"
    # DIAGNOSTIC (thirteenth pass): capture MPos BEFORE the $J= write so a
    # follow-up task can log reported travel after the jog settles. These
    # two logs per session are the whole of the "lets you calibrate from
    # the journal" feature; cheap to leave in.
    start_mpos = (_state.mpos_x, _state.mpos_y) if _state else (None, None)
    start_units = _state.report_units if _state else None
    log.info("Jog start: %s %.1f mm @ %.1f mm/min (single-shot)  "
             "MPos=(%.3f, %.3f) %s",
             axis, distance_mm, speed,
             start_mpos[0] if start_mpos[0] is not None else float("nan"),
             start_mpos[1] if start_mpos[1] is not None else float("nan"),
             start_units or "mm")

    try:
        # Guard: a stop that arrived before the task scheduled must prevent
        # even the single $J= from going out.
        if _jog_stopping:
            log.debug("Jog aborted before $J= — _jog_stopping already set")
            return
        try:
            result = await _comm.send_command(cmd, timeout=3.0)  # type: ignore[union-attr]
        except asyncio.CancelledError:
            # Cancellation during the $J= write — finally still sends 0x85.
            raise
        except Exception as exc:
            log.warning("Jog $J= send exception: %s", exc)
            if _state:
                _state.setup.note = f"Jog failed: could not send to the controller ({exc})."
                await broadcast_state()
            return
        if result.startswith("error:"):
            log.warning("Jog $J= rejected by GRBL: %s", result)
            if _state:
                _state.setup.note = f"Jog refused by the controller ({result.strip()}). If it shows Alarm, tap Unlock."
                await broadcast_state()
            return

        # Jog is running in GRBL. Monitor heartbeat only — no more writes.
        while True:
            if _jog_stopping:
                log.debug("Jog loop sees _jog_stopping — exiting")
                break
            age = time.monotonic() - _jog_last_heartbeat
            if age > config.JOG_TIMEOUT_S:
                log.debug("Jog heartbeat timeout (%.2f s) — stopping", age)
                break
            try:
                await asyncio.sleep(config.JOG_SEND_INTERVAL_S)
            except asyncio.CancelledError:
                raise
    finally:
        # The ONLY place 0x85 is sent for a jog session — every exit path
        # passes through here (release, heartbeat timeout, cancel, error).
        # SerialTransport._write_lock guarantees the byte stream is atomic
        # relative to any other serial write (e.g. a late ok from the $J=).
        log.info("Jog end — sending GRBL jog-cancel 0x85")
        if _comm:
            try:
                await _comm.send_realtime(b"\x85")
            except Exception as exc:
                log.debug("send_realtime(0x85) on jog end failed: %s", exc)
        # DIAGNOSTIC (thirteenth pass): fire-and-forget task that waits for
        # GRBL to report Idle then logs reported travel. Non-blocking; one
        # extra INFO line per jog session; perfect for calibration passes
        # (`journalctl -u mudprinter --since ... | grep "JOG DIAG"`).
        try:
            asyncio.create_task(
                _log_jog_motion(axis, direction, start_mpos, start_units),
                name="jog-diag",
            )
        except RuntimeError:
            # No running loop (test teardown); skip silently.
            pass
        _jog_axis = None


async def _log_jog_motion(axis: str, direction: int,
                          start_mpos: tuple, start_units) -> None:
    """
    Thirteenth-pass calibration diagnostic.

    Spawned from `_jog_loop`'s finally. Waits up to 5 s for GRBL to settle
    (status report shows Idle), then logs the reported travel in inches
    alongside the start and end machine positions. Non-blocking and bounded;
    does not interfere with subsequent jogs or state broadcasts.
    """
    if _state is None or start_mpos[0] is None:
        return
    loop = asyncio.get_event_loop()
    deadline = loop.time() + 5.0
    # Wait for a FRESH status report AFTER an Idle state. GRBL's decel
    # continues for several status-poll intervals after 0x85; this gives
    # the planner time to finish before we snapshot the end position.
    seen_idle_at: float = 0.0
    while loop.time() < deadline:
        if _state.grbl_state == "Idle":
            if not seen_idle_at:
                seen_idle_at = loop.time()
            elif loop.time() - seen_idle_at >= 0.3:
                break
        else:
            seen_idle_at = 0.0
        await asyncio.sleep(0.1)

    end_mpos = (_state.mpos_x, _state.mpos_y)
    units = _state.report_units or start_units or "mm"
    dx = end_mpos[0] - start_mpos[0]
    dy = end_mpos[1] - start_mpos[1]
    if units == "mm":
        dx_in, dy_in = dx / 25.4, dy / 25.4
    else:                                                # already inches
        dx_in, dy_in = dx, dy
    sign = "+" if direction > 0 else "-"
    log.info(
        "JOG DIAG: axis=%s dir=%s  MPos (%s): start=(%.3f, %.3f) -> end=(%.3f, %.3f)  "
        "reported travel: ΔX=%+.4f in, ΔY=%+.4f in",
        axis, sign, units,
        start_mpos[0], start_mpos[1],
        end_mpos[0], end_mpos[1],
        dx_in, dy_in,
    )


async def _start_jog(axis: str, direction: int) -> Optional[str]:
    """Activate the jog loop for the given axis and direction (returns a REMOTE STOP refusal)."""
    global _jog_axis, _jog_direction, _jog_last_heartbeat, _jog_task, _jog_stopping

    if _latched():
        log.info("Jog refused: REMOTE STOP latched")
        return _latched()
    if config.JOG_SPEED_MM_MIN is None:
        log.warning("Jog requested but JOG_SPEED_MM_MIN is not configured")
        return "Can't jog: no jog speed is set in this app."
    if _current_jog_speed_mm_min() == 0:
        log.warning("Jog requested but current jog speed is zero")
        return "Can't jog: the jog speed is zero."

    # 2026-12-11: every refusal now says why (they used to be silent).
    if _state and not _state.connected:
        return "Can't jog: the ESP32 is not connected."
    if _state and _state.grbl_state not in ("Idle", "Jog"):
        log.info("Jog rejected: controller state is %s", _state.grbl_state)
        st = str(_state.grbl_state or "unknown")
        if st.startswith("Alarm"):
            return (f"Can't jog: the controller is in {st} (after a crash, STOP, limit or failed homing). "
                    "Tap Unlock, then jog.")
        if st.startswith("Hold") or st.startswith("Door"):
            return f"Can't jog: the controller is paused ({st}). Tap Resume or STOP first."
        return f"Can't jog while the controller is {st}. Wait for Idle."

    # A job owns the machine while running or held. While it AWAITS a frame
    # reposition the operator may jog (and re-zero) before confirming.
    if _current_job and _current_job.state in ("running", "held"):
        log.info("Jog rejected: job is %s", _current_job.state)
        return f"Can't jog: a job is {_current_job.state}. Stop it first."
    if _state and _state.setup.moving:
        log.info("Jog rejected: positioning move in progress (%s)", _state.setup.moving)
        return f"Can't jog: a {_state.setup.moving} move is still in progress. Tap STOP to cancel it."

    # Cancel any previous jog task — and make sure the previous button hold
    # has been fully released before this new deliberate press starts anything.
    if _jog_task and not _jog_task.done():
        await _stop_jog()

    _jog_stopping = False
    _jog_axis = axis
    _jog_direction = direction
    _jog_last_heartbeat = time.monotonic()
    _jog_task = asyncio.create_task(_jog_loop(axis, direction), name="jog-loop")
    return None


async def _stop_jog() -> None:
    """
    Stop the current jog session.

    With the single-shot jog model + SerialTransport._write_lock, this is
    simple: set the stop flag so the task's heartbeat loop exits on its next
    poll, then cancel the task. The task's finally clause is the ONE place
    0x85 is written — guaranteed atomic on the wire relative to any pending
    $J= ok reader and any status-poll `?`.

    Order:
    1. `_jog_stopping = True` — the heartbeat loop exits on next tick
       (≤ JOG_SEND_INTERVAL_S), and if the task is still in the one $J=
       send_command it will skip the write-after-send phase.
    2. `_jog_task.cancel()` — ends the heartbeat sleep immediately.
    3. `await _jog_task` — the task's finally sends 0x85 to GRBL.
    """
    global _jog_task, _jog_axis, _jog_stopping
    _jog_stopping = True
    _jog_axis = None
    if _jog_task and not _jog_task.done():
        _jog_task.cancel()
        try:
            await _jog_task
        except (asyncio.CancelledError, Exception):
            pass
    _jog_task = None


# ------------------------------------------------------------------ #
# Job management                                                       #
# ------------------------------------------------------------------ #

async def _start_job(lift_index: Optional[int] = None) -> Optional[str]:
    """
    Start the current job, optionally beginning at a specific lift
    (seventeenth-pass). Returns a refusal reason, or None when started.

    `lift_index` — operator's chosen starting lift. `None` falls back to
    `_current_job.selected_lift_index`, which defaults to 0. Starting at
    a non-zero lift is the multi-day workflow: load the .mudjob, select
    the next lift to print, re-establish origins, press START.
    """
    global _current_job, _runner_task

    if _current_job is None:
        log.warning("job_start: no current job")
        return "No job loaded."
    if _latched():
        return _latched()
    if not _current_job.executable:
        log.warning("job_start: job is not executable")
        return ("This job is not executable — it describes the building and its lifts only "
                "(unresolved: " + ", ".join(u["id"] for u in _current_job.unresolved) + ").")
    if _current_job.is_active:
        log.warning("job_start: job already running")
        return "The job is already running."
    if _state and not _state.connected:
        log.warning("job_start: not connected to GRBL")
        return "Not connected to GRBL."
    if _state and _state.grbl_state not in ("Idle",):
        log.warning("job_start: GRBL state is %s — must be Idle", _state.grbl_state)
        return f"GRBL must be Idle to start (it is {_state.grbl_state})."
    if _state and _state.setup.moving:
        return "A positioning move is in progress."
    _current_job.origin_offset_in = _state.origin_in() if _state else None
    off = _off_bed_reason(_current_job, _current_job.origin_offset_in)
    if off:
        return off
    pf = _current_job.to_dict().get("preflight") if _current_job.printer else None
    if pf and pf.get("blocking"):
        # this printer's own check (authoritative) — whatever the job claims
        why = "; ".join(c["message"] for c in pf["checks"] if c["status"] == "fail")
        return f"This job does not fit printer \"{pf.get('profile_name')}\": {why} Fix the job or this printer's profile."
    origin_feed = None
    if _current_job.kind == "building":
        # A building job is in work coordinates from the print origin and
        # starts by returning there.
        if (_state is None or not _state.setup.origin_set) and not _home_each_lift():
            return "Place the job first: Home & square, or jog to where it should start and hold Start point here."
        origin_feed = _positioning_feed_in_min()
        if origin_feed is None:
            return ("Moves to the origin use the jog speed, and jogging is disabled "
                    "(JOG_SPEED_MM_MIN not set).")

    # Seventeenth-pass: resolve the starting lift. Default = operator-
    # selected (which itself defaults to 0 for a fresh load).
    start_at = lift_index if lift_index is not None else _current_job.selected_lift_index
    if start_at < 0 or start_at >= _current_job.total_lifts:
        return (f"Lift {start_at + 1} is out of range "
                f"(1..{_current_job.total_lifts}).")

    # Auto-Z guard (seventeenth-pass + sixteenth-pass): auto modes require
    # a fresh Z origin for THIS lift. The operator sets the Z origin at
    # the current nozzle position; we treat it as the lift-local reference
    # and reset the estimate to 0 at job start.
    if _state is not None and _state.z_mode != "manual":
        if not _state.z_origin_set:
            return ("Auto-Z is enabled but the Z origin is not set. Jog to the "
                    "nozzle's reference height for this lift and press 'Set Z origin here'.")
        if _state.z_estimate_in is None or abs(_state.z_estimate_in) > 0.01:
            return ("Auto-Z is enabled but the Z estimate has drifted from the "
                    "origin. Re-establish the Z origin at the current nozzle "
                    "height before starting this lift.")

    assert _comm is not None
    _current_job.selected_lift_index = start_at
    _current_job.reset_progress(start_lift_index=start_at)
    # Sixteenth-pass: inject the auto-Z layer-boundary hook ONLY in auto
    # modes. In "manual" (the default), the runner behaves exactly as
    # before — layer marks stream through without interruption. The hook
    # itself checks preconditions and latches `z_fault` on anything
    # unsafe.
    hook = _on_layer_boundary_hook if _state and _state.z_mode != "manual" else None
    home = None
    if _home_each_lift() and _current_job.kind == "building":
        home = lambda: _run_homing(_comm, _state)   # noqa: E731
    runner = JobRunner(_comm, _current_job, origin_feed_in_min=origin_feed,
                       on_layer_boundary=hook, start_lift_index=start_at,
                       home=home)
    _runner_task = asyncio.create_task(runner.run(), name="job-runner")
    log.info("Job started at lift %d (of %d)", start_at + 1, _current_job.total_lifts)
    return None


def _select_lift(index) -> Optional[str]:
    """Operator-only selection. NEVER initiates motion."""
    if _current_job is None:
        return "No job loaded."
    if _current_job.is_active:
        return "Cannot change the selected lift while a job is running."
    try:
        idx = int(index)
    except (TypeError, ValueError):
        return "Lift index must be a number."
    if idx < 0 or idx >= _current_job.total_lifts:
        return f"Lift {idx + 1} is out of range (1..{_current_job.total_lifts})."
    _current_job.selected_lift_index = idx
    log.info("Selected lift set to %d", idx + 1)
    return None


async def _stop_job() -> None:
    """
    Touchscreen STOP — rapid controlled stop + cancel.

    Fourteenth-pass change: the previous implementation sent `0x18`
    (GRBL soft reset) directly. Soft reset halts motion essentially
    instantaneously — it is the right byte for an abort of a hung
    controller but, applied to a moving printer, it skips steps,
    invalidates WCO (the tenth-pass printtest incident), and shocks
    the gantry. Both the touchscreen and the REMOTE STOP buttons now
    use the same decel path (`0x85` + `!`), which gives GRBL a
    deterministic controlled stop at `$120` / `$121`. The difference
    is only in what happens after decel: REMOTE STOP latches the job
    as HELD (resumable after clearing the latch); touchscreen STOP
    cancels the job (not resumable).

    HOLD (`!` only, resume with `~`) remains a separate resumable
    pause and is unchanged.

    Sequence (idempotent; no partial states):
    1. Mark the job stopped early — broadcasts reflect it and the
       runner's next await observes the terminal state.
    2. Cancel the jog loop (its finally sends 0x85 under the write lock).
    3. Send 0x85 + ! — controlled decel at `$120` / `$121`.
       Both bytes bypass the line queue and use
       `SerialTransport._write_lock`; no interleaving with runner
       writes or status polls.
    4. Stop Z (dead-man already requires continuous heartbeats, but
       STOP means STOP — be explicit).
    5. Cancel the runner task so no further lines leave the Pi.
    6. Cancel positioning (prime / outline).
    7. In a background task, wait for GRBL to settle (Idle, bounded
       at 5 s) then send `0x18` to clear the Hold:0 state. Reset
       while still moving raises ALARM:3 and invalidates the origin.
       Fire-and-forget so the WS handler returns immediately; the
       next operator action will see GRBL already Idle.
    """
    global _runner_task

    if _state and _current_job and _current_job.is_active:
        _current_job.state = "stopped"

    await _stop_jog()

    # Homing ignores feed hold: only a reset stops it (2026-12-11 trial, the
    # machine ran on through STOP while homing). Reset at once; the ESP32
    # then wants homing again, which is right after an aborted home.
    homing = bool(_state and (_state.setup.moving == "home" or str(_state.grbl_state).startswith("Home")))
    if homing and _comm:
        try:
            await _comm.send_realtime(b"\x18")
            log.warning("STOP during homing: soft reset sent")
            if _state:
                _state.add_event("stop", "STOP during homing: controller reset (home again before printing)")
        except Exception:
            log.exception("STOP: reset during homing failed")

    if _comm:
        try:
            await _comm.send_realtime(b"\x85")       # idempotent jog cancel
            await _comm.send_realtime(b"!")          # feed hold — decel at $120 / $121
        except Exception:
            log.exception("STOP: controlled-decel send failed")

    if _state and _state.hardware is not None:
        try:
            _state.hardware.z.stop_all("touchscreen STOP")
        except Exception:
            log.exception("STOP: z.stop_all failed")

    if _runner_task and not _runner_task.done():
        _runner_task.cancel()
        try:
            await _runner_task
        except (asyncio.CancelledError, Exception):
            pass
    _runner_task = None

    await _cancel_positioning()

    # Soft reset AFTER decel completes. Done in a background task so
    # the WS handler returns immediately; the operator sees "stopped"
    # right away and the GRBL state transitions Hold:0 -> Idle -> Idle
    # (post-reset) over the next few seconds.
    if _comm and not homing:                   # after a homing reset there is nothing to finalize
        try:
            asyncio.create_task(_finalize_stop_after_decel(), name="stop-finalize")
        except RuntimeError:                           # no loop (test teardown)
            pass


async def _wait_for_grbl_motion_stopped(timeout_s: float = 5.0) -> bool:
    """
    Fifteenth-pass fix: wait for GRBL to be MOTIONLESS, not for Idle.

    After `!` (feed hold), GRBL transitions: `Run` → `Hold:1`
    (decelerating) → `Hold:0` (fully stopped). GRBL does NOT then
    transition from `Hold:0` back to `Idle` on its own — it stays in
    `Hold:0` until `~` (cycle start) or `0x18` (soft reset) is sent.
    So an "await Idle" after feed hold would always time out and the
    reset would race the decel.

    Soft reset is safe once motion is stopped, regardless of the
    `Idle` / `Hold:0` distinction. We wait for either `grbl_state ==
    "Idle"` (if `!` was sent while already idle) or `"Hold:0"`
    (decel complete after `!` from `Run`). `"Hold:1"` is explicitly
    excluded — it is the decelerating sub-state.

    Status-report subcodes are preserved by `AppState.update_from_status`
    (e.g. the string literal is `"Hold:0"` or `"Hold:1"`), so a plain
    string compare works.
    """
    if _state is None:
        return False
    deadline = asyncio.get_event_loop().time() + timeout_s
    STOPPED = {"Idle", "Hold:0"}
    while asyncio.get_event_loop().time() < deadline:
        if _state.grbl_state in STOPPED:
            return True
        await asyncio.sleep(0.05)
    return False


async def _finalize_stop_after_decel() -> None:
    """
    Spawned by `_stop_job`. Waits for GRBL to be motionless (`Hold:0`
    or `Idle`), then sends `0x18` (soft reset) to clear the Hold:0
    state. Separate task so the WS handler returns immediately.

    Fifteenth-pass safety correction: if the motion-stopped
    confirmation TIMES OUT, we DO NOT send `0x18` automatically. A
    soft reset while GRBL could still be in motion raises ALARM:3
    ("Reset while in motion") and invalidates the WCO / origin
    (reproduced in the tenth-pass printtest incident). Instead we
    latch `AppState.stop_fault`, which inhibits all new motion and
    requires deliberate operator recovery via the `stop_fault_clear`
    WS message. The operator action — issued only once they have
    confirmed the gantry is at rest — is what finally sends the soft
    reset.
    """
    if _comm is None or _state is None:
        return
    stopped = await _wait_for_grbl_motion_stopped(timeout_s=5.0)
    if not stopped:
        last_state = _state.grbl_state
        cause = (f"GRBL did not reach a motion-stopped state (Hold:0 / Idle) "
                 f"within 5 s; last reported state: {last_state}. Automatic "
                 f"soft reset withheld to avoid ALARM:3 while in motion.")
        if _state.stop_fault.latch(cause):
            _state.add_event("stop", "STOP motion-stopped confirmation timed out", cause)
            log.warning("STOP fault latched: %s", cause)
        try:
            asyncio.get_running_loop().create_task(broadcast_state())
        except RuntimeError:
            pass
        return
    try:
        await _comm.send_realtime(b"\x18")
    except Exception:
        log.exception("STOP: soft reset failed")


async def _clear_stop_fault() -> Optional[str]:
    """
    Deliberate operator recovery from a latched STOP fault.

    Preconditions: GRBL must currently report a motion-stopped state
    (Idle or Hold:0) — the operator has confirmed the gantry is at
    rest. We then send the soft reset the finalize task deliberately
    withheld, clear the latch, and broadcast.

    This is the ONLY code path that fires `0x18` as part of the STOP
    sequence after a timeout. Returns a refusal string on failure.
    """
    if _state is None:
        return "Not ready."
    sf = _state.stop_fault
    if not sf.latched:
        return "STOP fault is not latched."
    if _state.grbl_state not in ("Idle", "Hold:0"):
        return (f"GRBL is in {_state.grbl_state} — wait until it reports Idle or "
                f"Hold:0 before clearing the STOP fault.")
    if _comm:
        try:
            await _comm.send_realtime(b"\x18")      # the withheld soft reset
        except Exception:
            log.exception("STOP: soft reset on clear failed")
    sf.clear()
    _state.add_event("stop", "STOP fault cleared by the operator (soft reset sent)")
    log.info("STOP fault cleared by the operator")
    return None


def _confirm_reposition(lift) -> Optional[str]:
    """Accept the operator's frame-reposition confirmation, or say why not."""
    if _current_job is None:
        return "No job loaded."
    if not isinstance(lift, int) or isinstance(lift, bool):
        return "Confirmation must name the lift it confirms."
    if _latched():
        return _latched()
    if _state is None or not _state.connected:
        return "Not connected to GRBL."
    if _current_job.state == "awaiting_reposition":
        if _state.grbl_state != "Idle":
            return f"GRBL must be Idle to continue (it is {_state.grbl_state})."
        if _state.setup.moving or (_jog_task and not _jog_task.done()):
            return "Wait until the machine has stopped moving."
        if (_current_job.kind == "building" and not _state.setup.origin_set
                and not _home_each_lift()):
            return "The job is not placed — Home & square or hold Start point here before continuing."
    return _current_job.confirm_reposition(lift)


# ------------------------------------------------------------------ #
# Print origin / prime position (operator machine setup, 2026-10-14)   #
# ------------------------------------------------------------------ #
# Priming is MACHINE OPERATION, never part of the .mudjob toolpath. The
# operator jogs to the print origin → Set Origin (work XY zero), jogs to a
# nearby safe spot → Set Prime Position, Prime moves there (the pump is run
# by hand), Start returns to the origin before the building toolpath. Allowed
# while no job is running — including while a job AWAITS a frame reposition
# (re-zero after the frame raise, prime again). Positioning moves use the
# validated jog speed.

def _positioning_feed_in_min() -> Optional[float]:
    """Feed (in/min) of Pi positioning moves = the jog speed; None = disabled."""
    if config.JOG_SPEED_MM_MIN is None:
        return None
    return config.JOG_SPEED_MM_MIN / 25.4


def _setup_refusal() -> Optional[str]:
    """Why origin / prime actions are not possible right now (None: they are)."""
    if _state is None or _comm is None or not _state.connected:
        return "Not connected to GRBL."
    if _current_job and _current_job.state in ("running", "held"):
        return "A job is running — wait for a frame reposition or stop the job."
    if _state.setup.moving:
        return "A positioning move is in progress."
    if _jog_task and not _jog_task.done():
        return "Release the jog button first."
    if _state.grbl_state != "Idle":
        return f"GRBL must be Idle (it is {_state.grbl_state})."
    return None


async def _fresh_status(timeout: float = 2.0) -> bool:
    """Wait for a status report newer than now."""
    assert _state is not None
    seq, deadline = _state.status_seq, time.monotonic() + timeout
    while _state.status_seq == seq:
        if time.monotonic() > deadline:
            return False
        await asyncio.sleep(0.02)
    return True


async def _set_origin() -> Optional[str]:
    refusal = _setup_refusal()
    if refusal:
        return refusal
    assert _comm is not None and _state is not None
    try:
        await _comm.send_command("$$")          # read-only: learn report units ($13)
        for cmd in ("G54", "G10 L20 P1 X0 Y0"):  # work XY zero here (Z untouched)
            result = await _comm.send_command(cmd)
            if result.startswith("error:"):
                return f"GRBL refused {cmd}: {result}"
    except Exception as exc:
        return f"Set Origin failed: {exc}"
    if not await _fresh_status():
        return "No status report from GRBL after setting the origin."
    setup = _state.setup
    setup.origin_mpos = (_state.mpos_x, _state.mpos_y) if _state.pos_kind == "mpos" else None
    setup.origin_set = True
    if setup.origin_mpos is None:
        setup.homed = False          # can't say where it is from home
    setup.note = None
    log.info("Print origin set at machine XY %s", setup.origin_mpos)
    return None


def _off_bed_reason(job, origin_in) -> Optional[str]:
    """Why the placed job can't start: part of it lies outside the bed (below or
    left of home always; past the far ends once the machine size is set)."""
    b = job.motion_bounds() if job else None
    if not (b and origin_in):
        return None
    ox, oy = origin_in
    x0, y0, x1, y1 = b["min_x"] + ox, b["min_y"] + oy, b["max_x"] + ox, b["max_y"] + oy
    prof = job.printer or {}
    w, h = prof.get("x_extent"), prof.get("y_extent")
    tol = 0.01
    if x0 < -tol or y0 < -tol or (w and x1 > w + tol) or (h and y1 > h + tol):
        return (f"Part of the job is off the bed where it is placed (it spans X {x0:.2f} to {x1:.2f}, "
                f"Y {y0:.2f} to {y1:.2f} in from home). Move it inside the bed in the bed view, then Start.")
    return None


def _origin_commands(x_in: float, y_in: float) -> list:
    """G-code that puts the print origin (G54 work XY 0) at x_in, y_in from the
    home corner (machine XY 0). G21 makes the G10 values millimetres whatever the
    modal units were; every job sets its own units before moving."""
    return ["G54", "G21", f"G10 L2 P1 X{x_in * MM_PER_IN:.3f} Y{y_in * MM_PER_IN:.3f}"]


async def _run_homing(comm, state) -> Optional[str]:
    """Home ($H): X to its switch, then each Y motor to its own switch (which
    squares the gantry). The homed corner becomes the print origin: work XY
    zero = machine XY zero. Returns None or why it failed."""
    try:
        if config.CONTROLLER_LINK == "tcp":
            try:   # make sure FluidNC is listening to every switch (see MudZ $Mud/Rearm)
                await comm.send_command("$Mud/Rearm", timeout=2.0)
            except Exception as exc:
                log.warning("$Mud/Rearm failed (older firmware?): %s", exc)
            # Slow re-approach search = pulloff x feed_scaler. Set it live every time so
            # an ESP whose saved settings are out of date still searches far enough
            # (1.1 gave ALARM:9 on Y). Not saved to flash; config.yaml carries the same value.
            # Same for the back-off (pulloff): the lever switches need ~15 mm to re-close (6 gave ALARM:8).
            live = [f"$/axes/{ax}/homing/feed_scaler={config.HOMING_FEED_SCALER:g}" for ax in ("x", "y")]
            live += [f"$/axes/{m}/pulloff_mm={config.HOMING_PULLOFF_MM:g}" for m in ("x/motor0", "y/motor0", "y/motor1")]
            for cmd in live:
                try:
                    await comm.send_command(cmd, timeout=2.0)
                except Exception as exc:
                    log.warning("%s failed: %s", cmd, exc)
        # a placement made after an earlier homing is kept; one planned before homing is applied now
        placed = state.origin_in() or state.setup.planned_place
        result = await comm.send_command(config.HOME_COMMAND, live=True)
        if result.startswith("error:"):
            return f"Homing failed: {result}. Check the limit switches."
        await comm.send_command("$$")           # read-only: learn report units ($13)
        px, py = placed if placed else (0.0, 0.0)
        for cmd in _origin_commands(px, py):    # print origin = the home corner, or where the job was placed
            result = await comm.send_command(cmd)
            if result.startswith("error:"):
                return f"Controller refused {cmd} after homing: {result}"
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        return f"Homing failed: {exc}"
    if not await _fresh_status(timeout=3.0):
        return "No status report after homing."
    if state.grbl_state != "Idle":
        return f"Homing did not finish cleanly (state {state.grbl_state}). Check the limit switches."
    setup = state.setup
    f = MM_PER_IN if state.report_units != "in" else 1.0
    setup.origin_mpos = (px * f, py * f)
    setup.origin_set = True
    setup.homed = True
    setup.planned_place = None
    setup.note = None
    if placed:
        state.add_event("home", f"Homed and squared; the start point stays where the job was placed "
                                f"({px:.2f}, {py:.2f} in from home)")
    else:
        state.add_event("home", "Homed and squared — the start point is at the home corner until you place the job")
    log.info("Homed; print origin = %.3f, %.3f in from home", px, py)
    return None


def _home_each_lift() -> bool:
    """Home & square before every lift: only on FluidNC, and only with the
    limit switches turned on in the tablet's ESP32 settings."""
    if not config.HOME_EACH_LIFT:
        return False
    from .. import esp32 as _esp32
    return _esp32.limit_switches_on()


async def _home() -> Optional[str]:
    """Operator Home button (not while a job runs)."""
    if config.CONTROLLER_LINK == "tcp":
        from .. import esp32 as _esp32
        if not _esp32.limit_switches_on():
            return ("The limit switches are turned off (ESP32 settings), so the machine cannot home. "
                    "Jog to where the job should start and hold Start point here, or turn the switches on.")
    if _latched():
        return _latched()
    if _state is None or _comm is None or not _state.connected:
        return "Not connected to the controller."
    if _current_job and _current_job.state in ("running", "held"):
        return "A job is running — wait for a frame reposition or stop the job."
    if _state.setup.moving:
        return "A positioning move is in progress."
    if _jog_task and not _jog_task.done():
        return "Release the jog button first."
    if not (_state.grbl_state == "Idle" or _state.grbl_state.startswith("Alarm")):
        return f"The controller must be Idle or in Alarm to home (it is {_state.grbl_state})."
    if config.CONTROLLER_LINK == "tcp":
        # 2026-12-11 trial: refuse to home if any switch already reads open
        # (pressed, unplugged or broken wire): homing would drive past it.
        from .. import esp32 as _esp32
        try:   # re-arm first so a stale reading from an aborted run can't block homing
            await _comm.send_command("$Mud/Rearm", timeout=2.0)
            await asyncio.sleep(0.1)
        except Exception as exc:
            log.warning("$Mud/Rearm before the switch check failed: %s", exc)
        try:
            check = await _esp32.esp32_switch_states()
        except Exception:
            check = {}
        sw = check.get("switches")
        if check.get("mismatch"):
            return "Not homing: " + check["mismatch"]
        if sw:
            bad = [n for n, k in (("X", "x"), ("Y1", "y1"), ("Y2", "y2")) if sw.get(k)]
            if bad:
                return (f"Not homing: the {', '.join(bad)} limit switch reads OPEN (pressed, unplugged or a "
                        f"broken wire). Check it in ESP32 settings > Limit switches; every switch must read closed.")
    # 2026-12-11 trial: homing used to run INSIDE the WebSocket handler, so a
    # STOP from the same tablet was not even read until homing ended. Run it
    # as a background task (like Prime / Outline) so STOP is handled at once.
    global _position_task
    _state.setup.moving = "home"
    _position_task = asyncio.create_task(_home_task(), name="home")
    return None


async def _home_task() -> None:
    assert _state is not None and _comm is not None
    try:
        refusal = await _run_homing(_comm, _state)
        if refusal:
            _state.setup.note = refusal
            _state.add_event("home", "Homing failed", refusal)
            log.warning("Homing failed: %s", refusal)
    except asyncio.CancelledError:
        raise
    finally:
        _state.setup.moving = None
        try:
            await broadcast_state()
        except Exception:
            pass


async def _set_prime() -> Optional[str]:
    refusal = _setup_refusal()
    if refusal:
        return refusal
    assert _state is not None
    if not _state.setup.origin_set:
        return "Place the job first — the prime position is stored relative to the start point."
    if _state.report_units is None:
        return "GRBL report units ($13) unknown — Set Origin again."
    await _fresh_status()
    work = _state.work_position_in()
    if work is None:
        return "The current work position is not known."
    _state.setup.prime = work
    _state.setup.note = None
    log.info("Prime position set at work XY %.4f, %.4f in", *work)
    return None


async def _prime() -> Optional[str]:
    """Start the move to the prime position (a background task)."""
    global _position_task
    refusal = _latched() or _setup_refusal()
    if refusal:
        return refusal
    assert _state is not None and _comm is not None
    setup = _state.setup
    if not setup.origin_set:
        return "Place the job first (Home & square or Start point here)."
    if not setup.prime:
        return "Set a prime position first (jog there, then Set Prime Position)."
    feed = _positioning_feed_in_min()
    if feed is None:
        return "Moves use the jog speed, and jogging is disabled (JOG_SPEED_MM_MIN not set)."
    line = f"G54 G20 G90 G1 X{setup.prime[0]:.4f} Y{setup.prime[1]:.4f} F{feed:.1f}"
    setup.moving = "prime"
    setup.note = None
    _position_task = asyncio.create_task(_run_positioning(line), name="positioning")
    return None


async def _run_positioning(line: str) -> None:
    assert _state is not None and _comm is not None
    setup = _state.setup
    try:
        for cmd in (line, DRAIN_COMMAND):        # the move, then wait until it has finished
            result = await _comm.send_command(cmd, live=True)
            if result.startswith("error:"):
                setup.note = f"Move refused by GRBL ({cmd}): {result}"
                return
        await _fresh_status()
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        setup.note = f"Move failed: {exc}"
    finally:
        setup.moving = None


# ------------------------------------------------------------------ #
# Outline: trace the job's XY bounds (controller feature, like UGS's   #
# "Outline" — separate from Prime; never changes the job)              #
# ------------------------------------------------------------------ #

async def _outline() -> Optional[str]:
    global _position_task
    refusal = _latched() or _setup_refusal()
    if refusal:
        return refusal
    assert _state is not None
    if not _state.setup.origin_set:
        return "Place the job first — the outline is in work coordinates."
    preview = _current_job.outline() if _current_job else None
    if preview is None:
        return "Load an executable job first — Outline traces its XY bounds."
    feed = _positioning_feed_in_min()
    if feed is None:
        return "Outline moves at the jog speed, and jogging is disabled (JOG_SPEED_MM_MIN not set)."
    lines = [f"G54 G20 G90 G1 X{x:.4f} Y{y:.4f} F{feed:.1f}" for x, y in preview["corners"]]
    _state.setup.moving = "outline"
    _state.setup.note = None
    _position_task = asyncio.create_task(_run_moves(lines), name="outline")
    return None


async def _run_moves(lines: list) -> None:
    """Positioning moves (Outline) then wait until finished."""
    assert _state is not None and _comm is not None
    setup = _state.setup
    try:
        for cmd in [*lines, DRAIN_COMMAND]:
            result = await _comm.send_command(cmd, live=True)
            if result.startswith("error:"):
                setup.note = f"Move refused by GRBL ({cmd}): {result}"
                return
        await _fresh_status()
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        setup.note = f"Move failed: {exc}"
    finally:
        setup.moving = None


# ------------------------------------------------------------------ #
# Feed override (GRBL 1.1 real-time bytes; value read back from Ov:)  #
# ------------------------------------------------------------------ #

FEED_OVERRIDE_BYTES = {"reset": b"\x90", 10: b"\x91", -10: b"\x92", 1: b"\x93", -1: b"\x94"}


async def _feed_override(step) -> Optional[str]:
    if isinstance(step, bool) or step not in FEED_OVERRIDE_BYTES:
        return "Feed override steps are -10, -1, +1, +10 or reset."
    if _state is None or _comm is None or not _state.connected:
        return "Not connected to GRBL."
    await _comm.send_realtime(FEED_OVERRIDE_BYTES[step])
    log.info("Feed override %s", step)
    return None


# ------------------------------------------------------------------ #
# Read-only GRBL queries (diagnostics)                                 #
# ------------------------------------------------------------------ #

READ_QUERIES = {"settings": "$$", "parser": "$G", "offsets": "$#", "info": "$I"}


async def _read_grbl(what) -> Optional[str]:
    if what not in READ_QUERIES:
        return "Unknown query."
    refusal = _setup_refusal()
    if refusal:
        return refusal
    assert _comm is not None
    try:
        result = await _comm.send_command(READ_QUERIES[what])
    except Exception as exc:
        return f"Query failed: {exc}"
    return None if result == "ok" else f"GRBL answered {result}"


# ------------------------------------------------------------------ #
# Adaptive lift boundaries (operator; see jobs/layout.py)              #
# ------------------------------------------------------------------ #

def _job_number(value, low: float, high: float) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    v = float(value)
    return v if low <= v <= high else None


async def _lift_message(msg_type: str, data: dict) -> tuple:
    """(refusal, info) for the lift-adjustment messages."""
    job = _current_job
    if job is None or job.kind != "building":
        return ("Load a building job first.", None)
    if msg_type in ("adjust_lift_end", "apply_lift_parameters", "restore_planned_lifts") and _latched():
        # moving a lift end can release a paused job into streaming again
        return (_latched(), None)
    if msg_type == "set_observed_layer":
        v = _job_number(data.get("thickness"), 0.05, 24.0)
        if v is None:
            return ("Layer thickness must be a number between 0.05 and 24 in.", None)
        job.observed_layer = v
        return (None, None)
    if msg_type == "measure_lift_height":
        h = _job_number(data.get("height"), 0.05, 1000.0)
        if h is None:
            return ("Measured height must be a positive number (in).", None)
        L = job.layout
        k = min(job.current_lift, L.count - 1)
        a, b = L.range_of(k)
        done = L.completed_layers(a, b, job.current_line)
        if done < 1:
            return ("No layer of this lift is complete yet.", None)
        job.observed_layer = round(h / done, 4)
        return (None, f"Observed layer thickness {job.observed_layer:g} in ({h:g} in over {done} layers).")
    if msg_type == "restore_planned_lifts":
        return (job.restore_planned_lifts(), None)
    if msg_type == "apply_lift_parameters":
        lift = data.get("lift")
        target = _job_number(data.get("target"), 0.1, 1000.0)
        thickness = _job_number(data.get("thickness"), 0.05, 24.0)
        if not isinstance(lift, int) or isinstance(lift, bool) or target is None or thickness is None:
            return ("Lift parameters need the lift, a target height and a layer thickness (in).", None)
        return job.apply_lift_parameters(lift, target, thickness)
    lift, at = data.get("lift"), data.get("at")
    if not isinstance(lift, int) or isinstance(lift, bool) or not isinstance(at, int) or isinstance(at, bool):
        return ("An adjustment must name the lift and the new end.", None)
    return job.adjust_lift_end(lift, at)


async def _cancel_positioning() -> None:
    global _position_task
    if _position_task and not _position_task.done():
        _position_task.cancel()
        try:
            await _position_task
        except (asyncio.CancelledError, Exception):
            pass
    _position_task = None
    if _state:
        _state.setup.moving = None


# ------------------------------------------------------------------ #
# REMOTE STOP (Kaleinavi CH1) — operational stop + latch, NOT an E-stop #
# ------------------------------------------------------------------ #

async def remote_stop(cause: str) -> None:
    """
    Command a no-motion state and latch it. Uses the normal mechanisms only:
    Z → PWM 0 through the Z controller; X/Y → GRBL real-time jog cancel
    (0x85) and feed hold (`!`), which bypass the command queue and leave the
    streamed job intact; the job runner is held exactly as by HOLD, so the
    job stays resumable. Idempotent (a repeated press re-sends the stop).
    """
    if _state is None:
        return
    rs = _state.remote_stop
    first = rs.latch(cause)
    actions = []
    hw = _state.hardware
    if hw is not None:
        hw.z.stop_all("REMOTE STOP")
        actions.append("Z stopped (PWM 0)")
    jogging = bool(_jog_task and not _jog_task.done())
    if _comm and _state.connected:
        if _state.setup.moving == "home" or str(_state.grbl_state).startswith("Home"):
            await _comm.send_realtime(b"\x18")   # homing ignores feed hold; only a reset stops it
            actions.append("homing aborted (controller reset; home again)")
        await _comm.send_realtime(b"\x85")       # jog cancel (ignored unless jogging)
        await _comm.send_realtime(b"!")          # feed hold: decelerate, keep the planner / position
        actions.append("GRBL feed hold sent (X/Y decelerate to a stop; position kept)")
    else:
        actions.append("GRBL not connected — no X/Y command sent")
    if jogging:
        await _stop_jog()
        actions.append("manual jog cancelled")
    job = _current_job
    if job is not None:
        if job.state == "running":
            job.state = "held"
            actions.append(f"job HELD at line {job.current_line} of {job.total_lines} (resumable)")
        elif job.state == "held":
            actions.append("job already held (resumable)")
        elif job.state == "awaiting_reposition":
            actions.append("job awaiting a frame reposition — confirmation blocked while latched")
    if _state.setup.moving:
        actions.append(f"{_state.setup.moving} move held (RESUME continues it, STOP abandons it)")
    if first:
        rs.actions = actions
    _state.add_hw_event("remote_stop", f"REMOTE STOP {'LATCHED' if first else 'pressed again (still latched)'}"
                                       f" — {cause}: " + "; ".join(actions))
    log.warning("REMOTE STOP %s (%s): %s", "latched" if first else "re-sent", cause, "; ".join(actions))
    # runs inside the hardware poll loop: never wait on browser sockets here
    asyncio.get_running_loop().create_task(broadcast_state())


def _clear_remote_stop() -> Optional[str]:
    """Deliberate operator recovery. Never starts motion."""
    if _state is None:
        return "Not ready."
    rs = _state.remote_stop
    if not rs.latched:
        return "REMOTE STOP is not latched."
    hw = _state.hardware
    if hw is not None and hw.backend.has_gpio:
        ch = hw.remote.channels["remote_stop"]
        if ch.pressed is None:
            return "The REMOTE STOP input has not been read yet — try again in a moment."
        if ch.pressed:
            return "The REMOTE STOP input still reads PRESSED (CH1 contact closed) — release it first."
    rs.clear()
    _state.add_hw_event("remote_stop", "REMOTE STOP cleared by the operator (nothing moved)")
    log.warning("REMOTE STOP cleared by the operator")
    return None


def _remote_stop_cleared_note() -> str:
    job = _current_job
    note = "REMOTE STOP cleared. Nothing has moved."
    if job is not None and job.state == "held":
        note += " The job is still HELD — press RESUME to continue it, or STOP to end it."
    elif _state is not None and _state.grbl_state.startswith("Hold"):
        note += " GRBL is in feed hold — RESUME continues any held motion, STOP abandons it."
    return note


def _z_source(ws) -> str:
    return f"ui:{id(ws):x}"


def _set_z_duty(raw) -> Optional[str]:
    """Operator-adjustable Z duty via the UI slider.

    Validates, applies to the shared `ZController`, and persists to
    `config.Z_SETTING_PATH` so a restart keeps the operator's choice.
    Shared across all WS clients + the RF remote because the ZController
    is one instance.
    """
    if _state is None or _state.hardware is None:
        return "No Z hardware."
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return "Z duty must be a number between 0 and 1."
    duty = float(raw)
    if duty < 0.0 or duty > 1.0:
        return "Z duty must be between 0 (STOP) and 1 (100 %)."
    refusal = _state.hardware.z.set_duty(duty)
    if refusal:
        return refusal
    # Only persist on a successful set — never save a value we refused.
    try:
        from .. import z_setting
        z_setting.save(config.Z_SETTING_PATH, duty)
    except OSError as exc:
        return f"Z duty applied but could not be saved to {config.Z_SETTING_PATH}: {exc}"
    log.info("Z duty set and persisted: %.2f", duty)
    return None


def _z_start(direction, ws) -> Optional[str]:
    hw = _state.hardware if _state else None
    if hw is None:
        return "No Z hardware."
    # Sixteenth-pass: _latched() now covers both REMOTE STOP and the
    # stop_fault latch. ZController's own `interlock` only knows about
    # REMOTE STOP; this gate catches both.
    refusal = _latched()
    if refusal:
        return refusal
    d = {"up": 1, "down": -1}.get(direction)
    if d is None:
        return "Z direction must be up or down."
    return hw.z.request(_z_source(ws), d)


# ------------------------------------------------------------------ #
# Sixteenth-pass: automatic Z between .mudjob layers                   #
# ------------------------------------------------------------------ #

def _sync_z_move_tracker() -> None:
    """
    Fold Z-command transitions into `z_estimate_in`.

    Called from the broadcast loop (~200 ms cadence). Watches the
    `ZController.command` transitions regardless of who initiated them
    (touchscreen, RF remote, auto-Z, dead-man timeout, max-run limit,
    STOP, REMOTE STOP). The operator rule is: EVERY manual or automatic
    Z movement is folded into one estimate; a direction change counted
    as "both halves" is accurate enough — ZController zeros PWM between
    reversals, so the two segments appear as two 0→dir transitions.

    If the Z origin isn't set or calibration is incomplete, we still
    note the transition (so the next move after an origin establishment
    starts clean) but do NOT update the estimate.
    """
    if _state is None or _state.hardware is None:
        return
    cmd = int(getattr(_state.hardware.z, "command", 0) or 0)
    tracker = _state.z_move_in_flight                   # None | (direction, started_at_monotonic)
    now = time.monotonic()
    if cmd and tracker is None:
        _state.z_move_in_flight = ("up" if cmd > 0 else "down", now)
    elif cmd and tracker is not None:
        # Reversal (0→up or 0→down between polls would miss the first
        # half; practically, ZController._set zeros PWM before starting
        # the opposite direction, so this path is rare but handled).
        tracked_dir = tracker[0]
        want_dir = "up" if cmd > 0 else "down"
        if tracked_dir != want_dir:
            _flush_z_segment(now)
            _state.z_move_in_flight = (want_dir, now)
    elif not cmd and tracker is not None:
        _flush_z_segment(now)


def _flush_z_segment(now_monotonic: float) -> None:
    """Internal: close out the currently-tracked segment, update estimate."""
    if _state is None or _state.z_move_in_flight is None:
        return
    direction, started_at = _state.z_move_in_flight
    _state.z_move_in_flight = None
    if not _state.z_origin_set or _state.z_estimate_in is None:
        return
    elapsed = max(0.0, now_monotonic - started_at)
    new_est = auto_z.apply_manual_move_to_estimate(
        _state.z_estimate_in, direction, elapsed, _state.z_calibration)
    if new_est is not None:
        _state.z_estimate_in = round(new_est, 4)


def _set_z_calibration(raw) -> Optional[str]:
    """Save operator-measured UP/DOWN speeds at the current PWM duty.

    Payload: `{up_in_per_s, down_in_per_s}`. The current ZController PWM
    duty is captured automatically so later writes that don't match it
    don't become stale.
    """
    if _state is None or _state.hardware is None:
        return "No Z hardware."
    if not isinstance(raw, dict):
        return "Z calibration payload must be an object."
    duty = _state.hardware.z.duty                     # the ZController's live PWM duty
    if duty <= 0:
        return ("Z PWM duty is 0 — set a duty > 0 before calibrating "
                "(Hardware / Commissioning → Z speed slider).")
    merged = dict(_state.z_calibration or {})
    for k in ("up_in_per_s", "down_in_per_s"):
        if k in raw:
            merged[k] = raw.get(k)
    merged["pwm_duty"] = duty
    try:
        saved = z_calibration.save(config.Z_CALIBRATION_PATH, merged)
    except OSError as exc:
        return f"Z calibration could not be saved to {config.Z_CALIBRATION_PATH}: {exc}"
    _state.z_calibration = saved
    log.info("Z calibration saved: up=%s in/s, down=%s in/s @ duty=%.3f",
             saved.get("up_in_per_s"), saved.get("down_in_per_s"), duty)
    return None


def _set_z_origin() -> Optional[str]:
    """Operator-initiated: declare current Z position = 0 (the origin)."""
    if _state is None:
        return "Not ready."
    _state.z_origin_set = True
    _state.z_estimate_in = 0.0
    _state.z_fault = {"latched": False, "cause": None, "since": None}
    log.info("Z origin established — estimate = 0.00 in")
    return None


def _clear_z_origin() -> Optional[str]:
    """Operator-initiated: forget the origin + estimate (e.g. after
    exceeding plausible drift, or before a fresh calibration)."""
    if _state is None:
        return "Not ready."
    _state.z_origin_set = False
    _state.z_estimate_in = None
    _state.z_fault = {"latched": False, "cause": None, "since": None}
    log.info("Z origin cleared — estimate unknown")
    return None


def _set_z_mode(mode) -> Optional[str]:
    """Change the auto-Z mode. Refuses if preconditions aren't met for
    auto modes (see auto_z.can_enable_auto)."""
    if _state is None or _state.hardware is None:
        return "No Z hardware."
    if mode not in auto_z.Z_MODES:
        return f"Z mode must be one of {', '.join(auto_z.Z_MODES)}."
    duty = _state.hardware.z.duty
    refusal = auto_z.can_enable_auto(mode, _state.z_origin_set,
                                     _state.z_calibration, duty,
                                     _state.z_estimate_in)
    if refusal:
        return refusal
    try:
        z_mode_mod.save(config.Z_MODE_PATH, mode)
    except OSError as exc:
        return f"Z mode could not be saved to {config.Z_MODE_PATH}: {exc}"
    _state.z_mode = mode
    log.info("Z mode set to %s", mode)
    return None


def _correct_z_estimate(raw) -> Optional[str]:
    """Operator correction after a visual measurement."""
    if _state is None:
        return "Not ready."
    if not _state.z_origin_set:
        return "Set the Z origin first."
    try:
        v = float(raw)
    except (TypeError, ValueError):
        return "Z estimate correction must be a number (inches above origin)."
    if v < -1000 or v > 1000:                      # sanity
        return "Z estimate must be within ±1000 in."
    _state.z_estimate_in = round(v, 4)
    log.info("Z estimate corrected by operator → %.4f in", v)
    return None


def _clear_z_fault() -> Optional[str]:
    """Operator-initiated: clear a Z fault latch (never resumes motion)."""
    if _state is None:
        return "Not ready."
    if not _state.z_fault.get("latched"):
        return "Z fault is not latched."
    _state.z_fault = {"latched": False, "cause": None, "since": None}
    log.info("Z fault cleared by operator")
    return None


def _latch_z_fault(cause: str) -> None:
    if _state is None:
        return
    _state.z_fault = {"latched": True, "cause": cause, "since": time.time()}
    _state.add_event("z", f"Z fault: {cause}")
    log.warning("Z fault latched: %s", cause)


async def _execute_auto_z_move(plan: auto_z.AutoZPlan) -> bool:
    """
    Run the planned Z move: command the ZController in `plan.direction`
    for `plan.duration_s` seconds, refresh the dead-man every 100 ms,
    then release.

    Returns True on success. On any interruption (STOP, REMOTE STOP,
    HOLD, hardware fault, dead-man blocked), latches `z_fault` and
    returns False — the job pauses, operator must intervene.

    This path uses the same ZController API as the UI/remote, so every
    safety interlock (dead-man, max-run, interlock, fault) applies to
    auto-Z unchanged.
    """
    if _state is None or _state.hardware is None:
        _latch_z_fault("No Z hardware for auto-Z move.")
        return False
    if plan.direction is None or plan.duration_s <= 0:
        return True
    if plan.duration_s > _state.hardware.z.max_run_s:
        _latch_z_fault(
            f"Planned Z move {plan.duration_s:.2f} s exceeds the Z max-run "
            f"ceiling ({_state.hardware.z.max_run_s:.1f} s). Shorten the layer "
            f"or recalibrate for a faster PWM duty.")
        return False
    direction_int = 1 if plan.direction == "up" else -1
    source = "auto-z-runner"
    refusal = _state.hardware.z.request(source, direction_int)
    if refusal is not None:
        _latch_z_fault(f"Z refused: {refusal}")
        return False
    deadline = time.monotonic() + plan.duration_s
    try:
        while time.monotonic() < deadline:
            # Honour operator interrupts promptly.
            if _state.remote_stop.latched or _state.stop_fault.latched:
                _latch_z_fault("Motion latch asserted during auto-Z move.")
                return False
            if _current_job is None or _current_job.state == "stopped":
                return False
            if _state.hardware.z.command == 0:
                # ZController released by STOP / dead-man timeout / fault.
                _latch_z_fault("Z stopped unexpectedly during auto-Z move "
                               f"(last_stop: {_state.hardware.z.last_stop}).")
                return False
            _state.hardware.z.refresh(source)
            await asyncio.sleep(0.1)
    finally:
        _state.hardware.z.release(source)
        _sync_z_move_tracker()
    return True


async def _on_layer_boundary_hook(prev_layer_idx: int, next_layer_idx: int,
                                   next_layer_z_in, prev_layer_z_in) -> bool:
    """
    Sixteenth-pass auto-Z layer-boundary hook, injected into `JobRunner`
    when `z_mode != "manual"`. See JobRunner for the contract.

    Seventeenth-pass change: Z references are LIFT-LOCAL. The target is
    `estimate + (next_layer_z - prev_layer_z)` — i.e. move by the
    Designer's intended layer thickness between THESE two layers,
    starting from wherever Z actually is. The lift's own origin, set
    by the operator before `_start_job`, is `estimate = 0`. This way:
    - starting at any lift works (no cumulative building-height),
    - a changing layer thickness mid-print applies to subsequent layers
      without rewriting completed heights.

    * In `auto_confirm` mode: sets `job.state = "awaiting_reposition"`
      and waits. Operator confirms via the existing confirm_reposition
      message (we reuse that flow).
    * In `auto` mode: executes the plan.
    * Any failed plan (negative delta, missing calibration, Z fault)
      pauses the job with a Z fault.
    """
    if _state is None:
        return False
    duty = _state.hardware.z.duty if _state.hardware else 0.0
    # Lift-local target: wherever Z currently is, plus the Designer's
    # layer-thickness between prev and next layer. For a monotonic layer
    # sequence this is positive. Reversals would surface as a negative
    # delta — plan_z_move's "never lower Z automatically" rule catches
    # that and requires operator intervention.
    delta = float(next_layer_z_in) - float(prev_layer_z_in)
    target = (_state.z_estimate_in or 0.0) + delta
    plan = auto_z.plan_z_move(_state.z_estimate_in, target,
                              _state.z_calibration, duty)
    log.info("Auto-Z layer-boundary (lift-local): prev=%s next=%s delta=%.4f "
             "target=%.4f plan=%s",
             prev_layer_idx, next_layer_idx, delta, target, plan.to_dict())
    if not plan.valid:
        _latch_z_fault(plan.reason)
        return False
    if plan.direction is None:
        return True                                      # already at target
    if _state.z_mode == "auto_confirm":
        job = _current_job
        if job is not None:
            job.state = "awaiting_reposition"
            try:
                job.begin_wait()
            except Exception:
                pass
            while job.state == "awaiting_reposition":
                await asyncio.sleep(0.05)
            try:
                job.end_wait()
            except Exception:
                pass
            if job.state == "stopped":
                return False
    ok = await _execute_auto_z_move(plan)
    if not ok:
        if _current_job is not None:
            _current_job.state = "held"
        return False
    return True


async def _notify(ws: WebSocket, message: str, level: str = "warn") -> None:
    try:
        await ws.send_json({"type": "notice", "level": level, "message": message})
    except Exception:
        pass


async def broadcast_state() -> None:
    """Push the current state to every client now (not waiting for the 200 ms loop).

    Errors here are LOCAL to this broadcast — never propagate out, because this
    is called from the WebSocket message handler and an unhandled exception
    would otherwise close the WebSocket (see commentary on
    `websocket_endpoint`).
    """
    try:
        sync_job_state_to_appstate()
        if _ws_manager and _state and _ws_manager.client_count > 0:
            await _ws_manager.broadcast(_state.to_dict())
    except Exception:
        log.exception("broadcast_state failed")


# ------------------------------------------------------------------ #
# WebSocket message dispatcher                                         #
# ------------------------------------------------------------------ #

# Messages that change machine/job state: broadcast to all clients right after.
def _set_machine_profile(profile) -> Optional[str]:
    """Save THIS printer's profile (authoritative for job preflight)."""
    if _state is None:
        return "Not ready."
    if _current_job and _current_job.is_active:
        return "The printer profile cannot change while a job is running, held or awaiting a reposition."
    try:
        p = machine_profile_mod.save(config.MACHINE_PROFILE_PATH, profile)
    except machine_profile_mod.MachineProfileError as exc:
        return str(exc)
    except OSError as exc:
        return f"The profile could not be saved: {exc}"
    _state.machine_profile, _state.machine_profile_problem = p, None
    if _current_job:
        _current_job.printer = p
    log.info("Machine profile saved: %s", p)
    return None


_STATE_CHANGING = {"hold", "resume", "stop", "job_start", "z_start", "z_stop", "set_z_duty",
                   "remote_stop_clear", "stop_fault_clear",
                   "set_z_calibration", "set_z_origin", "clear_z_origin",
                   "set_z_mode", "correct_z_estimate", "clear_z_fault",
                   "select_lift", "restart_lift", "restart_job",
                   "confirm_reposition", "set_machine_profile",
                   "set_origin", "home", "set_prime", "prime", "outline", "feed_override", "read_grbl",
                   "adjust_lift_end", "set_observed_layer", "measure_lift_height", "restore_planned_lifts",
                   "apply_lift_parameters"}


async def _handle_message(data: dict, ws: WebSocket) -> None:
    global _jog_last_heartbeat, _current_job

    msg_type = data.get("type")

    if msg_type == "jog_start":
        # Validate payload defensively — a stray message with
        # `{"direction": null}` would throw TypeError here (`int(None)`),
        # which under the sixth-pass handler fix surfaces as a user-
        # visible "Internal error handling 'jog_start'" notice. That is
        # unnecessary and alarming for a routine payload-shape issue.
        raw_axis = data.get("axis")
        raw_dir = data.get("direction")
        if not isinstance(raw_axis, str):
            return
        axis = raw_axis.upper()
        if axis not in ("X", "Y"):
            return
        if not isinstance(raw_dir, (int, float)) or isinstance(raw_dir, bool):
            return
        if raw_dir not in (-1, 1):
            return
        direction = int(raw_dir)
        refusal = await _start_jog(axis, direction)
        if refusal:
            await _notify(ws, refusal)

    elif msg_type == "jog_heartbeat":
        _jog_last_heartbeat = time.monotonic()

    elif msg_type == "jog_set_speed":
        # Operator-adjusted jog speed. Accepts in/s or mm/min; the server
        # clamps against the ceiling defined by JOG_SPEED_MAX_MM_MIN.
        if _state is None:
            return
        if "speed_in_s" in data:
            from ..state import in_s_to_mm_min
            speed_mm_min = in_s_to_mm_min(float(data["speed_in_s"]))
        elif "speed_mm_min" in data:
            speed_mm_min = float(data["speed_mm_min"])
        else:
            return
        stored = _state.set_jog_speed_mm_min(speed_mm_min)
        log.info("Jog speed set to %.1f mm/min (requested %.1f)", stored, speed_mm_min)

    elif msg_type == "jog_stop":
        await _stop_jog()

    elif msg_type == "hold":
        if _comm:
            await _comm.send_realtime(b"!")  # GRBL feed hold
        if _current_job and _current_job.state == "running":
            _current_job.state = "held"

    elif msg_type == "resume":
        if _latched():
            await _notify(ws, _latched())
            return
        if _comm:
            await _comm.send_realtime(b"~")  # GRBL cycle start
        if _current_job and _current_job.state == "held":
            _current_job.state = "running"

    elif msg_type == "stop":
        await _stop_job()

    elif msg_type == "z_start":
        refusal = _z_start(data.get("direction"), ws)
        if refusal:
            await _notify(ws, refusal)

    elif msg_type == "z_heartbeat":
        if _state and _state.hardware:
            _state.hardware.z.refresh(_z_source(ws))

    elif msg_type == "z_stop":
        if _state and _state.hardware:
            _state.hardware.z.release(_z_source(ws))
            _sync_z_move_tracker()                          # fold immediately

    elif msg_type == "set_z_duty":
        refusal = _set_z_duty(data.get("duty"))
        if refusal:
            await _notify(ws, refusal)

    elif msg_type == "set_z_calibration":
        refusal = _set_z_calibration(data.get("calibration") or {
            "up_in_per_s": data.get("up_in_per_s"),
            "down_in_per_s": data.get("down_in_per_s"),
        })
        await _notify(ws, refusal or "Z calibration saved.",
                       level="warn" if refusal else "info")

    elif msg_type == "set_z_origin":
        refusal = _set_z_origin()
        await _notify(ws, refusal or "Z origin established (estimate = 0.00 in).",
                       level="warn" if refusal else "info")

    elif msg_type == "clear_z_origin":
        refusal = _clear_z_origin()
        await _notify(ws, refusal or "Z origin cleared.",
                       level="warn" if refusal else "info")

    elif msg_type == "set_z_mode":
        refusal = _set_z_mode(data.get("mode"))
        await _notify(ws, refusal or f"Z mode set to {data.get('mode')}.",
                       level="warn" if refusal else "info")

    elif msg_type == "correct_z_estimate":
        refusal = _correct_z_estimate(data.get("z_in"))
        await _notify(ws, refusal or "Z estimate corrected.",
                       level="warn" if refusal else "info")

    elif msg_type == "clear_z_fault":
        refusal = _clear_z_fault()
        await _notify(ws, refusal or "Z fault cleared.",
                       level="warn" if refusal else "info")

    elif msg_type == "remote_stop_clear":
        refusal = _clear_remote_stop()
        await _notify(ws, refusal or _remote_stop_cleared_note(), level="warn" if refusal else "info")

    elif msg_type == "stop_fault_clear":
        refusal = await _clear_stop_fault()
        await _notify(ws, refusal or "STOP fault cleared. Soft reset sent; nothing has moved.",
                       level="warn" if refusal else "info")

    elif msg_type == "job_start":
        # Seventeenth-pass: `job_start` without `lift_index` uses the
        # operator-selected lift (default 0). An explicit `lift_index`
        # starts at that specific lift and auto-selects it.
        refusal = await _start_job(lift_index=data.get("lift_index"))
        if refusal:
            await _notify(ws, refusal)

    elif msg_type == "select_lift":
        refusal = _select_lift(data.get("index"))
        if refusal:
            await _notify(ws, refusal)

    elif msg_type == "restart_lift":
        # Seventeenth-pass: discard progress in the SELECTED lift and
        # start again at its first layer. Requires explicit `confirm`
        # from the UI (two-click pattern).
        if not data.get("confirm"):
            await _notify(ws, "Confirm the restart — press 'Confirm restart lift' to begin.",
                           level="warn")
        elif _current_job is None:
            await _notify(ws, "No job loaded.")
        else:
            refusal = await _start_job(lift_index=_current_job.selected_lift_index)
            if refusal:
                await _notify(ws, refusal)

    elif msg_type == "restart_job":
        # Seventeenth-pass: start at Lift 1, Layer 1. Requires confirm.
        if not data.get("confirm"):
            await _notify(ws, "Confirm the restart — press 'Confirm restart job' to begin.",
                           level="warn")
        elif _current_job is None:
            await _notify(ws, "No job loaded.")
        else:
            _current_job.selected_lift_index = 0
            _current_job.completed_lift_indices.clear()
            refusal = await _start_job(lift_index=0)
            if refusal:
                await _notify(ws, refusal)

    elif msg_type == "feed_override":
        refusal = await _feed_override(data.get("step"))
        if refusal:
            await _notify(ws, refusal)

    elif msg_type == "set_machine_profile":
        refusal = _set_machine_profile(data.get("profile"))
        if refusal:
            await _notify(ws, refusal)
        else:
            await _notify(ws, f"Printer profile saved: {_state.machine_profile['name']}.", level="info")

    elif msg_type == "read_grbl":
        refusal = await _read_grbl(data.get("what"))
        if refusal:
            await _notify(ws, refusal)

    elif msg_type in ("adjust_lift_end", "set_observed_layer", "measure_lift_height", "restore_planned_lifts",
                      "apply_lift_parameters"):
        refusal, info = await _lift_message(msg_type, data)
        if refusal:
            await _notify(ws, refusal)
        elif info:
            await _notify(ws, info, level="info")
        if msg_type == "adjust_lift_end" and not refusal:
            log.info("Lift %s end moved by the operator to line %s", data.get("lift"), data.get("at"))

    elif msg_type in ("set_origin", "home", "set_prime", "prime", "outline"):
        action = {"set_origin": _set_origin, "home": _home, "set_prime": _set_prime, "prime": _prime,
                  "outline": _outline}[msg_type]
        refusal = await action()
        if refusal:
            log.info("%s refused: %s", msg_type, refusal)
            await _notify(ws, refusal)

    elif msg_type == "confirm_reposition":
        refusal = _confirm_reposition(data.get("lift"))
        if refusal:
            log.info("Reposition confirmation refused: %s", refusal)
            await _notify(ws, refusal)
        else:
            log.info("Frame reposition confirmed for lift %d", data["lift"] + 1)

    elif msg_type == "console_send":
        command = str(data.get("command", "")).strip()
        if not command:
            return
        if _current_job and _current_job.is_active:
            log.debug("Console blocked: job is active")
            return
        if _latched():
            await _notify(ws, _latched())
            return
        if _comm:
            try:
                result = await _comm.send_command(command)
                log.debug("Console: %s → %s", command, result)
            except Exception as exc:
                log.debug("Console error: %s", exc)
    elif msg_type == "unlock":
        # Clear an alarm ($X) from the Alarm badge (Charlie, 2026-12-11).
        if _current_job and _current_job.is_active:
            await _notify(ws, "Can't unlock while a job is active.")
            return
        if _latched():
            await _notify(ws, _latched())
            return
        if not (_comm and _state and _state.connected):
            await _notify(ws, "Can't unlock: the controller is not connected.")
            return
        try:
            # A hard-limit alarm (ALARM:1) puts FluidNC in a "critical" state that
            # $X can't clear (it just answers ok); only a reset does. So reset
            # first when the machine is standing still, then unlock (2026-12-11).
            if str(_state.grbl_state or "").lower().startswith("alarm"):
                seq0 = _state.status_seq
                _state.last_alarm = None
                await _comm.send_realtime(b"\x18")
                for _ in range(30):
                    await asyncio.sleep(0.1)
                    if _state.status_seq >= seq0 + 2:
                        break
            result = None
            for attempt in range(3):
                # right after a reset, FluidNC's startup banner can cancel a command
                # sent too early ("GRBL reset"): wait and try again (2026-12-11)
                try:
                    result = await _comm.send_command("$X", timeout=3.0)
                    break
                except Exception as exc:
                    if attempt == 2:
                        raise
                    log.info("$X attempt %d failed (%s); retrying", attempt + 1, exc)
                    await asyncio.sleep(1.0)
        except Exception as exc:
            await _notify(ws, f"Unlock failed: {exc}")
            return
        log.info("Unlock ($X) → %s", result)
        _state.add_event("unlock", "$X (Unlock)", result.strip())
        # Don't claim success: wait for a status report that shows the real state
        # (2026-12-11: "cleared" was shown while the controller stayed in Alarm).
        seq = _state.status_seq
        for _ in range(20):
            await asyncio.sleep(0.1)
            if _state.status_seq >= seq + 2:
                break
        still = str(_state.grbl_state or "").lower().startswith("alarm")
        if result.startswith("error:") or still:
            why = ""
            try:
                from .. import esp32 as _esp32
                if _esp32.limit_switches_on():
                    sw = (await _esp32.esp32_switch_states()).get("switches") or {}
                    bad = [n for n, k in (("X", "x"), ("Y1", "y1"), ("Y2", "y2")) if sw.get(k)]
                    if bad:
                        why = (f" The {', '.join(bad)} limit switch reads OPEN, so the controller goes straight "
                               "back into alarm. Turn limit switches off, jog off the switch (or fix it), "
                               "then turn them on again.")
            except Exception:
                pass
            reply = result.strip().splitlines()[-1] if result.strip() else "no reply"

            def info_line() -> str:
                i = _state.alarm_info() or {}
                return " — ".join(x for x in (i.get("line"), i.get("detail")) if x) or "no alarm number"
            if reply.startswith("error:"):
                from ..grbl.codes import describe_error
                try:
                    reply += " — " + describe_error(int(reply.split(":", 1)[1]))
                except ValueError:
                    pass
            if reply == "ok" and still:
                note = (f"It unlocked, but went straight back into alarm ({info_line()}).{why} "
                        "If it keeps happening, tap Restart controller below.")
            else:
                note = (f"Unlock didn't take. Controller replied: {reply}.{why} If it still won't clear, "
                        "tap Restart controller below.")
            _state.unlock_note = note
            await _notify(ws, note)
        else:
            _state.unlock_note = ""
            await _notify(ws, "Alarm cleared, now Idle. Machine position may be off: home or hold Start point here "
                              "again before printing.", "info")
        await broadcast_state()
    elif msg_type == "controller_reset":
        # Escape hatch from the alarm box: soft reset (0x18). Only when nothing
        # is moving, so it can't raise "reset while in motion".
        if _current_job and _current_job.is_active:
            await _notify(ws, "Can't restart the controller while a job is active.")
            return
        st = str(_state.grbl_state or "") if _state else ""
        if not st.lower().startswith(("alarm", "idle")):
            await _notify(ws, f"Can't restart the controller while it is {st}. Tap STOP first.")
            return
        if _comm:
            if _state:
                _state.last_alarm = None      # don't keep showing the alarm from before the restart
            await _comm.send_realtime(b"\x18")
            log.info("Controller restart (0x18) from the alarm box")
            if _state:
                _state.add_event("reset", "Controller restart (0x18)", "from the alarm box")
                _state.unlock_note = "Controller restarted. If it still shows Alarm, tap Clear alarm (Unlock) again."
            await _notify(ws, "Controller restarted.", "info")
            await broadcast_state()
    else:
        log.debug("Unknown WS message type: %s", msg_type)

    if msg_type in _STATE_CHANGING:
        await broadcast_state()


# ------------------------------------------------------------------ #
# WebSocket endpoint                                                   #
# ------------------------------------------------------------------ #

@router.websocket("/ws")
async def websocket_endpoint(ws: WebSocket) -> None:
    """
    One WebSocket client. The outer loop is for the SOCKET lifecycle only:
    - WebSocketDisconnect = client went away — expected, silent cleanup.
    - Any other exception in `receive_json` (framing, I/O) = also closes.
    - Exceptions from `_handle_message` are CAUGHT PER-MESSAGE and logged
      with a traceback so one bad message cannot silently drop the socket.
      Before 2026-10-25 (fourth-pass bug) this handler caught every
      exception at `log.debug` and let the `finally` disconnect the client
      — a single serialization slip, GPIO read-time error, or state-
      build error during a `z_start` broadcast would kick the browser
      offline for ~1 s with no visible log. Operator saw this on z_start.
    """
    assert _ws_manager is not None
    assert _state is not None

    await _ws_manager.connect(ws)
    # Send full state immediately so a reconnecting client syncs instantly
    try:
        await ws.send_json(_state.to_dict())
    except Exception:
        log.exception("WebSocket: initial state send failed; closing")
        _ws_manager.disconnect(ws)
        return

    try:
        while True:
            data = await ws.receive_json()
            try:
                await _handle_message(data, ws)
            except Exception:
                msg_type = data.get("type") if isinstance(data, dict) else None
                log.exception("WebSocket handler error (type=%r)", msg_type)
                # Tell the client there was an error but KEEP THE SOCKET OPEN.
                try:
                    await _notify(ws, f"Internal error handling {msg_type!r} — see Pi logs.")
                except Exception:
                    log.exception("Could not notify client of handler error")
    except (WebSocketDisconnect, _StarletteWSDisconnected):
        # Routine client-initiated close. The `receive_json` version with
        # the misleading "Need to call accept first" message also lands
        # here; both just mean "client is gone, clean up and move on."
        pass
    except Exception:
        log.exception("WebSocket receive/transport error")
    finally:
        _ws_manager.disconnect(ws)
        if _state and _state.hardware:          # a vanished client holds no Z (dead-man would also stop it)
            try:
                _state.hardware.z.release(_z_source(ws))
            except Exception:
                log.exception("Error releasing Z on WS cleanup")


# ------------------------------------------------------------------ #
# HTTP: file upload                                                    #
# ------------------------------------------------------------------ #

JOB_SUFFIXES = (".mudjob", ".json", ".nc", ".gcode", ".g", ".txt", ".ngc", ".muddesign")


def _job_path(name: str) -> Optional[Path]:
    """A saved job's path inside JOBS_DIR, or None for a name that leaves it."""
    base = Path(str(name or "")).name
    if not base or base in (".", "..") or base != str(name):
        return None
    return config.JOBS_DIR / base


async def _load_saved_job(destination: Path) -> dict:
    """Parse a job file in JOBS_DIR and make it the current job."""
    global _current_job
    rapid = None
    if _state and _state.grbl_settings:
        try:   # GRBL max rates are mm/min — for G0 time estimates of flat G-code
            rapid = min(float(_state.grbl_settings[110]), float(_state.grbl_settings[111])) / 25.4
        except (KeyError, ValueError):
            rapid = None
    try:
        # parsing + motion analysis can take seconds on a Pi for a whole
        # building: off the event loop, so status / jog dead-man keep running
        job = await asyncio.get_running_loop().run_in_executor(None, load_job_from_file, destination, rapid)
    except JobFormatError as exc:
        return {"success": False, "error": f"Not a valid print job: {exc}"}
    except Exception as exc:
        return {"success": False, "error": f"Could not parse file: {exc}"}

    job.printer = _state.machine_profile if _state else None      # this controller's profile (authoritative)
    _current_job = job
    await broadcast_state()

    log.info("Job loaded: %s (%s, %d sendable lines, %d lifts)",
             job.filename, job.kind, job.total_lines, job.total_lifts)
    return {
        "success": True,
        "filename": job.filename,
        "kind": job.kind,
        "executable": job.executable,
        "unresolved": list(job.unresolved),
        "total_lines": job.total_lines,
        "total_lifts": job.total_lifts,
    }


_JOB_ACTIVE_ERROR = "Cannot replace job while one is active. Stop the current job first."


@router.post("/upload")
async def upload_gcode(file: UploadFile = File(...)):
    """Upload from any browser (tablet, computer, phone): the file is saved in the
    tablet's jobs folder (Saved jobs list) and loaded as the current job."""
    saved = await _save_upload(file)
    if isinstance(saved, dict):
        return saved
    if _current_job and _current_job.is_active:   # keep it for later; don't touch the running job
        return {"success": True, "saved_only": True, "filename": saved.name,
                "message": f"Saved {saved.name} to the tablet's jobs. A job is running, so it wasn't loaded."}
    return await _load_saved_job(saved)


async def _save_upload(file: UploadFile):
    """Write an uploaded job into JOBS_DIR (same name overwrites). Path, or an error dict."""
    destination = _job_path(Path(str(file.filename or "")).name)
    if destination is None or destination.suffix.lower() not in JOB_SUFFIXES:
        return {"success": False, "error": "Not a job file (.mudjob, .gcode, .nc …)."}
    config.JOBS_DIR.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(await file.read())
    return destination


@router.post("/api/jobs")
async def store_job(file: UploadFile = File(...)):
    """Send a job to the tablet without loading it (e.g. a Send to Mud Printer
    launcher on the computer). Allowed while printing."""
    saved = await _save_upload(file)
    if isinstance(saved, dict):
        return saved
    log.info("Job saved: %s", saved.name)
    return {"success": True, "filename": saved.name}


@router.post("/api/job/place")
async def place_job(body: dict):
    """Place the loaded job on the bed (Charlie, 2026-12-11): its print origin at
    x_in, y_in from the home corner, turned by rotation_deg (counter-clockwise,
    about the print origin). Needs Home & square first. Works from any browser."""
    global _current_job
    try:
        x_in, y_in = float(body["x_in"]), float(body["y_in"])
        rot = float(body.get("rotation_deg", 0.0)) % 360
    except (KeyError, TypeError, ValueError):
        return {"success": False, "error": "Give x_in, y_in (and rotation_deg) as numbers."}
    job = _current_job
    if job is None:
        return {"success": False, "error": "Load a job first."}
    homed = _state is not None and _state.setup.homed and _state.origin_in() is not None
    if homed:
        refusal = _setup_refusal()
        if refusal:
            return {"success": False, "error": refusal}
    elif _current_job.is_active or (_state and _state.setup.moving):
        return {"success": False, "error": "Wait until the machine is idle."}
    if job.current_line > 0 or job.completed_lift_indices or job.state not in ("ready", "stopped", "completed"):
        return {"success": False, "error": "This job has already started printing here, so its place on the bed is "
                                           "locked. Load it again to place it fresh."}
    if x_in < -1000 or y_in < -1000 or x_in > 1000 or y_in > 1000:
        return {"success": False, "error": "That position is far outside the machine."}
    if abs(rot - (job.rotation_deg % 360)) > 1e-6:
        if job.adjustments:
            return {"success": False, "error": "The lifts of this job were adjusted; load it again before rotating it."}
        rapid = getattr(job, "rapid_in_min", None)
        try:
            turned = await asyncio.get_running_loop().run_in_executor(
                None, lambda: load_job_from_file(job.filepath, rapid, rot))
        except JobFormatError as exc:
            return {"success": False, "error": f"Can't rotate this job: {exc}"}
        except Exception as exc:
            return {"success": False, "error": f"Can't rotate this job: {exc}"}
        turned.printer = job.printer
        turned.selected_lift_index = job.selected_lift_index
        turned.observed_layer = job.observed_layer
        turned.target_lift = job.target_lift
        _current_job = turned
        _state.job = turned
    if not homed:                      # not homed yet: Home & square applies it
        _state.setup.planned_place = (x_in, y_in)
        _state.add_event("place", f"Job placement planned: origin {x_in:.2f}, {y_in:.2f} in from home, turned "
                                  f"{rot:g}°. Home & square to apply it.")
        await broadcast_state()
        return {"success": True, "x_in": x_in, "y_in": y_in, "rotation_deg": rot, "pending": True}
    try:
        for cmd in _origin_commands(x_in, y_in):
            result = await _comm.send_command(cmd)
            if result.startswith("error:"):
                return {"success": False, "error": f"The controller refused {cmd}: {result}"}
    except Exception as exc:
        return {"success": False, "error": f"Couldn't set the position: {exc}"}
    f = MM_PER_IN if _state.report_units != "in" else 1.0
    _state.setup.origin_mpos = (x_in * f, y_in * f)
    _state.setup.origin_set = True
    _state.setup.note = None
    _state.add_event("place", f"Job placed: origin {x_in:.2f}, {y_in:.2f} in from home, turned {rot:g}°")
    await broadcast_state()
    return {"success": True, "x_in": x_in, "y_in": y_in, "rotation_deg": rot}


@router.get("/api/jobs")
async def list_saved_jobs():
    """Every job saved on this device, newest first."""
    d = config.JOBS_DIR
    jobs = []
    if d.is_dir():
        for f in d.iterdir():
            if f.is_file() and f.suffix.lower() in JOB_SUFFIXES:
                st = f.stat()
                jobs.append({"name": f.name, "filename": f.name, "bytes": st.st_size,
                             "size": st.st_size, "modified": st.st_mtime})
    jobs.sort(key=lambda j: j["modified"], reverse=True)
    current = _current_job.filename if _current_job else None
    return {"jobs": jobs, "current": current}


@router.post("/api/jobs/load")
async def load_saved_job(body: dict):
    if _current_job and _current_job.is_active:
        return {"success": False, "error": _JOB_ACTIVE_ERROR}
    path = _job_path(body.get("name", ""))
    if path is None or not path.is_file():
        return {"success": False, "error": "That job isn't in the saved jobs folder any more."}
    return await _load_saved_job(path)


@router.post("/api/jobs/delete")
async def delete_saved_job(body: dict):
    path = _job_path(body.get("name", ""))
    if path is None or not path.is_file():
        return {"success": False, "error": "That job isn't in the saved jobs folder any more."}
    if _current_job and _current_job.is_active and _current_job.filename == path.name:
        return {"success": False, "error": "That job is running. Stop it before deleting it."}
    path.unlink()
    return {"success": True, "name": path.name}


# ------------------------------------------------------------------ #
# HTTP: current state (for debugging / REST clients)                  #
# ------------------------------------------------------------------ #

@router.get("/api/job/path")
async def get_job_path():
    """The loaded job's XY path for the live 2D view — derived only from its G-code."""
    job = _current_job
    if job is None:
        return {"job_id": None}
    if getattr(job, "_path_payload", None) is None:
        # bounded-error simplification: seconds on a Pi for a whole building —
        # computed once per job, off the event loop
        breaks = {g for g, _, _ in job.layout.segments} | set(job.layout.offsets)
        job._path_payload = await asyncio.get_running_loop().run_in_executor(
            None, lambda: path_payload(job.profile, breaks))
    out = dict(job._path_payload)
    out["job_id"] = job.job_id
    return out


@router.get("/api/state")
async def get_state():
    if _state:
        return _state.to_dict()
    return {"error": "not initialised"}


# ------------------------------------------------------------------ #
# Exit kiosk — close the Chromium fullscreen window WITHOUT stopping   #
# the backend. Reads the PID written by pi-interface/deploy/           #
# launch-kiosk.sh and sends SIGTERM. The backend keeps running so a    #
# subsequent desktop launch reconnects to it instantly.                #
# ------------------------------------------------------------------ #

KIOSK_PID_PATH: str = "/tmp/mudprinter-kiosk.pid"


@router.post("/api/exit_kiosk")
async def exit_kiosk():
    """Signal the kiosk launcher to close Chromium. Backend is untouched."""
    import os
    import signal
    try:
        with open(KIOSK_PID_PATH) as f:
            pid = int(f.read().strip())
    except FileNotFoundError:
        return {"ok": False, "error": "No kiosk is running (no PID file).",
                "running": False}
    except (ValueError, OSError) as exc:
        return {"ok": False, "error": f"Could not read kiosk PID file: {exc}"}
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        return {"ok": False, "error": "Kiosk process already exited.",
                "running": False}
    except PermissionError as exc:
        return {"ok": False, "error": f"Not permitted to signal pid {pid}: {exc}"}
    log.info("Exit kiosk: SIGTERM sent to pid %d (backend keeps running)", pid)
    return {"ok": True, "signaled_pid": pid}


# ------------------------------------------------------------------ #
# Accessors for main.py background loops                              #
# ------------------------------------------------------------------ #

def get_current_job() -> Optional[CurrentJob]:
    return _current_job


def sync_job_state_to_appstate() -> None:
    """Point AppState.job at the current job (shared by reference) for WS broadcasts."""
    if _state is not None:
        _state.job = _current_job
