from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()

# Serial connection
SERIAL_PORT: str = os.getenv("SERIAL_PORT", "/dev/ttyUSB0")
BAUD_RATE: int = int(os.getenv("BAUD_RATE", "115200"))

# How the controller reaches the motion board:
#   "serial" = Arduino Uno / GRBL over USB (SERIAL_PORT, BAUD_RATE) — the Pi setup
#   "tcp"    = ESP32 / FluidNC over Wi-Fi (FLUIDNC_HOST, FLUIDNC_PORT) — the tablet setup
CONTROLLER_LINK: str = os.getenv("CONTROLLER_LINK", "serial").strip().lower()
FLUIDNC_HOST: str = os.getenv("FLUIDNC_HOST", "mudprinter.local")
FLUIDNC_PORT: int = int(os.getenv("FLUIDNC_PORT", "23"))

# Homing (ESP32 / FluidNC with limit switches). When on, a building job homes
# ($H: X to its switch, then each Y motor to its own switch, which squares the
# gantry) before its first lift and again before every following lift, and the
# homed corner becomes the print origin (work X0 Y0 = machine 0,0). The Uno has
# no limit switches, so this defaults on only for the ESP32 link.
HOME_EACH_LIFT: bool = os.getenv(
    "HOME_EACH_LIFT", "1" if CONTROLLER_LINK == "tcp" else "0").strip().lower() in ("1", "true", "yes", "on")
HOME_COMMAND: str = "$H"
HOMING_FEED_SCALER: float = 3.0   # live-set before $H: slow re-approach search = pulloff x this (see esp32-fluidnc/config.yaml)
HOMING_PULLOFF_MM: float = 15.0   # live-set before $H on X, Y1, Y2: back-off past the switch (6 gave ALARM:8)

# Jog configuration
#
# JOG_SPEED_MM_MIN is the DEFAULT jog speed at startup. The operator can
# adjust the live speed from the UI; the server clamps it against
# JOG_SPEED_MAX_MM_MIN (the hard ceiling) and the jog loop re-reads the
# current speed each iteration so a slider change takes effect within one
# step. A JOG_SPEED_MM_MIN of 0 disables jogging. The UI shows jog speed in
# in/s; GRBL always receives mm/min.
_jog_speed_raw = float(os.getenv("JOG_SPEED_MM_MIN", "0"))
JOG_SPEED_MM_MIN: float | None = _jog_speed_raw if _jog_speed_raw > 0 else None

# Sixteenth-pass physical test (2026-10-26): below 0.25 in/s the XY
# gantry stalls under load — the planner commands motion but the
# steppers skip or refuse to break static friction. 0.25 in/s is the
# empirical floor for RELIABLE motion. The UI slider minimum, the
# `set_jog_speed` WS handler, and the persisted-value loader all
# clamp against this floor. 0.25 in/s = 381 mm/min.
JOG_SPEED_FLOOR_MM_MIN: float = 0.25 * 25.4 * 60.0

# Hard ceiling for the UI jog-speed slider. Defaults to the configured
# default when unset, so the slider has no travel until the operator
# explicitly raises the ceiling in .env. See
# `arduino-grbl/steps-per-mm-calculation.md` for the drivetrain-safe speed
# derivation.
_jog_speed_max_raw = float(os.getenv("JOG_SPEED_MAX_MM_MIN", "0"))
if _jog_speed_max_raw > 0:
    JOG_SPEED_MAX_MM_MIN: float | None = _jog_speed_max_raw
elif JOG_SPEED_MM_MIN is not None:
    JOG_SPEED_MAX_MM_MIN = JOG_SPEED_MM_MIN
else:
    JOG_SPEED_MAX_MM_MIN = None

# How often (seconds) the backend polls the jog heartbeat / stop flag inside
# a single-shot jog session. This is NOT a command-send interval; the loop
# sends ONE $J= at jog_start and ONE 0x85 at jog_stop, no steps in between.
JOG_SEND_INTERVAL_S: float = float(os.getenv("JOG_SEND_INTERVAL_S", "0.05"))

# Backend stops sending jog commands if no heartbeat received within this interval.
JOG_TIMEOUT_S: float = float(os.getenv("JOG_TIMEOUT_S", "0.3"))

# Single-shot jog distance (inches). On jog_start the server sends ONE
# $J=G21 G91 <axis><distance> F<speed>; GRBL stops naturally at the end of
# the move. Release / heartbeat timeout / UI STOP sends GRBL's 0x85 jog-cancel
# real-time byte, which decelerates immediately. The operator releases and
# re-presses to continue beyond this distance; it is deliberately NOT the
# machine envelope — GRBL soft/hard limits are disabled on this printer and
# we don't want a single jog line to reach a mechanical end-stop.
JOG_SINGLE_DISTANCE_IN: float = float(os.getenv("JOG_SINGLE_DISTANCE_IN", "10.0"))

# GRBL status poll interval in seconds (0.2 = 5 Hz)
STATUS_POLL_INTERVAL_S: float = float(os.getenv("STATUS_POLL_INTERVAL_S", "0.2"))

# Time to wait between serial reconnect attempts
RECONNECT_INTERVAL_S: float = 5.0

# Timeout waiting for GRBL to acknowledge a normal command
COMMAND_TIMEOUT_S: float = 10.0

# Job lines, lift drains and positioning moves wait for GRBL's `ok` WITHOUT a
# fixed time limit (GRBL withholds `ok` while its planner buffer is full or a
# feed hold is active — minutes on this machine). They fail only when GRBL
# stops answering status polls for this long (unresponsive / link dead).
# Tablet (tcp): no status report for this long = ESP32 gone (2026-12-11).
LINK_TIMEOUT_S: float = float(os.getenv("LINK_TIMEOUT_S", "2.5"))
GRBL_UNRESPONSIVE_S: float = float(os.getenv("GRBL_UNRESPONSIVE_S", "5.0"))

# This controller's MACHINE PROFILE (the physical printer): a local JSON file,
# edited in the UI (Machine / Printer settings). Independent of any Designer
# project — .mudjob files only report what they were prepared for.
MACHINE_PROFILE_PATH: Path = Path(os.getenv("MACHINE_PROFILE_PATH", "machine_profile.json"))

# Operator-adjustable Z manual-mode PWM duty, persisted across restarts.
# `.env` Z_PWM_DUTY is the FACTORY default; the file is the live value.
Z_SETTING_PATH: Path = Path(os.getenv("Z_SETTING_PATH", "z_setting.json"))

# Time-based Z calibration (sixteenth pass). Measured UP / DOWN speeds in
# inches per second at a specific PWM duty. Auto-Z advancement refuses to
# command motion when the stored duty does not match the current ZController
# duty (speed does not scale linearly with PWM).
Z_CALIBRATION_PATH: Path = Path(os.getenv("Z_CALIBRATION_PATH", "z_calibration.json"))

# Auto-Z mode (sixteenth pass). "manual" is the only mode that commands no
# Z motion automatically; it is the DEFAULT and the only safe mode until the
# operator has calibrated and established the Z origin. "auto_confirm" pauses
# at every layer transition for operator confirmation; "auto" moves without
# intervention. See app/jobs/auto_z.py.
Z_MODE_PATH: Path = Path(os.getenv("Z_MODE_PATH", "z_mode.json"))

# Job storage directory (relative to pi-interface/ when running locally)
JOBS_DIR: Path = Path(os.getenv("JOBS_DIR", "jobs"))

# Web server
HOST: str = os.getenv("HOST", "0.0.0.0")
PORT: int = int(os.getenv("PORT", "8000"))

# ------------------------------------------------------------------ #
# Raspberry Pi hardware (GPIO pins: app/hardware/pins.py — never here)  #
# ------------------------------------------------------------------ #

# none = no GPIO (Mac development; remote absent, no Z) | mock = in-memory
# pins (tests / UI exercise) | gpio = the Raspberry Pi (gpiozero → lgpio).
HARDWARE_BACKEND: str = os.getenv("HARDWARE_BACKEND", "none")

# Remote inputs are sampled at this interval and debounced: a level must be
# stable this long before it counts (relay contacts bounce a few ms).
REMOTE_POLL_INTERVAL_S: float = float(os.getenv("REMOTE_POLL_INTERVAL_S", "0.01"))
REMOTE_DEBOUNCE_S: float = float(os.getenv("REMOTE_DEBOUNCE_S", "0.05"))

# Manual Z (MD13S). FIXED duty 0–1 for every manual Z move (no operator speed
# control). 0 = manual Z DISABLED — set it only during commissioning, after the
# default-STOP check (docs/acceptance-test.md). Never a position estimate.
Z_PWM_DUTY: float = float(os.getenv("Z_PWM_DUTY", "0"))
# Software PWM frequency (lgpio). MD13S accepts up to 20 kHz.
Z_PWM_FREQUENCY_HZ: float = float(os.getenv("Z_PWM_FREQUENCY_HZ", "1000"))
# Swap if Z UP moves the actuator down (set at commissioning).
Z_DIR_INVERT: bool = os.getenv("Z_DIR_INVERT", "false").strip().lower() in ("1", "true", "yes")
# Dead-man: a held Z request (UI heartbeat / remote contact) must be refreshed
# within this time or Z stops.
Z_TIMEOUT_S: float = float(os.getenv("Z_TIMEOUT_S", "0.3"))
# Any single continuous Z run stops after this long (release and press again).
Z_MAX_RUN_S: float = float(os.getenv("Z_MAX_RUN_S", "30"))

# Rolling console buffer size
CONSOLE_MAX_LINES: int = 100
