"""
SELF-SUPPORTED OPENINGS ON CURVED WALLS (2026-10-21).

A self-supporting Assembly opening belongs to its HOST wall: its position and
width are measured ALONG the host (the arc length of the processed source
polyline — the Designer's own opening frame), its jambs are the host's local
cross-sections, and the existing opening pipeline (profiles → cut spec →
Designer opening → Wall Systems → support → print plan) is the same for
straight and curved hosts (profiles.WallTarget point_at / tangent_at / frame).

Gates (the curved-opening task): 1 static architectural geometry on straight
/ shallow / tight / circular hosts, 2 the self-supporting opening through Z,
3 Assembly transforms (Scale construction, Preserve physical dimensions —
single centre only), 4 Wall Systems, 5 the print plan. Measurements are in
the HOST's frame: every printed sample projected on the host polyline →
(s along, offset across).
"""
import math
import os
import sys

import pytest

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.abspath(os.path.join(HERE, '..', '..', 'design_proto')))
sys.path.insert(0, os.path.abspath(os.path.join(HERE, '..', '..', 'design_proto', 'tests')))
sys.path.insert(0, HERE)

from layer_assembly.designer_source import DesignerSource  # noqa: E402
from layer_assembly.model import Assembly, Section, resolve  # noqa: E402
from layer_assembly.profiles import OpeningProfile, WallRef, WallTarget, apply_profiles  # noqa: E402
from layer_assembly.source import stack_geometry  # noqa: E402
from layer_assembly.support import analyse_support  # noqa: E402

T, W = 10.0, 3.0
MAT = {'bead_width': W, 'contact_overlap': 0.75, 'return_overlap': 0.75, 'physical': True}
H = 1.0                                    # Maximum Overhang (the project default)

HOSTS = {
    'straight': {'id': 'C', 'type': 'LinePath', 'label': 'C', 'start': [0, 0], 'end': [240, 0]},
    'shallow': {'id': 'C', 'type': 'QuadBezierPath', 'label': 'C', 'start': [0, 0], 'end': [240, 0],
                'control': [120, 40]},
    'tight': {'id': 'C', 'type': 'QuadBezierPath', 'label': 'C', 'start': [0, 0], 'end': [160, 0],
              'control': [80, 150]},
    'circle': {'id': 'C', 'type': 'CirclePath', 'label': 'C', 'cx': 0, 'cy': 0, 'radius': 60, 'closed': True},
    # the Designer's CUBIC Curve (2026-10-21): a genuine S, both handles independent
    's_curve': {'id': 'C', 'type': 'CubicBezierPath', 'label': 'C', 'start': [0, 0], 'end': [260, 0],
                'control1': [90, 110], 'control2': [170, -110]},
}
SYSTEMS = {'plain': {}, 'hollow': {}, 'skin_web': {}, 'parallel': {'walls': 4},
           'interleaved': {'paths': 4}, 'linked': {'paths': 4}, 'chain': {}}


@pytest.fixture(autouse=True)
def _in_process(monkeypatch):
    monkeypatch.setenv('LAYER_ASSEMBLY_WORKERS', '0')


def host_doc(host, system='skin_web'):
    path = dict(HOSTS[host])
    if system == 'plain':
        path['wall'] = {'thickness': T}
    doc = {'id': 'd', 'source_paths': [path], 'material': dict(MAT)}
    if system != 'plain':
        doc['wall_systems'] = [{'id': 'WS1', 'type': system, 'members': ['C'], 'thickness': T,
                                'params': dict(SYSTEMS[system])}]
        if system == 'skin_web':
            doc['wall_systems'][0]['web'] = {'pattern': 'zigzag', 'params': {'web_angle': 20.0}, 'variation_index': 0}
            doc['infills'] = [{'id': 'WEB', 'path_id': 'C', 'pattern': 'zigzag', 'params': {'web_angle': 20.0},
                               'kind': 'wall', 'variation_index': 0, 'owner': 'WS1'}]
    return doc


_SRC = {}


def source(host, system='skin_web'):
    k = (host, system)
    if k not in _SRC:
        _SRC[k] = DesignerSource.from_designs([{'id': 'A', 'name': 'Base', 'document': host_doc(host, system)}])
    return _SRC[k]


def target(src):
    return {t.key: t for t in map(WallTarget.from_dict, src.walls('A'))}['C']


def stack(src, a):
    res = resolve(a, ['A'])
    tg = {'A': {t.key: t for t in map(WallTarget.from_dict, src.walls('A'))}}
    res, rep = apply_profiles(res, a.profiles, tg, W, a.max_overhang, {'A': src.sources('A')},
                              {'A': src.openings('A')})
    return res, rep, stack_geometry(res, src)


# ---- measuring in the host's frame ---------------------------------------------------

def _dense(pts, closed, step=0.25):
    ring = list(pts) + ([pts[0]] if closed else [])
    out = []
    for a, b in zip(ring, ring[1:]):
        n = max(1, int(math.dist(a, b) / step))
        out += [(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n) for k in range(n)]
    if ring:
        out.append(tuple(ring[-1]))
    return out


def samples(polys, t, step=0.25):
    """[(s along the host, offset across)] of every printed centreline sample."""
    return [t.frame(q) for pl in polys for q in _dense(pl['pts'], pl.get('closed'), step)]


def rel(t, s, c):
    return t.wrap(s, c) - c


def clear_edges(sm, t, c, lo, hi):
    """(left, right) clear BEAD EDGES of the void around s = c, from the
    samples whose offset lies in [lo, hi] (None, None = material at c)."""
    ds = [rel(t, s, c) for s, o in sm if lo <= o <= hi]
    left = max((d for d in ds if d <= 0), default=-t.length)
    right = min((d for d in ds if d > 0), default=t.length)
    if left > -1e-6 or right < 1e-6:
        return None, None
    return c + left + W / 2, c + right - W / 2


def band(sm):
    offs = [o for _, o in sm]
    return min(offs), max(offs)


def changed(A, B, t, c, reach, tol=0.05, cell=2.0):
    """Printed vertices of A not on B's geometry (and vice versa) farther
    than `reach` along the host from c (gridded segment distance)."""
    def segs(P):
        for p in P:
            pts = p['pts'] + ([p['pts'][0]] if p.get('closed') else [])
            yield from zip(pts, pts[1:])

    def dist(q, a, b):
        dx, dy = b[0] - a[0], b[1] - a[1]
        L2 = dx * dx + dy * dy
        u = 0.0 if L2 == 0 else max(0.0, min(1.0, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / L2))
        return math.hypot(a[0] + u * dx - q[0], a[1] + u * dy - q[1])

    def off(P, Q):
        grid = {}
        for a, b in segs(Q):
            for gx in range(int(math.floor(min(a[0], b[0]) / cell)), int(math.floor(max(a[0], b[0]) / cell)) + 1):
                for gy in range(int(math.floor(min(a[1], b[1]) / cell)), int(math.floor(max(a[1], b[1]) / cell)) + 1):
                    grid.setdefault((gx, gy), []).append((a, b))
        out = []
        for p in P:
            for q in p['pts']:
                if abs(rel(t, t.frame(q)[0], c)) <= reach:
                    continue
                gx, gy = int(math.floor(q[0] / cell)), int(math.floor(q[1] / cell))
                near = [sg for dx in (-1, 0, 1) for dy in (-1, 0, 1) for sg in grid.get((gx + dx, gy + dy), ())]
                if not near or min(dist(q, a, b) for a, b in near) > tol:
                    out.append(q)
        return out
    return off(A, B) + off(B, A)


def open_ends(src, cuts):
    from app import _deserialise_layer
    b = src.lib.build('A', cuts=cuts)
    lay = _deserialise_layer(b.document)
    paths, meta = lay._build_effective()
    return src.lib._open_ends(lay, paths, meta)


def _max_turn(t):
    pts = list(t.points)
    n = len(pts)
    out = 0.0
    for i in range(1, n - (0 if t.closed else 1)):
        a, b, c = pts[i - 1], pts[i], pts[(i + 1) % n]
        out = max(out, abs(math.atan2((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]),
                                      (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]))))
    return out


def centre(t, host):
    """A position in the middle of the host (a loop: away from its seam)."""
    return t.length / 4 if host == 'circle' else t.length / 2


# ---- the targets -----------------------------------------------------------------------

def test_curved_walls_are_opening_targets_with_the_hosts_own_coordinate():
    for host in HOSTS:
        t = target(source(host))
        assert t.curved == (host != 'straight') and t.closed == (host == 'circle')
        assert (t.source, t.edge) == ('C', None)
        assert not (t.taper and t.curved), 'a curved wall is an opening target only'
        # the coordinate is the arc length: point_at ∘ frame is the identity on the wall
        for s in (0.1 * t.length, 0.37 * t.length, 0.8 * t.length):
            q = t.point_at(s)
            s2, off = t.frame(q)
            assert abs(s2 - s) < 1e-6 and abs(off) < 1e-6
            u = t.tangent_at(s)
            assert abs(math.hypot(*u) - 1.0) < 1e-9
    c = target(source('circle'))
    assert abs(c.length - 2 * math.pi * 60) < 0.05 * 2 * math.pi        # (the sampled circle)
    assert abs(c.wrap(-5.0) - (c.length - 5.0)) < 1e-9 and abs(c.wrap(c.length - 1, near=2.0) + 1.0) < 1e-9


def test_a_taper_on_a_curved_wall_is_refused():
    from layer_assembly.profiles import taper
    src = source('circle')
    a = Assembly(1.0, [Section('A', 20)], profiles=[taper('X', WallRef('C'), 'auto', 0, 0, 50, 20)], max_overhang=H)
    _, rep, _ = stack(src, a)
    assert not rep[0].valid and any('straight OPEN wall' in e for e in rep[0].errors)


# ---- GATE 1: static architectural geometry ---------------------------------------------

WIDTH = 36.0
def _gate1(host, system='skin_web', at=None):
    src = source(host, system)
    t = target(src)
    c = centre(t, host) if at is None else at
    # (as the Assembly emits it: the opening's lattice STATION on every layer —
    # a single-pass lattice ring keeps ONE reference, cut or not)
    st = [{'op': 'station', 'source': 'C', 'edge': None, 'at': c, 'profile': 'P'}]
    cut = st + [{'op': 'opening', 'source': 'C', 'edge': None, 'at': c, 'width': WIDTH, 'profile': 'P'}]
    g = src.geometry('A', None, cut).polylines
    g0 = src.geometry('A', None, st).polylines
    return src, t, c, cut, g, g0


@pytest.mark.parametrize('host', list(HOSTS))
def test_gate1_one_opening_same_width_semantics_full_section_local(host):
    src, t, c, cut, g, g0 = _gate1(host)
    sm, sm0 = samples(g, t), samples(g0, t)
    lo, hi = band(sm0)
    assert hi - lo >= T - W - 0.2, 'the wall band (skins at ½ bead inside the faces)'
    # the clear width along the host's reference line — the same as on a straight
    # wall (flat caps print ON the cut faces: bead edges = width − 1 bead)
    l_, r_ = clear_edges(sm, t, c, lo - 0.1, hi + 0.1)
    assert l_ is not None
    clear = r_ - l_
    assert abs(clear - (WIDTH - W)) < 0.15, (host, clear)
    assert abs(0.5 * (l_ + r_) - c) < 0.1, 'centred where it was placed along the host'
    # the FULL section removed: every band across the thickness has the same
    # void (jambs on the host's local cross-section — no fragment inside, no
    # gap beyond)
    edges = []
    for k in range(4):
        b0, b1 = lo + (hi - lo) * k / 4, lo + (hi - lo) * (k + 1) / 4
        e = clear_edges(sm, t, c, b0 - 0.05, b1 + 0.05)
        assert e[0] is not None, (host, k)
        edges.append(e)
    # (curved: the Designer's offset correspondence lands a concave-side cut
    # within |o|·tan(θ/2) of a vertex on the offset's miter vertex
    # (model._OpeningPlan._offset_pos) — measured here up to twice that, the
    # miter vertex projecting onto either neighbouring edge)
    tol = 0.3 + (2 * max(abs(lo), abs(hi)) * math.tan(_max_turn(t) / 2) if t.curved else 0.0)
    for e in edges:
        assert abs(e[0] - l_) < tol and abs(e[1] - r_) < tol, (host, edges)
    # nothing changed farther than one wall thickness (+ a bead) beyond the jambs:
    # the host keeps its curvature (no chord, no artificial corners)
    far = changed(g, g0, t, c, WIDTH / 2 + T + W)
    assert far == [], (host, len(far))
    assert open_ends(src, cut) == []


def test_gate1_a_loop_opening_across_its_seam():
    src, t, c, cut, g, g0 = _gate1('circle', at=4.0)
    sm = samples(g, t)
    lo, hi = band(samples(g0, t))
    l_, r_ = clear_edges(sm, t, c, lo - 0.1, hi + 0.1)
    assert abs((r_ - l_) - (WIDTH - W)) < 0.15 and abs(0.5 * (l_ + r_) - c) < 0.1
    assert changed(g, g0, t, c, WIDTH / 2 + T + W) == []
    assert open_ends(src, cut) == []


def test_gate1_straight_output_is_the_designer_opening_unchanged():
    """REGRESSION: a straight wall's cut spec is resolved exactly as before
    (projected from the edge), so its geometry is the Designer's opening at
    that centre — identical to placing it by arc length."""
    src = source('straight')
    a = src.geometry('A', None, [{'op': 'opening', 'source': 'C', 'edge': None, 'at': 100.0, 'width': 30.0,
                                  'profile': 'P'}]).polylines
    b = src.geometry('A', None, [{'op': 'opening', 'source': 'C', 'edge': None, 'center_s': 100.0, 'width': 30.0,
                                  'profile': 'P'}]).polylines
    assert a == b


# ---- GATE 2: the self-supporting opening through Z ----------------------------------------

SHAPES = {'diamond': dict(shape='diamond'),
          'arch': dict(shape='arch', upper='pointed', lower='flat')}


def _gate2(host, system='skin_web', shape='diamond', zb=3.0, height=30.0, width=18.0, layers=48, at=None):
    src = source(host, system)
    t = target(src)
    c = centre(t, host) if at is None else at
    p = OpeningProfile('P', WallRef('C'), c, zb, height, width, **SHAPES[shape])
    a = Assembly(1.0, [Section('A', float(layers))], profiles=[p], max_overhang=H)
    res, rep = stack(src, a)[:2]
    geo = stack_geometry(res, src)
    return src, t, c, a, res, rep, geo


@pytest.mark.parametrize('shape', list(SHAPES))
@pytest.mark.parametrize('host', list(HOSTS))
def test_gate2_opening_forms_and_closes_through_z_supported_and_local(host, shape):
    src, t, c, a, res, rep, geo = _gate2(host, shape=shape, zb=0.0 if shape == 'arch' else 3.0)
    assert rep[0].valid, rep[0].errors
    r = rep[0]
    cut = sorted({L['layer'] for L in r.layers})
    widths = [L['width'] for L in sorted(r.layers, key=lambda L: L['layer'])]
    assert max(widths) >= 17.0                   # (the diamond's widest layer at its mid-height)
    if shape == 'diamond':
        assert widths[0] < widths[len(widths) // 2] > widths[-1], 'begins, widens, closes'
    uncut = [i for i in res.instances if not any(c_[0] in ('opening', 'transition') for c_ in i.cuts)]
    ref = geo[uncut[-1].geometry_key][0]
    lo, hi = band(samples(ref, t))
    prev = None
    for k in range(cut[0], cut[-1] + 2):
        polys = geo[res.instances[k].geometry_key][0]
        sm = samples(polys, t, 0.5)
        L = next((x for x in r.layers if x['layer'] == k), None)
        e = clear_edges(sm, t, c, lo - 0.1, hi + 0.1)
        if L is not None and L['width'] >= 2 * W:
            tol = 0.15 + (2 * max(abs(lo), abs(hi)) * math.tan(_max_turn(t) / 2) if t.curved else 0.0)
            assert e[0] is not None and (e[1] - e[0]) >= L['width'] - W - tol, (host, k)
            # locality: away from the jambs the layer is the uncut layer
            assert changed(polys, ref, t, c, L['width'] / 2 + T + W) == [], (host, k)
        # coherent jamb progression: no surviving side advances by more than h
        if prev is not None and prev[0] is not None and e[0] is not None:
            assert e[0] - prev[0] <= H + 0.1 and prev[1] - e[1] <= H + 0.1, (host, k, prev, e)
        prev = e
    for k in cut[::5]:
        assert open_ends(src, res.instances[k].cut_spec()) == [], (host, k)
    findings = analyse_support(res, geo, a).findings
    assert findings == [], [(f.layer, f.kind, f.span) for f in findings]


def test_gate2_an_over_steep_opening_on_a_curve_is_refused_like_on_a_straight_wall():
    for host in ('straight', 'circle'):
        src, t, c, a, res, rep, geo = _gate2(host, height=8.0, width=30.0)
        assert not rep[0].valid and any('not self-supporting' in e for e in rep[0].errors), host
        assert not any(cc[0] == 'opening' for i in res.instances for cc in i.cuts)


def test_gate2_spacing_on_a_loop_is_measured_both_ways_round():
    src = source('circle')
    t = target(src)
    p1 = OpeningProfile('P1', WallRef('C'), 10.0, 3, 24, 12, 'diamond')
    p2 = OpeningProfile('P2', WallRef('C'), t.length - 5.0, 3, 24, 12, 'diamond')
    a = Assembly(1.0, [Section('A', 30.0)], profiles=[p1, p2], max_overhang=H)
    _, rep, _ = stack(src, a)
    assert any('overlap' in e or 'of wall between' in e for r in rep for e in r.errors), [r.errors for r in rep]
    p2 = OpeningProfile('P2', WallRef('C'), t.length / 2, 3, 24, 12, 'diamond')
    a = Assembly(1.0, [Section('A', 30.0)], profiles=[p1, p2], max_overhang=H)
    _, rep, _ = stack(src, a)
    assert all(r.valid for r in rep), [r.errors for r in rep]


def test_gate2_a_loop_opening_cannot_take_the_whole_loop():
    src = source('circle')
    t = target(src)
    p = OpeningProfile('P', WallRef('C'), 10.0, 0, 400, t.length - 2, 'arch', upper='pointed', lower='flat')
    a = Assembly(1.0, [Section('A', 30.0)], profiles=[p], max_overhang=H)
    _, rep, _ = stack(src, a)
    assert any('does not fit the wall' in e for e in rep[0].errors)


# ---- GATE 4: Wall Systems -----------------------------------------------------------------

GENERATED = ('parallel', 'interleaved', 'linked', 'chain')


@pytest.mark.parametrize('system', ['plain', 'hollow', 'skin_web', 'parallel', 'interleaved', 'linked', 'chain'])
@pytest.mark.parametrize('host', ['shallow', 'circle', 's_curve'])
def test_gate4_wall_systems_receive_the_curved_wall_with_the_opening_removed(host, system):
    """Every Wall System receives the curved wall with the opening removed:
    no construction inside the void in any band, every cut layer closes.
    SUPPORT: plain / Hollow / Skin + Web — no finding at all. The GENERATED
    systems (Parallel, Interleaved, Linked, Chained Loop) keep their own
    pre-existing cut-end limitation (per-layer end motifs; phase-dependent
    first / closing-layer findings that straight walls and the straight-edged
    rectangle ring show too, the same with the curvature step rule disabled
    — WALL_ARCHITECTURE §Z.12): pinned here as staying within the opening's
    Z band, never elsewhere in the stack."""
    src, t, c, a, res, rep, geo = _gate2(host, system=system)
    assert rep[0].valid, rep[0].errors
    uncut = [i for i in res.instances if not any(c_[0] in ('opening', 'transition') for c_ in i.cuts)]
    lo, hi = band(samples(geo[uncut[-1].geometry_key][0], t))
    for L in rep[0].layers:
        if L['width'] < 2 * W:
            continue
        sm = samples(geo[res.instances[L['layer']].geometry_key][0], t, 0.5)
        # no construction of the Wall System inside the void, in any band
        inside = [o for s, o in sm if lo - 0.1 <= o <= hi + 0.1 and abs(rel(t, s, c)) < L['width'] / 2 - W / 2 - 0.1]
        assert inside == [], (host, system, L['layer'], len(inside))
    for L in rep[0].layers[::6]:
        assert open_ends(src, res.instances[L['layer']].cut_spec()) == [], (host, system, L['layer'])
    f = analyse_support(res, geo, a).findings
    if system not in GENERATED:
        assert f == [], (host, system, [(x.layer, x.kind) for x in f])
        return
    cut = sorted({L['layer'] for L in rep[0].layers})
    assert all(cut[0] - 1 <= x.layer <= cut[-1] + 1 for x in f), (host, system, [x.layer for x in f])


# ---- GATE 3 + 5: through the REAL Assembly endpoints ---------------------------------------

@pytest.fixture(scope='module')
def client():
    os.environ['LAYER_ASSEMBLY_WORKERS'] = '0'
    from app import app
    app.config['TESTING'] = True
    with app.test_client() as c:
        yield c


def _assembly(profiles, mode=None, scale_in=0.0, height=40.0):
    a = {'layer_height': 1.0, 'max_overhang': H,
         'sections': [{'design_id': 'b', 'height': height,
                       'transform': {'profile': 'linear', 'shift': [0, 0], 'scale_in': scale_in}}],
         'center_mode': 'footprint', 'objects': [], 'overrides': [], 'profiles': list(profiles),
         'opening_alignment': 'follow'}
    if mode is not None:
        a['dimension_behavior'] = mode
    return a


def _run(c, doc, a):
    designs = [{'id': 'b', 'name': 'Base', 'parent': None, 'document': doc}]
    ws = doc.get('wall_systems') or []
    r = c.post('/api/assembly/resolve', json={'assembly': a, 'designs': designs, 'wall_systems': ws}).get_json()
    assert not r.get('error'), r.get('error')
    vs = r.get('variants') or {}
    keys = list(dict.fromkeys(i['geometry_key'] for i in r['instances']))
    g = c.post('/api/assembly/geometry', json={'designs': designs, 'wall_systems': ws, 'ids': ['b'],
                                               'variants': {k: vs[k] for k in keys if k in vs}}).get_json()['designs']
    return r, {k: g[k] for k in keys}, designs, ws


def _world(inst, polys):
    t = inst['transform']
    return [dict(pl, pts=[(t['scale'] * q[0] + t['tx'], t['scale'] * q[1] + t['ty']) for q in pl['pts']])
            for pl in polys]


def _opening(width=18.0, height=30.0, zb=3.0, pos=None):
    return {'kind': 'opening', 'id': 'P', 'wall': {'source': 'C', 'edge': None}, 'position': pos,
            'z_bottom': zb, 'height': height, 'width': width, 'label': '', 'upper': 'pointed', 'lower': 'pointed',
            'bottom_depth': height / 2, 'middle': False, 'middle_height': None, 'upper_height': height / 2}


def _circle_doc(system='skin_web'):
    d = host_doc('circle', system)
    d['id'] = 'b'
    return d


def _angle_gap(polys, c_xy, ang0, r_lo, r_hi):
    """(left, right) angular extent (rad, about the circle centre) of the
    void around the direction ang0, from the printed samples whose radius
    lies in [r_lo, r_hi]."""
    ds = []
    for pl in polys:
        for q in _dense(pl['pts'], pl.get('closed'), 0.25):
            r = math.hypot(q[0] - c_xy[0], q[1] - c_xy[1])
            if r_lo <= r <= r_hi:
                ds.append((math.atan2(q[1] - c_xy[1], q[0] - c_xy[0]) - ang0 + math.pi) % (2 * math.pi) - math.pi)
    return max((d for d in ds if d <= 0), default=-math.pi), min((d for d in ds if d > 0), default=math.pi)


@pytest.mark.parametrize('mode', ['scale', 'physical'])
def test_gate3_curved_opening_under_a_single_centre_scale(client, mode):
    """A circle (Skin + Web) tapering inward (single footprint centre = its
    centre) with a diamond: the opening stays attached to the host at the
    same angle on every layer. Scale construction: the whole layer scales —
    the opening's world width with it (the established Scale construction
    semantics, as on a straight wall); Preserve physical dimensions: its
    world clear width stays the authored width on every layer."""
    doc = _circle_doc()
    t = target(source('circle'))
    pos = t.length / 4
    a = _assembly([_opening(pos=pos)], mode=mode, scale_in=0.15)
    r, g, designs, ws = _run(client, doc, a)
    prep = next(p for p in r['profiles'] if p['id'] == 'P')
    assert prep['valid'], prep['errors']
    cut = {L['layer']: L for L in prep['layers']}
    ang0 = pos / 60.0                                       # the circle starts at angle 0, counter-clockwise
    out = []
    for k, L in sorted(cut.items()):
        if L['width'] < 2 * W:
            continue
        inst = r['instances'][k]
        sc = inst['transform']['scale']
        polys = _world(inst, g[inst['geometry_key']]['polylines'])
        # the circle's own world radius at this layer (Preserve: scaled in the
        # Designer; Scale construction: by the placement)
        rr = [math.hypot(*q) for pl in polys for q in pl['pts']]
        r_lo, r_hi = min(rr), max(rr)
        lo, hi = _angle_gap(polys, (0, 0), ang0, r_lo - 0.1, r_hi + 0.1)
        mid = 0.5 * (lo + hi)
        assert abs(mid) < 0.01, (mode, k, mid)                     # attached at the same angle
        r_out = r_hi + W / 2                                        # the outer face (the reference line)
        clear = (hi - lo) * r_out - W * (1 if mode == 'physical' else sc)
        out.append((k, sc, round(clear, 3), L['width']))
        # (+ the Designer's miter correspondence on the concave side, as in gate 1)
        tol = 0.15 + 2 * (T - W / 2) * math.tan(_max_turn(t) / 2)
        if mode == 'physical':
            assert abs(clear - (L['width'] - W)) < tol, (k, clear, L['width'])
        else:
            assert abs(clear - sc * (L['width'] - W)) < tol, (k, clear, sc, L['width'])
    assert len(out) > 10
    assert (r.get('support') or {}).get('findings') == [], 'no (preliminary) support finding'
    # Preserve: the architecture scales in the Designer — the cut position
    # scales with the host (center_s · k), the width stays physical
    # (the placement is a translation; the variant carries the scale)
    if mode == 'physical':
        assert all(i['transform']['scale'] == 1.0 for i in r['instances'])
    else:
        assert min(i['transform']['scale'] for i in r['instances']) < 0.98


@pytest.mark.parametrize('host', ['circle', 'shallow', 's_curve'])
def test_gate5_print_plan_never_prints_through_the_curved_opening(client, host):
    doc = host_doc(host)
    doc['id'] = 'b'
    t = target(source(host))
    pos = centre(t, host)
    a = _assembly([_opening(pos=pos)])
    r, g, designs, ws = _run(client, doc, a)
    prep = next(p for p in r['profiles'] if p['id'] == 'P')
    assert prep['valid'], prep['errors']
    p = client.post('/api/assembly/print_plan', json={'assembly': a, 'designs': designs, 'wall_systems': ws,
                                                     'detail': 'full'}).get_json()
    assert not p.get('error'), p.get('error')
    plan = p['plan']
    lo, hi = band(samples(g[r['instances'][0]['geometry_key']]['polylines'], t))
    cut = {L['layer']: L for L in prep['layers']}
    runs_cut, runs_uncut = [], []
    for li, L in enumerate(plan['layers']):
        prints = [seg for st in L.get('steps') or [] if st.get('type') == 'run' for seg in st.get('segments') or []
                  if seg.get('kind') in ('print', 'retrace')]
        assert prints, li
        assert L['placement']['scale'] == 1.0                   # (no transform: plan XY = design XY)
        (runs_cut if li in cut else runs_uncut).append(L['runs'])
        if li not in cut or cut[li]['width'] < 2 * W:
            continue
        w = cut[li]['width']
        inside = [q for seg in prints for q in _dense(seg['pts'], False, 0.25)
                  if lo - 0.1 <= t.frame(q)[1] <= hi + 0.1 and abs(rel(t, t.frame(q)[0], pos)) < w / 2 - W / 2 - 0.1]
        assert inside == [], (host, li, len(inside))
    # the opening adds no fragmentation: an open wall cut by it prints its two
    # pieces, a loop cut open stays one piece
    assert max(runs_cut) <= max(runs_uncut) + 1, (runs_uncut, runs_cut)
