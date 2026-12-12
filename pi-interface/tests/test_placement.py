"""Job rotation for placement on the bed (app/jobs/placement.py)."""
import pytest

from app.jobs.placement import RotationError, rotate_bounds, rotate_lines


def test_absolute_moves_fill_missing_axis_and_keep_feed():
    out = rotate_lines(["G20G90", "G1X1Y0F30", "X2", "G0Y1"], 90)
    assert out[0] == "G20G90"
    assert out[1] == "G1X0Y1F30"
    assert out[2] == "X0Y2"               # Y came from the modal position (0)
    assert out[3] == "G0X-1Y2"            # (2, 1) -> (-1, 2)


def test_relative_moves_and_arcs_turn_as_vectors():
    out = rotate_lines(["G91", "G1X1", "G2X0Y2I0J1"], 90)
    assert out[1] == "G1X0Y1"
    assert out[2] == "G2X-2Y0I-1J0"


def test_line_count_kept_and_zero_rotation_is_identity():
    lines = ["G20", "G1X1Y1F10", "M3", "G4P1", "G53G0X0Y0"]
    assert rotate_lines(lines, 0) == lines
    out = rotate_lines(lines, 45)
    assert len(out) == len(lines) and out[2:] == lines[2:]


def test_coordinate_changes_refused():
    with pytest.raises(RotationError):
        rotate_lines(["G92X0Y0", "G1X1"], 90)


def test_bounds():
    b = rotate_bounds({"min_x": 0, "min_y": 0, "max_x": 2, "max_y": 1}, 90)
    assert [round(b[k], 6) for k in ("min_x", "min_y", "max_x", "max_y")] == [-1, 0, 0, 2]
