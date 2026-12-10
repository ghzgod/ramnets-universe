"""Craft constants and 2D/3D helpers, hull frame: metres, +x starboard, +y up, forward = -z.

The one source of the numbers the flight, camera and walking code read. `python3 tools/ship/params.py` writes
src/ship/shipConstants.js from them (checked in); build_ship.py imports this module for the geometry.
"""
import json
import math
import os
import sys

# ---------------------------------------------------------------- hull planform and section
NOSE_Z, STERN_Z, R_FRONT = -9.0, 7.4, 0.7
RIM_R, RIM_MID = 0.18, -0.2
CH_TOP, CH_BOT = 0.55, 0.7
WALL = 0.1
DECK_Y, FLOOR_Y, LEDGE_Y, AFT_Z = 0.35, -0.75, 0.25, 5.74
FOOT = [(-1.25, -4.6), (1.25, -4.6), (1.85, -3.2), (1.95, 0.5), (1.7, 4.6), (1.1, 5.8), (-1.1, 5.8), (-1.7, 4.6), (-1.95, 0.5), (-1.85, -3.2)]
CROWN_Y, CROWN_PEAK, CROWN_C, CROWN_K = 1.3, 1.38, (0.0, 0.6), 0.55
CROWN = [(CROWN_C[0] + (p[0] - CROWN_C[0]) * CROWN_K, CROWN_C[1] + (p[1] - CROWN_C[1]) * CROWN_K) for p in FOOT]
PEAK = (CROWN_C[0], CROWN_PEAK, CROWN_C[1])
MID_IN = (0.0, 0.7, 0.6)


def rim_half(z):
    return 3.1 + (1.9 - 3.1) * (z + 9) / 16.4


def deck_y_at(z):
    return DECK_Y if z >= -6.5 else (0.05 if z <= -8.4 else 0.05 + 0.3 * (z + 8.4) / 1.9)


def belly_y_at(z):
    return -0.95 if z >= -7 else (-0.55 if z <= -8.6 else -0.55 - 0.4 * (z + 8.6) / 1.6)


# ---------------------------------------------------------------- stern, ducts, hatch, RCS
NOZZLES = [dict(name='port', x=-1.1, y=-0.25, w=0.8, h=0.55), dict(name='starboard', x=1.1, y=-0.25, w=0.8, h=0.55)]
DUCT_DEPTH, LIP = 0.6, 0.15
EXIT_Z = round(STERN_Z + LIP, 4)
THROAT_Z = STERN_Z - DUCT_DEPTH + 0.03
STERN_HOLES = [dict(x=-1.65, y=0.0, r=0.09), dict(x=1.65, y=0.0, r=0.09), dict(x=-1.65, y=-0.6, r=0.09), dict(x=1.65, y=-0.6, r=0.09)]
HATCH = dict(x=0.0, y=-0.3, r=0.55)
WING_Y, WING_TIP_OUT, WING_THICK = -0.3, 2.6, 0.06
# nose RCS pods: centre, half extents ( x outward face on the rim line )
NOSE_POD_Z = -7.95
NOSE_POD_HALF = (0.3, 0.135, 0.45)
NOSE_POD_Y = 0.035
SEAT = dict(x=-0.6, y=0.72, z=-2.75)  # the pilot's eye in the hull frame


def rcs_thrusters():
    out = []
    cx = rim_half(NOSE_POD_Z) - 0.3
    hx, hy, hz = NOSE_POD_HALF
    for side in (-1, 1):
        x = side * cx
        faces = [((0, 1, 0), (x, NOSE_POD_Y + hy, NOSE_POD_Z)), ((0, -1, 0), (x, NOSE_POD_Y - hy, NOSE_POD_Z)),
                 ((0, 0, -1), (x, NOSE_POD_Y, NOSE_POD_Z - hz)), ((side, 0, 0), (x + side * hx, NOSE_POD_Y, NOSE_POD_Z))]
        for d, p in faces:
            pos = tuple(p[i] + d[i] * 0.03 for i in range(3))
            out.append(dict(pos=pos, dir=d, name='nose'))
    for h in STERN_HOLES:
        out.append(dict(pos=(h['x'], h['y'], STERN_Z + 0.05), dir=(0, 0, 1), name='tail'))
    for t in out:
        p, d = t['pos'], t['dir']
        t['torque'] = (p[2] * d[1] - p[1] * d[2], p[0] * d[2] - p[2] * d[0], p[1] * d[0] - p[0] * d[1])  # pos x ( -dir ): the reaction on the craft
    return out


# ---------------------------------------------------------------- cabin
PLATFORM_Y, STEP_Z, BULK_Z = -0.45, -1.4, 2.6
DOOR_W, DOOR_H = 0.9, 1.8
WARM, COOL, AMBER = [1.0, 0.86, 0.68], [0.45, 0.62, 1.0], [1.0, 0.62, 0.2]


def warm_l(x):
    return dict(a=[x, 1.05, -0.6], b=[x, 1.05, 3.6], col=WARM, k=2.2)


CABIN_LIGHTS = [
    warm_l(-0.8), warm_l(0.8),
    dict(a=[-0.5, 1.1, -0.5], b=[0.5, 1.1, -0.5], col=WARM, k=1.6),
    dict(a=[-0.9, -0.36, -4.3], b=[0.9, -0.36, -4.3], col=COOL, k=0.45),
    dict(a=[-1.38, 0.0, 1.0], b=[-1.38, 0.0, 2.5], col=COOL, k=1.0),
    dict(a=[1.38, 0.0, 1.0], b=[1.38, 0.0, 2.5], col=COOL, k=1.0),
    dict(a=[-0.85, 0.05, 5.6], b=[-0.85, 0.05, 5.6], col=AMBER, k=1.4, glow=True),
]
WALK_AREAS = [  # floor, x0, z0, x1, z1 ( hull frame )
    (PLATFORM_Y, -1.05, -4.28, 1.05, STEP_Z),
    (FLOOR_Y, -0.85, STEP_Z, 0.85, BULK_Z - 0.1),
    (FLOOR_Y, -0.35, BULK_Z - 0.1, 0.35, BULK_Z + 0.15),
    (FLOOR_Y, -0.9, BULK_Z + 0.15, 0.9, 4.4),
]


# ---------------------------------------------------------------- 2D helpers ( polygons are lists of ( x, y ) )
def clip2(poly, a, b, c):
    """Keep the part of the polygon where a x + b y >= c."""
    out = []
    n = len(poly)
    for i in range(n):
        p, q = poly[i], poly[(i + 1) % n]
        dp, dq = a * p[0] + b * p[1] - c, a * q[0] + b * q[1] - c
        if dp >= 0:
            out.append(p)
        if (dp >= 0) != (dq >= 0):
            t = dp / (dp - dq)
            out.append((p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t))
    return out


def area2(poly):
    return 0.5 * sum(poly[i][0] * poly[(i + 1) % len(poly)][1] - poly[(i + 1) % len(poly)][0] * poly[i][1] for i in range(len(poly)))


def ccw(poly):
    return poly if area2(poly) > 0 else poly[::-1]


def inset_convex(poly, m):
    poly = ccw(poly)
    out = poly
    n = len(poly)
    for i in range(n):
        p, q = poly[i], poly[(i + 1) % n]
        dx, dy = q[0] - p[0], q[1] - p[1]
        L = math.hypot(dx, dy)
        if L < 1e-9:
            continue
        nx, ny = -dy / L, dx / L  # inward for ccw
        out = clip2(out, nx, ny, nx * p[0] + ny * p[1] + m)
        if len(out) < 3:
            return []
    return out


def clip_convex(poly, clip):
    out = ccw(poly)
    cl = ccw(clip)
    n = len(cl)
    for i in range(n):
        p, q = cl[i], cl[(i + 1) % n]
        dx, dy = q[0] - p[0], q[1] - p[1]
        L = math.hypot(dx, dy)
        out = clip2(out, -dy / L, dx / L, (-dy * p[0] + dx * p[1]) / L)
        if len(out) < 3:
            return []
    return out


def diff_convex(poly, clip):
    """poly minus a convex polygon, as a list of convex pieces."""
    cl = ccw(clip)
    n = len(cl)
    pieces, rest = [], ccw(poly)
    for i in range(n):
        p, q = cl[i], cl[(i + 1) % n]
        dx, dy = q[0] - p[0], q[1] - p[1]
        L = math.hypot(dx, dy)
        a, b, c = -dy / L, dx / L, (-dy * p[0] + dx * p[1]) / L  # inside half: a x + b y >= c
        outside = clip2(rest, -a, -b, -c)
        if len(outside) >= 3 and abs(area2(outside)) > 1e-9:
            pieces.append(outside)
        rest = clip2(rest, a, b, c)
        if len(rest) < 3:
            break
    return pieces


def centroid2(poly):
    A = area2(poly)
    if abs(A) < 1e-12:
        return (sum(p[0] for p in poly) / len(poly), sum(p[1] for p in poly) / len(poly))
    cx = cy = 0.0
    for i in range(len(poly)):
        p, q = poly[i], poly[(i + 1) % len(poly)]
        f = p[0] * q[1] - q[0] * p[1]
        cx += (p[0] + q[0]) * f
        cy += (p[1] + q[1]) * f
    return (cx / (6 * A), cy / (6 * A))


# ---------------------------------------------------------------- 3D helpers ( tuples )
def sub(a, b): return (a[0] - b[0], a[1] - b[1], a[2] - b[2])
def add(a, b): return (a[0] + b[0], a[1] + b[1], a[2] + b[2])
def mul(a, s): return (a[0] * s, a[1] * s, a[2] * s)
def dot(a, b): return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
def cross(a, b): return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])
def norm(a):
    L = math.sqrt(dot(a, a)) or 1.0
    return (a[0] / L, a[1] / L, a[2] / L)
def lerp(a, b, t): return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)


def f3(p, y):
    return (p[0], y, p[1])


# ---------------------------------------------------------------- dome facets and crowns
N_FOOT = len(FOOT)


def _facet(i):
    j = (i + 1) % N_FOOT
    a, b, c, d = f3(FOOT[i], DECK_Y), f3(FOOT[j], DECK_Y), f3(CROWN[j], CROWN_Y), f3(CROWN[i], CROWN_Y)
    n = norm(cross(sub(b, a), sub(d, a)))
    if dot(n, sub(a, MID_IN)) < 0:
        n = mul(n, -1)
    return dict(i=i, j=j, quad=[a, b, c, d], n=n, d=dot(n, a))


def _crown(i):
    j = (i + 1) % N_FOOT
    a, b = f3(CROWN[i], CROWN_Y), f3(CROWN[j], CROWN_Y)
    n = norm(cross(sub(b, a), sub(PEAK, a)))
    if n[1] < 0:
        n = mul(n, -1)
    return dict(i=i, j=j, tri=[a, b, PEAK], n=n, d=dot(n, a))


FACETS = [_facet(i) for i in range(N_FOOT)]
CROWNS = [_crown(i) for i in range(N_FOOT)]
# the cavity above the ledge: inner skin planes ( outer offset by WALL )
UPPER = ([dict(n=f['n'], d=f['d'] - WALL, tag='facet', i=f['i']) for f in FACETS]
         + [dict(n=c['n'], d=c['d'] - WALL, tag='crown', i=c['i']) for c in CROWNS]
         + [dict(n=(0, -1, 0), d=-LEDGE_Y, tag='ledge'), dict(n=(0, 0, 1), d=AFT_Z, tag='aft')])


def upper_section_y(y0):
    poly = [(-9, -9), (9, -9), (9, 12), (-9, 12)]
    for p in UPPER:
        if p['tag'] == 'ledge':
            continue
        n = p['n']
        poly = clip2(poly, -n[0], -n[2], -(p['d'] - n[1] * y0))
    return poly


LEDGE_POLY = upper_section_y(LEDGE_Y)


def _plan():
    q = upper_section_y(LEDGE_Y)
    q = clip2(q, -1, 0, -1.75)
    q = clip2(q, 1, 0, -1.75)
    k = (1.9 - 3.1) / 16.4
    c0 = 3.1 + k * 9 - 0.56
    q = clip2(q, -1, k, -c0)
    q = clip2(q, 1, k, -c0)
    return q


PLAN = _plan()


def ceiling_planes():
    return [dict(n=list(p['n']), d=p['d']) for p in UPPER if p['n'][1] > 1e-3 and p['tag'] != 'ledge']


# ---------------------------------------------------------------- windows ( the dome's 18 panes, on the outer planes )
MULL = 0.04


def _frame_of(q):
    a, b, _, d = q
    e1 = norm(sub(b, a))
    up = sub(d, a)
    up = sub(up, mul(e1, dot(up, e1)))
    e2 = norm(up)
    to2 = lambda p: (dot(sub(p, a), e1), dot(sub(p, a), e2))
    to3 = lambda p: add(add(a, mul(e1, p[0])), mul(e2, p[1]))
    return to2, to3


def _shrink(poly):
    return inset_convex(poly, MULL)


def _front_panes(R):
    xs, ys = [p[0] for p in R], [p[1] for p in R]
    mid, vm = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
    out = []
    for side in (-1, 1):
        half = clip2(R, side, 0, side * mid + 0.01)
        for up in (-1, 1):
            out.append(_shrink(clip2(half, 0, up, up * vm)))
    return out


def _halves(R):
    vs = [p[1] for p in R]
    vm = (min(vs) + max(vs)) / 2
    return [_shrink(clip2(R, 0, up, up * vm)) for up in (-1, 1)]


def _triangles(R, zof):
    vs = [p[1] for p in R]
    v0, v1 = min(vs), max(vs)
    bot = [p for p in R if p[1] < v0 + 1e-6]
    top = [p for p in R if p[1] > v1 - 1e-6]
    mb = ((bot[0][0] + bot[-1][0]) / 2, v0)
    mt = ((top[0][0] + top[-1][0]) / 2, v1)
    dx, dy = mt[0] - mb[0], mt[1] - mb[1]
    best = None
    for s in (-1, 1):
        nx, ny = s * dy, -s * dx
        half = clip2(R, nx, ny, nx * mb[0] + ny * mb[1])
        if len(half) < 3:
            continue
        zc = zof(centroid2(half))
        if best is None or zc < best[1]:
            best = (half, zc)
    H = best[0]
    hv = [p[1] for p in H]
    h0, h1 = min(hv), max(hv)
    bp = sorted([p for p in H if p[1] < h0 + 1e-6], key=lambda p: p[0])
    tp = sorted([p for p in H if p[1] > h1 - 1e-6], key=lambda p: p[0])
    b0, b1, t0, t1 = bp[0], bp[-1], tp[0], tp[-1]
    lp = lambda a, b, t: (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
    bm, ta, tb = lp(b0, b1, 0.5), lp(t0, t1, 1 / 3), lp(t0, t1, 2 / 3)
    return [_shrink(t) for t in ([b0, bm, ta], [ta, tb, bm], [bm, b1, tb])]


CROWN_LEFT = [
    [(-0.04, -2.0), (-0.5, -2.0), (-0.4, -1.5), (-0.04, -1.4)],
    [(-0.04, -1.22), (-0.34, -1.28), (-0.19, -0.62), (-0.04, -0.6)],
]


def build_panes():
    panes = []
    for f in FACETS:
        to2, to3 = _frame_of(f['quad'])
        poly2 = [to2(p) for p in f['quad']]
        R = inset_convex(poly2, 0.04 - MULL)
        lst = []
        if f['i'] == 0:
            lst = _front_panes(R)
        elif f['i'] in (1, 9):
            lst = _halves(R)
        elif f['i'] in (2, 8):
            lst = _triangles(R, lambda c: to3(c)[2])
        for p in lst:
            if len(p) >= 3:
                panes.append(dict(kind='facet', idx=f['i'], n=f['n'], poly=[to3(q) for q in p]))
    c0 = CROWNS[0]
    a, b, pk = c0['tri']
    n = c0['n']
    y = lambda x, z: (c0['d'] - n[0] * x - n[2] * z) / n[1]
    room = inset_convex([(p[0], p[2]) for p in (a, b, pk)], 0.1)
    alls = CROWN_LEFT + [[(-p[0], p[1]) for p in w][::-1] for w in CROWN_LEFT]
    for w in alls:
        q = clip_convex(w, room)
        if len(q) < 3 or abs(area2(q)) < 1e-4:
            continue
        panes.append(dict(kind='crown', idx=0, n=n, poly=[(p[0], y(p[0], p[1]), p[1]) for p in q]))
    return panes


PANES = build_panes()


# ---------------------------------------------------------------- the generated module
def hull_table():
    zs = [-9, -8.3, -7, -5, -3, 0, 3, 5, 7.4]
    out = []
    for z in zs:
        w = math.sqrt(max(0, 0.49 - (z + 8.3) ** 2)) + rim_half(-8.3) - R_FRONT if z <= -8.3 else rim_half(z)
        out.append(dict(z=z, w=w))
    return out


def atlas_layout():
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import atlas
    out = dict(size=atlas.ATLAS, tile=dict(px=atlas.TILE_PX, cols=atlas.TILE_COLS, n=atlas.N_TILES, m=atlas.TILE_MM / 1000),
               panel=dict(w=atlas.PANEL_W, h=atlas.PANEL_H, cols=atlas.PANEL_COLS, y0=atlas.PANEL_Y0, n=atlas.N_PANELS, mw=atlas.PANEL_MM[0] / 1000, mh=atlas.PANEL_MM[1] / 1000),
               part={k: list(atlas.part_rect(k)) for k in atlas.PARTS}, partM=atlas.PART_MM / 1000)
    try:
        import interior_atlas
        out['int'] = interior_atlas.layout()
    except ImportError:
        pass
    return out


def emit_js(path):
    th = rcs_thrusters()
    d = dict(
        SEAT=SEAT, NOZZLES=NOZZLES, EXIT_Z=EXIT_Z, THROAT_Z=THROAT_Z, STERN_HOLES=STERN_HOLES, STERN_Z=STERN_Z, HATCH=HATCH,
        HULL=hull_table(), CABIN_LIGHTS=CABIN_LIGHTS,
        RCS=[dict(pos=list(t['pos']), dir=list(t['dir']), torque=list(t['torque'])) for t in th],
        WALK=dict(eye=1.65, floor=FLOOR_Y, areas=[dict(floor=a[0], x0=a[1], z0=a[2], x1=a[3], z1=a[4]) for a in WALK_AREAS], ceiling=ceiling_planes()),
        DOME_FOOT=[list(p) for p in FOOT], BOUNDS=dict(noseZ=NOSE_Z, sternZ=STERN_Z),
        ATLAS=atlas_layout(),
    )
    src = ('// Generated by tools/ship/params.py ( python3 tools/ship/params.py ): the craft numbers the flight, camera and walking code read.\n'
           '// Hull frame, metres, +x starboard, +y up, forward = -z. Do not edit by hand.\n'
           'export const SHIP_CONSTANTS = ' + json.dumps(d, indent='\t') + ';\n')
    with open(path, 'w') as f:
        f.write(src)


if __name__ == '__main__':
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
    emit_js(os.path.join(root, 'src', 'ship', 'shipConstants.js'))
    print('panes', len(PANES), 'plan', len(PLAN), 'wrote src/ship/shipConstants.js')
