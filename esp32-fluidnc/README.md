# esp32-fluidnc — the control box's motion controller (PROPOSED)

One ESP32 DevKit V1 running stock FluidNC v4.1.1 plus one added file,
`firmware/MudZ.cpp`, replaces both the Arduino Uno (GRBL, X/Y) and the
Raspberry Pi's GPIO work (Z, remote). The tablet (later) and the Mac talk to it
over Wi-Fi.

- `config.yaml`: pins, steps/mm, speeds, homing (Y1/Y2 auto-square), limits,
  REMOTE STOP as feed hold, and the `mud_z:` section. Values copied from the
  Uno's GRBL settings are marked; ASSUMED values must be checked on the bench.
- `firmware/MudZ.cpp`: Z through the MD13S, open-loop and time-based, with the
  same dead-man rules as `pi-interface/app/hardware/z.py`.
- `.github/workflows/esp32-firmware.yml` builds a ready-to-flash image on
  GitHub (this repo's Actions tab) with `config.yaml` already inside.

Nothing here has run on hardware yet. Gate: the DM556T 3.3 V current check.
