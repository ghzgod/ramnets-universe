"""Procedural PBR materials for the Ranger exterior. Every pattern is drawn in metres on the metric UV map `MUV`
(u = metres aft along the hull, v = metres around the section) so panel size is physical. Each material exposes
base colour, roughness, metallic and a bump height; bake.py reads those four back into one atlas."""
import json
import math
import os

import bpy

T = None  # active node tree
SIDE = None  # world-x sign, breaks the mirror symmetry of the grime


def setin(sock, v):
    if isinstance(v, V):
        if isinstance(v.x, (int, float)):
            sock.default_value = v.x if sock.type == 'VALUE' else (v.x,) * len(sock.default_value)
        elif isinstance(v.x, tuple):
            sock.default_value = v.x
        else:
            T.links.new(v.x, sock)
    elif isinstance(v, (int, float)):
        if sock.type in ('VALUE',):
            sock.default_value = v
        else:
            sock.default_value = (v,) * len(sock.default_value)
    elif isinstance(v, tuple):
        sock.default_value = v
    else:
        T.links.new(v, sock)


class V:
    def __init__(self, x):
        self.x = x

    def _m(op, a, b=None, c=None, clamp=False):
        n = T.nodes.new('ShaderNodeMath')
        n.operation = op
        n.use_clamp = clamp
        for i, v in enumerate((a, b, c)):
            if v is not None:
                setin(n.inputs[i], v)
        return V(n.outputs[0])

    def __add__(s, o): return V._m('ADD', s, o)
    def __radd__(s, o): return V._m('ADD', o, s)
    def __sub__(s, o): return V._m('SUBTRACT', s, o)
    def __rsub__(s, o): return V._m('SUBTRACT', o, s)
    def __mul__(s, o): return V._m('MULTIPLY', s, o)
    def __rmul__(s, o): return V._m('MULTIPLY', o, s)
    def __truediv__(s, o): return V._m('DIVIDE', s, o)
    def __rtruediv__(s, o): return V._m('DIVIDE', o, s)


def fl(a): return V._m('FLOOR', a)
def fr(a): return V._m('FRACT', a)
def mn(a, b): return V._m('MINIMUM', a, b)
def mx(a, b): return V._m('MAXIMUM', a, b)
def ab(a): return V._m('ABSOLUTE', a)
def sat(a): return V._m('ADD', a, 0.0, clamp=True)
def pw(a, b): return V._m('POWER', a, b)
def sn(a): return V._m('SINE', a)
def at2(a, b): return V._m('ARCTAN2', a, b)
def sq(a): return V._m('SQRT', a)


def rng(a, i0, i1, o0=0.0, o1=1.0, smooth=True, clamp=True):
    n = T.nodes.new('ShaderNodeMapRange')
    n.data_type = 'FLOAT'
    n.interpolation_type = 'SMOOTHSTEP' if smooth else 'LINEAR'
    n.clamp = clamp
    for k, v in zip(('Value', 'From Min', 'From Max', 'To Min', 'To Max'), (a, i0, i1, o0, o1)):
        setin(n.inputs[k], v)
    return V(n.outputs[0])


def mixc(c0, c1, t):
    n = T.nodes.new('ShaderNodeMix')
    n.data_type = 'RGBA'
    setin(n.inputs['Factor'], t)
    setin(n.inputs[6], c0 if not isinstance(c0, (int, float)) else (c0, c0, c0, 1))
    setin(n.inputs[7], c1 if not isinstance(c1, (int, float)) else (c1, c1, c1, 1))
    return V(n.outputs[2])


def mixf(a, b, t):
    n = T.nodes.new('ShaderNodeMix')
    n.data_type = 'FLOAT'
    setin(n.inputs['Factor'], t)
    setin(n.inputs[2], a)
    setin(n.inputs[3], b)
    return V(n.outputs[0])


def col(r, g, b): return (r, g, b, 1.0)


def xyz(x, y, z=0.0):
    n = T.nodes.new('ShaderNodeCombineXYZ')
    setin(n.inputs[0], x)
    setin(n.inputs[1], y)
    setin(n.inputs[2], z)
    return V(n.outputs[0])


def sep(v):
    n = T.nodes.new('ShaderNodeSeparateXYZ')
    setin(n.inputs[0], v)
    return V(n.outputs[0]), V(n.outputs[1]), V(n.outputs[2])


def noise(vec, scale, detail=5.0, rough=0.55, w=0.0):
    n = T.nodes.new('ShaderNodeTexNoise')
    n.noise_dimensions = '3D'
    setin(n.inputs['Vector'], vec)
    setin(n.inputs['Scale'], scale)
    setin(n.inputs['Detail'], detail)
    setin(n.inputs['Roughness'], rough)
    return V(n.outputs['Fac'])


def hashf(vec):
    n = T.nodes.new('ShaderNodeTexWhiteNoise')
    n.noise_dimensions = '3D'
    setin(n.inputs['Vector'], vec)
    return V(n.outputs['Value'])


def vor(vec, scale, rnd=1.0, feat='F1', out='Distance'):
    n = T.nodes.new('ShaderNodeTexVoronoi')
    n.voronoi_dimensions = '3D'
    n.feature = feat
    setin(n.inputs['Vector'], vec)
    setin(n.inputs['Scale'], scale)
    setin(n.inputs['Randomness'], rnd)
    return V(n.outputs[out])


def uv():
    n = T.nodes.new('ShaderNodeUVMap')
    n.uv_map = 'MUV'
    return sep(V(n.outputs[0]))[0:2]


def tiles(U, Vv, tw, th, round_r, brick=0.5):
    """brick pattern: returns (edge distance in metres, cell hash, raised 0..1 pillow, seam 0..1)"""
    row = fl(Vv / th)
    par = fr(row * 0.5) * 2.0
    cx = U / tw + par * brick
    fx = fr(cx)
    fy = fr(Vv / th)
    dx = mn(fx, 1.0 - fx) * tw
    dy = mn(fy, 1.0 - fy) * th
    e = mn(dx, dy)
    cid = hashf(xyz(fl(cx) * 1.37 + 0.31, row * 1.91 + 0.17, 0.5))
    pillow = rng(e, 0.0, round_r)
    seam = 1.0 - rng(e, 0.003, 0.012)
    return e, cid, pillow, seam


def gradeU(U, a, b):  # 0..1 ramp along the hull
    return rng(U, a, b)


# ---------------------------------------------------------------------------- materials
def _win_centres():
    here = os.path.dirname(os.path.abspath(__file__))
    out = []
    for w in json.load(open(os.path.join(here, 'windows.json')))['windows']:
        if w['kind'] != 'window' or sum(p[1] for p in w['poly']) <= 0:
            continue
        n = len(w['poly'])
        cu = sum(p[0] for p in w['poly']) / n
        cv = sum(p[1] for p in w['poly']) / n * 1.03
        r = math.sqrt(max(0.05, 0.5 * abs(sum(w['poly'][i][0] * w['poly'][(i + 1) % n][1] - w['poly'][(i + 1) % n][0] * w['poly'][i][1] for i in range(n)))) / math.pi)
        out.append((cu, cv, r))
    return out


def seam_d(f, period):
    """distance in metres to the nearest line of a family of parallel lines at spacing `period`"""
    x = fr(f / period)
    return mn(x, 1.0 - x) * period


def m_cream(U, Vv):
    p = xyz(U, Vv, SIDE)
    g = T.nodes.new('ShaderNodeNewGeometry')
    nz = sep(V(g.outputs['Normal']))[2]
    big = noise(p, 0.9, 6.0)
    mid = noise(p, 4.0, 6.0)
    fine = noise(p, 38.0, 3.0)
    jit = noise(p, 1.3, 3.0) * 0.18
    # smooth cream tile with fine radial and triangular seams (about 2 mm), low contrast
    d1 = seam_d(Vv + jit, 1.15)
    d2 = seam_d(U * 0.5 + Vv * 0.866 + jit, 1.35)
    d3 = seam_d(U * 0.5 - Vv * 0.866 - jit, 1.35)
    dmin = mn(d1, mn(d2, d3))
    seam = 1.0 - rng(dmin, 0.0012, 0.0034)
    streak = noise(xyz(U * 1.1, Vv * 1.1, 0.3), 1.0, 5.0)
    dxr, dyr = (U - 3.0) * 0.55, Vv - 1.85
    rcs = 1.0 - rng(sq(dxr * dxr + dyr * dyr), 0.1, 1.1)
    soot = rng(streak * 0.25 + big * 0.45 + gradeU(U, 4.0, 11.0) * 0.3 + rcs * 0.55, 0.66, 0.98)
    # soot darkens toward the perimeter and under the blades (flanks face sideways)
    edge = (1.0 - rng(nz, 0.1, 0.85)) * (0.55 + 0.45 * mid)
    scuff = rng(fine * 0.6 + mid * 0.4, 0.66, 0.74) * rng(noise(p, 7.0, 2.0), 0.55, 0.7)
    base = mixc(col(0.86, 0.855, 0.83), col(0.82, 0.81, 0.78), rng(mid, 0.4, 0.7))
    base = mixc(base, col(0.78, 0.76, 0.71), rng(big, 0.5, 0.85) * 0.4)
    base = mixc(base, col(0.17, 0.145, 0.115), soot * 0.5)
    base = mixc(base, col(0.52, 0.5, 0.46), sat(seam * 0.35))
    base = mixc(base, col(0.10, 0.08, 0.06), sat(edge * 0.7))
    base = mixc(base, col(0.80, 0.78, 0.72), scuff * 0.4)
    rough = sat(0.84 + 0.1 * big + 0.1 * soot - 0.1 * scuff)
    h = fine * 0.0012 - seam * 0.0012
    return dict(bc=base, rough=rough, metal=0.0, h=h, hs=1.0)


def m_collar(U, Vv):
    e, cid, pillow, seam = tiles(U, Vv, 1.3, 1.0, 0.03, brick=0.0)
    p = xyz(U, Vv, SIDE)
    big = noise(p, 1.3, 6.0)
    fine = noise(p, 30.0, 4.0)
    brush = noise(xyz(U * 4.0, Vv * 60.0, 0.0), 1.0, 3.0)
    base = mixc(col(0.0075, 0.0085, 0.008), col(0.014, 0.0145, 0.014), cid * 0.5 + brush * 0.3)
    base = mixc(base, col(0.045, 0.036, 0.028), rng(big, 0.55, 0.85) * 0.6)
    base = mixc(base, col(0.12, 0.115, 0.1), rng(fine * 0.5 + brush * 0.5, 0.72, 0.8) * 0.4 * (0.4 + big))
    base = mixc(base, col(0.004, 0.004, 0.004), seam * 0.25)
    rough = sat(0.52 + 0.25 * big + 0.1 * fine)
    return dict(bc=base, rough=rough, metal=0.2 * (1.0 - big), h=pillow * 0.002 - seam * 0.0015 + fine * 0.0008, hs=1.0)


def m_tile_black(U, Vv):
    e, cid, pillow, seam = tiles(U, Vv, 1.0, 1.0, 0.02, brick=0.0)  # large panels, about 1 m
    p = xyz(U, Vv, SIDE)
    big = noise(p, 2.0, 5.0)
    fine = noise(p, 45.0, 3.0)
    base = mixc(col(0.016, 0.017, 0.017), col(0.03, 0.03, 0.028), cid * 0.7)
    base = mixc(base, col(0.045, 0.037, 0.03), rng(big, 0.58, 0.85) * 0.5)
    base = mixc(base, col(0.07, 0.07, 0.068), seam * 0.5)
    base = mixc(base, col(0.09, 0.085, 0.08), rng(fine, 0.7, 0.77) * 0.35)
    return dict(bc=base, rough=sat(0.66 + 0.2 * big), metal=0.05, h=pillow * 0.003 - seam * 0.0025 + fine * 0.001, hs=1.0)


def m_slats(U, Vv):
    p = xyz(U, Vv, SIDE)
    big = noise(p, 3.0, 4.0)
    brush = noise(xyz(U * 2.0, Vv * 70.0, 0.0), 1.0, 2.0)
    base = mixc(col(0.0085, 0.009, 0.0095), col(0.03, 0.03, 0.03), brush * 0.6 + big * 0.4)
    base = mixc(base, col(0.06, 0.05, 0.04), rng(big, 0.6, 0.85) * 0.5)
    return dict(bc=base, rough=sat(0.4 + 0.3 * big), metal=0.55, h=brush * 0.0008, hs=1.0)


def m_blade(U, Vv):
    p = xyz(U, Vv, SIDE)
    big = noise(p, 1.1, 6.0)
    brush = noise(xyz(U * 1.5, Vv * 90.0, 0.0), 1.0, 3.0)
    scr = rng(noise(xyz(U * 20.0, Vv * 5.0, 0.0), 1.0, 2.0), 0.64, 0.7)
    e, cid, pillow, seam = tiles(U, Vv, 1.6, 1.0, 0.02)
    base = mixc(col(0.05, 0.055, 0.063), col(0.07, 0.076, 0.085), brush)  # dark gunmetal
    base = mixc(base, col(0.02, 0.021, 0.024), rng(big, 0.5, 0.85) * 0.6)
    base = mixc(base, col(0.2, 0.205, 0.215), scr * 0.35)
    base = mixc(base, col(0.03, 0.03, 0.032), seam * 0.3)
    return dict(bc=base, rough=sat(0.45 + 0.25 * big - 0.1 * scr), metal=0.55, h=brush * 0.0008 - seam * 0.002, hs=1.0)


def m_alloy(U, Vv):
    p = xyz(U, Vv, SIDE)
    big = noise(p, 1.6, 5.0)
    brush = noise(xyz(U * 3.0, Vv * 120.0, 0.0), 1.0, 2.0)
    base = mixc(col(0.34, 0.345, 0.35), col(0.5, 0.505, 0.51), brush)
    base = mixc(base, col(0.08, 0.07, 0.06), rng(big, 0.55, 0.85) * 0.6)
    return dict(bc=base, rough=sat(0.3 + 0.3 * big), metal=1.0, h=brush * 0.0006, hs=1.0)


def m_deck(U, Vv):
    p = xyz(U, Vv, SIDE)
    big = noise(p, 1.4, 5.0)
    fine = noise(p, 40.0, 3.0)
    lon = ab(sn(Vv * 30.0))  # fine longitudinal ribs running fore-aft
    mesh = rng(lon, 0.0, 0.5)
    e, cid, pillow, seam = tiles(U, Vv, 1.4, 0.9, 0.03, brick=0.0)
    base = mixc(col(0.62, 0.59, 0.48), col(0.58, 0.55, 0.45), cid)
    base = mixc(base, col(0.3, 0.26, 0.2), rng(big, 0.55, 0.9) * 0.25)
    base = mixc(base, col(0.5, 0.48, 0.4), (1.0 - mesh) * 0.35)
    base = mixc(base, col(0.12, 0.115, 0.1), seam * 0.4)
    base = mixc(base, col(0.1, 0.095, 0.08), 1.0 - rng(ab(U - 10.6), 0.0, 0.05))
    return dict(bc=base, rough=sat(0.72 + 0.15 * big), metal=0.0, h=mesh * 0.005 + fine * 0.0006 - seam * 0.002, hs=1.0)


def m_engine(U, Vv):
    p = xyz(U, Vv, SIDE)
    big = noise(p, 2.2, 6.0)
    fine = noise(p, 24.0, 4.0)
    peel = rng(noise(p, 9.0, 6.0) * 0.6 + big * 0.4, 0.66, 0.72)
    base = mixc(col(0.016, 0.018, 0.019), col(0.04, 0.041, 0.042), rng(big, 0.45, 0.8))  # charred graphite
    base = mixc(base, col(0.2, 0.2, 0.185), peel * 0.35)
    base = mixc(base, col(0.1, 0.1, 0.095), rng(fine, 0.7, 0.78) * 0.3)
    return dict(bc=base, rough=sat(0.55 + 0.25 * peel + 0.1 * fine), metal=0.25 * (1.0 - peel), h=peel * 0.001 + fine * 0.0008, hs=1.0)


def m_nozzle(U, Vv):
    p = xyz(U, Vv, SIDE)
    big = noise(p, 8.0, 5.0)
    crack = 1.0 - rng(vor(xyz(U * 14.0, Vv * 14.0, 0.0), 1.0, 1.0, feat='DISTANCE_TO_EDGE'), 0.0, 0.04)
    base = mixc(col(0.012, 0.011, 0.01), col(0.045, 0.042, 0.04), rng(big, 0.4, 0.8))
    base = mixc(base, col(0.015, 0.012, 0.01), rng(noise(p, 15.0, 3.0), 0.55, 0.75) * 0.7)
    base = mixc(base, col(0.006, 0.005, 0.005), crack * 0.8)
    return dict(bc=base, rough=sat(0.4 + 0.3 * big), metal=0.4, h=big * 0.001 - crack * 0.002, hs=1.0)


def m_gear(U, Vv):
    p = xyz(U, Vv, SIDE)
    big = noise(p, 3.0, 5.0)
    fine = noise(p, 40.0, 3.0)
    base = mixc(col(0.38, 0.385, 0.38), col(0.12, 0.11, 0.09), rng(big, 0.6, 0.9) * 0.3)
    base = mixc(base, col(0.55, 0.55, 0.54), rng(fine, 0.68, 0.74) * 0.5)
    return dict(bc=base, rough=sat(0.38 + 0.4 * big), metal=0.9, h=fine * 0.0008, hs=1.0)


def m_pad(U, Vv):
    p = xyz(U, Vv, SIDE)
    big = noise(p, 4.0, 5.0)
    e, cid, pillow, seam = tiles(U, Vv, 0.25, 0.2, 0.01)
    base = mixc(col(0.012, 0.012, 0.011), col(0.07, 0.065, 0.055), rng(big, 0.55, 0.85))
    base = mixc(base, col(0.004, 0.004, 0.004), seam * 0.7)
    return dict(bc=base, rough=sat(0.6 + 0.3 * big), metal=0.3, h=pillow * 0.003 - seam * 0.002, hs=1.0)


def m_hatch(U, Vv):
    p = xyz(U, Vv, SIDE)
    big = noise(p, 4.0, 5.0)
    brush = noise(xyz(U * 5.0, Vv * 90.0, 0.0), 1.0, 2.0)
    base = mixc(col(0.46, 0.47, 0.47), col(0.52, 0.53, 0.53), brush)
    base = mixc(base, col(0.1, 0.09, 0.08), rng(big, 0.55, 0.85) * 0.6)
    return dict(bc=base, rough=sat(0.28 + 0.3 * big), metal=1.0, h=brush * 0.0005, hs=1.0)


def m_disc(U, Vv):
    p = xyz(U, Vv, SIDE)
    big = noise(p, 3.0, 5.0)
    base = mixc(col(0.14, 0.15, 0.155), col(0.03, 0.03, 0.03), rng(big, 0.45, 0.8))
    return dict(bc=base, rough=sat(0.25 + 0.4 * big), metal=0.1, h=big * 0.0004, hs=1.0)


def m_handle(U, Vv):
    big = noise(xyz(U, Vv, SIDE), 6.0, 4.0)
    base = mixc(col(0.64, 0.4, 0.015), col(0.2, 0.1, 0.01), rng(big, 0.5, 0.85))
    return dict(bc=base, rough=sat(0.45 + 0.2 * big), metal=0.0, h=big * 0.0004, hs=1.0)


def m_panel(U, Vv):
    p = xyz(U * 3.0, Vv * 3.0, SIDE)
    big = noise(p, 1.0, 6.0)
    fine = noise(p, 14.0, 3.0)
    e, cid, pillow, seam = tiles(U, Vv, 0.55, 0.4, 0.02, brick=0.0)
    base = mixc(col(0.58, 0.57, 0.53), col(0.5, 0.49, 0.45), cid * 0.6 + big * 0.4)
    base = mixc(base, col(0.14, 0.12, 0.1), rng(big, 0.55, 0.9) * 0.55)
    base = mixc(base, col(0.06, 0.055, 0.05), sat(seam * 0.6 + (1.0 - rng(e, 0.0, 0.03)) * 0.3))
    return dict(bc=base, rough=sat(0.55 + 0.25 * big), metal=0.1, h=pillow * 0.002 - seam * 0.002 + fine * 0.0006, hs=1.0)


def m_decal_blue(U, Vv):
    r = sq((U - 0.5) * (U - 0.5) + (Vv - 0.5) * (Vv - 0.5))
    ring = 1.0 - rng(ab(r - 0.385), 0.0, 0.02)
    chev = (1.0 - rng(ab((Vv - 0.42) - ab(U - 0.5) * 0.9), 0.03, 0.06)) * rng(r, 0.3, 0.27)
    wh = ab(sn(U * 9.0)) * (1.0 - rng(ab(Vv - 0.5 + (U - 0.5) * 0.35), 0.03, 0.05)) * rng(r, 0.28, 0.2)
    base = mixc(col(0.03, 0.075, 0.2), col(0.7, 0.7, 0.68), sat(ring + wh * 0.0))
    base = mixc(base, col(0.5, 0.03, 0.04), chev)
    base = mixc(base, col(0.2, 0.18, 0.15), noise(xyz(U * 8.0, Vv * 8.0, SIDE), 1.0, 3.0) * 0.25)
    return dict(bc=base, rough=0.6, metal=0.0, h=0.0, hs=0.0)


def m_decal_flag(U, Vv):
    st = rng(ab(sn(Vv * 3.14159 * 6.5)), 0.2, 0.8, 0.0, 1.0)
    canton = rng(U, 0.42, 0.40) * rng(Vv, 0.46, 0.48)
    base = mixc(col(0.5, 0.02, 0.035), col(0.66, 0.65, 0.62), rng(sn(Vv * 3.14159 * 6.5 + 1.5708), -0.05, 0.05))
    base = mixc(base, col(0.0137, 0.04, 0.2), canton)
    base = mixc(base, col(0.2, 0.18, 0.15), noise(xyz(U * 8.0, Vv * 8.0, SIDE), 1.0, 3.0) * 0.25)
    return dict(bc=base, rough=0.6, metal=0.0, h=0.0, hs=0.0)


def m_decal_haz(U, Vv):
    st = rng(fr((U + Vv) * 5.0), 0.47, 0.53)
    base = mixc(col(0.62, 0.42, 0.01), col(0.01, 0.01, 0.01), st)
    edge = rng(mn(mn(U, 1.0 - U) * 1.0, mn(Vv, 1.0 - Vv) * 2.0), 0.0, 0.05)
    base = mixc(col(0.01, 0.01, 0.01), base, edge)
    base = mixc(base, col(0.2, 0.18, 0.15), noise(xyz(U * 8.0, Vv * 8.0, SIDE), 1.0, 3.0) * 0.3)
    return dict(bc=base, rough=0.6, metal=0.0, h=0.0, hs=0.0)


def m_decal_stencil(U, Vv):
    cx = fl(U * 18.0)
    cell = hashf(xyz(cx * 1.7 + 0.3, 0.5, 0.5))
    inx = rng(ab(fr(U * 18.0) - 0.5), 0.34, 0.3)
    bar = inx * rng(cell, 0.3, 0.31) * rng(ab(Vv - 0.5), 0.4, 0.38)
    base = mixc(col(0.57, 0.56, 0.52), col(0.012, 0.012, 0.012), bar)
    return dict(bc=base, rough=0.6, metal=0.0, h=0.0, hs=0.0)


def m_scorch(U, Vv):
    dx, dy = U - 0.5, Vv - 0.5
    r = sq(dx * dx + dy * dy) * 2.0
    ang = at2(dy, dx)
    st = noise(xyz(ang * 2.2, r * 0.7, 0.0), 1.0, 4.0)
    base = mixc(col(0.016, 0.018, 0.019), col(0.07, 0.05, 0.032), rng(st, 0.5, 0.8) * (1.0 - rng(r, 0.3, 1.0)))
    base = mixc(base, col(0.2, 0.19, 0.16), rng(noise(xyz(U * 9.0, Vv * 9.0, 1.0), 1.0, 4.0), 0.68, 0.74) * 0.5)
    return dict(bc=base, rough=sat(0.6 + 0.2 * st), metal=0.1, h=st * 0.0015, hs=1.0)


BUILD = dict(cream=m_cream, collar=m_collar, tile_black=m_tile_black, slats=m_slats, blade=m_blade, alloy=m_alloy, deck=m_deck,
             engine=m_engine, nozzle=m_nozzle, gear=m_gear, pad=m_pad, hatch=m_hatch, handle=m_handle,
             panel=m_panel, decal_blue=m_decal_blue, decal_flag=m_decal_flag, decal_haz=m_decal_haz, decal_stencil=m_decal_stencil, scorch=m_scorch)
FLAT = dict(glass=((0.1, 0.115, 0.13, 1), 0.12, 0.0), port=((0.42, 0.44, 0.43, 1), 0.38, 0.0), disc=((0.32, 0.34, 0.35, 1), 0.2, 0.0), shell_in=((0.35, 0.34, 0.3, 1), 0.9, 0.0))


def make_material(name):
    global T, SIDE
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    T = m.node_tree
    for n in list(T.nodes):
        if n.type != 'OUTPUT_MATERIAL':
            T.nodes.remove(n)
    out = [n for n in T.nodes if n.type == 'OUTPUT_MATERIAL'][0]
    bsdf = T.nodes.new('ShaderNodeBsdfPrincipled')
    T.links.new(bsdf.outputs['BSDF'], out.inputs['Surface'])
    if name in FLAT:
        c, r, mt = FLAT[name]
        bsdf.inputs['Base Color'].default_value = c
        bsdf.inputs['Roughness'].default_value = r
        bsdf.inputs['Metallic'].default_value = mt
        if name == 'glass':
            bsdf.inputs['Specular IOR Level'].default_value = 0.45
        if name == 'disc':
            bsdf.inputs['Alpha'].default_value = 0.55
        m['flat'] = 1
        return m
    U, Vv = uv()
    g = T.nodes.new('ShaderNodeNewGeometry')
    SIDE = V._m('SIGN', sep(V(g.outputs['Position']))[0]) * 9.0
    d = BUILD[name](U, Vv)
    setin(bsdf.inputs['Base Color'], d['bc'])
    setin(bsdf.inputs['Roughness'], d['rough'])
    setin(bsdf.inputs['Metallic'], d['metal'])
    bump = T.nodes.new('ShaderNodeBump')
    setin(bump.inputs['Height'], d['h'])
    bump.inputs['Strength'].default_value = d['hs']
    bump.inputs['Distance'].default_value = 1.0
    T.links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    # probes for the baker: three emission shaders, one per channel
    for tag, v in (('bc', d['bc']), ('rough', d['rough']), ('metal', d['metal'])):
        em = T.nodes.new('ShaderNodeEmission')
        em.name = 'probe_' + tag
        if tag == 'bc':
            setin(em.inputs['Color'], v)
        else:
            setin(em.inputs['Color'], xyz(v, v, v))
    return m
