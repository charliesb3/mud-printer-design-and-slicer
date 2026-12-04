"""
CUBIC BÉZIER walls in the Assembly (2026-10-21): an S-curve wall (the
Designer's Curve, `CubicBezierPath`) is an ordinary wall through the real
endpoints — a single-centre Assembly transform (Scale construction and
Preserve physical dimensions) places / re-resolves it, a self-supporting
opening on it stays attached to the host, nothing needs support, and the
print plan prints it. (Static / through-Z / Wall Systems / print-plan gates
of the opening on this host: test_curved_openings.py host 's_curve'.)
"""
import math
import os
import sys

import pytest

HERE = os.path.dirname(__file__)
sys.path.insert(0, HERE)

import test_curved_openings as G  # noqa: E402


@pytest.fixture(scope='module')
def client():
    os.environ['LAYER_ASSEMBLY_WORKERS'] = '0'
    from app import app
    app.config['TESTING'] = True
    with app.test_client() as c:
        yield c


@pytest.mark.parametrize('mode', ['scale', 'physical'])
def test_s_curve_wall_with_an_opening_under_a_single_centre_scale(client, mode):
    doc = G.host_doc('s_curve')
    doc['id'] = 'b'
    t = G.target(G.source('s_curve'))
    pos = 0.3 * t.length
    a = G._assembly([G._opening(pos=pos)], mode=mode, scale_in=0.1)
    r, g, designs, ws = G._run(client, doc, a)
    prep = next(p for p in r['profiles'] if p['id'] == 'P')
    assert prep['valid'], prep['errors']
    assert (r.get('support') or {}).get('findings') == []
    if mode == 'physical':
        assert all(i['transform']['scale'] == 1.0 for i in r['instances'])
    else:
        assert min(i['transform']['scale'] for i in r['instances']) < 0.98
    widest = max(prep['layers'], key=lambda L: L['width'])
    k = widest['layer']
    inst = r['instances'][k]
    polys = G._world(inst, g[inst['geometry_key']]['polylines'])
    # the host as placed on this layer (Preserve: scaled about the footprint
    # centre in the Designer, the placement a translation; Scale: the placement)
    dt = inst.get('design_transform') or inst['transform']
    pl = lambda q: (dt['scale'] * q[0] + dt['tx'], dt['scale'] * q[1] + dt['ty'])   # noqa: E731
    host = [pl(q) for q in t.points]
    from layer_assembly.profiles import WallTarget
    tw = WallTarget('C', None, host[0], host[-1], sum(math.dist(a_, b_) for a_, b_ in zip(host, host[1:])),
                    points=tuple(host))
    c = tw.length * pos / t.length                          # the opening scales with its host
    sm = G.samples(polys, tw, 0.25)
    lo, hi = G.band(sm)
    l_, r_ = G.clear_edges(sm, tw, c, lo - 0.1, hi + 0.1)
    assert l_ is not None and abs(0.5 * (l_ + r_) - c) < 0.5, 'attached at its place along the host'
    clear = r_ - l_
    sc = inst['transform']['scale']
    expect = (widest['width'] - G.W) if mode == 'physical' else sc * (widest['width'] - G.W)
    assert abs(clear - expect) < 0.6, (mode, clear, expect)


def test_s_curve_print_plan(client):
    doc = G.host_doc('s_curve')
    doc['id'] = 'b'
    a = G._assembly([], height=8.0)
    designs = [{'id': 'b', 'name': 'Base', 'parent': None, 'document': doc}]
    p = client.post('/api/assembly/print_plan', json={'assembly': a, 'designs': designs,
                                                     'wall_systems': doc['wall_systems'], 'detail': 'full'}).get_json()
    assert not p.get('error'), p.get('error')
    layers = p['plan']['layers']
    assert len(layers) == 8 and all(L['runs'] == 1 and L['print_length'] > 260 for L in layers)
