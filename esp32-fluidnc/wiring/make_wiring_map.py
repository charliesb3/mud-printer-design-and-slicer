"""Draw the control box wiring map (esp32-fluidnc/wiring-map.svg).

Every box is a device; labelled ports sit on its edges; wires are colored by
WIRING.md's legend. Edit the tables here, then run:
    python3 esp32-fluidnc/wiring/make_wiring_map.py
WIRING.md is the authoritative list; this picture must agree with it.
"""
from pathlib import Path
from xml.sax.saxutils import escape

W, H = 2520, 1800
OUT = Path(__file__).resolve().parents[1] / "wiring-map.svg"

C = {  # wire colors (WIRING.md legend)
    "dc+": "#d62728", "dc-": "#222222", "gnd": "#1e9e3a", "pe": "#1e9e3a",
    "acL": "#111111", "acN": "#bbbbbb", "step": "#1f63d6", "dir": "#8a3fc4",
    "lim": "#e0b000", "rem": "#ff7f0e", "z": "#8c564b", "coil": "#888888",
}
WIDTH = {"acL": 6, "acN": 6, "pe": 4, "dc+": 3.5, "dc-": 3.5, "coil": 2.5}

parts: list[str] = []
P: dict[str, tuple[float, float]] = {}


def text(x, y, s, size=13, anchor="start", weight="normal", fill="#111", italic=False):
    st = ' font-style="italic"' if italic else ""
    parts.append(f'<text x="{x}" y="{y}" font-size="{size}" text-anchor="{anchor}" '
                 f'font-weight="{weight}" fill="{fill}"{st}>{escape(s)}</text>')


def box(key, x, y, w, h, title, sub="", left=(), right=(), top=(), bottom=(), fill="#f7f7f2",
        pitch=30, first=None, status=""):
    """Ports: lists of (name, label). Names become P[f"{key}.{name}"]."""
    parts.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="8" fill="{fill}" '
                 f'stroke="#333" stroke-width="2"/>')
    text(x + w / 2, y + 22, title, 16, "middle", "bold")
    if sub:
        text(x + w / 2, y + 40, sub, 12, "middle", fill="#555")
    if status:
        text(x + w / 2, y + h - 8, status, 11, "middle", fill="#a33", italic=True)
    f = first if first is not None else (y + 62)
    for i, (n, lab) in enumerate(left):
        py = f + i * pitch
        P[f"{key}.{n}"] = (x, py)
        parts.append(f'<circle cx="{x}" cy="{py}" r="4" fill="#333"/>')
        text(x + 8, py + 4, lab, 12)
    for i, (n, lab) in enumerate(right):
        py = f + i * pitch
        P[f"{key}.{n}"] = (x + w, py)
        parts.append(f'<circle cx="{x + w}" cy="{py}" r="4" fill="#333"/>')
        text(x + w - 8, py + 4, lab, 12, "end")
    for i, (n, lab) in enumerate(top):
        px = x + (i + 1) * w / (len(top) + 1)
        P[f"{key}.{n}"] = (px, y)
        parts.append(f'<circle cx="{px}" cy="{y}" r="4" fill="#333"/>')
        text(px, y + 58, lab, 12, "middle")
    for i, (n, lab) in enumerate(bottom):
        px = x + (i + 1) * w / (len(bottom) + 1)
        P[f"{key}.{n}"] = (px, y + h)
        parts.append(f'<circle cx="{px}" cy="{y + h}" r="4" fill="#333"/>')
        text(px, y + h - 10, lab, 12, "middle")


def wire(kind, a, b, via=(), label=None, dash=False, lpos=0.5):
    """Orthogonal wire from port a to port b through waypoints. `via` items:
    ('x', X) = go horizontally to X; ('y', Y) = go vertically to Y."""
    x, y = P[a] if isinstance(a, str) else a
    pts = [(x, y)]
    for axis, v in via:
        x, y = (v, y) if axis == "x" else (x, v)
        pts.append((x, y))
    bx, by = P[b] if isinstance(b, str) else b
    if pts[-1][0] != bx and pts[-1][1] != by:
        pts.append((pts[-1][0], by))
    pts.append((bx, by))
    d = " ".join(f"{px:.1f},{py:.1f}" for px, py in pts)
    da = ' stroke-dasharray="10,6"' if dash else ""
    w = WIDTH.get(kind, 2.5)
    if kind == "acN":   # white wire: draw a dark outline so it shows
        parts.append(f'<polyline points="{d}" fill="none" stroke="#555" stroke-width="{w + 2}"/>')
        parts.append(f'<polyline points="{d}" fill="none" stroke="#ffffff" stroke-width="{w}"{da}/>')
    else:
        parts.append(f'<polyline points="{d}" fill="none" stroke="{C[kind]}" stroke-width="{w}" '
                     f'stroke-linejoin="round"{da}/>')
    if label:
        # label on the longest segment
        segs = list(zip(pts, pts[1:]))
        (x1, y1), (x2, y2) = max(segs, key=lambda s: abs(s[0][0] - s[1][0]) + abs(s[0][1] - s[1][1]))
        lx, ly = x1 + (x2 - x1) * lpos, y1 + (y2 - y1) * lpos
        tw = 7 * len(label) + 8
        parts.append(f'<rect x="{lx - tw / 2}" y="{ly - 10}" width="{tw}" height="18" rx="3" '
                     f'fill="#fff" stroke="{C[kind] if kind != "acN" else "#555"}" stroke-width="1"/>')
        text(lx, ly + 4, label, 11, "middle", fill="#111")


def dot(p):
    x, y = P[p] if isinstance(p, str) else p
    parts.append(f'<circle cx="{x}" cy="{y}" r="6" fill="#111"/>')


def gnd_tag(p, dx=-40, label="GND BUS"):
    """Short green stub from a port to a ground-bus tag."""
    x, y = P[p]
    ex = x + dx
    parts.append(f'<line x1="{x}" y1="{y}" x2="{ex}" y2="{y}" stroke="{C["gnd"]}" stroke-width="3"/>')
    tw = 70
    rx = ex - tw if dx < 0 else ex
    parts.append(f'<rect x="{rx}" y="{y - 10}" width="{tw}" height="20" rx="10" fill="{C["gnd"]}"/>')
    text(rx + tw / 2, y + 4, label, 11, "middle", "bold", "#fff")


def resistor(x, y, label, vertical=False):
    if vertical:
        parts.append(f'<rect x="{x - 8}" y="{y - 20}" width="16" height="40" fill="#fff" stroke="#333" stroke-width="2"/>')
        text(x + 14, y + 4, label, 11)
    else:
        parts.append(f'<rect x="{x - 20}" y="{y - 8}" width="40" height="16" fill="#fff" stroke="#333" stroke-width="2"/>')
        text(x, y - 12, label, 10, "middle")


# ------------------------------------------------------------------ title + legend
parts.append(f'<rect width="{W}" height="{H}" fill="#ffffff"/>')
text(40, 40, "Mud printer control box: ESP32 / FluidNC wiring map", 26, weight="bold")
text(40, 64, "Proposed wiring (not yet powered as drawn), 2026-12-07. Pins match esp32-fluidnc/config.yaml. "
     "Full per-device lists: esp32-fluidnc/WIRING.md. Wires connect only at black dots and ports.", 14, fill="#444")

# ------------------------------------------------------------------ AC side (top)
TOPY = 100
box("ac", 40, TOPY, 230, 140, "AC inlet + fuses", "120 VAC, existing",
    right=[("L", "L (hot)"), ("N", "N"), ("PE", "PE (earth)")], first=TOPY + 60)
box("es", 360, TOPY, 200, 140, "Mushroom E-STOP", "hardwired, existing",
    left=[("Lin", "in")], right=[("Lout", "out")], first=TOPY + 60,
    status="which conductors: VERIFY")
box("sw", 640, TOPY, 200, 140, "Main switch", "existing",
    left=[("Lin", "in")], right=[("Lout", "out")], first=TOPY + 60)
wire("acL", "ac.L", "es.Lin", label="L")
wire("acL", "es.Lout", "sw.Lin")
ACL_Y, ACN_Y, PE_Y = 258, 273, 288
wire("acL", "sw.Lout", (2460, ACL_Y), via=[("x", 870), ("y", ACL_Y)], label="AC line (hot), after E-stop + switch", lpos=0.3)
wire("acN", "ac.N", (2460, ACN_Y), via=[("x", 300), ("y", ACN_Y)], label="AC neutral", lpos=0.55)
wire("pe", "ac.PE", (2460, PE_Y), via=[("x", 285), ("y", PE_Y)], label="protective earth", lpos=0.45)

# PSUs (second row)
PSUY = 300
psu_left = [("L", "L"), ("N", "N"), ("PE", "PE")]
box("p12", 330, PSUY, 250, 150, "12 V PSU", "existing, rating Unknown",
    top=psu_left, bottom=[("V+", "V+"), ("V-", "V−")])
box("pA", 1800, PSUY, 250, 150, "48 V PSU A", "existing",
    top=psu_left, bottom=[("V+", "V+"), ("V-", "V−")])
box("pB", 2160, PSUY, 250, 150, "48 V PSU B", "existing",
    top=psu_left, bottom=[("V+", "V+"), ("V-", "V−")])
for k in ("p12", "pA", "pB"):
    for n, kind, yy in (("L", "acL", ACL_Y), ("N", "acN", ACN_Y), ("PE", "pe", PE_Y)):
        x, _ = P[f"{k}.{n}"]
        wire(kind, (x, yy), f"{k}.{n}")
        dot((x, yy))


def gnd_up(p, length=40):
    x, y = P[p]
    parts.append(f'<line x1="{x}" y1="{y}" x2="{x}" y2="{y - length}" stroke="{C["gnd"]}" stroke-width="3"/>')
    parts.append(f'<rect x="{x - 35}" y="{y - length - 20}" width="70" height="20" rx="10" fill="{C["gnd"]}"/>')
    text(x, y - length - 6, "GND BUS", 11, "middle", "bold", "#fff")


# ------------------------------------------------------------------ ESP32 (center)
EX, EY, EW = 760, 620, 330
left_pins = [("EN", "EN"), ("VP", "VP"), ("VN", "VN"), ("D34", "D34"), ("D35", "D35"),
             ("D32", "D32  Z DOWN"), ("D33", "D33  CH4 (res.)"), ("D25", "D25  Z DIR"),
             ("D26", "D26  STOP"), ("D27", "D27  Z UP"), ("D14", "D14  Y1 limit"),
             ("D12", "D12"), ("D13", "D13  X limit"), ("GND", "GND"), ("VIN", "VIN  (not used)")]
right_pins = [("D23", "Z PWM  D23"), ("D22", "Y2 DIR  D22"), ("TX0", "TX0"), ("RX0", "RX0"),
              ("D21", "Y2 STEP  D21"), ("D19", "Y1 DIR  D19"), ("D18", "Y1 STEP  D18"),
              ("D5", "CH5 (spare)  D5"), ("TX2", "X DIR  TX2 (17)"), ("RX2", "X STEP  RX2 (16)"),
              ("D4", "Y2 limit  D4"), ("D2", "D2"), ("D15", "CH6 (spare)  D15"), ("GND2", "GND"), ("3V3", "3V3")]
box("esp", EX, EY, EW, 15 * 34 + 90, "ESP32 DevKit V1", "FluidNC v4.1.1 + MudZ · on screw breakout",
    left=left_pins, right=right_pins, bottom=[("USB", "USB port: 5 V in")], pitch=34, first=EY + 70,
    fill="#eef4ff")
text(EX + EW / 2, EY + 58, "USB end at the bottom · check your silkscreen", 11, "middle", fill="#a33", italic=True)
for n in ("EN", "VP", "VN", "D34", "D35", "D12"):
    x, y = P[f"esp.{n}"]; text(x - 8, y + 4, "–", 12, "end", fill="#999")

# ------------------------------------------------------------------ drivers (right)
DX, DW, DH = 1360, 250, 290
drv_left = [("PUL+", "PUL+"), ("PUL-", "PUL−"), ("DIR+", "DIR+"), ("DIR-", "DIR−"),
            ("ENA+", "ENA+  (empty)"), ("ENA-", "ENA−  (empty)")]
drv_right = [("A+", "A+"), ("A-", "A−"), ("B+", "B+"), ("B-", "B−"), ("V+", "+V 48V"), ("GND", "GND")]
for key, title, y in (("y2", "Y2 driver DM556T", 520), ("y1", "Y1 driver DM556T", 840),
                      ("x", "X driver DM556T", 1160)):
    box(key, DX, y, DW, DH, title, "DIP switches: leave as they are",
        left=drv_left, right=drv_right, first=y + 70, pitch=34)

for key, title, y in (("my2", "Y2 motor", 520), ("my1", "Y1 motor", 840), ("mx", "X motor", 1160)):
    box(key, 2200, y + 30, 210, 170, title, "existing stepper",
        left=[("A+", "A+"), ("A-", "A−"), ("B+", "B+"), ("B-", "B−")], first=y + 70, pitch=34)
    d = key[1:]
    for i, n in enumerate(("A+", "A-", "B+", "B-")):
        wire("coil", f"{d}.{n}", f"{key}.{n}", label="coil" if i == 0 else None, lpos=0.75)

# 48 V power to drivers (placeholder PSU assignment)
wire("dc+", "pA.V+", "x.V+", via=[("y", 480), ("x", 1690)], label="48V  PSU A → X (VERIFY)", lpos=0.93)
wire("dc-", "pA.V-", "x.GND", via=[("y", 500), ("x", 1720)])
wire("dc+", "pB.V+", "y2.V+", via=[("y", 480), ("x", 2140), ("y", P["y2.V+"][1]), ("x", 1760)],
     label="48V  PSU B → Y1, Y2 (VERIFY)", lpos=0.5)
wire("dc+", (1760, P["y2.V+"][1]), "y1.V+", via=[("x", 1760), ("y", P["y1.V+"][1])])
dot((1760, P["y2.V+"][1]))
wire("dc-", "pB.V-", "y2.GND", via=[("y", 500), ("x", 2160), ("y", P["y2.GND"][1]), ("x", 1790)])
wire("dc-", (1790, P["y2.GND"][1]), "y1.GND", via=[("x", 1790), ("y", P["y1.GND"][1])])
dot((1790, P["y2.GND"][1]))

sig = [("D22", "y2.DIR+", "dir", 1130), ("D21", "y2.PUL+", "step", 1150),
       ("D19", "y1.DIR+", "dir", 1170), ("D18", "y1.PUL+", "step", 1190),
       ("TX2", "x.DIR+", "dir", 1210), ("RX2", "x.PUL+", "step", 1230)]
for pin, dst, kind, xv in sig:
    wire(kind, f"esp.{pin}", dst, via=[("x", xv)])
for d in ("y2", "y1", "x"):
    gnd_tag(f"{d}.PUL-", -60)
    gnd_tag(f"{d}.DIR-", -60)

# ------------------------------------------------------------------ 12 V side (left)
box("fu", 330, 490, 250, 80, "12 V branch fuses", "ratings Unknown (VERIFY)",
    top=[("in", "")], bottom=[("fan", "fan"), ("rx", "rx"), ("buck", "buck"), ("md", "Z")], fill="#fff6e8")
wire("dc+", "p12.V+", "fu.in", via=[("y", 470), ("x", P["fu.in"][0])])
box("fan", 40, 300, 170, 100, "Enclosure fan", "12 V, always on",
    right=[("+", "+"), ("-", "−")], first=350, pitch=30)
VM_X = 610          # 12 V − (V−) rail, vertical, right of the fuses
wire("dc-", "p12.V-", (VM_X, 1700), via=[("y", 470), ("x", VM_X)], label="12V − rail", lpos=0.08)
wire("dc+", "fu.fan", "fan.+", via=[("y", 600), ("x", 250), ("y", P["fan.+"][1])], label="12V", lpos=0.5)
wire("dc-", "fan.-", (VM_X, 420), via=[("x", 270), ("y", 420)])
dot((VM_X, 420))

box("rx", 40, 700, 300, 330, "Kaleinavi RF receiver", "6-ch, 12 V, dry contacts",
    left=[("12", "+12V"), ("g", "GND (power)")],
    right=[("CH3", "CH3 NO  Z DOWN"), ("CH4", "CH4 NO  pump (res.)"), ("CH1", "CH1 NO  STOP"),
           ("CH2", "CH2 NO  Z UP"), ("COM", "CH1–6 COM"), ("CH5", "CH5 NO  spare"), ("CH6", "CH6 NO  spare")],
    first=770, pitch=36, status="NC contacts unused")
wire("dc+", "fu.rx", "rx.12", via=[("y", 640), ("x", 20), ("y", P["rx.12"][1])], label="12V", lpos=0.5)
wire("dc-", "rx.g", (VM_X, 1050), via=[("x", 26), ("y", 1050)])
dot((VM_X, 1050))
for ch, pin, xr in (("CH3", "D32", 520), ("CH4", "D33", 540), ("CH1", "D26", 560), ("CH2", "D27", 580)):
    y0 = P[f"rx.{ch}"][1]
    wire("rem", f"rx.{ch}", f"esp.{pin}", via=[("x", xr + 100), ("y", P[f"esp.{pin}"][1])])
    resistor(420, y0, "~1 kΩ")
gnd_tag("rx.COM", 40)


def tag(p, dx, label, kind="rem"):
    """Off-sheet style connector: a short stub ending in a labelled tag."""
    x, y = P[p]
    ex = x + dx
    parts.append(f'<line x1="{x}" y1="{y}" x2="{ex}" y2="{y}" stroke="{C[kind]}" stroke-width="2.5"/>')
    tw = 8 * len(label) + 10
    rx = ex - tw if dx < 0 else ex
    parts.append(f'<rect x="{rx}" y="{y - 10}" width="{tw}" height="20" rx="4" fill="#fff" stroke="{C[kind]}" stroke-width="2"/>')
    text(rx + tw / 2, y + 4, label, 11, "middle", "bold", "#b35400")


for ch, pin in (("CH5", "D5"), ("CH6", "D15")):
    resistor(420, P[f"rx.{ch}"][1], "~1 kΩ")
    tag(f"rx.{ch}", 160, f"→ ESP32 {pin}")
    tag(f"esp.{pin}", 24, f"← remote {ch} (~1 kΩ)")

box("bk", 380, 1100, 190, 120, "12→5 V buck", "existing (fed the Pi)",
    left=[("in+", "IN+"), ("in-", "IN−")], right=[("o-", "OUT−"), ("o+", "OUT+ 5V")], first=1166 - 30, pitch=30)
wire("dc+", "fu.buck", "bk.in+", via=[("y", 660), ("x", 360), ("y", P["bk.in+"][1])])
wire("dc-", "bk.in-", (VM_X, 1240), via=[("x", 350), ("y", 1240)])
dot((VM_X, 1240))
wire("dc+", "bk.o+", "esp.USB", via=[("x", 740), ("y", 1250), ("x", P["esp.USB"][0])], label="5 V USB lead", lpos=0.5)
wire("gnd", "bk.o-", "esp.GND", via=[("x", 650)])
gnd_tag("esp.GND2", 70)

# ------------------------------------------------------------------ MD13S + actuator (below the ESP32)
box("md", 760, 1480, 330, 220, "Cytron MD13S", "Z motor driver, existing",
    top=[("PWM", "PWM"), ("GND", "GND (\"ND\")"), ("DIR", "DIR"), ("5V", "5V (\"NC\") ✕")],
    left=[("VB+", "VB+ 12V"), ("VB-", "VB−")], right=[("MA", "MA"), ("MB", "MB")], first=1600, pitch=40,
    status="GND (\"ND\") → ground bus · 5V (\"NC\"): not connected, insulate")
box("act", 1150, 1560, 170, 130, "Z actuator", "12 V, 18 in",
    left=[("1", "wire 1"), ("2", "wire 2")], first=1620, pitch=40)
wire("coil", "md.MA", "act.1")
wire("coil", "md.MB", "act.2")
wire("z", "esp.D23", "md.PWM", via=[("x", 1110), ("y", 1340), ("x", P["md.PWM"][0])], label="Z PWM", lpos=0.4)
wire("z", "esp.D25", "md.DIR", via=[("x", 700), ("y", 1380), ("x", P["md.DIR"][0])], label="Z DIR", lpos=0.75)
px, py = P["md.PWM"]; gx, gy = P["md.GND"]
parts.append(f'<polyline points="{px},{py - 30} {gx},{gy - 30} {gx},{gy}" fill="none" stroke="#333" stroke-width="2"/>')
resistor((px + gx) / 2, py - 30, "10 kΩ pull-down")
dot((px, py - 30))
wire("gnd", "md.GND", (gx, gy - 30))
dot((gx, gy - 30))
wire("gnd", (gx, gy - 30), (gx + 60, 1440), via=[("y", 1440)])
parts.append(f'<rect x="{gx + 60}" y="1430" width="70" height="20" rx="10" fill="{C["gnd"]}"/>')
text(gx + 95, 1444, "GND BUS", 11, "middle", "bold", "#fff")
wire("dc+", "fu.md", "md.VB+", via=[("y", 680), ("x", 640), ("y", P["md.VB+"][1])], label="12V to MD13S", lpos=0.7)
wire("dc-", (VM_X, P["md.VB-"][1]), "md.VB-")
dot((VM_X, P["md.VB-"][1]))

# ------------------------------------------------------------------ limit switches
def switch(key, x, y, title):
    box(key, x, y, 190, 140, title, "NC, at the origin end",
        top=[("C", "C"), ("NC", "NC"), ("NO", "NO")], status="NO: empty")
    gnd_up(f"{key}.C", 22)
    x2, y2 = P[f"{key}.NO"]
    text(x2, y2 - 8, "✕", 14, "middle", fill="#c00")


switch("lx", 40, 1330, "X limit switch")
switch("ly1", 250, 1330, "Y1 limit switch")
switch("ly2", 1360, 1560, "Y2 limit switch")
wire("lim", "esp.D13", "lx.NC", via=[("x", 680), ("y", 1290), ("x", P["lx.NC"][0])], label="X limit", lpos=0.5)
wire("lim", "esp.D14", "ly1.NC", via=[("x", 690), ("y", 1270), ("x", P["ly1.NC"][0])], label="Y1 limit", lpos=0.5)
wire("lim", "esp.D4", "ly2.NC", via=[("x", 1100), ("y", 1505), ("x", P["ly2.NC"][0])], label="Y2 limit", lpos=0.5)

# ------------------------------------------------------------------ ground bus box + legend
box("gb", 40, 1530, 540, 250, "Signal ground bus (terminal strip)",
    "green · everything marked GND BUS lands on this one strip", fill="#eaf7ec")
lines = ["ESP32 GND (both) + buck OUT− (also via the USB lead)", "X, Y1, Y2 drivers: PUL− and DIR−",
         "X, Y1, Y2 limit switches: C", "Kaleinavi CH1–CH6 COM", "MD13S logic GND + 10 kΩ pull-down",
         "NOT the 48 V V− (drivers stay opto-isolated)"]
for i, s in enumerate(lines):
    text(64, 1600 + i * 28, ("• " if i < 5 else "✕ ") + s, 14, fill="#a00" if i == 5 else "#111")

legend = [("acL", "AC line / hot (thick)"), ("acN", "AC neutral (thick)"), ("pe", "protective earth"),
          ("dc+", "DC + (48 V / 12 V / 5 V)"), ("dc-", "DC − power return"), ("gnd", "signal ground"),
          ("step", "step (PUL+)"), ("dir", "direction (DIR+)"), ("lim", "limit switch"),
          ("rem", "remote input"), ("z", "Z signal (MD13S)"), ("coil", "motor / actuator wires")]
LX0, LY0 = 1700, 1590
text(LX0, LY0 - 20, "Wire colors", 16, weight="bold")
for i, (k, lab) in enumerate(legend):
    col, row = divmod(i, 6)
    x0, y0 = LX0 + col * 380, LY0 + row * 28
    if k == "acN":
        parts.append(f'<line x1="{x0}" y1="{y0}" x2="{x0 + 50}" y2="{y0}" stroke="#555" stroke-width="8"/>')
        parts.append(f'<line x1="{x0}" y1="{y0}" x2="{x0 + 50}" y2="{y0}" stroke="#fff" stroke-width="6"/>')
    else:
        parts.append(f'<line x1="{x0}" y1="{y0}" x2="{x0 + 50}" y2="{y0}" stroke="{C[k]}" stroke-width="{WIDTH.get(k, 3)}"/>')
    text(x0 + 60, y0 + 4, lab, 13)
text(LX0, LY0 + 6 * 28 + 6, "Black dot = joined. Wires that cross without a dot are not connected.", 12, fill="#444")

svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" '
       f'font-family="Helvetica, Arial, sans-serif">' + "".join(parts) + "</svg>\n")
OUT.write_text(svg)
print("wrote", OUT)
