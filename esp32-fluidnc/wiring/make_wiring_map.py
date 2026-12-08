"""Draw the control box wiring map (esp32-fluidnc/wiring-map.svg).

Every box is a device; labelled ports sit on its edges; wires are colored by
WIRING.md's legend. Edit the tables here, then run:
    python3 esp32-fluidnc/wiring/make_wiring_map.py
WIRING.md is the authoritative list; this picture must agree with it.
"""
from pathlib import Path
from xml.sax.saxutils import escape

W, H = 2520, 1780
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
    for i, it in enumerate(left):
        n, lab = it[0], it[1]
        py = it[2] if len(it) > 2 else f + i * pitch
        P[f"{key}.{n}"] = (x, py)
        parts.append(f'<circle cx="{x}" cy="{py}" r="4" fill="#333"/>')
        text(x + 8, py + 4, lab, 12)
    for i, it in enumerate(right):
        n, lab = it[0], it[1]
        py = it[2] if len(it) > 2 else f + i * pitch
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


def gnd_tag(p, dx=-40, label="GND", tw=44):
    """Short green stub from a port to a ground label (not drawn as a wire)."""
    x, y = P[p]
    ex = x + dx
    parts.append(f'<line x1="{x}" y1="{y}" x2="{ex}" y2="{y}" stroke="{C["gnd"]}" stroke-width="3"/>')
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


# ------------------------------------------------------------------ title
parts.append(f'<rect width="{W}" height="{H}" fill="#ffffff"/>')
text(40, 40, "Mud printer control box: ESP32 / FluidNC wiring map (as built)", 26, weight="bold")
text(40, 64, "From Charlie's description, 2026-12-08: powered and running from the tablet. Pins match "
     "esp32-fluidnc/config.yaml; full per-device lists in esp32-fluidnc/WIRING.md. Wires connect only at black dots and ports.",
     14, fill="#444")


def gnd_up(p, length=20, down=False):
    x, y = P[p]
    ey = y + length if down else y - length
    parts.append(f'<line x1="{x}" y1="{y}" x2="{x}" y2="{ey}" stroke="{C["gnd"]}" stroke-width="3"/>')
    ry = ey if down else ey - 18
    parts.append(f'<rect x="{x - 22}" y="{ry}" width="44" height="18" rx="9" fill="{C["gnd"]}"/>')
    text(x, ry + 13, "GND", 11, "middle", "bold", "#fff")


def tag(p, dx, label, kind="rem"):
    """Off-sheet style connector: a short stub ending in a labelled tag."""
    x, y = P[p]
    ex = x + dx
    parts.append(f'<line x1="{x}" y1="{y}" x2="{ex}" y2="{y}" stroke="{C[kind]}" stroke-width="2.5"/>')
    tw = 7.5 * len(label) + 10
    rx = ex - tw if dx < 0 else ex
    parts.append(f'<rect x="{rx}" y="{y - 10}" width="{tw}" height="20" rx="4" fill="#fff" stroke="{C[kind]}" stroke-width="2"/>')
    text(rx + tw / 2, y + 4, label, 11, "middle", "bold", "#b35400")


# ------------------------------------------------------------------ section labels
def section(x, y, w, h, label):
    parts.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="14" fill="none" stroke="#bbb" '
                 f'stroke-width="2" stroke-dasharray="8,6"/>')
    text(x + 12, y + 18, label, 13, weight="bold", fill="#888")


section(20, 76, 1290, 650, "120 VAC + power supplies")
section(1330, 76, 1170, 1010, "Stepper drivers + motors (48 V)")
section(20, 740, 900, 270, "12 V and 5 V DIN rails")
section(1330, 1100, 1170, 230, "Limit switches (all three, NC)")

# ------------------------------------------------------------------ AC side
box("ac", 40, 120, 200, 140, "AC inlet (plug)", "120 VAC",
    right=[("L", "L (line)", 170), ("N", "N (neutral)", 200)], top=[("PE", "")], first=170)
text(140, 245, "PE (earth) ↑", 12, "middle")
box("sw", 330, 110, 230, 160, "Main power switch", "ON / OFF · mushroom lever on OFF",
    left=[("Lin", "L in", 170), ("Nin", "N in", 200)], right=[("Lout", "L out", 170), ("Nout", "N out", 200)],
    status="switches L and N (Assumed)")
wire("acL", "ac.L", "sw.Lin")
wire("acN", "ac.N", "sw.Nin")
text(40, 300, "The 12 V branch is taken", 13, fill="#a00", weight="bold")
text(40, 318, "BEFORE the main switch, so", 13, fill="#a00", weight="bold")
text(40, 336, "STOP turns off only the 48 V", 13, fill="#a00", weight="bold")
text(40, 354, "side (Charlie's choice).", 13, fill="#a00", weight="bold")

# 120 V DIN rail drawn as three strips: every wire of one kind leaves its own strip
RX0, RW = 700, 260
STRIPS = {"L": (140, 200, "#222", "L strip (line)"), "N": (220, 280, "#fff", "N strip (neutral)"),
          "PE": (300, 420, C["pe"], "PE strip (earth)")}
box("acr", RX0, 100, RW, 360, "120 V DIN rail", "", status="terminal blocks, separators between strips",
    left=[("L", "L in", 170), ("N", "N in", 250), ("PE", "PE in (plug)", 360)],
    right=[("La", "→ PSU A", 160), ("Lb", "→ PSU B", 182),
           ("Na", "→ PSU A", 240), ("Nb", "→ PSU B", 262),
           ("PEa", "→ PSU A", 318), ("PEb", "→ PSU B", 342), ("PE12", "→ 12 V PSU", 366), ("PEf", "→ frame", 390)])
for k, (y0, y1, col, lab) in STRIPS.items():
    parts.append(f'<rect x="{RX0 + 60}" y="{y0 + 4}" width="{RW - 130}" height="{y1 - y0 - 8}" rx="4" '
                 f'fill="{col}" stroke="#555" stroke-width="1.5" opacity="0.18"/>')
    text(RX0 + 60 + (RW - 130) / 2, (y0 + y1) / 2 + 4, lab.split(" (")[0], 12, "middle", "bold", "#333")
wire("pe", "ac.PE", "acr.PE", via=[("y", 100), ("x", 680), ("y", 360)])
# main fuse in L between the switch and the rail
wire("acL", "sw.Lout", "acr.L")
parts.append('<rect x="610" y="162" width="44" height="16" fill="#fff6e8" stroke="#333" stroke-width="2"/>')
text(632, 155, "15 A slow-blow", 11, "middle", "bold")
wire("acN", "sw.Nout", "acr.N", via=[("x", 680)])
x0, y0 = P["acr.PEf"]
tag("acr.PEf", 0, "", kind="pe") if False else None
parts.append(f'<line x1="{x0}" y1="{y0}" x2="{x0 + 10}" y2="{y0}" stroke="{C["pe"]}" stroke-width="4"/>')
parts.append(f'<line x1="{x0 + 10}" y1="{y0}" x2="{x0 + 10}" y2="{y0 + 100}" stroke="{C["pe"]}" stroke-width="4"/>')
text(x0 + 6, y0 + 104, "metal box frame ←", 12, "end", "bold", "#1e7e34")

# 12 V branch: tapped from the main switch INPUT screws
box("s12", 330, 470, 150, 80, "12 V switch", "line only",
    left=[("in", "in", 520)], right=[("out", "out", 520)])
box("f12", 520, 470, 110, 80, "Fuse", "5 A slow-blow", left=[("in", "", 520)], right=[("out", "", 520)],
    fill="#fff6e8")
wire("acL", (300, 170), "s12.in", via=[("y", 520)])
dot((300, 170))
wire("acL", "s12.out", "f12.in")
wire("acN", (285, 200), (1100, 600), via=[("y", 700), ("x", 1092)])
dot((285, 200))

PX, PW = 1100, 180
psu_ports = lambda y: [("L", "L", y + 60), ("N", "N", y + 90), ("PE", "PE", y + 120)]
box("pA", PX, 100, PW, 160, "48 V PSU A", "feeds X and Y1", left=psu_ports(100),
    right=[("V+1", "V+ (X)", 150), ("V+2", "V+ (Y1)", 175), ("V-1", "V− (X)", 205), ("V-2", "V− (Y1)", 230)])
box("pB", PX, 290, PW, 150, "48 V PSU B", "feeds Y2", left=psu_ports(290),
    right=[("V+", "V+ (Y2)", 360), ("V-", "V− (Y2)", 390)])
box("p12", PX, 480, PW, 160, "12 V PSU", "rating Unknown",
    left=[("PE", "PE", 540), ("L", "L", 570), ("N", "N", 600)], bottom=[("V+", "V+"), ("V-", "V−")])
lanes = {"La": 985, "Na": 1000, "PEa": 1015, "Lb": 1030, "Nb": 1045, "PEb": 1060}
for k, sfx in (("pA", "a"), ("pB", "b")):
    wire("acL", f"acr.L{sfx}", f"{k}.L", via=[("x", lanes['L' + sfx])])
    wire("acN", f"acr.N{sfx}", f"{k}.N", via=[("x", lanes['N' + sfx])])
    wire("pe", f"acr.PE{sfx}", f"{k}.PE", via=[("x", lanes['PE' + sfx])])
wire("pe", "acr.PE12", "p12.PE", via=[("x", 1074)])
wire("acL", "f12.out", "p12.L", via=[("x", 650), ("y", 680), ("x", 1083)])

# ------------------------------------------------------------------ drivers + motors
DX, DW, DH = 1500, 260, 280
drv_left = [("PUL+", "PUL+"), ("PUL-", "PUL−"), ("DIR+", "DIR+"), ("DIR-", "DIR−"),
            ("ENA", "ENA± (empty)"), ("V+", "+V 48 V"), ("GND", "GND (48 V −)")]
drv_right = [("A+", "A+"), ("A-", "A−"), ("B+", "B+"), ("B-", "B−")]
for key, title, y, src in (("y2", "Y2 driver DM556T", 100, "B"), ("y1", "Y1 driver DM556T", 420, "A"),
                           ("x", "X driver DM556T", 740, "A")):
    box(key, DX, y, DW, DH, title, f"48 V from PSU {src} · DIPs as they are",
        left=drv_left, right=drv_right, first=y + 70, pitch=30)
    gnd_tag(f"{key}.PUL-", -14)
    gnd_tag(f"{key}.DIR-", -14)
for key, title, y in (("my2", "Y2 motor", 100), ("my1", "Y1 motor", 420), ("mx", "X motor", 740)):
    box(key, 2250, y + 30, 210, 170, title, "existing stepper",
        left=[("A+", "A+"), ("A-", "A−"), ("B+", "B+"), ("B-", "B−")], first=y + 70, pitch=30)
    d = key[1:]
    for i, n in enumerate(("A+", "A-", "B+", "B-")):
        wire("coil", f"{d}.{n}", f"{key}.{n}", label="coil" if i == 0 else None, lpos=0.5)

# 48 V (Charlie, 2026-12-08): PSU A → X and Y1, PSU B → Y2, so Y2's draw is split from Y1's.
# Each driver has its own V+ / V− pair straight from its PSU (no forks).
wire("dc+", "pA.V+1", "x.V+", via=[("x", 1300)])
wire("dc+", "pA.V+2", "y1.V+", via=[("x", 1310)])
wire("dc-", "pA.V-1", "x.GND", via=[("x", 1320)])
wire("dc-", "pA.V-2", "y1.GND", via=[("x", 1330)])
wire("dc+", "pB.V+", "y2.V+", via=[("x", 1345)])
wire("dc-", "pB.V-", "y2.GND", via=[("x", 1355)])

# ------------------------------------------------------------------ ESP32
EX, EY, EW = 940, 780, 320
left_pins = [("EN", "EN"), ("VP", "VP"), ("VN", "VN"), ("D34", "D34"), ("D35", "D35"),
             ("D32", "D32  Z DOWN"), ("D33", "D33  CH4 (res.)"), ("D25", "D25  Z DIR"),
             ("D26", "D26  STOP"), ("D27", "D27  Z UP"), ("D14", "D14  Y1 limit"),
             ("D12", "D12"), ("D13", "D13  X limit"), ("GND", "GND"), ("VIN", "VIN  5 V in")]
right_pins = [("D23", "Z PWM  D23"), ("D22", "Y2 DIR  D22"), ("TX0", "TX0"), ("RX0", "RX0"),
              ("D21", "Y2 STEP  D21"), ("D19", "Y1 DIR  D19"), ("D18", "Y1 STEP  D18"),
              ("D5", "CH5 (spare)  D5"), ("TX2", "X DIR  TX2 (17)"), ("RX2", "X STEP  RX2 (16)"),
              ("D4", "Y2 limit  D4"), ("D2", "D2"), ("D15", "CH6 (spare)  D15"), ("GND2", "GND"), ("3V3", "3V3  ✕")]
box("esp", EX, EY, EW, 15 * 34 + 90, "ESP32 DevKit V1", "FluidNC v4.1.1 + MudZ · on the 5 V DIN rail",
    left=left_pins, right=right_pins, bottom=[("USB", "USB: Mac only, box off")], pitch=34, first=EY + 70,
    fill="#eef4ff")
text(EX + EW / 2, EY + 58, "USB end at the bottom · check your silkscreen", 11, "middle", fill="#a33", italic=True)
for n in ("EN", "VP", "VN", "D34", "D35", "D12"):
    x, y = P[f"esp.{n}"]; text(x - 8, y + 4, "–", 12, "end", fill="#999")
gnd_tag("esp.GND2", 14)

sig = [("D22", "y2.DIR+", "dir"), ("D21", "y2.PUL+", "step"), ("D19", "y1.DIR+", "dir"),
       ("D18", "y1.PUL+", "step"), ("TX2", "x.DIR+", "dir"), ("RX2", "x.PUL+", "step")]
for i, (pin, dst, kind) in enumerate(sig):
    wire(kind, f"esp.{pin}", dst, via=[("x", 1390 + 10 * i)])

# ------------------------------------------------------------------ 12 V rail, buck, 5 V rail, USB-C
def strip(x, y0, y1, w, col, label):
    parts.append(f'<rect x="{x}" y="{y0}" width="{w}" height="{y1 - y0}" rx="4" fill="{col}" '
                 f'stroke="#555" stroke-width="1.5" opacity="0.2"/>')
    text(x + w / 2, (y0 + y1) / 2 + 4, label, 12, "middle", "bold", "#333")


# 12 V rail: a + strip and a − strip (12 V − drawn black: the parts treat it as supply minus)
box("r12", 40, 770, 220, 200, "12 V DIN rail", "",
    left=[("+fan", "+ → fan", 812), ("+rx", "+ → rx", 835), ("+md", "+ → Z", 858), ("-rx", "− → rx", 920), ("-md", "− → Z", 945)],
    right=[("+in", "+ from PSU", 812), ("+bk", "+ → buck", 840), ("-fan", "− → fan", 895), ("-in", "− from PSU", 920), ("-bk", "− → buck", 945)], fill="#fff2f2")
strip(112, 800, 875, 64, C["dc+"], "+ strip")
strip(112, 885, 962, 64, "#333", "− strip")
wire("dc+", "p12.V+", "r12.+in", via=[("y", 730), ("x", 300)])
wire("dc-", "p12.V-", "r12.-in", via=[("y", 745), ("x", 311)])
box("bk", 320, 770, 160, 190, "DC-DC buck", "12–24 V in → 5 V",
    left=[("in+", "IN+", 840), ("in-", "IN−", 945)], right=[("o+", "OUT+", 830), ("o-", "OUT−", 930)])
wire("dc+", "r12.+bk", "bk.in+")
# enclosure fan (Charlie, 2026-12-08): + and − straight off the 12 V rail, cools the PSUs and drivers
box("fan", 53, 590, 180, 90, "12 V fan", "cools the PSUs and drivers",
    bottom=[("+", "+"), ("-", "−")])
wire("dc+", "r12.+fan", "fan.+", via=[("x", 30), ("y", 700), ("x", P["fan.+"][0])])
wire("dc-", "r12.-fan", "fan.-", via=[("x", 290), ("y", 712), ("x", P["fan.-"][0])])
wire("dc-", "r12.-bk", "bk.in-")

# 5 V rail: a + strip and a ground (green) strip; the ESP32 sits on this DIN rail
box("r5", 520, 770, 200, 230, "5 V DIN rail", "", status="3 × +, 4 × GND",
    left=[("+in", "+ in", 830), ("-in", "GND in", 930)],
    right=[("+u", "+ → USB-C", 800), ("+e", "+ → ESP VIN", 845), ("-u", "GND → USB-C", 900), ("-e", "GND → ESP", 930),
           ("-l", "GND loop tie", 960)], fill="#fff2f2")
strip(580, 795, 870, 60, C["dc+"], "+")
strip(580, 885, 975, 60, C["gnd"], "GND")
wire("dc+", "bk.o+", "r5.+in")
wire("gnd", "bk.o-", "r5.-in")
gnd_tag("r5.-l", 14)
box("usb", 760, 770, 140, 60, "USB-C lead", "",
    left=[("+", "+", 800)], bottom=[("-", "GND")])
wire("dc+", "r5.+u", "usb.+")
wire("gnd", "r5.-u", "usb.-", via=[("x", P["usb.-"][0])])
wire("dc+", "r5.+e", "esp.VIN", via=[("x", 915)], label="5 V", lpos=0.5)
wire("gnd", "r5.-e", "esp.GND", via=[("x", 927)])

# ------------------------------------------------------------------ Kaleinavi receiver
RYF = 1120
rx_right = []
for i, (ch, fn) in enumerate((("CH1", "STOP"), ("CH2", "Z UP"), ("CH3", "Z DOWN"), ("CH4", "pump (res.)"),
                             ("CH5", "spare"), ("CH6", "spare"))):
    rx_right += [(f"{ch}", f"{ch} NO  {fn}", RYF + 52 * i), (f"{ch}c", f"{ch} COM", RYF + 52 * i + 26)]
box("rx", 40, 1060, 330, 400, "Kaleinavi RF receiver", "6-ch, 12 V, dry contacts",
    left=[("g", "− (power)", 1120), ("12", "+12V", 1150)], right=rx_right, status="NC contacts unused")
for i in range(1, 7):
    gnd_tag(f"rx.CH{i}c", 14)
wire("dc+", "r12.+rx", "rx.12", via=[("x", 6)])
wire("dc-", "r12.-rx", "rx.g", via=[("x", 22)])
for ch, pin, xl in (("CH1", "D26", 700), ("CH2", "D27", 720), ("CH3", "D32", 740), ("CH4", "D33", 760)):
    resistor(440, P[f"rx.{ch}"][1], "~1 kΩ each" if ch == "CH1" else "")
    wire("rem", f"rx.{ch}", f"esp.{pin}", via=[("x", xl)])
for ch, pin, xl, yl, xr in (("CH5", "D5", 790, 1398, 1340), ("CH6", "D15", 800, 1410, 1350)):
    resistor(440, P[f"rx.{ch}"][1], "")
    wire("rem", f"rx.{ch}", f"esp.{pin}", via=[("x", xl), ("y", yl), ("x", xr)])

# ------------------------------------------------------------------ MD13S + actuator
box("md", 560, 1545, 340, 200, "Cytron MD13S", "Z motor driver",
    top=[("PWM", "PWM"), ("GND", "GND (\"ND\")"), ("DIR", "DIR"), ("5V", "5V (\"NC\") ✕")],
    left=[("VB+", "VB+ 12V", 1655), ("VB-", "VB−", 1695)], right=[("MA", "MA", 1655), ("MB", "MB", 1695)],
    status="10 kΩ pull-down PWM→GND (fitted) · 5V (\"NC\"): insulate")
box("act", 960, 1605, 170, 130, "Z actuator", "12 V, 18 in",
    left=[("1", "wire 1", 1655), ("2", "wire 2", 1695)])
wire("coil", "md.MA", "act.1")
wire("coil", "md.MB", "act.2")
wire("dc+", "r12.+md", "md.VB+", via=[("x", 14), ("y", 1036), ("x", 470), ("y", 1655)])
wire("dc-", "r12.-md", "md.VB-", via=[("x", 30), ("y", 1000), ("x", 482), ("y", 1695)])
px, py = P["md.PWM"]; gx, gy = P["md.GND"]
wire("z", "esp.D23", "md.PWM", via=[("x", 1360), ("y", 1475), ("x", px)], label="Z PWM", lpos=0.3)
wire("z", "esp.D25", "md.DIR", via=[("x", 860), ("y", 1490), ("x", P["md.DIR"][0])], label="Z DIR", lpos=0.2)
# 10 kΩ pull-down from the PWM wire to ground (keeps Z stopped when the ESP32 is not driving it; fitted 2026-12-08)
YR = 1515
dot((px, YR))
parts.append(f'<line x1="{px}" y1="{YR}" x2="{px - 20}" y2="{YR}" stroke="#333" stroke-width="2"/>')
resistor(px - 40, YR, "10 kΩ")
parts.append(f'<line x1="{px - 60}" y1="{YR}" x2="{px - 76}" y2="{YR}" stroke="{C["gnd"]}" stroke-width="3"/>')
parts.append(f'<rect x="{px - 120}" y="{YR - 9}" width="44" height="18" rx="9" fill="{C["gnd"]}"/>')
text(px - 98, YR + 4, "GND", 11, "middle", "bold", "#fff")
gnd_up("md.GND", 14)

# ------------------------------------------------------------------ limit switches (grouped)
def switch(key, x, title):
    box(key, x, 1130, 200, 150, title, "NC, at the origin end",
        bottom=[("C", "C"), ("NC", "NC"), ("NO", "NO ✕")])
    gnd_up(f"{key}.C", 16, down=True)


switch("lx", 1500, "X limit switch")
switch("ly1", 1730, "Y1 limit switch")
switch("ly2", 1960, "Y2 limit switch")
wire("lim", "esp.D13", "lx.NC", via=[("x", 900), ("y", 1425), ("x", P["lx.NC"][0])], label="X limit", lpos=0.85)
wire("lim", "esp.D14", "ly1.NC", via=[("x", 880), ("y", 1440), ("x", P["ly1.NC"][0])], label="Y1 limit", lpos=0.9)
wire("lim", "esp.D4", "ly2.NC", via=[("x", 1372), ("y", 1455), ("x", P["ly2.NC"][0])], label="Y2 limit", lpos=0.85)

# ------------------------------------------------------------------ ground notes + legend
box("gb", 40, 1500, 420, 260, "Ground (green GND labels)", "one shared DC ground, joined on the 5 V / 12 V rails",
    fill="#eaf7ec")
lines = ["5 V rail GND strip (incl. loop tie), buck OUT−", "ESP32 GND (both pins)",
         "X, Y1, Y2 drivers: PUL− and DIR− (2 each)", "X, Y1, Y2 limit switches: C",
         "Receiver CH1–CH6 COM (1 each)", "MD13S GND (\"ND\") + the 10 kΩ pull-down",
         "NOT the 48 V V− (drivers stay isolated)", "PE (earth) is separate: AC rail only"]
for i, s in enumerate(lines):
    bad = i >= 6
    text(56, 1568 + i * 24, ("✕ " if bad else "• ") + s, 13, fill="#a00" if bad else "#111")

legend = [("acL", "AC line / hot (thick)"), ("acN", "AC neutral (thick)"), ("pe", "protective earth (PE)"),
          ("dc+", "DC + (48 V / 12 V / 5 V)"), ("dc-", "DC − (48 V and 12 V)"), ("gnd", "ground (5 V side and all GND)"),
          ("step", "step (PUL+)"), ("dir", "direction (DIR+)"), ("lim", "limit switch"),
          ("rem", "remote input"), ("z", "Z signal (MD13S)"), ("coil", "motor / actuator wires")]
LX0, LY0 = 1500, 1560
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
