"""
Job placement on the bed (Charlie, 2026-12-11).

Placement has two parts:
- POSITION: where the job's work origin (0, 0) sits on the bed, measured from
  the home corner. The controller does this with the G54 work offset; the
  G-code is not changed.
- ROTATION: FluidNC has no coordinate rotation (no G68), so the tablet turns
  the job's XY moves itself, about the work origin, before anything else reads
  them (path view, bounds, outline, preflight, streaming).

rotate_lines() keeps ONE output line per input line, so line indices (lifts,
layer marks, travel lines, progress) stay valid. Only XY words (and the IJ
arc-centre offsets) change. Assumes the XY plane (G17).
"""
from __future__ import annotations

import math
import re

_WORD_RE = re.compile(r'([A-Z])([-+]?(?:\d+\.?\d*|\.\d+))')
_XYIJ_RE = re.compile(r'[XYIJ][-+]?(?:\d+\.?\d*|\.\d+)')


class RotationError(ValueError):
    """The job uses something that can't be rotated safely."""


def _fmt(v: float) -> str:
    s = f"{v:.4f}".rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s


def rotate_lines(lines: list[str], degrees: float) -> list[str]:
    """Rotate every XY move (counter-clockwise, degrees) about work XY 0."""
    if abs(degrees) % 360 < 1e-9:
        return list(lines)
    a = math.radians(degrees)
    c, s = math.cos(a), math.sin(a)
    out: list[str] = []
    absolute = True
    x = y = 0.0                      # un-rotated modal position (GRBL power-up: 0, 0)
    for i, raw in enumerate(lines):
        u = raw.upper().replace(" ", "")
        if u.startswith("$") or u.startswith("%"):
            out.append(raw)
            continue
        words = _WORD_RE.findall(u)
        gs = [float(v) for k, v in words if k == "G"]
        vals = {k: float(v) for k, v in words if k != "G"}
        for g in gs:
            if g == 90:
                absolute = True
            elif g == 91:
                absolute = False
        if any(g in gs for g in (10, 92, 92.1)):
            raise RotationError(f"line {i + 1} ({raw.strip()}) changes the coordinate system, so the job can't be rotated")
        has_xy = "X" in vals or "Y" in vals
        has_ij = "I" in vals or "J" in vals
        if (not has_xy and not has_ij) or any(g in gs for g in (53, 28, 30, 4)):
            out.append(raw)          # machine-coordinate / home moves and dwells are left alone
            continue
        rest = _XYIJ_RE.sub("", u)
        add = ""
        if has_xy:
            if absolute:
                nx, ny = vals.get("X", x), vals.get("Y", y)
                x, y = nx, ny
            else:
                nx, ny = vals.get("X", 0.0), vals.get("Y", 0.0)
                x, y = x + nx, y + ny
            add += f"X{_fmt(c * nx - s * ny)}Y{_fmt(s * nx + c * ny)}"
        if has_ij:
            ii, jj = vals.get("I", 0.0), vals.get("J", 0.0)
            add += f"I{_fmt(c * ii - s * jj)}J{_fmt(s * ii + c * jj)}"
        # keep F and other words where they were; put the turned coordinates after G/M words
        m = re.match(r'^((?:[GMN][-+]?[\d.]+)*)(.*)$', rest)
        head, tail = (m.group(1), m.group(2)) if m else ("", rest)
        out.append(head + add + tail)
    return out


def rotate_bounds(b: dict, degrees: float) -> dict:
    """Axis-aligned bounds of a rotated rectangle."""
    a = math.radians(degrees)
    c, s = math.cos(a), math.sin(a)
    pts = [(b["min_x"], b["min_y"]), (b["max_x"], b["min_y"]), (b["max_x"], b["max_y"]), (b["min_x"], b["max_y"])]
    xs = [c * px - s * py for px, py in pts]
    ys = [s * px + c * py for px, py in pts]
    return {"min_x": min(xs), "min_y": min(ys), "max_x": max(xs), "max_y": max(ys)}
