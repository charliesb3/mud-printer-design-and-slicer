"""
CUBIC BÉZIER CURVE (2026-10-21): the Designer's Curve is a standard cubic
B(t) = (1−t)³P0 + 3(1−t)²t P1 + 3(1−t)t² P2 + t³P3 — start, a START handle
(how it leaves the start), an END handle (how it approaches the end), end —
so C-, S- and asymmetric curves are one primitive (model.CubicBezierPath,
record `CubicBezierPath` {start, end, control1, control2}). Older
QuadBezierPath records stay quadratic (identical geometry) until edited;
the page then elevates them exactly (same B(t)).

The quadratic regression compares against `fixtures/quad_curve_before_cubic.json`,
frozen by the code BEFORE this change (commit 80f3da9): a saved .muddesign with
two quadratic curves (Skin + Web and a plain wall) and its sampled source,
printable geometry and envelope rings.
"""
import json
import math
import os
import sys

import pytest

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.abspath(os.path.join(HERE, '..')))
sys.path.insert(0, HERE)

from model import CubicBezierPath, QuadBezierPath, Vec2, _processed_source_pts  # noqa: E402

T = 10.0


def cubic(sid, p0, p1, p2, p3, **kw):
    return dict({'id': sid, 'type': 'CubicBezierPath', 'label': sid, 'closed': False, 'role': 'free', 'visible': True,
                 'start': list(p0), 'control1': list(p1), 'control2': list(p2), 'end': list(p3)}, **kw)


def pts_of(rec, n=128):
    from app import _deserialise_path
    return [(q.x, q.y) for q in _deserialise_path(rec).sample_points(n)]


def side(p0, p3, q):
    return (p3[0] - p0[0]) * (q[1] - p0[1]) - (p3[1] - p0[1]) * (q[0] - p0[0])


def inflections(pts):
    """Sign changes of the turning direction along the sampled curve."""
    turns = []
    for a, b, c in zip(pts, pts[1:], pts[2:]):
        x = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
        if abs(x) > 1e-9:
            turns.append(x > 0)
    return sum(1 for u, v in zip(turns, turns[1:]) if u != v)


SHAPES = {
    'straightish': cubic('K', (0, 0), (80, 0.5), (160, -0.5), (240, 0)),
    'C': cubic('K', (0, 0), (40, 120), (200, 120), (240, 0)),
    'S': cubic('K', (0, 0), (100, 120), (140, -120), (240, 0)),
    'asymmetric_S': cubic('K', (0, 0), (30, 220), (200, -40), (240, 0)),
}


def test_the_formula_and_exact_endpoints():
    r = SHAPES['S']
    p = pts_of(r, 9)
    assert p[0] == (0.0, 0.0) and p[-1] == (240.0, 0.0)
    P = [r['start'], r['control1'], r['control2'], r['end']]
    for i, q in enumerate(p):
        t = i / 8
        w = ((1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3)
        assert q == pytest.approx((sum(a * c[0] for a, c in zip(w, P)), sum(a * c[1] for a, c in zip(w, P))), abs=1e-9)


def test_straightish_c_s_and_asymmetric_s():
    p = pts_of(SHAPES['straightish'])
    assert max(abs(q[1]) for q in p) < 0.2 and inflections(p) <= 1
    p = pts_of(SHAPES['C'])
    assert all(side((0, 0), (240, 0), q) >= -1e-9 for q in p) and inflections(p) == 0, 'a C bows to ONE side'
    p = pts_of(SHAPES['S'])
    sides = [side((0, 0), (240, 0), q) for q in p[1:-1]]
    assert min(sides) < -100 and max(sides) > 100 and inflections(p) == 1, 'a genuine S: both sides, one inflection'
    a = pts_of(SHAPES['asymmetric_S'])
    assert inflections(a) == 1
    up = max(q[1] for q in a)
    down = -min(q[1] for q in a)
    assert up > 4 * down, f'strongly asymmetric: {up:.1f} up vs {down:.1f} down'
    # the inflection is NOT at the middle (no forced mid anchor)
    turns = [(b[0] - a_[0]) * (c[1] - b[1]) - (b[1] - a_[1]) * (c[0] - b[0]) for a_, b, c in zip(a, a[1:], a[2:])]
    k = next(i for i, (u, v) in enumerate(zip(turns, turns[1:])) if (u > 0) != (v > 0))
    assert abs(k / len(turns) - 0.5) > 0.1


@pytest.mark.parametrize('handle', ['control1', 'control2'])
def test_each_handle_moves_its_own_end_of_the_curve_and_never_the_endpoints(handle):
    base = SHAPES['S']
    moved = dict(base, **{handle: [base[handle][0] + 40, base[handle][1] + 60]})
    a, b = pts_of(base), pts_of(moved)
    assert a[0] == b[0] and a[-1] == b[-1], 'endpoints fixed'
    d = [math.dist(u, v) for u, v in zip(a, b)]
    near_start, near_end = d[len(d) // 8], d[-1 - len(d) // 8]
    if handle == 'control1':
        assert near_start > 3 * near_end, 'the START handle shapes how the curve leaves the start'
    else:
        assert near_end > 3 * near_start, 'the END handle shapes how the curve approaches the end'
    # tangent directions at the ends follow their own handle only
    for r in (base, moved):
        p = pts_of(r, 4001)
        u0 = (p[1][0] - p[0][0], p[1][1] - p[0][1])
        h0 = (r['control1'][0] - r['start'][0], r['control1'][1] - r['start'][1])
        assert abs(u0[0] * h0[1] - u0[1] * h0[0]) / (math.hypot(*u0) * math.hypot(*h0)) < 1e-3


def test_quadratic_elevates_exactly():
    s, e, q = Vec2(0, 0), Vec2(240, 30), Vec2(90, 140)
    a = QuadBezierPath(s, e, q).sample_points(128)
    c1 = Vec2(s.x + 2 / 3 * (q.x - s.x), s.y + 2 / 3 * (q.y - s.y))
    c2 = Vec2(e.x + 2 / 3 * (q.x - e.x), e.y + 2 / 3 * (q.y - e.y))
    b = CubicBezierPath(s, e, c1, c2).sample_points(128)
    assert max(abs(u.x - v.x) + abs(u.y - v.y) for u, v in zip(a, b)) < 1e-9


# ---- the old quadratic project: frozen BEFORE this change ------------------------------

FIX = os.path.join(HERE, 'fixtures', 'quad_curve_before_cubic.json')


def _close(A, B, tol=1e-9):
    assert len(A) == len(B)
    for u, v in zip(A, B):
        assert len(u) == len(v) and all(math.dist(p, q) <= tol for p, q in zip(u, v))


def test_old_quadratic_project_opens_with_identical_geometry():
    from app import app, _deserialise_path
    from layer_design import DesignLibrary
    ref = json.load(open(FIX))
    c = app.test_client()
    opened = c.post('/api/project/open', data=ref['muddesign']).get_json()
    assert not opened.get('error'), opened
    designs = opened['project']['designer']['designs']
    doc = designs[0]['document']
    types = {d['id']: d['type'] for d in doc['source_paths']}
    assert types == {'Q': 'QuadBezierPath', 'P': 'QuadBezierPath'}, 'old curves stay quadratic records'
    for d in doc['source_paths']:
        got = [[q.x, q.y] for q in _processed_source_pts(_deserialise_path(d), 0.0)]
        _close([got], [ref['source'][d['id']]])
    lib = DesignLibrary([{'id': 'b', 'name': 'Base', 'document': doc}])
    b = lib.build('b')
    got = sorted(([tuple(map(tuple, p['pts']))] for p in b.printable), key=str)
    exp = sorted(([tuple(map(tuple, p['pts']))] for p in ref['printable']), key=str)
    assert len(got) == len(exp)
    for g, e in zip(got, exp):
        _close(g, e, 1e-6)
    env = lib.envelope('b')
    flat = lambda rs: [list(map(tuple, ring)) for comp in rs for ring in comp]    # noqa: E731
    _close(flat(env.rings), flat(ref['envelope_rings']), 1e-6)


# ---- the cubic through the Designer: envelope, Save / Open -------------------------------

def _doc(paths, skin=True):
    from cross_z import skin_web_doc
    if skin:
        return skin_web_doc(paths, T=T)
    return {'id': 'b', 'material': {'bead_width': 3.0, 'contact_overlap': 0.75, 'return_overlap': 0.75, 'physical': True},
            'source_paths': [dict(p, wall={'thickness': T}) for p in paths]}


@pytest.mark.parametrize('shape', list(SHAPES))
def test_cubic_wall_envelope_follows_the_curve_at_its_thickness(shape):
    from layer_design import DesignLibrary
    from app import _deserialise_path
    rec = SHAPES[shape]
    lib = DesignLibrary([{'id': 'b', 'name': 'Base', 'document': _doc([rec], skin=False)}])
    env = lib.envelope('b')
    # (a plain wall: its envelope is its two face beads, no material ring)
    faces = [s_ for s_ in env.strands if str(s_.get('id', '')).startswith('K.wall')]
    assert len(faces) >= 2, 'both faces of the wall'
    src = _processed_source_pts(_deserialise_path(rec), 0.0)

    def dist(q):
        return min(abs(_seg(q, a, b)) for a, b in zip(src, src[1:]))
    # every face vertex at the wall's half thickness from the curve (a centred
    # wall; ≤ 1 % miter at the sampled polyline's vertices on the convex side)
    ds = [dist(Vec2(*q)) for f in faces for q in f['pts']]
    assert T / 2 * 0.99 <= min(ds) and max(ds) <= T / 2 * 1.01
    b = lib.build('b')
    assert b.printable


def _seg(q, a, b):
    dx, dy = b.x - a.x, b.y - a.y
    L2 = dx * dx + dy * dy
    t = 0.0 if L2 == 0 else max(0.0, min(1.0, ((q.x - a.x) * dx + (q.y - a.y) * dy) / L2))
    return math.hypot(a.x + t * dx - q.x, a.y + t * dy - q.y)


def test_cubic_save_and_reopen_keep_the_record_and_geometry():
    from app import app
    from layer_design import DesignLibrary
    doc = _doc([SHAPES['asymmetric_S']])
    proj = {'name': 'cubic', 'designer': {'designs': [{'id': 'b', 'name': 'Base', 'parent': None, 'document': doc}],
                                          'active_design': 'b', 'id_counter': 2, 'design_counter': 1},
            'assembly': {'state': {'layer_height': 1.0, 'max_overhang': 1.0, 'sections': [{'design_id': 'b', 'height': 4.0}],
                                   'center_mode': 'footprint', 'objects': [], 'overrides': [], 'profiles': []},
                         'header_counter': 0}}
    c = app.test_client()
    saved = c.post('/api/project/save', json={'project': proj}).get_json()
    assert not saved.get('error'), saved
    text = saved.get('text') or json.dumps(saved.get('file') or saved)
    opened = c.post('/api/project/open', data=text).get_json()
    assert not opened.get('error'), opened
    d2 = opened['project']['designer']['designs'][0]['document']
    k = next(p for p in d2['source_paths'] if p['id'] == 'K')
    r = SHAPES['asymmetric_S']
    assert k['type'] == 'CubicBezierPath' and all(k[f] == r[f] for f in ('start', 'control1', 'control2', 'end'))
    a = DesignLibrary([{'id': 'b', 'name': 'Base', 'document': doc}]).build('b').printable
    b = DesignLibrary([{'id': 'b', 'name': 'Base', 'document': d2}]).build('b').printable
    assert [p['pts'] for p in a] == [p['pts'] for p in b]


def test_semantic_transform_maps_the_handles_exactly():
    import semantic_transform as ST
    rec = SHAPES['S']
    k, tx, ty = 0.8, 10.0, 20.0
    doc = _doc([rec], skin=False)
    out = ST.transform_document(doc, {'K': (k, tx, ty)})
    out = out[0] if isinstance(out, tuple) else out
    t = next(p for p in out['source_paths'] if p['id'] == 'K')
    assert t['type'] == 'CubicBezierPath'
    for f in ('start', 'control1', 'control2', 'end'):
        assert t[f] == pytest.approx([k * rec[f][0] + tx, k * rec[f][1] + ty])
    a, b = pts_of(rec), pts_of(t)
    assert all(math.dist((k * p[0] + tx, k * p[1] + ty), q) < 1e-9 for p, q in zip(a, b)), 'the same curve, scaled'
