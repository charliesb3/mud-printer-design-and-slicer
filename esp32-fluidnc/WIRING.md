# Control box wiring: ESP32 / FluidNC (every device, every connection)

Written 2026-12-07 for installing the ESP32 in the control box. It replaces the
Raspberry Pi + Arduino Uno wiring in `../CONTROL_BOX_HARDWARE.md` for this branch
(`controller/esp32-fluidnc`); everything that is not part of the swap (AC side, PSUs,
drivers, Z actuator, remote) comes from that record.

The wiring map (picture): [`wiring-map.svg`](wiring-map.svg) (PNG copy: [`wiring-map.png`](wiring-map.png)).
The pins here match [`config.yaml`](config.yaml); if one changes, change both.

Labels: **Confirmed** = seen or measured on the hardware · **Proposed** = the plan, not yet
built · **Assumed** = believed true, check before trusting it · **Unknown** = nobody knows yet.
**Update 2026-12-08:** Charlie wired the box, powered it up and runs it from the tablet.
The power side below (sections 10–14) is now his as-built description. Rows still marked
Proposed have not been checked one by one; the bench checks at the end still apply before printing.

## Wire colors

| Color | Used for |
|---|---|
| Red | DC + (48 V, 12 V, 5 V). Label the 48 V reds "48V". |
| Black | DC − on the 48 V and 12 V side (PSU V− to the thing it powers). The 5 V side − is drawn **green** (ground), because that is where it acts as the signal ground (Charlie, 2026-12-08). |
| Green | Signal ground: the ground bus, every PUL− / DIR−, switch COMs, remote COM, MD13S logic GND, ESP32 GND. Also protective earth (green/yellow where the existing wiring has it). |
| Black (thick) | AC line / hot (120 VAC) |
| White (thick) | AC neutral |
| Blue | Step (PUL+) signals |
| Purple | Direction (DIR+) signals |
| Yellow | Limit switch signals |
| Orange | Remote (Kaleinavi) signals |
| Brown | Z signals to the MD13S (PWM, DIR) |
| Grey | Motor coil wires (keep each motor's existing colors; grey on the map only) |

Colors are a convention for new wires. Existing wiring that already works keeps its colors.

## Ground rules (read before wiring)

- **Signal ground bus.** One terminal strip (Proposed; the Pi build already had a
  "signal-ground bus", reuse it). ESP32 GND, all six DM556T PUL− / DIR−, the three limit
  switch COMs, the Kaleinavi COM, the MD13S logic GND and the 12→5 V buck's output − all land here.
- **Do not tie the signal ground bus to the 48 V V−.** The DM556T signal inputs are
  opto-isolated from its motor power; keep it that way.
- As built (Charlie, 2026-12-08) the box has three DIN rails of terminal blocks, each grouped
  in strips: a **120 V rail** (L strip, N strip, PE strip, with separators), a **12 V rail**
  (+ strip, − strip) and a **5 V rail** (+ strip, GND strip; the ESP32 is mounted on the same
  DIN rail). Every wire of one kind leaves its own strip. The 5 V rail has 3 + and 4 − terminals; the extra
  − is a tie that closes the ground loop back into the rest of the DC ground. On the map every
  ground is a green "GND" label instead of a drawn wire.
- The 12 V PSU V−, the buck and the MD13S share a ground through the buck and the MD13S
  (non-isolated parts). That is normal.
- Protective earth: every PSU's PE / ⏚ terminal and the metal enclosure to the incoming earth
  (existing; bonding is **Unknown**, listed in `CONTROL_BOX_HARDWARE.md` as VERIFY).
- **Never put 12 V or 48 V on any ESP32 pin.** Every ESP32 pin is 3.3 V logic.

---

## Devices

### 1. ESP32 DevKit V1 (on its screw breakout board)

**Confirmed:** ESP32-D0WD-V3, 4 MB, CP2102 USB, flashed with FluidNC v4.1.1 + MudZ, on
Dirtworks. Pin positions below are for the common 30-pin DOIT DevKit V1 (USB at the bottom);
**check the silkscreen on your board** before trusting a position. On this board GPIO16 and
GPIO17 are printed **RX2** and **TX2**.

Left row (top to bottom):

| Pin (print) | GPIO | Goes to | Wire | Status |
|---|---|---|---|---|
| EN | — | nothing (reset button) | — | |
| VP, VN, D34, D35 | 36, 39, 34, 35 | nothing (spare, input only, no pull-ups) | — | |
| D32 | 32 | Kaleinavi CH3 NO (Z DOWN) through ~1 kΩ | orange | Proposed |
| D33 | 33 | Kaleinavi CH4 NO (pump, reserved; not configured) through ~1 kΩ | orange | Proposed, optional |
| D25 | 25 | MD13S DIR | brown | Proposed |
| D26 | 26 | Kaleinavi CH1 NO (REMOTE STOP = feed hold) through ~1 kΩ | orange | Proposed |
| D27 | 27 | Kaleinavi CH2 NO (Z UP) through ~1 kΩ | orange | Proposed |
| D14 | 14 | Y1 limit switch NC | yellow | Proposed |
| D12 | 12 | nothing (boot pin, avoid) | — | |
| D13 | 13 | X limit switch NC | yellow | Proposed |
| GND | — | 5 V DIN rail − (the GND pin next to VIN) | green | Confirmed (Charlie, 2026-12-08) |
| VIN | — | **5 V DIN rail + (from the buck)** (ESP32 power; 5 V only, never 12 V) | red | Charlie, 2026-12-07 (changed from USB power) |

Right row (top to bottom):

| Pin (print) | GPIO | Goes to | Wire | Status |
|---|---|---|---|---|
| D23 | 23 | MD13S PWM (10 kΩ pull-down to GND at the MD13S) | brown | Proposed |
| D22 | 22 | Y2 driver DIR+ | purple | Proposed |
| TX0, RX0 | 1, 3 | nothing (USB serial) | — | |
| D21 | 21 | Y2 driver PUL+ | blue | Proposed |
| D19 | 19 | Y1 driver DIR+ | purple | Proposed |
| D18 | 18 | Y1 driver PUL+ | blue | Proposed |
| D5 | 5 | Kaleinavi CH5 NO (no function yet) through ~1 kΩ | orange | Proposed (Charlie: wire it now) |
| TX2 | 17 | X driver DIR+ | purple | Proposed |
| RX2 | 16 | X driver PUL+ | blue | Proposed |
| D4 | 4 | Y2 limit switch NC | yellow | Proposed |
| D2 | 2 | nothing (boot pin, on-board LED) | — | |
| D15 | 15 | Kaleinavi CH6 NO (no function yet) through ~1 kΩ | orange | Proposed (Charlie: wire it now) |
| GND | — | signal ground bus (second GND, optional) | green | Proposed |
| 3V3 | — | nothing: it is an output; never put 5 V on it, and do not power anything from it | — | |

**Power: through the VIN pin** (Charlie, 2026-12-07, later the same evening: wired in, not the USB
lead). Buck OUT+ (5 V) → VIN, red; buck OUT− → the ESP32 GND pin next to VIN and the ground bus.
The buck's old USB lead is not used. VIN and the USB port feed the same on-board 3.3 V regulator,
so the board runs the same either way. Three cautions:
1. **5 V only on VIN.** Never 5 V on the 3V3 pin (it is an output and skips the regulator), and
   never 12 V anywhere on the board.
2. **Never power it from VIN and USB at once.** To re-flash or read a boot log with the Mac,
   switch the box off (or pull the VIN wire) first; on some copies of this board the buck could
   push power back into the Mac's USB port. Normal updates go over Wi-Fi from the tablet and
   need no cable.
3. Check the polarity at the buck with the meter before the first connection.

Current draw about 0.25 A peak (Wi-Fi) is **Assumed** (typical for this module), well inside the
buck that ran a Pi 4. Keep the antenna end of the
board (away from the USB) clear of metal if you can.

### 2. X stepper driver (DM556T)

**Confirmed:** DM556T. Terminal names are the driver's own.

| Terminal | Goes to | Wire | Status |
|---|---|---|---|
| PUL+ | ESP32 RX2 (GPIO16) | blue | Proposed |
| PUL− | signal ground bus | green | Proposed |
| DIR+ | ESP32 TX2 (GPIO17) | purple | Proposed |
| DIR− | signal ground bus | green | Proposed |
| ENA+, ENA− | nothing (driver always enabled, as on the Uno) | — | Confirmed (Uno setup) |
| +V (DC+) | 48 V PSU A, its own V+ terminal | red, "48V" | Confirmed (Charlie, 2026-12-08) |
| GND (DC−) | 48 V PSU A, its own V− terminal | black | Confirmed (Charlie, 2026-12-08) |
| A+, A−, B+, B− | X motor coils | existing colors | existing, unchanged |
| DIP switches | leave as they are (steps/mm 25.921 depends on them) | — | setting **Unknown**, do not touch |

**Confirmed** 2026-12-07: ESP32 3.3 V drives ~25 mA through a PUL+ input (needle meter,
3V3 pin through PUL+/PUL−; the DM556T needs ≥ 7 mA), so no 5 V shifter is needed.

### 3. Y1 stepper driver (DM556T)

| Terminal | Goes to | Wire | Status |
|---|---|---|---|
| PUL+ | ESP32 D18 (GPIO18) | blue | Proposed |
| PUL− | signal ground bus | green | Proposed |
| DIR+ | ESP32 D19 (GPIO19) | purple | Proposed |
| DIR− | signal ground bus | green | Proposed |
| ENA+, ENA− | nothing | — | |
| +V / GND | 48 V PSU A (its second V+ / V− pair) | red "48V" / black | Confirmed (Charlie, 2026-12-08) |
| A+, A−, B+, B− | Y1 motor | existing colors | existing |

### 4. Y2 stepper driver (DM556T)

| Terminal | Goes to | Wire | Status |
|---|---|---|---|
| PUL+ | ESP32 D21 (GPIO21) | blue | Proposed |
| PUL− | signal ground bus | green | Proposed |
| DIR+ | ESP32 D22 (GPIO22) | purple | Proposed |
| DIR− | signal ground bus | green | Proposed |
| ENA+, ENA− | nothing | — | |
| +V / GND | 48 V PSU B | red "48V" / black | Confirmed (Charlie, 2026-12-08) |
| A+, A−, B+, B− | Y2 motor | existing colors | existing |

**This is the one real wiring change from the Uno:** on the Uno, Y1 and Y2 shared one PUL
and one DIR wire (Confirmed 2026-10-20). Now each Y driver has its own two wires, so each
side can stop on its own switch and square the gantry. If Y2 turns the wrong way relative
to Y1, the fix is in software (`direction_pin: gpio.22:low` in config.yaml), not wiring.

### 5. Motors X, Y1, Y2

Existing steppers, coils to their drivers' A+/A−/B+/B− exactly as now. Unchanged.

### 6. Limit switches (X, Y1, Y2)

**Confirmed** (Charlie): three switches, normally-closed use, mounted at the origin end
(X− and Y−), one on each Y side. **Assumed:** standard 3-terminal microswitches (C / NO / NC).

| Switch | C (common) | NC | NO | Status |
|---|---|---|---|---|
| X limit | signal ground bus (green) | ESP32 D13 (yellow) | nothing | Proposed |
| Y1 limit | signal ground bus (green) | ESP32 D14 (yellow) | nothing | Proposed |
| Y2 limit | signal ground bus (green) | ESP32 D4 (yellow) | nothing | Proposed |

How it reads: switch at rest = closed = pin pulled to ground = OK. Switch pressed **or a
broken wire** = open = pin goes high = limit alarm. That is why the board shows a limit
alarm until all three are wired.

The two Y switches must sit at the same Y position (that's what "square" means); adjust one
with a feeler or tape, then re-home.

### 7. Cytron MD13S (Z motor driver)

**Confirmed:** MD13S, in the box, driven by the Pi before.

| Terminal | Goes to | Wire | Status |
|---|---|---|---|
| PWM | ESP32 D23 (GPIO23) | brown | Proposed |
| DIR | ESP32 D25 (GPIO25) | brown | Proposed |
| GND (logic; Charlie's lead may read "ND") | **signal ground bus** (it went to Pi ground, pin 9, before) | green | Proposed; check with a meter: power off, continuity mode, this wire beeps to VB− |
| 5V (control header; Charlie's lead may read "NC") | **nothing, do not connect**: insulate or cap the loose end | — | Confirmed (record); it should not beep to VB− |
| PWM to GND | 10 kΩ resistor (pull-down: keeps Z stopped whenever the ESP32 is not driving PWM) | — | **Fitted** (Charlie, 2026-12-08); check: ESP32 unpowered, 12 V on, PWM < 0.5 V |
| VB+ (power +) | 12 V DIN rail + | red | existing |
| VB− (power −) | 12 V DIN rail − | black | Confirmed (Charlie, 2026-12-08) |
| MA, MB | Z actuator's two wires | existing | existing (swap them, or add `:low` to the DIR pin in config.yaml, if UP and DOWN are reversed) |

### 8. Z linear actuator

ECO-WORTHY 12 V, 18 in stroke, two wires to MD13S MA / MB. Unchanged. Internal end stops only.

### 9. Kaleinavi 6-channel RF receiver (remote)

**Confirmed:** in the box, 12 V powered, dry relay contacts, ~1 kΩ series resistors on the
inputs (Pi build). Same wiring idea, just moved from Pi pins to ESP32 pins.

| Terminal | Goes to | Wire | Status |
|---|---|---|---|
| +12 V | 12 V DIN rail + | red | existing |
| GND (power) | 12 V DIN rail − | black | Confirmed (Charlie, 2026-12-08) |
| CH1 NO | ~1 kΩ → ESP32 D26 (REMOTE STOP / feed hold) | orange | Proposed |
| CH2 NO | ~1 kΩ → ESP32 D27 (Z UP, hold to move) | orange | Proposed |
| CH3 NO | ~1 kΩ → ESP32 D32 (Z DOWN, hold to move) | orange | Proposed |
| CH4 NO | ~1 kΩ → ESP32 D33 (pump, reserved) | orange | Proposed, optional |
| CH5 NO | ~1 kΩ → ESP32 D5 (no function yet) | orange | Proposed |
| CH6 NO | ~1 kΩ → ESP32 D15 (no function yet) | orange | Proposed |
| CH1 COM … CH6 COM (one per channel) | ground (each one) | green | Confirmed wired (Charlie, 2026-12-08) |
| NC contacts | nothing | — | |

CH5 and CH6 (Charlie, 2026-12-07: wire all six now so later functions are software only).
D5 and D15 are boot-strapping pins, but in a harmless way: pulled low at power-on they only
change SDIO timing (D5) or silence the boot messages (D15), and the contacts are open at
power-on anyway, so the ESP32's own pull-ups hold them at their normal level. No extra parts.
(Alternative if ever needed: D34 / D35, which are input-only and need a 10 kΩ pull-up to 3V3 each.)

Before connecting to the ESP32, check with the meter that every COM/NO is genuinely
potential-free (no 12 V on it): it was a VERIFY item for the Pi too. Z UP / Z DOWN channels
must be set to momentary on the receiver.

### 10. DC-DC buck (12–24 V in, 5 V out) and the 5 V DIN rail

**Confirmed (Charlie, 2026-12-08):** the buck takes + and − from the 12 V DIN rail and feeds the
5 V DIN rail. The 5 V rail feeds the ESP32 (VIN and GND) and a USB-C lead that charges the
tablet, plus one extra − terminal that ties into the ground loop (3 + and 4 − terminals in all).
The buck's old USB lead is no longer used.

| Terminal | Goes to | Wire | Status |
|---|---|---|---|
| IN + | 12 V DIN rail + | red | existing |
| IN − | 12 V DIN rail − | black | Confirmed (Charlie, 2026-12-08) |
| OUT + (5 V) | 5 V DIN rail + | red | Confirmed |
| OUT − | 5 V DIN rail − | green | Confirmed |
| 5 V rail + / − | ESP32 VIN / ESP32 GND (next to VIN) | red / green | Confirmed |
| 5 V rail + / − | USB-C lead → tablet charging | red / green | Confirmed |
| 5 V rail − (4th) | ground loop tie to the rest of the DC ground | green | Confirmed |

Check the output is 5.0–5.2 V with the meter **before** connecting the ESP32.

### 11. 12 V PSU

**Confirmed:** one 12 V PSU. Rating **Unknown**. Its AC comes from the **input** side of the
main switch (see 14), so the main switch / STOP does not turn it off.

| Terminal | Goes to | Wire | Status |
|---|---|---|---|
| L | electronics switch (on the 120 V line) → 5 A slow-blow fuse → main switch **L in** screw | thick black | Confirmed (Charlie, 2026-12-08); fuse rating is the design value |
| N | main switch **N in** screw (unswitched) | thick white | Confirmed (Charlie, 2026-12-08) |
| ⏚ (PE) | 120 V DIN rail PE block | green | Confirmed |
| V+ | 12 V DIN rail + → receiver +12 V, MD13S VB+, buck IN +, fan + | red | Confirmed |
| V− | 12 V DIN rail − → receiver −, MD13S VB−, buck IN −, fan − | black | Confirmed |

### 12. 48 V PSUs (two)

**Confirmed (Charlie, 2026-12-08):** PSU A feeds X and Y1, PSU B feeds Y2, so the two Y motors
draw from different supplies when they square together. Each driver has its own V+ / V− pair
straight from the PSU terminals (no splices).

| Terminal | Goes to | Wire | Status |
|---|---|---|---|
| L, N, ⏚ | 120 V DIN rail L, N, PE blocks (after the main switch) | thick black, thick white, green | Confirmed (Charlie, 2026-12-08) |
| PSU A V+ / V− (pair 1) | X driver +V / GND | red "48V" / black | Confirmed |
| PSU A V+ / V− (pair 2) | Y1 driver +V / GND | red "48V" / black | Confirmed |
| PSU B V+ / V− | Y2 driver +V / GND | red "48V" / black | Confirmed |

### 13. Enclosure fan

**Confirmed (Charlie, 2026-12-08, just added):** one 12 V fan to cool the PSUs and drivers.

| Terminal | Goes to | Wire | Status |
|---|---|---|---|
| + | 12 V DIN rail + strip | red | Confirmed |
| − | 12 V DIN rail − strip | black | Confirmed |

### 14. AC inlet, main switch / STOP, electronics switch, fuses and the 120 V DIN rail

As built (Charlie, 2026-12-08), replacing the older description:

- **AC inlet (plug):** PE goes straight to the PE blocks on the 120 V DIN rail. L and N go to the
  main switch inputs.
- **Main power switch:** one unit with ON and OFF buttons; OFF has a large plastic lever
  (mushroom-style) that pushes it. Charlie believes it switches **both L and N** (**Assumed**).
  Its outputs go to the L and N strips of the 120 V DIN rail, with a **fuse** on the way
  (Charlie, 2026-12-08; drawn in L, which conductor is **Assumed**). Design rating:
  **15 A slow-blow (time-delay)**, see "Fuse sizes" below.
- **120 V DIN rail:** three strips of terminal blocks (L, N, PE) with separators; every line
  wire leaves the L strip, every neutral the N strip, every earth the PE strip. L and N each feed 48 V PSU A and 48 V
  PSU B. PE has five connections: the plug, the 12 V PSU, 48 V PSU A, 48 V PSU B and the metal
  box frame.
- **12 V branch:** from the main switch **input** screws, L goes through a separate **electronics switch** (it switches 120 V; it only feeds the 12 V PSU),
  then a fuse (design rating **5 A slow-blow**), to the 12 V PSU; N goes straight to the 12 V PSU. This lets
  the electronics run with the 48 V supplies off.

**Safety consequence (raised and decided 2026-12-08: Charlie keeps it as wired; the big STOP is for serious mechanical failure, and the 12 V side staying on is wanted so the ESP32 can be worked on with the 48 V off):** the main switch / STOP does
**not** turn off the 12 V side, so the ESP32, the receiver and the MD13S / Z actuator stay
powered after STOP. Only the steppers lose power. The two ways out: move the 12 V tap to the
output side of the main switch (keeping the electronics switch), or keep it and
treat STOP as motors-only, with Z stopped by the remote STOP / software.

### Fuse sizes (design values, Charlie 2026-12-08: "make it part of the permanent design")

Fuses protect the **wire** first, so the rating must not exceed what the thinnest wire after the
fuse can carry, and must sit above the normal draw of what it feeds. Use **slow-blow (time-delay)**
fuses on both: PSU switch-on inrush blows fast fuses.

| Fuse | Rating | Why | Condition to check |
|---|---|---|---|
| Main (after the main switch, feeds both 48 V PSUs) | **15 A slow-blow** | Matches a 15 A wall circuit and 14 AWG wire; the two 48 V PSUs together draw well under it in normal running | Wire from the fuse to the rail and PSUs is **14 AWG or thicker**; if any of it is 16 AWG use **10 A**. The two PSUs' nameplate input currents ("AC input … A") added together should be below the rating. |
| 12 V branch (after the electronics switch) | **5 A slow-blow** | The 12 V PSU draws ~1–2 A from the wall even with the actuator running; 5 A rides through inrush and still protects 18 AWG | Wire on this branch is **18 AWG or thicker**; the 12 V PSU's nameplate input current is below 5 A. |

Status: **Proposed** design values; the PSU wattages and the wire gauges are **Unknown**, so read the
three PSU nameplates and the wire markings once and note them here.

### 15. Galaxy Tab Active3 (host) and the Mac

No wires. Both reach the ESP32 over Wi-Fi (Dirtworks on the bench, the ESP32's own
"FluidNC" network or the tablet's hotspot off-grid). The tablet charges from the USB-C lead on the 5 V DIN rail (Charlie, 2026-12-08).

### Removed from the box

Raspberry Pi 4, Arduino Uno and the 7" DSI touchscreen (and the Pi–Uno USB cable) come
out. The ~1 kΩ remote resistors, the signal ground bus, the buck and the MD13S stay.

---

## Bench checks, in order (48 V off until step 5)

1. Buck output reads 5.0–5.2 V, + on OUT+, with nothing connected. Then connect OUT+ → VIN and OUT− → GND.
2. ESP32 boots (tablet finds it). Limit alarm is expected until step 3.
3. Limit switches wired: Unlock clears the alarm; pressing each switch by hand gives a limit
   alarm. Proves each switch is on its own pin.
4. Remote: hold Z UP / Z DOWN with the actuator **disconnected** and the meter on MD13S
   PWM (≥ 3 V while held, < 0.5 V when released and while the ESP32 reboots). Then reconnect
   the actuator and check direction. REMOTE STOP holds a jog.
5. 48 V on, hand on the E-stop: jog each axis 10 mm slowly; check direction and distance.
   Y1 and Y2 must move together without fighting.
6. Home & square: X goes to its switch, then each Y side stops on its own switch.
7. 50 back-and-forth moves, then check it returns to the same mark (no lost steps at 3.3 V).
8. Measure the travel (Use current in the tablet's "Machine size and limits") and save.
