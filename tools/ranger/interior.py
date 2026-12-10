"""The Ranger cabin, built from scratch (Blender, run on the Blender host through tools/ranger/build.py).
Frame as the exterior: blender x starboard, y forward ( the narrow end with the fin tips is +7, the hatch end -7 ), z up, belly plane z = 0;
u = metres from the hatch end = y + 7 ( hull z = 7 - u ). Everything uses the `i_<cell>` material names of tools/ranger/int_atlas.py with
metric box-projected UV ( metres ), so the app's cell shader tiles it. build() returns an IB ( bmesh groups ); build.py turns them into
objects, adds the hull shell and bakes the cabin irradiance.

Layout ( u from the hatch ): airlock 1.62..2.9 between two locker banks | aft cabin 2.9..6.1 with four cryobeds along the walls, the Tars
bay in the aisle at u 4.2 | two pilot seats at u 6.55..7.1, the eye at u 6.55 | the dash face at u 7.5, the deck rising to the forward
bulkhead at u 9.2 under the roof windows. Every part stands on the floor, hangs from a wall or sits flush in the ceiling."""
import json
import math
import os
import random
import sys

import bmesh
from mathutils import Matrix, Vector as V  # noqa: F401

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import params as P  # noqa: E402

HALF = 7.0
FL = P.FLOOR
SX, SY = P.SEAT['x'], P.SEAT['y']
SHIFT = P.EYE_U - 6.55  # the pilot station sits this far forward of where it began: every cockpit u below is written as ( old u + SHIFT )
UP, DOWN = V((0, 0, 1)), V((0, 0, -1))
X_, Y_, Z_ = V((1, 0, 0)), V((0, 1, 0)), V((0, 0, 1))
import shape as SH  # noqa: E402
WINPOLY = [w['poly'] for w in json.load(open(os.path.join(HERE, 'windows.json')))['windows'] if w['kind'] in ('window', 'port')
           and all(SH.cav_half(u) - 0.12 > abs(x) and u < SH.CAV1 - 0.12 for u, x in w['poly'])]  # the panes that open into the cabin


def B(x, u, z):
    """cabin point ( x, metres from the hatch, height ) to blender"""
    return V((x, u - HALF, z))


def Eb(x, y, z):
    """eye-frame point to blender ( eye frame: +x right, +y up, -z forward; the eye is hull ( SEAT.x, SEAT.y ), u = EYE_U )"""
    return V((x + SX, P.EYE_U - HALF - z, y + SY))


def Mv(v):
    """eye-frame direction to blender"""
    return V((v[0], -v[2], v[1]))


ceil = P.ceil_u
half = P.cavity_half


class IB:
    def __init__(s):
        s.bm = {}
        s.mats = []

    def mi(s, name):
        if name not in s.mats:
            s.mats.append(name)
        return s.mats.index(name)

    def face(s, grp, pts, mat, away=None, facing=None, smooth=False):
        """add a face; the normal points away from the point `away`, or along the vector `facing`"""
        bm = s.bm.setdefault(grp, bmesh.new())
        pts = [V(p) for p in pts]
        n = V((0, 0, 0))
        for i in range(len(pts)):
            a, b = pts[i], pts[(i + 1) % len(pts)]
            n += V(((a.y - b.y) * (a.z + b.z), (a.z - b.z) * (a.x + b.x), (a.x - b.x) * (a.y + b.y)))
        if away is not None:
            flip = n.dot(sum(pts, V((0, 0, 0))) / len(pts) - V(away)) < 0
        elif facing is not None:
            flip = n.dot(facing) < 0
        else:
            flip = False
        if flip:
            pts.reverse()
        try:
            f = bm.faces.new([bm.verts.new(p) for p in pts])
        except ValueError:
            return None
        f.material_index = s.mi(mat)
        f.smooth = smooth
        return f

    def box(s, grp, c, h, mat, axes=None, mats=None):
        """c centre, h half sizes along the axes (default x, y, z); mats maps a face index (0..5) to another material"""
        c = V(c)
        ax = axes or (X_, Y_, Z_)
        pts = {(i, j, k): c + ax[0] * (h[0] * i) + ax[1] * (h[1] * j) + ax[2] * (h[2] * k) for i in (-1, 1) for j in (-1, 1) for k in (-1, 1)}
        fs = [((1, -1, -1), (1, 1, -1), (1, 1, 1), (1, -1, 1)), ((-1, -1, -1), (-1, -1, 1), (-1, 1, 1), (-1, 1, -1)),
              ((-1, 1, -1), (-1, 1, 1), (1, 1, 1), (1, 1, -1)), ((-1, -1, -1), (1, -1, -1), (1, -1, 1), (-1, -1, 1)),
              ((-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1)), ((-1, -1, -1), (-1, 1, -1), (1, 1, -1), (1, -1, -1))]
        for n, f in enumerate(fs):
            s.face(grp, [pts[q] for q in f], (mats or {}).get(n, mat), away=c)

    def cyl(s, grp, a, b, r, mat, seg=12, r2=None, caps=True, cap_mat=None, inward=False):
        a, b = V(a), V(b)
        ax = (b - a).normalized()
        e1 = ax.cross(V((1, 0, 0)) if abs(ax.x) < 0.9 else V((0, 1, 0))).normalized()
        e2 = ax.cross(e1)
        r2 = r if r2 is None else r2
        ring = lambda c, rr: [c + (e1 * math.cos(2 * math.pi * i / seg) + e2 * math.sin(2 * math.pi * i / seg)) * rr for i in range(seg)]  # noqa: E731
        ra, rb = ring(a, r), ring(b, r2)
        for i in range(seg):
            j = (i + 1) % seg
            q = [ra[i], ra[j], rb[j], rb[i]]
            mid = (q[0] + q[1] + q[2] + q[3]) / 4
            axp = a + ax * ((mid - a).dot(ax))
            s.face(grp, q, mat, facing=(axp - mid) if inward else (mid - axp), smooth=True)
        if caps:
            s.face(grp, ra, cap_mat or mat, facing=-ax)
            s.face(grp, rb, cap_mat or mat, facing=ax)

    def quad(s, grp, p0, p1, p2, p3, mat, away=None, facing=None):
        return s.face(grp, [p0, p1, p2, p3], mat, away=away, facing=facing)


# ------------------------------------------------------------------------------------------------------------ small hardware
def toggle(ib, g, p, n, t, rng):
    ang = rng.uniform(-0.45, 0.45)
    d = n * math.cos(ang) + t * math.sin(ang)
    ib.cyl(g, p, p + n * 0.008, 0.017, 'i_alloy', seg=10)
    tip = p + n * 0.008 + d * 0.05
    ib.cyl(g, p + n * 0.008, tip, 0.0066, 'i_lever', seg=8, r2=0.0052)
    ib.cyl(g, tip, tip + d * 0.01, 0.0098, 'i_lever', seg=8)


def dial(ib, g, p, n, r, t, rng, rad):
    ib.cyl(g, p, p + n * 0.014, rad + 0.006, 'i_bezel', seg=14)
    ib.cyl(g, p + n * 0.014, p + n * 0.0145, rad, 'i_legend', seg=14)
    a = rng.uniform(0, 2 * math.pi)
    d = r * math.cos(a) + t * math.sin(a)
    ib.box(g, p + n * 0.0165 + d * rad * 0.4, (rad * 0.42, 0.0012, 0.0008), 'i_lever', axes=(d, n, d.cross(n)))
    ib.cyl(g, p + n * 0.0145, p + n * 0.019, 0.004, 'i_alloy', seg=6)


def button(ib, g, p, n, rng):
    col = rng.choice(['i_cap_red', 'i_cap_amber', 'i_cap_green', 'i_cap_amber', 'i_alloy'])
    ib.cyl(g, p, p + n * 0.003, 0.0105, 'i_bezel', seg=8, caps=False)
    ib.cyl(g, p + n * 0.003, p + n * 0.0095, 0.0085, col, seg=8)


def slider(ib, g, p, n, r, t, rng):
    ib.box(g, p, (0.0035, 0.0007, 0.028), 'i_bezel_mid', axes=(r, n, t))
    ib.box(g, p + t * rng.uniform(-0.02, 0.02) + n * 0.005, (0.008, 0.005, 0.005), 'i_alloy', axes=(r, n, t))


def cluster(ib, g, p, n, r, t, rng, w, h, kind=None):
    """a dense patch of analogue hardware on a plate facing n, w x h metres"""
    k = rng.random() if kind is None else kind
    if k < 0.36:
        for row in range(max(1, int(h // 0.045))):
            for col in range(max(1, int(w // 0.034))):
                toggle(ib, g, p + r * ((col + 0.5) * 0.034 - w / 2) + t * ((row + 0.5) * 0.045 - h / 2), n, t, rng)
    elif k < 0.58:
        dial(ib, g, p, n, r, t, rng, max(0.012, min(w, h) * 0.36))
    elif k < 0.7:
        for sx in (-1, 1):
            dial(ib, g, p + r * sx * w * 0.24, n, r, t, rng, max(0.01, min(w * 0.2, h * 0.3)))
    elif k < 0.9:
        for row in range(max(1, int(h // 0.03))):
            for col in range(max(1, int(w // 0.026))):
                button(ib, g, p + r * ((col + 0.5) * 0.026 - w / 2) + t * ((row + 0.5) * 0.03 - h / 2), n, rng)
    else:
        for col in range(max(1, int(w // 0.03))):
            slider(ib, g, p + r * ((col + 0.5) * 0.03 - w / 2), n, r, t, rng)




# ------------------------------------------------------------------------------------------------------------ placement helpers
def _inside(poly, u, x):
    n, c = len(poly), False
    for i in range(n):
        (u0, x0), (u1, x1) = poly[i], poly[(i + 1) % n]
        if (x0 > x) != (x1 > x) and u < u0 + (u1 - u0) * (x - x0) / (x1 - x0):
            c = not c
    return c


def _segd(poly, u, x):
    best = 9.0
    for i in range(len(poly)):
        (u0, x0), (u1, x1) = poly[i], poly[(i + 1) % len(poly)]
        du, dx = u1 - u0, x1 - x0
        t = max(0.0, min(1.0, ((u - u0) * du + (x - x0) * dx) / max(du * du + dx * dx, 1e-9)))
        best = min(best, math.hypot(u - (u0 + du * t), x - (x0 + dx * t)))
    return best


def near_win(x, u, m=0.1):
    """true when the plan point (x, u) is inside a window or port cut, or closer to one than m metres"""
    for poly in WINPOLY:
        if _inside(poly, u, x) or _segd(poly, u, x) < m:
            return True
    return False


def grad(x, u, e=0.02):
    return (ceil(u, x + e) - ceil(u, x - e)) / (2 * e), (ceil(u + e, x) - ceil(u - e, x)) / (2 * e)


def ceil_normal(x, u):
    """unit vector pointing down out of the ceiling at (x, u), blender frame"""
    gx, gu = grad(x, u)
    return V((gx, gu, -1.0)).normalized()


def solid(ib, g, x0, x1, u0, u1, z0, top, mat, step=0.28, faces='fblrt', mats=None, embed=0.012):
    """a column from z0 up to `top` ( a height or a function of (x, u) ). When the top is a ceiling height it is sunk `embed` into the
    ceiling so the column meets it with no gap and no coincident faces."""
    T = top if callable(top) else (lambda x, u: top)
    mats = mats or {}
    nx, nu = max(1, int(math.ceil((x1 - x0) / step))), max(1, int(math.ceil((u1 - u0) / step)))
    xs = [x0 + (x1 - x0) * i / nx for i in range(nx + 1)]
    us = [u0 + (u1 - u0) * i / nu for i in range(nu + 1)]
    if 'f' in faces:
        for a, b in zip(xs, xs[1:]):
            ib.quad(g, B(a, u1, z0), B(b, u1, z0), B(b, u1, T(b, u1)), B(a, u1, T(a, u1)), mats.get('f', mat), facing=Y_)
    if 'b' in faces:
        for a, b in zip(xs, xs[1:]):
            ib.quad(g, B(a, u0, z0), B(b, u0, z0), B(b, u0, T(b, u0)), B(a, u0, T(a, u0)), mats.get('b', mat), facing=-Y_)
    if 'l' in faces:
        for a, b in zip(us, us[1:]):
            ib.quad(g, B(x0, a, z0), B(x0, b, z0), B(x0, b, T(x0, b)), B(x0, a, T(x0, a)), mats.get('l', mat), facing=-X_)
    if 'r' in faces:
        for a, b in zip(us, us[1:]):
            ib.quad(g, B(x1, a, z0), B(x1, b, z0), B(x1, b, T(x1, b)), B(x1, a, T(x1, a)), mats.get('r', mat), facing=X_)
    if 't' in faces:
        for i in range(nx):
            for j in range(nu):
                ib.quad(g, B(xs[i], us[j], T(xs[i], us[j])), B(xs[i + 1], us[j], T(xs[i + 1], us[j])), B(xs[i + 1], us[j + 1], T(xs[i + 1], us[j + 1])),
                        B(xs[i], us[j + 1], T(xs[i], us[j + 1])), mats.get('t', mat), facing=UP)


def ceil_top(x, u):
    return ceil(u, x) + 0.012


def ceil_plate(ib, g, x0, x1, u0, u1, depth, mat, side_mat=None, step=0.3, margin=0.1):
    """a flush panel on the curved ceiling: the visible face follows the ceiling `depth` below it, the sides run up into it.
    Cells that touch a window cut ( within `margin` ) are left out. Returns the cells' centre points and down normals."""
    nx, nu = max(1, int(round((x1 - x0) / step))), max(1, int(round((u1 - u0) / step)))
    xs = [x0 + (x1 - x0) * i / nx for i in range(nx + 1)]
    us = [u0 + (u1 - u0) * i / nu for i in range(nu + 1)]
    ok = {}
    for i in range(nx):
        for j in range(nu):
            pts = [(xs[i], us[j]), (xs[i + 1], us[j]), (xs[i], us[j + 1]), (xs[i + 1], us[j + 1]), ((xs[i] + xs[i + 1]) / 2, (us[j] + us[j + 1]) / 2)]
            ok[(i, j)] = not any(near_win(x, u, margin) for x, u in pts) and all(abs(x) < half(u) - 0.06 for x, u in pts[:4]) and CAV_U0 < us[j] and us[j + 1] < CAV_U1
    hang = lambda x, u: ceil(u, x) - depth  # noqa: E731
    cells = []
    for (i, j), good in ok.items():
        if not good:
            continue
        xa, xb, ua, ub = xs[i], xs[i + 1], us[j], us[j + 1]
        ib.quad(g, B(xa, ua, hang(xa, ua)), B(xb, ua, hang(xb, ua)), B(xb, ub, hang(xb, ub)), B(xa, ub, hang(xa, ub)), mat, facing=DOWN)
        sm_ = side_mat or mat
        if not ok.get((i - 1, j), False):
            ib.quad(g, B(xa, ua, hang(xa, ua)), B(xa, ub, hang(xa, ub)), B(xa, ub, ceil_top(xa, ub)), B(xa, ua, ceil_top(xa, ua)), sm_, facing=-X_)
        if not ok.get((i + 1, j), False):
            ib.quad(g, B(xb, ua, hang(xb, ua)), B(xb, ub, hang(xb, ub)), B(xb, ub, ceil_top(xb, ub)), B(xb, ua, ceil_top(xb, ua)), sm_, facing=X_)
        if not ok.get((i, j - 1), False):
            ib.quad(g, B(xa, ua, hang(xa, ua)), B(xb, ua, hang(xb, ua)), B(xb, ua, ceil_top(xb, ua)), B(xa, ua, ceil_top(xa, ua)), sm_, facing=-Y_)
        if not ok.get((i, j + 1), False):
            ib.quad(g, B(xa, ub, hang(xa, ub)), B(xb, ub, hang(xb, ub)), B(xb, ub, ceil_top(xb, ub)), B(xa, ub, ceil_top(xa, ub)), sm_, facing=Y_)
        cx, cu = (xa + xb) / 2, (ua + ub) / 2
        cells.append((B(cx, cu, hang(cx, cu)), ceil_normal(cx, cu), xb - xa, ub - ua))
    return cells


def wall_x(s, u):
    return s * half(u)


# ------------------------------------------------------------------------------------------------------------ the dash
DASH_LIP = 1.08  # hull y of the top of the dash face ( the glare shield sits on it )
U_DECK0 = 7.62 + SHIFT  # where the glare shield starts
U_BULK = 7.75 + SHIFT  # the cowl ends at the window sill, where the roof meets the nose end wall
CAV_U0, CAV_U1 = SH.CAV0 + 0.03, SH.CAV1 - 0.03


def zf(x, y):
    """the dash face plane through the five screen quads, eye frame ( x right, y up, z toward the pilot )"""
    return -0.8893 - 0.364 * y + 0.16 * (x / 1.3) ** 2


def dash_u(xh, yh):
    """metres from the hatch end of the dash face at hull (x, y)"""
    return P.EYE_U - zf(xh - SX, yh - SY)


def deck_h(x, u):
    return min(DASH_LIP + 0.3 * max(u - U_DECK0, 0.0) / 0.7, ceil(u, x) - 0.3)  # a short glare shield rising to the forward panel


def dash(ib, rng, layout):
    topY, botY = DASH_LIP - 0.03 - SY, 0.35 - SY  # the face is 0.7 m tall
    ends = []
    for s in (-1, 1):  # the face runs wall to wall: find where the face plane meets the cabin wall
        xh = s * 1.7
        for _ in range(12):
            xh = s * (half(dash_u(xh, 0.9)) - 0.012)
        ends.append(xh - SX)
    X0, X1 = ends
    pt = lambda x, y, d=0.0: Eb(x, y, zf(x, y)) + Mv((0, 0.364, 1.0)).normalized() * d  # noqa: E731
    rects = []
    for q in layout['quads'].values():
        cx, cy, _ = q['center']
        hw, hh = q['w'] / 2, q['h'] / 2
        xs_ = [cx + sx * q['right'][0] * hw + sy * q['up'][0] * hh for sx in (-1, 1) for sy in (-1, 1)]
        ys_ = [cy + sx * q['right'][1] * hw + sy * q['up'][1] * hh for sx in (-1, 1) for sy in (-1, 1)]
        rects.append((min(xs_) - 0.004, max(xs_) + 0.004, min(ys_) - 0.004, max(ys_) + 0.004))
    bez = 0.016
    inner = [(a + bez, b - bez, c + bez, d_ - bez) for a, b, c, d_ in rects]
    cols = 0.11
    xs = sorted({round(X0 + i * cols, 4) for i in range(int((X1 - X0) / cols) + 1)} | {X1} | {v for r_ in rects + inner for v in r_[:2]})
    ys = sorted({round(topY - i * 0.1, 4) for i in range(int((topY - botY) / 0.1) + 1)} | {botY} | {v for r_ in rects + inner for v in r_[2:]}, reverse=True)
    inside = lambda r_, x, y: r_[0] < x < r_[1] and r_[2] < y < r_[3]  # noqa: E731
    g = 'int_console'
    mats_cycle = ('i_console', 'i_console', 'i_console')
    for i in range(len(xs) - 1):
        for j in range(len(ys) - 1):
            x0, x1, y1, y0 = xs[i], xs[i + 1], ys[j], ys[j + 1]
            cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
            if any(inside(r_, cx, cy) for r_ in inner) or x1 - x0 < 1e-4 or y1 - y0 < 1e-4:
                continue
            ring = any(inside(r_, cx, cy) for r_ in rects)
            mat = 'i_bezel' if ring else mats_cycle[(i + j) % 3]
            n = Mv((-0.32 * cx / 1.69, 0.364, 1.0)).normalized()
            ib.quad(g, pt(x0, y1), pt(x1, y1), pt(x1, y0), pt(x0, y0), mat, facing=n)
            w, h = x1 - x0, y1 - y0
            if ring or w < 0.07 or h < 0.06:
                continue
            t = Mv((0, 1, -0.364)).normalized()
            r = Mv((1, 0, 0.32 * cx / 1.69)).normalized()
            kind = (0.1, 0.45, 0.8, 0.95, 0.2, 0.62)[(i * 3 + j * 5) % 6]
            cluster(ib, g, pt(cx, cy), n, r, t, rng, min(0.1, w * 0.9), min(0.09, h * 0.9), kind)
    nrm = Mv((0, 0.364, 1.0)).normalized()
    for (a, b, c, d_), (ia, ibb, ic, idd) in zip(rects, inner):  # the screens sit recessed in thick bezels
        back = lambda x, y: pt(x, y, -0.035)  # noqa: E731
        ib.quad(g, back(ia, idd), back(ibb, idd), back(ibb, ic), back(ia, ic), 'i_screen', facing=nrm)
        ring_pts = ((ia, idd), (ibb, idd), (ibb, ic), (ia, ic))
        mid = pt((ia + ibb) / 2, (ic + idd) / 2, -0.01)
        for k in range(4):
            (xa, ya), (xb, yb) = ring_pts[k], ring_pts[(k + 1) % 4]
            ib.quad(g, pt(xa, ya), pt(xb, yb), back(xb, yb), back(xa, ya), 'i_bezel_mid', facing=mid - (pt(xa, ya) + pt(xb, yb)) / 2)
    # the face's lower edge drops straight to the floor: a dark kick panel with the footwell behind it
    seg = [X0 + (X1 - X0) * i / 24 for i in range(25)]
    for x0, x1 in zip(seg, seg[1:]):
        b0, b1 = pt(x0, botY), pt(x1, botY)
        ib.quad(g, b0, b1, V((b1.x, b1.y, FL)), V((b0.x, b0.y, FL)), 'i_wall_lower', facing=-Y_)
    # the rolled lip along the top of the face, then the glare shield: a wedge that reaches back toward the pilot
    for x0, x1 in zip(seg, seg[1:]):
        t0, t1 = pt(x0, topY), pt(x1, topY)
        a0, a1 = Eb(x0, topY + 0.03, zf(x0, topY)), Eb(x1, topY + 0.03, zf(x1, topY))
        ib.quad(g, a0, a1, t1, t0, 'i_bezel_mid', facing=-Y_)
        h0, h1 = a0 + V((0, -0.24, 0.025)), a1 + V((0, -0.24, 0.025))
        l0, l1 = h0 - Z_ * 0.055, h1 - Z_ * 0.055
        ib.quad(g, h0, h1, a1, a0, 'i_wall_panel', facing=UP)  # the shield top: off-white padding
        ib.quad(g, l0, l1, h1, h0, 'i_wall_panel', facing=-Y_)  # its front lip
        ib.quad(g, l0, l1, V((t1.x, t1.y, t1.z)), V((t0.x, t0.y, t0.z)), 'i_console', facing=DOWN)  # underside
    for i in range(26):  # annunciator buttons along the shield
        x = X0 + 0.1 + i * (X1 - X0 - 0.2) / 25
        p = Eb(x, topY + 0.03, zf(x, topY)) + V((0, -0.1, 0.0125))
        button(ib, g, p, UP, rng)
    # the cowl ahead of the face: short, rising a little to the forward panel, switch fields and two small screens
    nu, nf = 6, 14
    fr = [-1 + 2 * k / nf for k in range(nf + 1)]

    def P_(f, k):
        xf = f * (half(7.6 + SHIFT) - 0.012)
        uf = dash_u(xf, DASH_LIP)
        u = uf + (U_BULK - uf) * k / nu
        x = f * (half(u) - 0.012)
        t = min(1.0, (u - uf) / (U_BULK - uf))
        h0 = DASH_LIP - 0.26  # the cowl starts below the pilot's sightline over the glare shield, so it reads as a dark gap, not a table
        h = h0 + (DASH_LIP - 0.02 - h0) * t  # a short cowl that stays below the shield top: the windows sit directly beyond
        return x, u, h

    for k in range(nu):
        for i in range(nf):
            a_, b_, c_, d_ = P_(fr[i], k), P_(fr[i + 1], k), P_(fr[i + 1], k + 1), P_(fr[i], k + 1)
            ib.quad(g, B(*a_), B(*b_), B(*c_), B(*d_), 'i_wall_panel', facing=UP)
    return X0, X1


def pedestal_and_hands(ib, rng):
    """the centre pedestal between the seats ( throttle quadrant ) and a hand controller beside each seat"""
    g = 'int_cockpit'
    CT = 0.74  # top of the console; 0.3 m wide, from the seat fronts to the dash face
    solid(ib, g, -0.15, 0.15, 6.72 + SHIFT, 7.17 + SHIFT, FL, CT, 'i_console', step=0.2, faces='fblr')
    ib.box(g, B(0, 6.95 + SHIFT, CT + 0.005), (0.15, 0.22, 0.005), 'i_switch_plate')
    for k, x in enumerate((-0.1, -0.035, 0.035, 0.1)):  # the throttle levers
        ib.box(g, B(x, 6.86 + SHIFT, CT + 0.04), (0.007, 0.03, 0.04), 'i_alloy', axes=(X_, Y_, Z_))
        ib.cyl(g, B(x, 6.86 + SHIFT, CT + 0.06), B(x, 6.86 + SHIFT - 0.02 * (k % 2), CT + 0.17), 0.014, 'i_rubber', seg=8)
        ib.cyl(g, B(x, 6.86 + SHIFT - 0.02 * (k % 2), CT + 0.17), B(x, 6.86 + SHIFT - 0.02 * (k % 2), CT + 0.19), 0.016, 'i_cap_red' if k == 0 else 'i_rubber', seg=8)
    for i in range(5):  # a toggle row
        toggle(ib, g, B(-0.1 + 0.05 * i, 7.08 + SHIFT, CT + 0.01), UP, Y_, rng)
    cluster(ib, g, B(0, 7.0 + SHIFT, CT + 0.011), UP, X_, Y_, rng, 0.26, 0.05, 0.8)
    for sx in (-0.6, 0.6):  # a short stick on the inboard armrest
        e = -1 if sx < 0 else 1
        base = B(sx - e * 0.33, 6.95 + SHIFT, 0.58)
        ib.box(g, base - Z_ * 0.01, (0.045, 0.07, 0.01), 'i_alloy')
        ib.cyl(g, base, base + V((0, 0.03, 0.17)), 0.013, 'i_alloy', seg=8)
        ib.cyl(g, base + V((0, 0.03, 0.15)), base + V((0, 0.035, 0.24)), 0.025, 'i_rubber', seg=10, r2=0.02)
        ib.cyl(g, base + V((0, 0.035, 0.24)), base + V((0, 0.036, 0.255)), 0.01, 'i_cap_red', seg=8)


def seat(ib, rng, x):
    """a pilot seat facing the nose: pedestal, rails, padded pan and reclined back, side wings, headrest, harness"""
    g = 'int_seats'
    u0 = P.EYE_U
    solid(ib, g, x - 0.2, x + 0.2, u0 + 0.0, u0 + 0.36, FL, 0.42, 'i_console', step=0.2, faces='fblr')
    for s_ in (-1, 1):
        ib.box(g, B(x + s_ * 0.31, u0 + 0.25, FL + 0.01), (0.025, 0.3, 0.012), 'i_alloy')
        ib.box(g, B(x + s_ * 0.31, u0 + 0.25, 0.36), (0.02, 0.025, 0.18), 'i_alloy')
    ib.box(g, B(x, u0 + 0.28, 0.435), (0.3, 0.33, 0.02), 'i_alloy')  # pan frame
    ib.box(g, B(x, u0 + 0.27, 0.51), (0.27, 0.31, 0.06), 'i_seat_fabric')  # cushion
    for s_ in (-1, 1):
        ib.box(g, B(x + s_ * 0.25, u0 + 0.27, 0.57), (0.04, 0.3, 0.045), 'i_seat_fabric')  # thigh bolsters
        ib.box(g, B(x + s_ * 0.36, u0 + 0.12, 0.66), (0.025, 0.2, 0.025), 'i_alloy')  # armrest
        ib.box(g, B(x + s_ * 0.36, u0 + 0.12, 0.54), (0.012, 0.012, 0.12), 'i_alloy')
    ph = math.radians(12)
    ax = (X_, V((0, math.cos(ph), math.sin(ph))), V((0, -math.sin(ph), math.cos(ph))))  # across, forward-up, back-up
    piv = B(x, u0 - 0.05, 0.5)
    ib.box(g, piv + ax[2] * 0.42, (0.27, 0.06, 0.46), 'i_seat_fabric', axes=ax)  # back pad
    for s_ in (-1, 1):
        ib.box(g, piv + ax[2] * 0.3 + ax[0] * (s_ * 0.3) + ax[1] * 0.03, (0.055, 0.08, 0.3), 'i_seat_fabric', axes=ax)  # side wings
        ib.box(g, piv + ax[2] * 0.82 + ax[0] * (s_ * 0.2) + ax[1] * 0.02, (0.04, 0.07, 0.1), 'i_seat_fabric', axes=ax)
    ib.box(g, piv + ax[2] * 0.98 + ax[1] * 0.03, (0.18, 0.065, 0.14), 'i_seat_fabric', axes=ax)  # headrest
    ib.box(g, piv + ax[2] * 0.5 - ax[1] * 0.07, (0.025, 0.012, 0.5), 'i_alloy', axes=ax)  # spine rail
    for s_ in (-1, 1):  # harness straps over the shoulders to a buckle on the pan
        a, b = piv + ax[2] * 0.8 + ax[0] * (s_ * 0.1) + ax[1] * 0.07, B(x + s_ * 0.03, u0 + 0.22, 0.575)
        d = (b - a).normalized()
        ib.box(g, (a + b) / 2, (0.025, 0.005, (b - a).length / 2), 'i_webbing', axes=(X_, d.cross(X_).normalized(), d))
    ib.box(g, B(x, u0 + 0.22, 0.58), (0.04, 0.03, 0.012), 'i_alloy')
    # a short fur pad on the seat, flat, as the pilot's own
    ib.box('int_fur', B(x, u0 + 0.27, 0.575), (0.25, 0.28, 0.012), 'i_leather')


# ------------------------------------------------------------------------------------------------------------ cabin furniture
def pods(ib, rng):
    """four cryobeds, two a side, head ends aft, along the side walls"""
    g = 'int_cryo'
    for s in (-1, 1):
        for (u0, u1) in (((3.0, 3.9) if s > 0 else (3.0, 4.5)), (4.6, 6.1)):  # the starboard head pod stops short of the Tars bay
            xi, xo = 1.2, min(half(u0), half(u1)) - 0.035
            cx, hx, cu, hu = s * (xi + xo) / 2, (xo - xi) / 2, (u0 + u1) / 2, (u1 - u0) / 2
            solid(ib, g, cx - hx + 0.03, cx + hx - 0.03, u0 + 0.05, u1 - 0.04, FL, 0.38, 'i_console', step=0.4, faces='fblr')
            ib.box(g, B(cx, cu, 0.395), (hx, hu - 0.02, 0.018), 'i_alloy')  # deck plate
            ib.box(g, B(cx, cu + 0.03, 0.47), (hx - 0.05, hu - 0.12, 0.06), 'i_leather')  # mattress
            ib.box(g, B(cx, u0 + 0.2, 0.52), (hx - 0.08, 0.1, 0.07), 'i_seat_fabric')  # head bolster
            for e in (-1, 1):
                ib.box(g, B(cx + e * (hx - 0.012), cu, 0.5), (0.012, hu - 0.02, 0.05), 'i_alloy')  # side rails
                ib.box(g, B(cx + e * (hx - 0.045), cu + 0.03, 0.545), (0.025, hu - 0.14, 0.02), 'i_seat_fabric')  # side bolsters
            for k in range(3):  # webbing across the chest, hips, legs
                uu = u0 + 0.55 + k * 0.38
                ib.box(g, B(cx, uu, 0.535), (hx - 0.05, 0.022, 0.006), 'i_webbing')
            # the head panel: a monitor and switches standing on the aft end of the bed, facing the cabin
            hz0, hz1 = 0.4, 1.2
            ib.box(g, B(cx, u0 + 0.07, (hz0 + hz1) / 2), (hx - 0.03, 0.04, (hz1 - hz0) / 2), 'i_console')
            ib.box(g, B(cx, u0 + 0.113, 0.98), (hx * 0.62, 0.004, 0.13), 'i_screen')
            for k in (-1, 1):
                ib.box(g, B(cx + k * (hx * 0.62 + 0.02), u0 + 0.113, 0.98), (0.014, 0.003, 0.14), 'i_bezel_mid')
            cluster(ib, g, B(cx, u0 + 0.112, 0.72), Y_, X_, Z_, rng, hx * 1.2, 0.2, 0.1 if (u0 < 4) else 0.62)
            cluster(ib, g, B(cx, u0 + 0.112, 1.14), Y_, X_, Z_, rng, hx * 1.2, 0.06, 0.8)
            # support lines from the head panel to the wall
            wx = s * (half(u0) - 0.02)
            for k, mat in enumerate(('i_cable_blue', 'i_cable_red')):
                a = B(cx + s * (hx - 0.08), u0 + 0.05, 1.0 - k * 0.12)
                b = B(wx, u0 + 0.05, 1.0 - k * 0.12)
                ib.cyl(g, a, b, 0.012, mat, seg=6)
            # a life-support box at the foot of the bed
            ib.box(g, B(cx, u1 - 0.1, 0.5), (hx - 0.1, 0.06, 0.1), 'i_locker')
            ib.box(g, B(cx, u1 - 0.036, 0.5), (hx * 0.5, 0.004, 0.05), 'i_screen')


def tars_bay(ib):
    """the Tars bay: a free-standing frame on the floor, 0.95 wide, 0.3 deep and 1.9 m clear of the deck, open to the front"""
    g = 'int_fixtures'
    b = P.TARS_BAY
    bx0, bx1 = b['x'] - b['w'] / 2, b['x'] + b['w'] / 2
    u0, u1 = b['u'] - b['d'] / 2, b['u'] + b['d'] / 2
    cx = b['x']
    ib.box(g, B(cx, (u0 + u1) / 2, FL + 0.009), ((bx1 - bx0) / 2 + 0.1, (u1 - u0) / 2 + 0.12, 0.009), 'i_grate')  # dock plate
    ib.box(g, B(cx, u0 - 0.035, (FL + 2.02) / 2), ((bx1 - bx0) / 2 + 0.1, 0.035, (2.02 - FL) / 2), 'i_locker')  # back panel
    for k in range(6):  # a ladder of dark charging contacts on the back panel
        ib.box(g, B(cx, u0 + 0.0005, 0.5 + k * 0.22), ((bx1 - bx0) / 2 - 0.08, 0.002, 0.03), 'i_screen')
    for s_, xx in ((-1, bx0 - 0.045), (1, bx1 + 0.045)):
        ib.box(g, B(xx, (u0 - 0.07 + u1 + 0.1) / 2, (FL + 2.05) / 2), (0.045, (u1 - u0 + 0.17) / 2, (2.05 - FL) / 2), 'i_console')  # posts
        ib.box(g, B(xx - s_ * 0.0, u1 + 0.101, 0.9), (0.045, 0.002, 0.3), 'i_stripe')  # hazard stripe on the post face
        ib.box(g, B(xx, u1 + 0.101, 1.7), (0.03, 0.002, 0.15), 'i_stripe')
    ib.box(g, B(cx, u0 - 0.073, 2.04), ((bx1 - bx0) / 2 + 0.1, 0.01, 0.02), 'i_alloy')  # top rail behind


# ------------------------------------------------------------------------------------------------------------ airlock and lockers
def airlock(ib, rng):
    g = 'int_airlock'
    AU0, AU1 = 1.62, 2.9
    for s in (-1, 1):
        # the lockers beside the airlock, wall to wall: the airlock's side walls are their inner faces
        x0, x1 = (0.62, half(AU1) + 0.02) if s > 0 else (-half(AU1) - 0.02, -0.62)
        solid(ib, g, x0, x1, AU0 - 0.01, AU1, FL, lambda x, u: ceil(u, x) + 0.012, 'i_locker', step=0.3, faces='fl' if s > 0 else 'fr',
              mats={'l': 'i_wall_panel_b', 'r': 'i_wall_panel_b', 'f': 'i_locker'})
        # locker doors on the cabin face: a grid of doors with handles and placards
        xin, xout = (0.66, half(AU1) - 0.04) if s > 0 else (-half(AU1) + 0.04, -0.66)
        n = 3
        for k in range(n):
            xa = xin + (xout - xin) * k / n if s > 0 else xout + (xin - xout) * k / n
            xb = xin + (xout - xin) * (k + 1) / n if s > 0 else xout + (xin - xout) * (k + 1) / n
            xc_ = (xa + xb) / 2
            ztop = min(ceil(AU1, xa), ceil(AU1, xb)) - 0.06
            ib.box(g, B(xc_, AU1 + 0.008, (FL + ztop) / 2 + 0.03), (abs(xb - xa) / 2 - 0.012, 0.008, (ztop - FL) / 2 - 0.04), 'i_wall_panel')
            ib.box(g, B(xc_ + (0.2 * abs(xb - xa)) * (-s), AU1 + 0.02, 0.95), (0.008, 0.012, 0.09), 'i_handhold')
            ib.box(g, B(xc_, AU1 + 0.018, ztop - 0.09), (0.05, 0.002, 0.018), 'i_placard')
            ib.box(g, B(xc_, AU1 + 0.018, 0.35), (abs(xb - xa) / 2 - 0.06, 0.002, 0.012), 'i_stripe')
    # the inner door frame: two jambs with a hazard stripe, running up into the ceiling
    for s in (-1, 1):
        ib.box(g, B(s * 0.6, AU1 + 0.02, (FL + 1.7) / 2), (0.035, 0.05, (1.7 - FL) / 2), 'i_alloy')
        ib.box(g, B(s * 0.6, AU1 + 0.072, 0.9), (0.03, 0.002, 0.35), 'i_stripe')
    # the round hatch, set in the aft bulkhead of the pod: a rim, ribbed disc, hub and twelve spokes
    ctr = B(0.0, AU0, 0.86)
    ib.cyl(g, ctr, ctr + Y_ * 0.07, 0.62, 'i_alloy', seg=36, caps=False, inward=False)
    ib.cyl(g, ctr + Y_ * 0.07, ctr + Y_ * 0.075, 0.62, 'i_alloy', seg=36, r2=0.5, caps=False)
    ib.cyl(g, ctr + Y_ * 0.075, ctr + Y_ * 0.08, 0.5, 'i_hatch', seg=36, cap_mat='i_hatch')
    for k in range(12):
        a = 2 * math.pi * k / 12
        d = V((math.cos(a), 0, math.sin(a)))
        ib.box(g, ctr + Y_ * 0.088 + d * 0.27, (0.2, 0.006, 0.012), 'i_alloy', axes=(d, Y_, d.cross(Y_)))
    ib.cyl(g, ctr + Y_ * 0.08, ctr + Y_ * 0.13, 0.07, 'i_alloy', seg=14)
    for k in range(20):  # latch clamps round the rim
        a = 2 * math.pi * k / 20
        d = V((math.cos(a), 0, math.sin(a)))
        ib.box(g, ctr + Y_ * 0.082 + d * 0.5, (0.025, 0.012, 0.045), 'i_bezel_mid', axes=(d.cross(Y_), Y_, d))
    ib.box(g, B(0.0, AU0 + 0.02, 1.62), (0.2, 0.012, 0.03), 'i_stripe')  # label strip over the hatch


# ------------------------------------------------------------------------------------------------------------ walls, rails, fittings
def wall_fittings(ib, rng):
    g = 'int_panels'
    for s in (-1, 1):
        # a hand rail and cable runs above the cryobeds, on stand-offs that reach the wall
        for (u0, u1) in ((3.0, 6.1),):
            z = 1.0
            a, b = B(wall_x(s, u0) - s * 0.075, u0, z), B(wall_x(s, u1) - s * 0.075, u1, z)
            ib.cyl(g, a, b, 0.014, 'i_rail_y' if s > 0 else 'i_rail', seg=8)
            for k in range(5):
                u = u0 + 0.1 + k * (u1 - u0 - 0.2) / 4
                ib.cyl(g, B(wall_x(s, u) + s * 0.01, u, z), B(wall_x(s, u) - s * 0.075, u, z), 0.008, 'i_alloy', seg=6)
            for k, (zz, mat) in enumerate(((0.74, 'i_cable_grey'), (0.79, 'i_cable_blue'), (1.22, 'i_cable_red'))):
                ib.cyl(g, B(wall_x(s, u0) - s * 0.014, u0, zz), B(wall_x(s, u1) - s * 0.014, u1, zz), 0.011, mat, seg=6)
                for j in range(6):
                    u = u0 + 0.2 + j * (u1 - u0 - 0.4) / 5
                    ib.box(g, B(wall_x(s, u) - s * 0.007, u, zz), (0.009, 0.02, 0.017), 'i_alloy')
        # a fire extinguisher and a first aid box on the wall, with placards
        u = 3.25 if s < 0 else 5.55
        wx = wall_x(s, u) - s * 0.045
        ib.cyl(g, B(wx, u, 0.82), B(wx, u, 1.2), 0.055, 'i_cap_red', seg=12)
        ib.cyl(g, B(wx, u, 1.2), B(wx, u, 1.26), 0.02, 'i_alloy', seg=8)
        for zz in (0.9, 1.12):
            ib.box(g, B(wall_x(s, u) - s * 0.03, u, zz), (0.034, 0.075, 0.012), 'i_alloy')
        ib.box(g, B(wall_x(s, u + 0.22) - s * 0.012, u + 0.22, 1.05), (0.012, 0.06, 0.045), 'i_placard')
        u = 5.0 if s < 0 else 3.5
        ib.box(g, B(wall_x(s, u) - s * 0.045, u, 1.12), (0.045, 0.14, 0.1), 'i_locker')
        ib.box(g, B(wall_x(s, u) - s * 0.0905, u, 1.12), (0.002, 0.07, 0.025), 'i_cap_green')
        ib.box(g, B(wall_x(s, u) - s * 0.0905, u, 1.12), (0.002, 0.025, 0.07), 'i_cap_green')
        # hand holds
        for u in (3.8, 5.0, 6.15):
            ib.box(g, B(wall_x(s, u) - s * 0.05, u, 1.3), (0.045, 0.02, 0.012), 'i_handhold')
        # a wall lamp panel
        for u in (4.55,):
            ib.box(g, B(wall_x(s, u) - s * 0.012, u, 1.34), (0.012, 0.12, 0.03), 'i_lamp_cool')
    # port and starboard side consoles beside the seats on the cockpit walls: a sloped switch bank on the wall, in reach of the pilot
    for s in (-1, 1):
        u0, u1 = 6.35 + SHIFT, 7.2 + SHIFT
        for k in range(3):
            u = u0 + (k + 0.5) * (u1 - u0) / 3
            wx = wall_x(s, u) - s * 0.012
            ib.box(g, B(wx - s * 0.005, u, 0.85), (0.012, (u1 - u0) / 6 - 0.012, 0.15), 'i_switch_plate')
            cluster(ib, g, B(wx - s * 0.018, u, 0.85), V((-s, 0, 0)), Y_, Z_, rng, 0.22, 0.22, (0.1, 0.8, 0.45)[k])
        # grab rail over the console
        a, b = B(wall_x(s, u0) - s * 0.1, u0, 1.2), B(wall_x(s, u1) - s * 0.1, u1, 1.2)
        ib.cyl(g, a, b, 0.014, 'i_alloy', seg=8)
        for u in (u0 + 0.1, u1 - 0.1):
            ib.cyl(g, B(wall_x(s, u), u, 1.2), B(wall_x(s, u) - s * 0.1, u, 1.2), 0.009, 'i_alloy', seg=6)


def floor_details(ib, rng):
    g = 'int_cabin'
    # aisle floor plates and cable raceways, laid on the deck
    for (x0, x1, u0, u1) in ((-1.1, 1.1, 2.95, 6.1),):
        ib.box(g, B((x0 + x1) / 2, (u0 + u1) / 2, FL + 0.006), ((x1 - x0) / 2, (u1 - u0) / 2, 0.006), 'i_floor_plate')
    for x in (-1.12, 1.12):
        ib.box(g, B(x, 4.5, FL + 0.02), (0.03, 1.55, 0.02), 'i_alloy')  # raised edge by the cryobeds
    ib.box(g, B(0.0, 4.4, FL + 0.014), (0.016, 1.45, 0.007), 'i_stripe')
    # the cockpit footwells: a ribbed pad under each seat front and pedals
    for sx in (-0.6, 0.6):
        ib.box(g, B(sx, 7.15 + SHIFT, FL + 0.012), (0.3, 0.17, 0.012), 'i_rubber')
        for k in (-1, 1):
            ib.box(g, B(sx + k * 0.1, 7.2 + SHIFT, FL + 0.1), (0.055, 0.012, 0.08), 'i_rubber', axes=(X_, V((0, math.cos(0.5), math.sin(0.5))), V((0, -math.sin(0.5), math.cos(0.5)))))
            ib.box(g, B(sx + k * 0.1, 7.15 + SHIFT, FL + 0.03), (0.02, 0.03, 0.03), 'i_alloy')


def overhead(ib, rng):
    """overhead switch panels, flush to the curved ceiling, carved around the window cuts"""
    g = 'int_panels'
    rects = [(-0.085, 0.085, 2.95, 8.4, 0.04), (1.02, 1.95, 5.9, 8.4, 0.04), (-1.95, -1.02, 5.9, 8.4, 0.04),
             (1.2, 1.95, 2.95, 4.9, 0.04), (-1.95, -1.2, 2.95, 4.9, 0.04)]
    for (x0, x1, u0, u1, d) in rects:
        cells = ceil_plate(ib, g, x0, x1, u0, u1, d, 'i_switch_plate', side_mat='i_console', step=0.28, margin=0.1)
        for k, (p, n, w, h) in enumerate(cells):
            r = (X_ - n * X_.dot(n)).normalized()
            t = n.cross(r)
            if w < 0.12:
                kind = 0.1
            else:
                kind = (0.1, 0.8, 0.45, 0.62, 0.2)[k % 5]
            cluster(ib, g, p - n * 0.0015, -n, r, t, rng, min(0.12, w * 0.85), min(0.13, h * 0.85), kind)
    # glowing ceiling lamp strips, flush in the ceiling
    gl = 'int_fixtures'
    for (xa, xb, ua, ub) in ((1.0, 1.1, 3.0, 4.8), (-1.1, -1.0, 3.0, 4.8), (1.0, 1.1, 5.2, 5.6), (-1.1, -1.0, 5.2, 5.6), (-0.06, 0.06, 2.1, 2.8)):
        ceil_plate(ib, gl, xa, xb, ua, ub, 0.012, 'i_lamp_warm' if ua > 2.5 else 'i_lamp_cool', step=0.4, margin=0.05)


def forward_trim(ib, rng):
    """the dash wing: a dark coaming where the deck meets the walls, and the quilted bulkhead cap"""
    g = 'int_console'
    for s in (-1, 1):
        for u in (U_DECK0, U_DECK0 + 0.3):
            wx = wall_x(s, u) - s * 0.01
            h = deck_h(wx, u)
            ib.box(g, B(wx - s * 0.02, u, h + 0.03), (0.02, 0.15, 0.03), 'i_alloy')


# ------------------------------------------------------------------------------------------------------------ build
def window_linings(ib):
    """dark grey liners ( like the exterior collar ) on the reveal of every through window, flush with the ceiling, at most the 0.12 m skin deep"""
    g = 'int_fixtures'
    for poly in WINPOLY:
        pts = [(-x, u) for u, x in poly]  # the scene turned half a turn after modelling: lateral axis is mirrored
        cx, cu = sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)
        ring = []
        for i in range(len(pts)):
            a, b = pts[i], pts[(i + 1) % len(pts)]
            n = max(1, int(math.hypot(b[0] - a[0], b[1] - a[1]) / 0.15))
            ring += [(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n) for k in range(n)]

        def toward(p, d):
            L = math.hypot(cx - p[0], cu - p[1]) or 1.0
            return (p[0] + (cx - p[0]) / L * d, p[1] + (cu - p[1]) / L * d)

        for i in range(len(ring)):
            p0, p1 = ring[i], ring[(i + 1) % len(ring)]
            q0, q1 = toward(p0, 0.01), toward(p1, 0.01)
            lo = lambda q: B(q[0], q[1], ceil(q[1], q[0]) - 0.004)  # noqa: E731
            hi = lambda q: B(q[0], q[1], SH.top(q[1], abs(q[0])) - 0.052)  # noqa: E731
            mid = B((q0[0] + q1[0]) / 2, (q0[1] + q1[1]) / 2, SH.top(q0[1], abs(q0[0])) - 0.08)
            ib.face(g, [lo(q0), lo(q1), hi(q1), hi(q0)], 'i_duct', facing=B(cx, cu, mid.z) - mid)


def build(layout=None):
    rng = random.Random(7)
    ib = IB()
    layout = layout or json.load(open(os.path.join(HERE, 'layout.json')))
    dash(ib, rng, layout)
    pedestal_and_hands(ib, rng)
    for x in (-0.6, 0.6):
        seat(ib, rng, x)
    pods(ib, rng)
    tars_bay(ib)
    airlock(ib, rng)
    wall_fittings(ib, rng)
    floor_details(ib, rng)
    overhead(ib, rng)
    forward_trim(ib, rng)
    window_linings(ib)
    return ib
