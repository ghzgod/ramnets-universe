"""The inside of the craft: the shell (dome liner with window reveals, ledge, padded walls, floor grating, bulkheads, docking
tunnel, platform), the cockpit hardware (dash, screen bezels at the layout.js quads, switch banks, overhead panel, seats with
harness, throttle), the cabin (benches, lockers, sleep pods, suit lockers, handholds, cables) and the lamp fixtures.
Hull frame; the eye-frame layout numbers come from layout.json (node tools/ship/export_layout.mjs)."""
import json
import math
import os
import random

import bpy

import params as P
from exterior import grow, lift
from mb import MB, clip3, plane_poly

TAU = 2 * math.pi
SX, SY, SZ = P.SEAT['x'], P.SEAT['y'], P.SEAT['z']
UP = (0, 1, 0)
YSPLIT = P.FLOOR_Y + 0.9  # the dark lower wall band ends 0.9 m above the deck
RIBS = [3.1 + 0.6 * i for i in range(5)]  # airlock ceiling ribs, z
RIB_D, RIB_HW = 0.08, 0.035
LAY = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'layout.json')))
DROP = LAY['dashDrop']
EYE = (SX, SY, SZ)
RNG = random.Random(7)
CAPR = random.Random(11)  # coloured caps, kept apart from RNG so the bay layout does not move
CAPN = [0]


def E(p, drop=True):
    """An eye-frame point (dash geometry is lowered by DASH_DROP) in the hull frame."""
    return (p[0] + SX, p[1] + SY - (DROP if drop else 0), p[2] + SZ)


def basis_of(n):
    r = P.norm(P.cross(UP, n)) if abs(n[1]) < 0.99 else (1, 0, 0)
    u = P.cross(n, r)
    return r, P.norm(u)


def obox(mb, c, r, u, n, hx, hy, hz, mat):
    """A box centred at c with half extents along the right-handed axes (r, u, n)."""
    def pt(a, b, d):
        return P.add(c, P.add(P.add(P.mul(r, a * hx), P.mul(u, b * hy)), P.mul(n, d * hz)))
    for nrm, quad in (
        (n, [pt(-1, -1, 1), pt(1, -1, 1), pt(1, 1, 1), pt(-1, 1, 1)]), (P.mul(n, -1), [pt(1, -1, -1), pt(-1, -1, -1), pt(-1, 1, -1), pt(1, 1, -1)]),
        (r, [pt(1, -1, 1), pt(1, -1, -1), pt(1, 1, -1), pt(1, 1, 1)]), (P.mul(r, -1), [pt(-1, -1, -1), pt(-1, -1, 1), pt(-1, 1, 1), pt(-1, 1, -1)]),
        (u, [pt(-1, 1, 1), pt(1, 1, 1), pt(1, 1, -1), pt(-1, 1, -1)]), (P.mul(u, -1), [pt(-1, -1, -1), pt(1, -1, -1), pt(1, -1, 1), pt(-1, -1, 1)]),
    ):
        mb.poly(quad, mat, n=nrm)


def ribbon(mb, a, b, w, t, mat, side=(1, 0, 0)):
    """A flat strap from a to b, width w across `side`, thickness t."""
    ax = P.norm(P.sub(b, a))
    wd = P.norm(P.sub(side, P.mul(ax, P.dot(side, ax))))
    th = P.norm(P.cross(ax, wd))
    obox(mb, P.lerp(a, b, 0.5), wd, th, ax, w / 2, t / 2, math.dist(a, b) / 2, mat)


def rod(mb, a, b, r, mat, seg=8):
    mb.cyl(a, b, r, mat, seg)


def cyl_at(mb, c, n, r, h, mat, seg=14, off=0.0):
    a = P.add(c, P.mul(n, off))
    mb.cyl(a, P.add(a, P.mul(n, h)), r, mat, seg)


SC = [1.0]  # hardware scale (the overhead panel uses larger switches)


def toggle(mb, p, n, mat_lever='i_lever', lit=False):
    k = SC[0]
    r, u = basis_of(n)
    cyl_at(mb, p, n, 0.0085 * k, 0.006 * k, 'i_alloy', 8)  # bushing
    cyl_at(mb, P.add(p, P.mul(n, 0.006 * k)), n, 0.0058 * k, 0.003 * k, 'i_alloy', 6)  # hex nut
    tilt = RNG.choice((-0.35, 0.35, 0.0))
    tip = P.add(P.add(p, P.mul(n, 0.026 * k)), P.mul(u, 0.026 * k * math.tan(tilt)))
    mb.cyl(P.add(p, P.mul(n, 0.005 * k)), tip, 0.0032 * k, mat_lever, 6, r1=0.0042 * k)
    CAPN[0] += 1
    cap = 'i_cap_green' if CAPN[0] % 31 == 0 else ('i_cap_amber' if CAPR.random() < 0.09 else None)
    if cap:
        mb.cyl(P.add(tip, P.mul(n, -0.004 * k)), P.add(tip, P.mul(n, 0.003 * k)), 0.0049 * k, cap, 6)
    if lit:
        obox(mb, P.add(p, P.add(P.mul(u, -0.016 * k), P.mul(n, 0.002))), r, u, n, 0.0045 * k, 0.0018 * k, 0.0015, 'i_lamp_amber')


def guarded(mb, p, n):
    k = SC[0]
    r, u = basis_of(n)
    cyl_at(mb, p, n, 0.0085 * k, 0.006 * k, 'i_alloy', 8)  # bushing
    mb.cyl(P.add(p, P.mul(n, 0.005 * k)), P.add(p, P.mul(n, 0.022 * k)), 0.0033 * k, 'i_lever', 6, r1=0.0042 * k)
    mb.cyl(P.add(p, P.mul(n, 0.0185 * k)), P.add(p, P.mul(n, 0.0255 * k)), 0.0052 * k, 'i_cap_red', 8)
    # metal U guard: two posts and a crossbar, striped only on a critical few
    mat = 'i_stripe' if RNG.random() < 0.18 else 'i_alloy'
    for sx in (-1, 1):
        q = P.add(p, P.mul(r, sx * 0.0125 * k))
        mb.cyl(q, P.add(q, P.mul(n, 0.03 * k)), 0.0022 * k, 'i_alloy', 6)
        cyl_at(mb, q, n, 0.0045 * k, 0.003 * k, 'i_alloy', 6)  # post foot
    a = P.add(P.add(p, P.mul(r, -0.0125 * k)), P.mul(n, 0.03 * k))
    b = P.add(P.add(p, P.mul(r, 0.0125 * k)), P.mul(n, 0.03 * k))
    mb.cyl(a, b, 0.0028 * k, mat, 6)


def knob(mb, p, n, r_=0.012):
    cyl_at(mb, p, n, r_ * 1.25, 0.004, 'i_rubber', 16)
    cyl_at(mb, p, n, r_, 0.018, 'i_alloy', 18, off=0.004)
    cyl_at(mb, p, n, r_ * 0.8, 0.003, 'i_rubber', 16, off=0.022)
    r, u = basis_of(n)
    obox(mb, P.add(p, P.mul(n, 0.0225)), r, u, n, 0.0014, r_ * 0.7, 0.0008, 'i_lamp_cool')  # pointer line


def micro_toggle(mb, p, n):
    r, u = basis_of(n)
    tilt = RNG.choice((-0.4, 0.0, 0.4))
    tip = P.add(P.add(p, P.mul(n, 0.016)), P.mul(u, 0.016 * math.tan(tilt)))
    mb.cyl(P.add(p, P.mul(n, 0.001)), tip, 0.0017, 'i_lever', 4, caps=(False, True), r1=0.0034)


def breaker(mb, p, n, mat):
    cyl_at(mb, p, n, 0.0062, 0.0075, mat, 5)


def rotary(mb, p, n):
    r, u = basis_of(n)
    cyl_at(mb, p, n, 0.0185, 0.0015, 'i_legend', 14)
    cyl_at(mb, p, n, 0.0095, 0.013, 'i_rubber', 10, off=0.0015)
    cyl_at(mb, p, n, 0.0072, 0.002, 'i_alloy', 8, off=0.0145)
    a = RNG.random() * TAU
    obox(mb, P.add(p, P.add(P.mul(n, 0.0155), P.add(P.mul(r, 0.004 * math.cos(a)), P.mul(u, 0.004 * math.sin(a))))), r, u, n, 0.0012, 0.0045, 0.0007, 'i_legend')
    for k in range(5):  # scale ticks round the dial
        t = -2.2 + k * 1.1
        q = P.add(p, P.add(P.mul(r, 0.0165 * math.sin(t)), P.mul(u, 0.0165 * math.cos(t))))
        obox(mb, P.add(q, P.mul(n, 0.0017)), r, u, n, 0.0008, 0.0008, 0.0006, 'i_rubber')


def bay(mb, c, r, u, n, w, h, kind):
    """A recessed panel bay: a raised bevelled frame round a dark inset plate, a label strip, screws, then the hardware."""
    bar, hgt = 0.0065, 0.011
    for (ox, oy, hx, hy) in ((0, h / 2 - bar / 2, w / 2, bar / 2), (0, -h / 2 + bar / 2, w / 2, bar / 2), (-w / 2 + bar / 2, 0, bar / 2, h / 2 - bar), (w / 2 - bar / 2, 0, bar / 2, h / 2 - bar)):
        obox(mb, P.add(P.add(P.add(c, P.mul(r, ox)), P.mul(u, oy)), P.mul(n, hgt / 2)), r, u, n, hx, hy, hgt / 2, 'i_bezel_mid')
    obox(mb, P.add(c, P.mul(n, 0.0015)), r, u, n, w / 2 - bar, h / 2 - bar, 0.0015, 'i_switch_plate')
    for sx in (-1, 1):
        for sy in (-1, 1):
            cyl_at(mb, P.add(P.add(c, P.mul(r, sx * (w / 2 - bar / 2))), P.mul(u, sy * (h / 2 - bar / 2))), n, 0.0024, hgt + 0.0012, 'i_alloy', 5)
    strip = 0.011
    obox(mb, P.add(P.add(c, P.mul(u, h / 2 - bar - strip / 2 - 0.001)), P.mul(n, 0.0034)), r, u, n, w / 2 - bar - 0.006, 0.0013, 0.0008, 'i_legend')
    obox(mb, P.add(P.add(c, P.mul(u, h / 2 - bar - strip / 2 - 0.0045)), P.mul(n, 0.0034)), r, u, n, (w / 2 - bar - 0.006) * 0.45, 0.0009, 0.0008, 'i_legend')
    iw, ih = w - 2 * bar - 0.012, h - 2 * bar - strip - 0.008
    top = h / 2 - bar - strip - 0.004
    at = lambda x, y, z=0.0: P.add(P.add(P.add(c, P.mul(r, x)), P.mul(u, y)), P.mul(n, 0.003 + z))
    if kind == 'toggle':
        pc, pr = 0.0215, 0.0235
        cols, rows = max(1, int(iw / pc)), max(1, int(ih / pr))
        for i in range(cols):
            x = (i - (cols - 1) / 2) * pc
            for j in range(rows):
                micro_toggle(mb, at(x, top - (j + 0.5) * pr - (ih - rows * pr) / 2), n)
            obox(mb, at(x, top - ih + 0.003, 0.0), r, u, n, 0.0085, 0.0011, 0.0007, 'i_legend')
    elif kind == 'breaker':
        pc, pr = 0.0155, 0.0155
        cols, rows = max(1, int(iw / pc)), max(1, int(ih / pr))
        for i in range(cols):
            for j in range(rows):
                q = RNG.random()
                breaker(mb, at((i - (cols - 1) / 2) * pc, top - (j + 0.5) * pr - (ih - rows * pr) / 2), n, 'i_legend' if q < 0.12 else ('i_cap_amber' if q < 0.2 else 'i_rubber'))
    elif kind == 'rotary':
        cols = max(1, int(iw / 0.052))
        for i in range(cols):
            rotary(mb, at((i - (cols - 1) / 2) * 0.052, top - ih / 2), n)
    elif kind == 'annun':
        pc, pr = 0.0235, 0.0175
        cols, rows = max(1, int(iw / pc)), max(1, int(ih / pr))
        for i in range(cols):
            for j in range(rows):
                q = RNG.random()
                obox(mb, at((i - (cols - 1) / 2) * pc, top - (j + 0.5) * pr - (ih - rows * pr) / 2, 0.0008), r, u, n, 0.0095, 0.006, 0.0008, 'i_lamp_cool' if q < 0.07 else 'i_screen')
    else:  # guarded
        pc = 0.036
        cols = max(1, int(iw / pc))
        for i in range(cols):
            x = (i - (cols - 1) / 2) * pc
            guarded(mb, at(x, top - ih / 2 + 0.004), n)
            obox(mb, at(x, top - ih + 0.004), r, u, n, 0.012, 0.0012, 0.0007, 'i_legend')


def button(mb, p, n, mat='i_rubber'):
    k = SC[0]
    cyl_at(mb, p, n, 0.0095 * k, 0.004 * k, 'i_alloy', 10)  # round breaker collar
    cyl_at(mb, p, n, 0.0072 * k, 0.008 * k, mat, 10, off=0.002 * k)


def plate(mb, c, r, u, n, w, h, mat='i_switch_plate', t=0.004):
    """A panel set into a raised bevelled frame, so it reads as recessed; four corner screws."""
    obox(mb, P.add(c, P.mul(n, t / 2)), r, u, n, w / 2, h / 2, t / 2, mat)
    fw, fh = 0.006, 0.008
    for (ox, oy, hx, hy) in ((0, h / 2 + fw / 2, w / 2 + fw, fw / 2), (0, -h / 2 - fw / 2, w / 2 + fw, fw / 2), (-w / 2 - fw / 2, 0, fw / 2, h / 2), (w / 2 + fw / 2, 0, fw / 2, h / 2)):
        obox(mb, P.add(P.add(P.add(c, P.mul(r, ox)), P.mul(u, oy)), P.mul(n, fh / 2)), r, u, n, hx, hy, fh / 2, 'i_bezel_mid')
    for sx in (-1, 1):
        for sy in (-1, 1):
            p = P.add(P.add(c, P.mul(r, sx * (w / 2 - 0.006))), P.mul(u, sy * (h / 2 - 0.006)))
            cyl_at(mb, p, n, 0.0026, 0.0012, 'i_alloy', 8, off=t)


def switch_bank(mb, c, r, u, n, cols, rows, pitch=0.032, kinds='t'):
    k = SC[0]
    strip = 0.022 * k
    w, h = cols * pitch + 0.016, rows * pitch + 0.016 + strip
    plate(mb, c, r, u, n, w, h)
    for i in range(cols):
        # engraved label placard above each column
        pp = P.add(P.add(c, P.mul(r, (i - (cols - 1) / 2) * pitch)), P.add(P.mul(u, h / 2 - strip * 0.55), P.mul(n, 0.0045)))
        obox(mb, pp, r, u, n, pitch * 0.42, 0.0035 * k, 0.0008, 'i_legend')
        for j in range(rows):
            p = P.add(P.add(c, P.mul(r, (i - (cols - 1) / 2) * pitch)), P.mul(u, (j - (rows - 1) / 2) * pitch - strip / 2))
            p = P.add(p, P.mul(n, 0.004))
            q = RNG.random()
            if kinds == 'g' and q < 0.5:
                guarded(mb, p, n)
            elif q < 0.72:
                toggle(mb, p, n, lit=RNG.random() < 0.1)
            else:
                button(mb, p, n, 'i_lamp_cool' if RNG.random() < 0.05 else 'i_rubber')


# ------------------------------------------------------------------ helpers on the cabin planform
def plan_x(z):
    xs = []
    n = len(P.PLAN)
    for i in range(n):
        a, b = P.PLAN[i], P.PLAN[(i + 1) % n]
        if (a[1] - z) * (b[1] - z) > 0 or a[1] == b[1]:
            continue
        xs.append(a[0] + (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]))
    return max(xs) if xs else 0.0


def dome_section(z):
    poly = [(-9, P.LEDGE_Y), (9, P.LEDGE_Y), (9, 6), (-9, 6)]
    for p in P.UPPER:
        if p['tag'] in ('ledge', 'aft'):
            continue
        n = p['n']
        poly = P.clip2(poly, -n[0], -n[1], -(p['d'] - n[2] * z))
        if len(poly) < 3:
            return []
    return P.ccw(poly)


def bulkhead_contour(z, notch, y0=None):
    """Section outline at z: floor, lower walls, ledge, the dome section; `notch` replaces the floor edge (left to right)."""
    px = plan_x(z)
    dome = dome_section(z)
    xr = max(p[0] for p in dome if abs(p[1] - P.LEDGE_Y) < 1e-6)
    xl = min(p[0] for p in dome if abs(p[1] - P.LEDGE_Y) < 1e-6)
    k = next(i for i, p in enumerate(dome) if abs(p[1] - P.LEDGE_Y) < 1e-6 and abs(p[0] - xr) < 1e-6)
    rot = dome[k:] + dome[:k]
    y0 = P.FLOOR_Y if y0 is None else y0
    out = [(-px, y0)] + notch + [(px, y0), (px, P.LEDGE_Y)] + rot + [(-px, P.LEDGE_Y)]
    return out


def _breaks():
    b = set()
    for zr in RIBS:
        for d in (0.05, 0.1, 0.17, 0.26):
            b.add(round(zr + d, 4))
            b.add(round(zr - d, 4))
        b.add(round(zr + RIB_HW, 4))
        b.add(round(zr - RIB_HW, 4))
    return sorted(b)


def slab_split(poly):
    """A convex liner polygon cut at the rib edges and a few offsets beside them, so the baked light has vertices to shade the ribs."""
    zb = [-99.0] + _breaks() + [99.0]
    out = []
    for z0, z1 in zip(zb[:-1], zb[1:]):
        q = clip3(clip3(poly, (0, 0, 1), z1), (0, 0, -1), -z0)
        if len(q) >= 3:
            out.append(q)
    return out


def ceil_at(x, z):
    """Ceiling height at (x, z) and the inward normal of the liner plane there."""
    best = None
    for pl in P.UPPER:
        if pl['tag'] in ('ledge', 'aft') or pl['n'][1] < 1e-3:
            continue
        y = (pl['d'] - pl['n'][0] * x - pl['n'][2] * z) / pl['n'][1]
        if best is None or y < best[0]:
            best = (y, pl)
    return best[0], P.mul(best[1]['n'], -1)


def along(x, z0, z1, step=0.4):
    """Segments (centre, axis, inward normal, length) hugging the ceiling along x = const from z0 to z1."""
    n = max(1, int(math.ceil((z1 - z0) / step)))
    out = []
    for i in range(n):
        za, zb = z0 + (z1 - z0) * i / n, z0 + (z1 - z0) * (i + 1) / n
        ya, _ = ceil_at(x, za)
        yb, _ = ceil_at(x, zb)
        _, nin = ceil_at(x, (za + zb) / 2)
        pa, pb = (x, ya, za), (x, yb, zb)
        ax = P.norm(P.sub(pb, pa))
        out.append((P.lerp(pa, pb, 0.5), ax, nin, math.dist(pa, pb)))
    return out


def rib_ring(z, shift):
    """The ceiling arc of the cabin section at z, the liner planes moved inward by `shift`: right base corner over the top to the left."""
    poly = [(-9, P.LEDGE_Y), (9, P.LEDGE_Y), (9, 6), (-9, 6)]
    for p in P.UPPER:
        if p['tag'] in ('ledge', 'aft'):
            continue
        n = p['n']
        poly = P.clip2(poly, -n[0], -n[1], -((p['d'] - shift) - n[2] * z))
        if len(poly) < 3:
            return []
    poly = P.ccw(poly)
    base = [i for i, q in enumerate(poly) if abs(q[1] - P.LEDGE_Y) < 1e-6]
    if len(base) < 2:
        return []
    r = max(base, key=lambda i: poly[i][0])
    rot = poly[r:] + poly[:r]
    arc, seen = [], 0
    for q in rot:
        arc.append(q)
        if abs(q[1] - P.LEDGE_Y) < 1e-6 and q is not rot[0]:
            break
    return arc


def ribs(mb, mat):
    """Transverse structural ribs under the airlock ceiling: an inward offset hull cut to a slab per rib, plus the two end caps."""
    pls = [p for p in P.UPPER if p['tag'] not in ('ledge', 'aft')]
    led = [p for p in P.UPPER if p['tag'] == 'ledge']
    sh_pl = [dict(n=p['n'], d=p['d'] - RIB_D) for p in pls]
    for zc in RIBS:
        for p, q in zip(pls, sh_pl):
            if p['n'][1] < 1e-3:
                continue
            poly = plane_poly(q['n'], q['d'], [o for o in sh_pl if o is not q] + led)
            if len(poly) < 3:
                continue
            poly = clip3(clip3(poly, (0, 0, 1), zc + RIB_HW), (0, 0, -1), -(zc - RIB_HW))
            if len(poly) >= 3:
                mb.poly(poly, mat, n=P.mul(p['n'], -1))
        for zs, nz in ((zc - RIB_HW, -1), (zc + RIB_HW, 1)):
            oa, ia = rib_ring(zs, 0.0), rib_ring(zs, RIB_D)
            if len(oa) < 3 or len(ia) < 3:
                continue
            ring = [(x, y, zs) for x, y in oa] + [(x, y, zs) for x, y in ia[::-1]]
            mb.tess(ring, [], mat, (0, 0, nz))


def pane_at(p, depth):
    return lift(p['poly'], p['n'], -depth)


def build(root):
    sh = MB('int_shell', bevel=0.004, angle=40, max_edge=0.14)
    ck = MB('int_cockpit', bevel=0.003, angle=38, max_edge=0.07, seg=1)
    st = MB('int_seats', bevel=0.02, angle=30, max_edge=0.14, seg=1)
    cab = MB('int_cabin', bevel=0.005, angle=40, max_edge=0.2, seg=1)
    fx = MB('int_fixtures', bevel=0.002, angle=45)
    pn = MB('int_panels', bevel=0, angle=45, max_edge=0.07)
    wl = {}

    # ================================================================== shell
    # ---- dome liner, with the window openings
    for pl in P.UPPER:
        if pl['tag'] not in ('facet', 'crown'):
            continue
        others = [o for o in P.UPPER if o is not pl]
        poly = plane_poly(pl['n'], pl['d'], others)
        if len(poly) < 3:
            continue
        n_in = P.mul(pl['n'], -1)
        panes = [p for p in P.PANES if p['kind'] == pl['tag'] and p['idx'] == pl['i']]
        holes = [grow(pane_at(p, P.WALL), p['n'], 0.03)[::-1] for p in panes]
        mat = 'i_ceiling' if pl['tag'] == 'crown' else 'i_wall_upper'
        if holes:
            sh.tess(poly, holes, mat, n_in)
        else:
            for piece in slab_split(poly):
                sh.poly(piece, mat, n=n_in)
    for p in P.PANES:
        n = p['n']
        cen = tuple(sum(q[k] for q in p['poly']) / len(p['poly']) for k in range(3))
        mid, i7 = pane_at(p, P.WALL / 2), pane_at(p, P.WALL * 0.7)
        ig = grow(pane_at(p, P.WALL), n, 0.03)
        for k in range(len(mid)):
            j = (k + 1) % len(mid)
            sh.poly([mid[k], mid[j], i7[j], i7[k]], 'i_beam', toward=P.add(cen, P.mul(n, -0.03)))
            sh.poly([i7[k], i7[j], ig[j], ig[k]], 'i_beam', toward=P.add(cen, P.mul(n, -0.25)))
        ra, rb = lift(ig, n, -0.004), lift(grow(ig, n, 0.018), n, -0.004)
        for k in range(len(ra)):  # thin metal edge round the dark reveal
            j = (k + 1) % len(ra)
            sh.poly([ra[k], ra[j], rb[j], rb[k]], 'i_bezel_mid', toward=P.add(cen, P.mul(n, -0.25)))
    # ---- ledge, lower padded walls, floor grating
    for piece in P.diff_convex(P.LEDGE_POLY, P.PLAN):
        sh.poly([(x, P.LEDGE_Y, z) for x, z in piece], 'i_wall_panel', n=UP)
    plan_c = (sum(p[0] for p in P.PLAN) / len(P.PLAN), 0.0, sum(p[1] for p in P.PLAN) / len(P.PLAN))
    for i in range(len(P.PLAN)):
        a, b = P.PLAN[i], P.PLAN[(i + 1) % len(P.PLAN)]
        if abs(a[1] - P.AFT_Z) < 1e-6 and abs(b[1] - P.AFT_Z) < 1e-6:
            continue
        for ya, yb, wm in ((P.FLOOR_Y, YSPLIT, 'i_wall_lower'), (YSPLIT, P.LEDGE_Y, 'i_wall_upper')):
            sh.poly([(a[0], ya, a[1]), (b[0], ya, b[1]), (b[0], yb, b[1]), (a[0], yb, a[1])], wm, toward=(plan_c[0], 0.0, plan_c[2]))
    sh.poly([(x, P.FLOOR_Y, z) for x, z in P.PLAN], 'i_grate', n=UP)

    # ---- aft bulkhead (hatch notch), docking tunnel, open leaf, lamp ring
    H = P.HATCH
    r, cy = H['r'], H['y']
    hx = math.sqrt(r * r - (cy - P.FLOOR_Y) ** 2)
    a0 = math.atan2(P.FLOOR_Y - cy, -hx)
    a1 = math.atan2(P.FLOOR_Y - cy, hx)
    start = a0 + TAU if a0 < 0 else a0
    notch = [(r * math.cos(start + (a1 - start) * i / 24), cy + r * math.sin(start + (a1 - start) * i / 24)) for i in range(25)]
    sh.tess([(x, y, P.AFT_Z) for x, y in bulkhead_contour(P.AFT_Z, notch)], [], 'i_wall_panel_b', (0, 0, -1))
    ringp = lambda rr, rev=False: [(H['x'] + rr * math.cos((-1 if rev else 1) * i / 32 * TAU), cy + rr * math.sin((-1 if rev else 1) * i / 32 * TAU), P.AFT_Z - 0.05) for i in range(32)]
    sh.tess(ringp(r + 0.14), [ringp(r, True)], 'i_alloy', (0, 0, -1))
    sh.cyl((H['x'], cy, P.AFT_Z - 0.05), (H['x'], cy, P.AFT_Z), r + 0.14, 'i_alloy', 32, caps=(False, False))
    sh.cyl((H['x'], cy, P.AFT_Z), (H['x'], cy, P.STERN_Z), r, 'i_wall_panel_b', 32, caps=(False, False), inside=True)
    for k in range(6):  # tunnel liner rings
        z = P.AFT_Z + 0.55 + k * 0.26
        sh.cyl((H['x'], cy, z - 0.03), (H['x'], cy, z + 0.03), r - 0.008, 'i_alloy', 32, caps=(False, False), r1=r - 0.008, inside=True)
        for sgn in (-1, 1):
            ring_z = z + sgn * 0.03
            for i in range(32):
                b0, b1 = TAU * i / 32, TAU * (i + 1) / 32
                pt = lambda rr, ang: (H['x'] + rr * math.cos(ang), cy + rr * math.sin(ang), ring_z)
                sh.poly([pt(r - 0.045, b0), pt(r - 0.008, b0), pt(r - 0.008, b1), pt(r - 0.045, b1)], 'i_alloy', n=(0, 0, -sgn))
    for i in range(32):
        b0, b1 = TAU * i / 32, TAU * (i + 1) / 32
        pt = lambda rr, ang, z: (H['x'] + rr * math.cos(ang), cy + rr * math.sin(ang), z)
        for k in range(6):
            z = P.AFT_Z + 0.55 + k * 0.26
            sh.poly([pt(r - 0.045, b0, z - 0.03), pt(r - 0.045, b1, z - 0.03), pt(r - 0.045, b1, z + 0.03), pt(r - 0.045, b0, z + 0.03)], 'i_alloy', toward=(H['x'], cy, z))
    # inner hatch door seen from the tunnel, the open leaf standing against the wall
    sh.cyl((H['x'], cy, P.STERN_Z - 0.004), (H['x'], cy, P.STERN_Z - 0.03), r - 0.01, 'i_hatch', 32, caps=(True, False))
    for k in range(8):
        a = TAU * (k + 0.5) / 8
        c, s = math.cos(a), math.sin(a)
        w = 0.006
        sh.poly([(H['x'] + 0.05 * c - w * s, cy + 0.05 * s + w * c, P.STERN_Z - 0.005), (H['x'] + 0.05 * c + w * s, cy + 0.05 * s - w * c, P.STERN_Z - 0.005),
                 (H['x'] + (r - 0.03) * c + w * s, cy + (r - 0.03) * s - w * c, P.STERN_Z - 0.005), (H['x'] + (r - 0.03) * c - w * s, cy + (r - 0.03) * s + w * c, P.STERN_Z - 0.005)], 'i_rubber', n=(0, 0, -1))
    sh.cyl((H['x'], cy, P.STERN_Z - 0.03), (H['x'], cy, P.STERN_Z - 0.06), 0.13, 'i_alloy', 6)
    # ---- mid bulkhead with the doorway
    dn = [(-P.DOOR_W / 2, P.FLOOR_Y), (-P.DOOR_W / 2, P.FLOOR_Y + P.DOOR_H), (P.DOOR_W / 2, P.FLOOR_Y + P.DOOR_H), (P.DOOR_W / 2, P.FLOOR_Y)]
    for side, nz in ((-0.0, -1), (0.0, 1)):
        zz = P.BULK_Z + (0.015 if nz > 0 else -0.015)
        dnu = [(-P.DOOR_W / 2, YSPLIT), (-P.DOOR_W / 2, P.FLOOR_Y + P.DOOR_H), (P.DOOR_W / 2, P.FLOOR_Y + P.DOOR_H), (P.DOOR_W / 2, YSPLIT)]
        sh.tess([(x, y, zz) for x, y in bulkhead_contour(P.BULK_Z, dnu, YSPLIT)], [], 'i_wall_upper', (0, 0, nz))
        pxb = plan_x(P.BULK_Z)
        for xa_, xb_ in ((-pxb, -P.DOOR_W / 2), (P.DOOR_W / 2, pxb)):
            sh.poly([(xa_, P.FLOOR_Y, zz), (xb_, P.FLOOR_Y, zz), (xb_, YSPLIT, zz), (xa_, YSPLIT, zz)], 'i_wall_lower', n=(0, 0, nz))
    h = P.FLOOR_Y + P.DOOR_H
    z0, z1 = P.BULK_Z - 0.015, P.BULK_Z + 0.015
    sh.poly([(-P.DOOR_W / 2, P.FLOOR_Y, z0), (-P.DOOR_W / 2, h, z0), (-P.DOOR_W / 2, h, z1), (-P.DOOR_W / 2, P.FLOOR_Y, z1)], 'i_rubber', n=(1, 0, 0))
    sh.poly([(P.DOOR_W / 2, P.FLOOR_Y, z0), (P.DOOR_W / 2, h, z0), (P.DOOR_W / 2, h, z1), (P.DOOR_W / 2, P.FLOOR_Y, z1)], 'i_rubber', n=(-1, 0, 0))
    sh.poly([(-P.DOOR_W / 2, h, z0), (P.DOOR_W / 2, h, z0), (P.DOOR_W / 2, h, z1), (-P.DOOR_W / 2, h, z1)], 'i_rubber', n=(0, -1, 0))
    for sgn in (-1, 1):
        for sx in (-1, 1):
            cab.box((sx * (P.DOOR_W / 2 + 0.035), (P.FLOOR_Y + h) / 2, P.BULK_Z + sgn * 0.03), 0.035, P.DOOR_H / 2, 0.014, 'i_alloy')
        cab.box((0, h + 0.035, P.BULK_Z + sgn * 0.03), P.DOOR_W / 2 + 0.07, 0.035, 0.014, 'i_alloy')
    # ---- cockpit platform and its step
    plat = P.clip_convex([(-3, -5), (3, -5), (3, P.STEP_Z), (-3, P.STEP_Z)], P.PLAN)
    sh.poly([(x, P.PLATFORM_Y, z) for x, z in plat], 'i_floor_plate', n=UP)
    xs = [p[0] for p in plat if abs(p[1] - P.STEP_Z) < 1e-4]
    sh.poly([(min(xs), P.FLOOR_Y, P.STEP_Z), (max(xs), P.FLOOR_Y, P.STEP_Z), (max(xs), P.PLATFORM_Y, P.STEP_Z), (min(xs), P.PLATFORM_Y, P.STEP_Z)], 'i_wall_panel', n=(0, 0, 1))
    cab.box(((min(xs) + max(xs)) / 2, P.PLATFORM_Y + 0.006, P.STEP_Z - 0.03), (max(xs) - min(xs)) / 2, 0.006, 0.03, 'i_stripe')
    fx.box(((min(xs) + max(xs)) / 2, P.PLATFORM_Y + 0.004, P.STEP_Z + 0.022), (max(xs) - min(xs)) / 2 - 0.05, 0.004, 0.012, 'i_lamp_cool')
    fx.box((0, -0.36, -4.3), 0.9, 0.008, 0.02, 'i_lamp_cool')

    # ================================================================== cockpit
    # ---- dash: loft of the profile along x, the centre stack between, bezels and hardware
    FTY, TILT, LIP = LAY['faceTopY'], LAY['faceTilt'], LAY['lipY']
    zdash = lambda x: -1.0 + 0.16 * (x / 1.3) ** 2
    prof = [(-0.5, -0.78 + 0.51 * 1.1 / 1.6), (0.0, LIP), (0.022, FTY + 0.013), (0.04, FTY), (0.04 + (FTY + 1.10) * TILT, -1.10), (0.04 + (FTY + 1.66) * TILT, -1.66)]
    xl, xr = LAY['stack']['xl'], LAY['stack']['xr']

    def loft(x0, x1):
        n = max(4, round((x1 - x0) / 0.06))
        grid = [[E((x0 + (x1 - x0) * i / n, y, zdash(x0 + (x1 - x0) * i / n) + dz)) for i in range(n + 1)] for dz, y in prof]
        for k in range(len(prof) - 1):
            for i in range(n):
                ck.poly([grid[k][i], grid[k][i + 1], grid[k + 1][i + 1], grid[k + 1][i]], 'i_console' if k >= 3 else 'i_bezel', toward=EYE)
        for side in (0, n):
            pts = [grid[k][side] for k in range(len(prof))]
            cap = pts + [(pts[-1][0], pts[0][1] - 0.05, pts[-1][2])]
            ck.poly(cap, 'i_bezel', n=(-1 if side == 0 else 1, 0, 0))
    loft(-0.95, xl)
    loft(xr, 0.52)
    face = lambda x, y: zdash(x) + 0.04 + (FTY - y) * TILT
    yb = -1.66
    ns = 10
    for i in range(ns):
        xa, xb = xl + (xr - xl) * i / ns, xl + (xr - xl) * (i + 1) / ns
        yt = LAY['stack']['yTop']
        ck.poly([E((xa, yt, face(xa, yt))), E((xb, yt, face(xb, yt))), E((xb, yb, face(xb, yb))), E((xa, yb, face(xa, yb)))], 'i_bezel', toward=EYE)
    depth = LAY['stack']['depth']
    yt = LAY['stack']['yTop']
    f0, f1 = E((xl, yt, face(xl, yt))), E((xr, yt, face(xr, yt)))
    b0, b1 = (f0[0], f0[1], f0[2] - depth), (f1[0], f1[1], f1[2] - depth)
    ck.poly([f0, f1, b1, b0], 'i_bezel', n=UP)
    fb0, fb1 = E((xl, yb, face(xl, yb))), E((xr, yb, face(xr, yb)))
    ck.poly([f0, b0, (b0[0], fb0[1], b0[2]), fb0], 'i_bezel', n=(-1, 0, 0))
    ck.poly([f1, b1, (b1[0], fb1[1], b1[2]), fb1], 'i_bezel', n=(1, 0, 0))
    # ---- screens: a deep bezel tray round each quad (the screen sits recessed in it), dark backing plate behind
    for k in ('clocks', 'nav', 'worlds', 'flight', 'galaxy'):
        q = LAY['quads'][k]
        c = P.add(E(q['center'], False), (0, 0, 0))
        c = (q['center'][0] + SX, q['center'][1] + SY, q['center'][2] + SZ)  # quad centres already carry the drop
        r_, u_, n_ = tuple(q['right']), tuple(q['up']), tuple(q['normal'])
        hw, hh = q['w'] / 2 + 0.004, q['h'] / 2 + 0.004
        bord = 0.016 if k == 'worlds' else 0.012
        hgt = 0.020
        obox(ck, P.add(c, P.mul(n_, -0.0055)), r_, u_, n_, hw, hh, 0.003, 'i_screen')
        for (ox, oy, sx_, sy_) in ((0, hh + bord / 2, hw + bord, bord / 2), (0, -hh - bord / 2, hw + bord, bord / 2), (-hw - bord / 2, 0, bord / 2, hh), (hw + bord / 2, 0, bord / 2, hh)):
            obox(ck, P.add(P.add(P.add(c, P.mul(r_, ox)), P.mul(u_, oy)), P.mul(n_, hgt / 2 - 0.004)), r_, u_, n_, sx_, sy_, hgt / 2, 'i_bezel')
        # four corner screws and a thin metal rim on the inner edge
        for sx_ in (-1, 1):
            for sy_ in (-1, 1):
                p = P.add(P.add(P.add(c, P.mul(r_, sx_ * (hw + bord / 2))), P.mul(u_, sy_ * (hh + bord / 2))), P.mul(n_, hgt - 0.004))
                cyl_at(ck, p, n_, 0.0026, 0.0012, 'i_alloy', 8)
    # ---- knobs from the layout, switch banks on the quiet panels
    for kb in LAY['knobs']:
        knob(ck, E(kb['p']), tuple(kb['n']))

    def on_dash(px, py):
        dx, dy = (px - 800) / 800 * 1.49, (405 - py) / 405 * math.tan(math.radians(40))
        t = 1.0
        for _ in range(12):
            t = -(zdash(dx * t) + 0.04 + (FTY - dy * t) * TILT)
        p = (dx * t, dy * t, -t)
        n = P.norm((-0.32 * p[0] / 1.69, TILT, 1))
        return E(p), n
    # ---- padded, stitched glareshield shroud over the dash top: puffed quilted sections, piped seams, a welted front edge
    def shroud(x0, x1):
        nsec = max(2, round((x1 - x0) / 0.09))
        nu, nv = nsec * 3, 6
        (dz0, y0), (dz1, y1) = prof[0], prof[1]

        def fn(a, b):
            x = x0 + (x1 - x0) * a
            f = (a * nsec) % 1.0
            puff = 0.014 * math.sin(math.pi * f) ** 0.7 * math.sin(math.pi * min(1.0, 0.04 + 0.96 * b)) ** 0.45
            return E((x, y0 + (y1 - y0) * b + 0.003 + puff, zdash(x) + dz0 + (dz1 - dz0) * b))
        G = grid_surf(ck, fn, nu, nv, 'i_seat_fabric', EYE)
        for i in range(0, nu + 1, 6):
            pipe(ck, [G[i][j] for j in range(nv + 1)], 0.0045, 'i_rubber')
        pipe(ck, [G[i][nv] for i in range(nu + 1)], 0.0055, 'i_rubber')
        pipe(ck, [G[i][0] for i in range(nu + 1)], 0.0045, 'i_rubber')
    shroud(-0.95, xl)
    shroud(xr, 0.52)
    # ---- dense panel arrays on the dash faces: recessed bays of toggles, breakers, rotaries, annunciator tiles and guarded switches
    def fc(x, y):
        return E((x, y, face(x, y))), P.norm((-0.32 * x / 1.69, TILT, 1))
    avoid = []  # (x0, y0, x1, y1) in face coordinates
    for k in ('clocks', 'nav', 'worlds', 'flight', 'galaxy'):
        q = LAY['quads'][k]
        avoid.append((q['center'][0] - q['w'] / 2 - 0.01, q['center'][1] + DROP - q['h'] / 2 - 0.012, q['center'][0] + q['w'] / 2 + 0.01, q['center'][1] + DROP + q['h'] / 2 + 0.012))
    for kb in LAY['knobs']:
        avoid.append((kb['p'][0] - 0.03, kb['p'][1] - 0.03, kb['p'][0] + 0.03, kb['p'][1] + 0.03))
    KINDS = ('toggle', 'toggle', 'breaker', 'breaker', 'annun', 'rotary', 'guard')
    AREAS = ((-0.93, xl - 0.015, -0.325, -1.32), (xl + 0.012, xr - 0.012, -0.5, -1.32), (xr + 0.015, 0.5, -0.325, -1.32), (xl + 0.012, xr - 0.012, -0.045, -0.37))
    nb = 0
    for (ax0, ax1, ay0, ay1) in AREAS:
        y = ay0
        while y > ay1 + 0.04:
            rh = RNG.choice((0.04, 0.05, 0.06)) if ay0 > -0.1 else RNG.choice((0.06, 0.07, 0.08))
            x = ax0
            while x < ax1 - 0.05:
                bw = min(RNG.choice((0.07, 0.09, 0.115)), ax1 - x)
                box = (x, y - rh, x + bw, y)
                if not any(box[0] < a_[2] and box[2] > a_[0] and box[1] < a_[3] and box[3] > a_[1] for a_ in avoid) and y - rh > ay1:
                    c, n = fc(x + bw / 2, y - rh / 2)
                    r_, u_ = basis_of(n)
                    bay(pn, c, r_, u_, n, bw - 0.004, rh - 0.004, RNG.choice(KINDS))
                    nb += 1
                x += bw
            y -= rh
    # ---- the screen stack's own faces: the top plate and both flanks above the dash lip
    def flat_bays(cells):
        nonlocal nb
        for (c, n, bw, rh) in cells:
            r_, u_ = basis_of(n)
            bay(pn, c, r_, u_, n, bw - 0.004, rh - 0.004, RNG.choice(KINDS))
            nb += 1
    cells = []
    xx = xl + 0.02
    while xx + 0.09 < xr - 0.01:
        bw = RNG.choice((0.08, 0.1))
        dd = 0.02
        while dd + 0.065 < depth - 0.01:
            rh = RNG.choice((0.055, 0.065))
            cells.append((E((xx + bw / 2, yt, face(xx + bw / 2, yt) - dd - rh / 2)), UP, bw, rh))
            dd += rh
        xx += bw
    for xe, nx in ((xl, -1), (xr, 1)):
        y = yt - 0.015
        while y > -0.26:
            rh = 0.05
            dd = 0.02
            while dd + 0.07 < depth - 0.01:
                bw = 0.075
                cells.append((E((xe, y - rh / 2, face(xe, y - rh / 2) - dd - bw / 2)), (nx, 0, 0), bw, rh))
                dd += bw
            y -= rh
    flat_bays(cells)
    print('dash bays', nb)
    # ---- overhead panel on the crown plane over the pilot
    ox, oz = SX, SZ + 0.15
    best = None
    for pl in P.UPPER:
        if pl['tag'] in ('ledge', 'aft') or pl['n'][1] < 1e-3:
            continue
        y = (pl['d'] - pl['n'][0] * ox - pl['n'][2] * oz) / pl['n'][1]
        if best is None or y < best[0]:
            best = (y, pl)
    yy, pl = best
    n_in = P.mul(pl['n'], -1)
    c = (ox, yy - 0.012, oz)
    r_, u_ = basis_of(n_in)
    obox(ck, P.add(c, P.mul(n_in, 0.012)), r_, u_, n_in, 0.37, 0.17, 0.012, 'i_bezel')
    SC[0] = 1.7
    for j, rows in enumerate((2, 2)):
        cc = P.add(P.add(c, P.mul(r_, (-0.19 + 0.38 * j))), P.mul(u_, 0.0))
        switch_bank(ck, P.add(cc, P.mul(n_in, 0.0245)), r_, u_, n_in, 5, 2, 0.062, 'g' if j else 't')
    SC[0] = 1.0
    # ---- throttle quadrant and armrest of the pilot's seat (hull frame, left of the eye)
    AX, AZ = -0.4, -0.36
    pan = E((AX, -0.462, AZ), False)
    st.box(E((AX, -0.405, AZ), False), 0.062, 0.03, 0.27, 'i_seat_fabric')
    st.box(pan, 0.046, 0.034, 0.25, 'i_rubber')
    bz = AZ - 0.06
    base = E((AX, -0.3565, bz), False)
    ck.box(E((AX, -0.3732, bz), False), 0.034, 0.0022, 0.055, 'i_alloy')
    d = (0, math.cos(-0.3), math.sin(-0.3))
    rod(ck, base, P.add(base, P.mul(d, 0.075)), 0.0092, 'i_alloy')
    ck.cyl(P.add(base, P.mul(d, 0.07)), P.add(base, P.mul(d, 0.11)), 0.0185, 'i_handhold', 16, r1=0.0155)
    # ---- seats
    harness_seats = []
    for row, z0 in enumerate((SZ, SZ + 0.95)):
        for sx in (-0.6, 0.6):
            seat(st, ck, sx, z0, pilot=(row == 0 and sx < 0))
    # ================================================================== cabin
    for sgn in (-1, 1):
        xw = plan_x(0.0)
        cab.box((sgn * (xw - 0.22), -0.56, -0.2), 0.22, 0.19, 1.0, 'i_wall_panel')
        st.box((sgn * (xw - 0.24), -0.33, -0.2), 0.24, 0.03, 1.0, 'i_seat_fabric')
        st.box((sgn * (xw - 0.06), -0.15, -0.2), 0.05, 0.15, 0.95, 'i_quilt_b')
        for k in range(3):
            z = -1.1 + k * 0.62
            cab.box((sgn * (xw - 0.15), 0.12, z + 0.26), 0.15, 0.13, 0.28, 'i_locker')
            fx.box((sgn * (xw - 0.3), 0.05, z + 0.26), 0.004, 0.012, 0.1, 'i_lamp_cool')
            cab.box((sgn * (xw - 0.3), 0.12, z + 0.26), 0.003, 0.02, 0.05, 'i_alloy')  # latch
        podx = sgn * 1.38
        cab.box((podx, -0.4, 1.75), 0.3, 0.35, 0.83, 'i_wall_panel')
        fx.box((podx, -0.04, 1.75), 0.27, 0.012, 0.78, 'i_lamp_cool')
        cab.box((podx - sgn * 0.0, -0.05, 1.75), 0.285, 0.008, 0.80, 'i_alloy')
        # airlock suit lockers
        z0, z1, k = P.BULK_Z + 0.3, 4.5, 0.01
        poly = [(sgn * (plan_x(z0) - k), z0), (sgn * (plan_x(z1) - k), z1), (sgn * (plan_x(z1) - 0.29), z1), (sgn * (plan_x(z0) - 0.29), z0)]
        for i in range(len(poly)):
            a, b = poly[i], poly[(i + 1) % len(poly)]
            cab.poly([(a[0], P.FLOOR_Y, a[1]), (b[0], P.FLOOR_Y, b[1]), (b[0], 0.1, b[1]), (a[0], 0.1, a[1])], 'i_locker', away=(sgn * (plan_x(3.4) - 0.15), -0.3, 3.4))
        cab.poly([(x, 0.1, z) for x, z in poly], 'i_locker', n=UP)
        for i in range(4):
            fx.box((sgn * (plan_x(z0 + 0.3 + i * 0.4) - 0.295), 0.0, z0 + 0.3 + i * 0.4), 0.004, 0.012, 0.07, 'i_lamp_cool')
            cab.box((sgn * (plan_x(z0 + 0.3 + i * 0.4) - 0.305), -0.32, z0 + 0.3 + i * 0.4), 0.006, 0.18, 0.03, 'i_alloy')
        # handrails along the mid-cabin walls and standoffs
        for k in range(2):
            za, zb = -1.2 + 0.0, 0.8
            xa = sgn * (plan_x(za) - 0.04)
            xb = sgn * (plan_x(zb) - 0.04)
            rod(cab, (xa, 0.03, za), (xb, 0.03, zb), 0.012, 'i_handhold')
            for t in (0.0, 0.5, 1.0):
                px_, pz_ = xa + (xb - xa) * t, za + (zb - za) * t
                rod(cab, (px_ + sgn * 0.0, 0.03, pz_), (px_ + sgn * 0.035, 0.03, pz_), 0.008, 'i_alloy')
            break
    # ---- cable runs along the ledge edge and a bundle down the door frame
    for sgn in (-1, 1):
        for zc in (-3.2, -2.0, -0.8, 0.4):
            xa = sgn * (plan_x(zc) - 0.06)
            rod(cab, (xa, P.LEDGE_Y + 0.025, zc), (xa, P.LEDGE_Y + 0.025, zc + 1.2), 0.011, 'i_cable')
            for off in (0.02, 0.05):
                rod(cab, (xa - sgn * off, P.LEDGE_Y + 0.02, zc), (xa - sgn * off, P.LEDGE_Y + 0.02, zc + 1.2), 0.006, 'i_cable')
            for t in (0.2, 0.6, 1.0):
                cab.box((xa, P.LEDGE_Y + 0.02, zc + t), 0.02, 0.02, 0.008, 'i_alloy')
    # ---- cockpit side walls: a blue-grey handrail on stand-offs, three stowage lockers with latches and placards, a cable channel
    for sgn in (-1, 1):
        zs0, zs1 = -3.25, -1.6
        px_ = lambda z: sgn * plan_x(z)
        yr = 0.07
        rod(cab, (px_(zs0) - sgn * 0.065, yr, zs0), (px_(zs1) - sgn * 0.065, yr, zs1), 0.017, 'i_rail', 12)
        for t in (0.0, 0.5, 1.0):
            z = zs0 + (zs1 - zs0) * t
            rod(cab, (px_(z) - sgn * 0.004, yr, z), (px_(z) - sgn * 0.065, yr, z), 0.0085, 'i_bezel_mid', 8)
            cab.box((px_(z) - sgn * 0.006, yr, z), 0.006, 0.03, 0.03, 'i_bezel_mid')
        for zc in (-3.0, -2.45, -1.9):
            fx_ = px_(zc) - sgn * 0.12
            cab.box((fx_, -0.2, zc), 0.12, 0.105, 0.25, 'i_locker')
            ff = fx_ - sgn * 0.121  # the locker face
            cab.box((ff, -0.2, zc), 0.003, 0.098, 0.242, 'i_console')  # door shadow gap
            cab.box((ff - sgn * 0.003, -0.2, zc), 0.002, 0.092, 0.236, 'i_locker')
            for dz in (-0.205, 0.205):
                cab.box((ff - sgn * 0.006, -0.2, zc + dz), 0.004, 0.09, 0.012, 'i_bezel_mid')  # hinge straps
            cab.box((ff - sgn * 0.008, -0.2, zc - 0.015), 0.005, 0.036, 0.016, 'i_alloy')  # latch body
            cab.box((ff - sgn * 0.013, -0.2, zc - 0.015), 0.004, 0.026, 0.006, 'i_lever')  # latch lever
            cab.box((ff - sgn * 0.006, -0.145, zc + 0.1), 0.002, 0.014, 0.034, 'i_console')  # dark placard
            cab.box((ff - sgn * 0.008, -0.14, zc + 0.1), 0.001, 0.0016, 0.026, 'i_legend')
            cab.box((ff - sgn * 0.008, -0.15, zc + 0.1), 0.001, 0.0016, 0.016, 'i_legend')
        # a cable channel low on the wall with a bundle in it, rising at the aft end to the ledge
        yc = -0.395
        for dyy, hh_ in ((-0.03, 0.006), (0.03, 0.006)):
            cab.box((px_(-2.45) - sgn * 0.024, yc + dyy, -2.45), 0.022, hh_, 0.9, 'i_bezel_mid')
        cab.box((px_(-2.45) - sgn * 0.004, yc, -2.45), 0.004, 0.03, 0.9, 'i_bezel_mid')
        for k_, dyy in enumerate((-0.014, 0.0, 0.014)):
            rod(cab, (px_(-3.3) - sgn * 0.022, yc + dyy, -3.3), (px_(-1.55) - sgn * 0.022, yc + dyy, -1.55), 0.0075, 'i_cable', 8)
        zr_ = -1.55
        for k_, dxx in enumerate((-0.012, 0.0, 0.012)):
            rod(cab, (px_(zr_) - sgn * (0.022 + dxx), yc, zr_ - 0.0), (px_(zr_) - sgn * (0.022 + dxx), P.LEDGE_Y - 0.02, zr_), 0.0075, 'i_cable', 8)
        for t in (0.1, 0.4, 0.7, 0.95):
            cab.box((px_(zr_) - sgn * 0.022, yc + (P.LEDGE_Y - 0.02 - yc) * t, zr_), 0.02, 0.01, 0.012, 'i_bezel_mid')
        for z in (-3.1, -2.7, -2.3, -1.9):
            cab.box((px_(z) - sgn * 0.022, yc, z), 0.024, 0.032, 0.007, 'i_bezel_mid')  # cable ties
    # ---- crown lamp strips (housing + diffuser) at the CABIN_LIGHTS lines
    for L in P.CABIN_LIGHTS[:3]:
        a, b = L['a'], L['b']
        ln = P.sub(b, a)
        ln_len = math.sqrt(P.dot(ln, ln))
        if ln_len < 0.01:
            continue
        ax = P.norm(ln)
        n_in = (0, -1, 0)
        r_ = P.norm(P.cross(ax, n_in))
        c = P.lerp(a, b, 0.5)
        obox(fx, (c[0], c[1] + 0.03, c[2]), r_, n_in, ax, 0.035, 0.02, ln_len / 2, 'i_bezel')
        obox(fx, (c[0], c[1] + 0.012, c[2]), r_, n_in, ax, 0.026, 0.004, ln_len / 2 - 0.02, 'i_lamp_warm')
    # ---- aft cabin and airlock: ceiling strip fixtures, wall strips beside the hatch, a lit ring round the hatch, a soft fill panel
    def top_y(x, z):
        poly, best = dome_section(z), -9.0
        for i in range(len(poly)):
            a, b = poly[i], poly[(i + 1) % len(poly)]
            if a[0] != b[0] and min(a[0], b[0]) - 1e-9 <= x <= max(a[0], b[0]) + 1e-9:
                best = max(best, a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]))
        return best

    def strip_on_ceiling(x, z0_, z1_, hw, dy, mat='i_lamp_warm', housing=True):
        a_, b_ = (x, top_y(x, z0_) - dy, z0_), (x, top_y(x, z1_) - dy, z1_)
        ax = P.norm(P.sub(b_, a_))
        r_ = P.norm(P.cross(ax, (0, -1, 0)))
        n_ = P.cross(r_, ax)
        if n_[1] > 0:
            n_ = P.mul(n_, -1)
        c = P.lerp(a_, b_, 0.5)
        ln_ = math.dist(a_, b_)
        if housing:
            obox(fx, P.add(c, P.mul(n_, -0.012)), r_, n_, ax, hw + 0.01, 0.02, ln_ / 2, 'i_bezel')
        obox(fx, P.add(c, P.mul(n_, 0.0)), r_, n_, ax, hw, 0.004, ln_ / 2 - 0.02, mat)
    for sgn in (-1, 1):
        # tall wall strips either side of the hatch, with housings
        fx.box((sgn * 1.0, -0.22, P.AFT_Z - 0.02), 0.022, 0.38, 0.005, 'i_lamp_warm')
        cab.box((sgn * 1.0, -0.22, P.AFT_Z - 0.012), 0.034, 0.4, 0.004, 'i_alloy')
    # airlock ceiling: transverse ribs, a recessed centre cove, a ceiling handrail and a side cable duct
    ribs(cab, 'i_wall_upper')

    def cove(x, z0, z1, hw):
        for c, ax, nin, ln in along(x, z0, z1, 0.4):
            r_ = P.norm(P.cross(ax, nin))
            obox(fx, P.add(c, P.mul(nin, 0.009)), r_, nin, ax, hw, 0.004, ln / 2 + 0.003, 'i_lamp_warm')
            for sg in (-1, 1):
                obox(cab, P.add(P.add(c, P.mul(nin, 0.016)), P.mul(r_, sg * (hw + 0.008))), r_, nin, ax, 0.008, 0.016, ln / 2 + 0.003, 'i_bezel_mid')
    cove(0.0, 3.0, 5.35, 0.07)
    # two slim handrails 0.45 m either side of the centreline, bar on stand-offs mounted to the rib undersides
    for sx in (-0.45, 0.45):
        pts = [(sx, ceil_at(sx, z)[0] - RIB_D - 0.05, z) for z in [3.0] + list(RIBS[:-1]) + [5.35]]
        for a_, b_ in zip(pts[:-1], pts[1:]):
            rod(cab, a_, b_, 0.0125, 'i_rail', 12)
        for zr in RIBS[:-1]:
            yt = ceil_at(sx, zr)[0] - RIB_D
            yr = yt - 0.05
            rod(cab, (sx, yt, zr), (sx, yr, zr), 0.007, 'i_bezel_mid', 8)
            cab.box((sx, yt - 0.004, zr), 0.03, 0.006, 0.022, 'i_bezel_mid')
            cab.box((sx, yr, zr), 0.02, 0.012, 0.014, 'i_bezel_mid')
        for pt in (pts[0], pts[-1]):
            cab.box(pt, 0.018, 0.018, 0.01, 'i_bezel_mid')
    # a cable duct along the port edge: a solid grey U-channel (12 cm wide, 5 cm deep) bolted under the ribs and open to the cabin, six cables inside held by a strap at every rib
    DX = -1.0
    for c, ax, nin, ln in along(DX, 3.0, 5.3, 0.4):
        r_ = P.norm(P.cross(ax, nin))
        back = P.add(c, P.mul(nin, RIB_D + 0.004))
        obox(cab, back, r_, nin, ax, 0.06, 0.004, ln / 2 + 0.002, 'i_duct')
        for sg in (-1, 1):
            obox(cab, P.add(P.add(back, P.mul(nin, 0.025)), P.mul(r_, sg * 0.056)), r_, nin, ax, 0.004, 0.025, ln / 2 + 0.002, 'i_duct')
        for ox_, mt in ((-0.0425, 'i_cable_grey'), (-0.0255, 'i_cable_red'), (-0.0085, 'i_cable_grey'), (0.0085, 'i_cable_grey'), (0.0255, 'i_cable_blue'), (0.0425, 'i_cable_grey')):
            q = P.add(back, P.add(P.mul(nin, 0.014), P.mul(r_, ox_)))
            rod(cab, P.add(q, P.mul(ax, -ln / 2 - 0.002)), P.add(q, P.mul(ax, ln / 2 + 0.002)), 0.0078, mt, 8)
    for zt in RIBS:
        yy, nin = ceil_at(DX, zt)
        r_ = P.norm(P.cross((0, 0, 1), nin))
        obox(cab, P.add((DX, yy, zt), P.mul(nin, RIB_D + 0.048)), r_, nin, (0, 0, 1), 0.062, 0.003, 0.014, 'i_duct')  # retention strap across the open face
        obox(cab, P.add((DX, yy, zt), P.mul(nin, RIB_D / 2)), r_, nin, (0, 0, 1), 0.03, RIB_D / 2 + 0.006, 0.016, 'i_duct')  # bracket from the ceiling to the channel back
    for sgn in (-1, 1):  # cove strips along the ledge, throwing light up the dome
        fx.box((sgn * (plan_x(4.5) - 0.12), P.LEDGE_Y + 0.03, 4.5), 0.03, 0.012, 1.0, 'i_lamp_warm')
        cab.box((sgn * (plan_x(4.5) - 0.12), P.LEDGE_Y + 0.012, 4.5), 0.04, 0.012, 1.02, 'i_alloy')
        for lx in (-1, 1):
            cab.box((sgn * (plan_x(4.5) - 0.12) + lx * 0.037, P.LEDGE_Y + 0.03, 4.5), 0.006, 0.022, 1.02, 'i_bezel_mid')
    rl_ = lambda rr, rev=False: [(H['x'] + rr * math.cos((-1 if rev else 1) * i / 32 * TAU), H['y'] + rr * math.sin((-1 if rev else 1) * i / 32 * TAU), P.AFT_Z - 0.057) for i in range(32)]
    fx.tess(rl_(H['r'] + 0.13), [rl_(H['r'] + 0.105, True)], 'i_lamp_warm', (0, 0, -1))
    cab.box((-0.85, 0.05, P.AFT_Z - 0.012), 0.07, 0.04, 0.008, 'i_alloy')
    fx.box((-0.85, 0.05, P.AFT_Z - 0.02), 0.05, 0.026, 0.004, 'i_lamp_amber')
    # ---- cabin clutter: hoses, handrails, nets, velcro patches, placards and stickers
    def hose(path, r=0.028, mat='i_quilt_a'):
        for a, b in zip(path[:-1], path[1:]):
            rod(cab, a, b, r, mat, 10)
            ln = math.dist(a, b)
            ax = P.norm(P.sub(b, a))
            for t in range(1, int(ln / 0.07)):
                q = P.add(a, P.mul(ax, t * 0.07))
                mb_c = P.add(q, P.mul(ax, 0.012))
                rod(cab, q, mb_c, r * 1.18, 'i_alloy', 8)
    for sgn in (-1, 1):
        xw = plan_x(0.0)
        # a corrugated hose sagging along the wall above the lockers, with clamps
        pts = []
        for i in range(9):
            z = -1.0 + i * 0.4
            xw_ = plan_x(z)
            pts.append((sgn * (xw_ - 0.07), 0.62 - 0.05 * math.sin(math.pi * (i % 4) / 3), z))
        hose(pts)
        for q in pts[::2]:
            cab.box((q[0] + sgn * 0.02, q[1], q[2]), 0.015, 0.04, 0.012, 'i_alloy')
        # storage nets over pockets (frame plus mesh), neutral velcro patches and placards on the walls and lockers
        for z in (-0.9, 0.5, 1.6):
            xn = sgn * (plan_x(z) - 0.012)
            cab.box((xn, 0.38, z), 0.006, 0.16, 0.24, 'i_net')
            for (dy, dz) in ((0.16, 0), (-0.16, 0)):
                cab.box((xn - sgn * 0.003, 0.38 + dy, z), 0.008, 0.008, 0.25, 'i_alloy')
            for dz in (-0.24, 0.24):
                cab.box((xn - sgn * 0.003, 0.38, z + dz), 0.008, 0.17, 0.008, 'i_alloy')
            cab.box((xn - sgn * 0.002, 0.62, z + 0.1), 0.004, 0.035, 0.05, 'i_rubber')  # velcro patch
            cab.box((xn - sgn * 0.002, 0.64, z - 0.12), 0.002, 0.016, 0.034, 'i_placard')
        for k in range(3):
            z = -1.1 + k * 0.62
            xl = sgn * (xw - 0.305)
            cab.box((xl, 0.2, z + 0.26), 0.002, 0.011, 0.045, 'i_placard')
            cab.box((xl, 0.05, z + 0.13), 0.002, 0.02, 0.012, 'i_placard')
        # extra handrails between the lockers and the bench, with standoffs
        rl = (sgn * (plan_x(-1.3) - 0.045), -0.1, -1.3), (sgn * (plan_x(1.0) - 0.045), -0.1, 1.0)
        rod(cab, rl[0], rl[1], 0.011, 'i_handhold', 10)
        for t in (0.0, 0.33, 0.66, 1.0):
            q = P.lerp(rl[0], rl[1], t)
            rod(cab, q, (q[0] + sgn * 0.035, q[1], q[2]), 0.007, 'i_alloy', 8)
    # stickers and placards beside the cockpit door and on the aft bulkhead
    for i in range(5):
        cab.box((-0.6 + 0.14 * i, 0.3 + 0.05 * (i % 2), P.BULK_Z + 0.02), 0.04, 0.025, 0.002, 'i_placard')
    objs = [sh.make(root), ck.make(root), st.make(root), cab.make(root), fx.make(root), pn.make(root)]
    bake_ao(objs)
    return objs


def grid_surf(mb, fn, nu, nv, mat, toward):
    G = [[fn(i / nu, j / nv) for j in range(nv + 1)] for i in range(nu + 1)]
    for i in range(nu):
        for j in range(nv):
            mb.poly([G[i][j], G[i + 1][j], G[i + 1][j + 1], G[i][j + 1]], mat, toward=toward)
    return G


def slab(mb, fn, nu, nv, off, mats, front, back):
    """A curved padded shell: front surface fn(u, v), a back surface offset by `off`, rim quads between."""
    F = grid_surf(mb, fn, nu, nv, mats[0], front)
    B = grid_surf(mb, lambda u, v: P.add(fn(u, v), off), nu, nv, mats[1], back)
    cen = P.lerp(F[nu // 2][nv // 2], B[nu // 2][nv // 2], 0.5)
    for i in range(nu):
        for (j, jj) in ((0, 0), (nv, nv)):
            mb.poly([F[i][j], F[i + 1][j], B[i + 1][j], B[i][j]], mats[2], away=cen)
    for j in range(nv):
        for (i, ii) in ((0, 0), (nu, nu)):
            mb.poly([F[i][j], F[i][j + 1], B[i][j + 1], B[i][j]], mats[2], away=cen)
    return F, B


def pipe(mb, pts, r=0.0042, mat='i_webbing'):
    """Piping: a thin welt along a polyline of points."""
    for a, b in zip(pts[:-1], pts[1:]):
        mb.cyl(a, b, r, mat, 4, caps=(False, False))


def seat(st, ck, sx, z0, pilot=False):
    """A contoured bucket seat (original design): thick side bolsters, a winged headrest, channel-quilted fabric, a tube frame on rails,
    a five-point harness with a rotary buckle and adjusters. Hull frame, facing -z."""
    PY = P.PLATFORM_Y
    sm = lambda a, b, x: min(1.0, max(0.0, (x - a) / (b - a)))
    FAB = ('i_seat_fabric', 'i_rubber', 'i_seat_fabric')
    # pan: dished centre, tall side bolsters, a raised thigh roll at the front
    def pan(u, v):
        s = 2 * u - 1
        y = 0.095 + 0.075 * abs(s) ** 3 - 0.024 * (1 - s * s) * math.sin(math.pi * min(v * 1.05, 1.0)) + 0.045 * sm(0.78, 1.0, v) ** 2 + 0.03 * sm(0.1, 0.0, v)
        return (sx + s * 0.235, y, z0 + 0.27 - v * 0.55)
    F, _ = slab(st, pan, 10, 8, (0, -0.07, 0), FAB, (sx, 3, z0), (sx, -3, z0))
    lift_ = lambda q, d=0.003: (q[0], q[1] + d, q[2])
    for pts in ([F[i][0] for i in range(11)], [F[i][8] for i in range(11)], [F[0][j] for j in range(9)], [F[10][j] for j in range(9)], [F[5][j] for j in range(9)]):
        pipe(st, [lift_(q) for q in pts])
    # back: bolsters thicken toward the sides, a lumbar bulge, shoulder wings
    def back(u, v):
        s = 2 * u - 1
        y = 0.14 + v * 0.6
        hw = 0.215 + 0.03 * math.sin(math.pi * min(1, v * 1.1)) - 0.02 * sm(0.7, 1, v)
        bd = 0.065 + 0.04 * math.sin(math.pi * v) + 0.03 * sm(0.55, 1.0, v)
        lump = 0.022 * (1 - s * s) * math.exp(-((v - 0.25) / 0.18) ** 2)
        return (sx + s * hw, y, z0 + 0.3 + 0.035 * v - bd * abs(s) ** 2.6 - lump)
    F, _ = slab(st, back, 10, 9, (0, 0, 0.055), FAB, (sx, 0.5, z0 - 3), (sx, 0.5, z0 + 3))
    for pts in ([F[i][0] for i in range(11)], [F[i][9] for i in range(11)], [F[0][j] for j in range(10)], [F[10][j] for j in range(10)], [F[5][j] for j in range(10)]):
        pipe(st, [(q[0], q[1], q[2] - 0.003) for q in pts])
    # headrest with side wings
    def head(u, v):
        s = 2 * u - 1
        return (sx + s * (0.15 + 0.015 * math.sin(math.pi * v)), 0.775 + 0.2 * v, z0 + 0.335 + 0.05 * v - 0.115 * abs(s) ** 2.2 - 0.02 * (1 - s * s) * math.sin(math.pi * v))
    F, _ = slab(st, head, 8, 5, (0, 0, 0.05), FAB, (sx, 0.9, z0 - 3), (sx, 0.9, z0 + 3))
    for pts in ([F[i][0] for i in range(9)], [F[i][5] for i in range(9)], [F[0][j] for j in range(6)], [F[8][j] for j in range(6)]):
        pipe(st, [(q[0], q[1], q[2] - 0.003) for q in pts])
    # metal tube frame: back uprights and cross tubes, pan rails, pedestal struts, floor slides
    zb = z0 + 0.42
    for dx in (-0.255, 0.255):
        rod(st, (sx + dx, 0.12, zb), (sx + dx, 1.0, zb + 0.03), 0.012, 'i_alloy', 8)
        rod(st, (sx + dx, 0.0, z0 - 0.3), (sx + dx * 0.9, 0.0, z0 + 0.4), 0.012, 'i_alloy', 8)
        rod(st, (sx + dx * 0.9, 0.0, z0 + 0.4), (sx + dx, 0.14, zb), 0.012, 'i_alloy', 8)
        rod(st, (sx + dx * 0.8, -0.01, z0 + 0.0), (sx + dx * 0.55, PY + 0.04, z0), 0.014, 'i_alloy', 8)
        st.box((sx + dx * 0.8, PY + 0.008, z0), 0.014, 0.008, 0.36, 'i_alloy')  # floor slide
        for zz in (-0.3, 0.0, 0.3):
            cyl_at(st, (sx + dx * 0.8, PY + 0.016, z0 + zz), (0, 1, 0), 0.01, 0.006, 'i_alloy', 8)
    for yy in (0.28, 0.62, 1.0):
        rod(st, (sx - 0.255, yy, zb + 0.03 * (yy - 0.12) / 0.88), (sx + 0.255, yy, zb + 0.03 * (yy - 0.12) / 0.88), 0.01, 'i_alloy', 8)
    st.box((sx, PY + 0.03, z0), 0.2, 0.025, 0.2, 'i_alloy')
    st.box((sx, 0.46, z0 + 0.44), 0.09, 0.3, 0.008, 'i_alloy')  # reinforcing back plate
    for yy in (0.2, 0.7):
        cyl_at(st, (sx - 0.04, yy, z0 + 0.446), (0, 0, 1), 0.007, 0.004, 'i_alloy', 8)
        cyl_at(st, (sx + 0.04, yy, z0 + 0.446), (0, 0, 1), 0.007, 0.004, 'i_alloy', 8)
    # armrests: padded, on bracket arms
    for a in (-1, 1):
        if pilot and a < 0:
            continue
        ax_, ay_, az_ = sx + a * 0.33, 0.255, z0 - 0.02
        def arm(u, v):
            t = TAU * u
            c_, s_ = math.cos(t), math.sin(t)
            k = math.sin(math.pi * (0.03 + 0.94 * v)) ** 0.3
            return (ax_ + 0.036 * k * math.copysign(abs(c_) ** 0.65, c_), ay_ + 0.03 * k * math.copysign(abs(s_) ** 0.65, s_), az_ + 0.21 * (v - 0.5))
        G = [[arm(i / 8, j / 6) for j in range(7)] for i in range(9)]
        for i in range(8):
            for j in range(6):
                st.poly([G[i][j], G[i + 1][j], G[i + 1][j + 1], G[i][j + 1]], 'i_seat_fabric', away=(ax_, ay_, az_))
        for i_ in (0, 4):
            pipe(st, [G[i_][j] for j in range(7)])
        rod(st, (sx + a * 0.33, 0.215, z0 + 0.1), (sx + a * 0.27, 0.05, z0 + 0.14), 0.01, 'i_alloy', 8)
    # five-point harness: shoulder straps off the back slots, lap straps from the pan sides, a crotch strap, a rotary buckle
    bk = (sx, 0.14, z0 - 0.12)
    for a in (-1, 1):
        slot = (sx + a * 0.075, 0.76, z0 + 0.335)
        top = (sx + a * 0.075, 0.74, z0 + 0.27)
        mid = (sx + a * 0.08, 0.42, z0 + 0.285)
        ribbon(st, top, mid, 0.05, 0.006, 'i_webbing')
        ribbon(st, mid, (sx + a * 0.03, 0.17, z0 - 0.1), 0.05, 0.006, 'i_webbing')
        st.box(P.lerp(mid, top, 0.45), 0.03, 0.012, 0.01, 'i_alloy')  # adjuster slide
        st.box(P.lerp(top, mid, 0.0), 0.028, 0.01, 0.008, 'i_alloy')
        st.box((sx + a * 0.075, 0.76, z0 + 0.335), 0.03, 0.012, 0.004, 'i_alloy')  # slot plate
        lap_in = (sx + a * 0.255, 0.18, z0 + 0.18)
        ribbon(st, lap_in, (sx + a * 0.05, 0.16, z0 - 0.09), 0.05, 0.006, 'i_webbing')
        st.box(lap_in, 0.016, 0.014, 0.022, 'i_alloy')  # anchor fitting
        st.box(P.lerp(lap_in, (sx + a * 0.05, 0.16, z0 - 0.09), 0.55), 0.028, 0.01, 0.01, 'i_alloy')
        st.box((sx + a * 0.05, 0.155, z0 - 0.09), 0.02, 0.012, 0.015, 'i_alloy')  # tongue
    ribbon(st, (sx, 0.12, z0 - 0.22), (sx, 0.16, z0 - 0.1), 0.05, 0.006, 'i_webbing')
    cyl_at(st, (sx, 0.15, z0 - 0.1), (0, 1, 0), 0.036, 0.016, 'i_alloy', 18)  # rotary buckle
    cyl_at(st, (sx, 0.166, z0 - 0.1), (0, 1, 0), 0.024, 0.006, 'i_rubber', 14)
    for k in range(5):
        ang = k * 2 * math.pi / 5
        st.box((sx + 0.038 * math.cos(ang), 0.158, z0 - 0.1 + 0.038 * math.sin(ang)), 0.008, 0.007, 0.008, 'i_alloy')


GI_ALB = dict(i_duct=0.3, i_cable_red=0.35, i_cable_blue=0.3, i_cable_grey=0.2, i_quilt_a=0.32, i_quilt_b=0.3, i_wall_panel=0.2, i_wall_panel_b=0.3, i_ceiling=0.5, i_bezel=0.2, i_alloy=0.5, i_rubber=0.03,
              i_seat_fabric=0.15, i_webbing=0.2, i_grate=0.12, i_floor_plate=0.07, i_stripe=0.3, i_switch_plate=0.2, i_handhold=0.42,
              i_hatch=0.2, i_locker=0.33, i_console=0.065, i_beam=0.06, i_bezel_mid=0.25, i_wall_upper=0.425, i_wall_lower=0.15, i_rail=0.2, i_rail_y=0.5, i_lever=0.78,
              i_legend=0.7, i_cap_red=0.2, i_cap_amber=0.4, i_cap_green=0.2, i_carbon=0.03, i_leather=0.08, i_screen=0.01, i_cable=0.03, i_placard=0.6, i_net=0.05)
GI_EMIT = dict(i_lamp_cool=((0.85, 0.9, 1.0), 5.0), i_lamp_warm=((1.0, 0.9, 0.78), 45.0), i_lamp_amber=((1.0, 0.5, 0.1), 6.0))


def _gi_mat(name, rgb, emit=None):
    m = bpy.data.materials.new('gi_' + name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*rgb, 1)
    b.inputs['Roughness'].default_value = 1.0
    if emit:
        b.inputs['Emission Color'].default_value = (*emit[0], 1)
        b.inputs['Emission Strength'].default_value = emit[1]
    return m


def bake_ao(objs):
    """Interior global illumination: a Cycles bake (Metal GPU) of direct plus bounced light from the cabin lamps and the window
    light, per vertex, into the colour attribute the exporter writes as COLOR_0. Values are irradiance / 4 (the engine multiplies by 4)."""
    scn = bpy.context.scene
    scn.render.engine = 'CYCLES'
    w = bpy.data.worlds.new('gi')
    w.use_nodes = True
    bg = w.node_tree.nodes['Background']
    bg.inputs['Color'].default_value = (0.02, 0.025, 0.04, 1)
    bg.inputs['Strength'].default_value = 1.0
    scn.world = w
    # window light: the disk and sky enter through the open window panes
    sun = bpy.data.lights.new('gi_sun', 'SUN')
    sun.energy = float(os.environ.get('SHIP_GI_SUN', '0.6'))
    sun.angle = 0.1
    so = bpy.data.objects.new('gi_sun', sun)
    bpy.context.collection.objects.link(so)
    so.rotation_euler = (math.radians(55), 0, math.radians(35))
    cy = bpy.context.preferences.addons['cycles'].preferences
    try:
        cy.compute_device_type = 'METAL'
        cy.get_devices()
        for d in cy.devices:
            d.use = d.type != 'CPU'
        scn.cycles.device = 'GPU'
    except Exception as e:  # noqa
        print('SHIP GI: GPU unavailable', e)
    scn.cycles.samples = int(os.environ.get('SHIP_GI_SAMPLES', '192'))
    scn.cycles.max_bounces = 5
    scn.cycles.use_denoising = False
    bk = scn.render.bake
    bk.use_pass_direct, bk.use_pass_indirect, bk.use_pass_color = True, True, False
    # swap in lighting materials, remembering the originals
    saved = {}
    ext_mat = _gi_mat('hull', (0.35, 0.35, 0.35))
    cache = {}
    for o in bpy.data.objects:
        if o.type != 'MESH':
            continue
        saved[o.name] = list(o.data.materials)
        if o in objs:
            for i, m in enumerate(saved[o.name]):
                key = m.name
                if key not in cache:
                    cache[key] = _gi_mat(key, (GI_ALB.get(key, 0.3),) * 3, GI_EMIT.get(key))
                o.data.materials[i] = cache[key]
        elif o.name in ('glass',):
            o.hide_render = True
        elif o.name.startswith('light_'):
            o.hide_render = True
        else:
            for i in range(len(o.data.materials)):
                o.data.materials[i] = ext_mat
    for o in objs:
        o.data.color_attributes.new('AO', 'FLOAT_COLOR', 'POINT')
        o.data.color_attributes.active_color = o.data.color_attributes['AO']
    for o in objs:
        bpy.ops.object.select_all(action='DESELECT')
        o.select_set(True)
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.bake(type='DIFFUSE', target='VERTEX_COLORS')
        att = o.data.color_attributes['AO']
        k = 0.25
        for vi, d in enumerate(att.data):
            c = d.color
            co = o.data.vertices[vi].co  # Blender Z-up: hull z = -y, hull y = z
            lift_ = 0.8 * min(1.0, max(0.0, (-co.y - 2.6) / 0.3)) * (0.4 + 0.6 * min(1.0, max(0.0, (co.z - 0.2) / 0.6)))  # soft fill for the airlock
            sg = 1.0
            if o.name == 'int_shell' and co.z > P.LEDGE_Y + 0.03 and 2.6 < -co.y < 5.8:
                dm = min(max(abs(-co.y - zr) - RIB_HW, 0.0) for zr in RIBS)
                sg = 1.0 - 0.6 * math.exp(-(dm / 0.13) ** 2)  # baked occlusion in the bays beside each rib
            d.color = (min(c[0] * k * sg + lift_, 1.0), min(c[1] * k * sg + lift_ * 0.97, 1.0), min(c[2] * k * sg + lift_ * 0.92, 1.0), 1.0)
    for o in bpy.data.objects:
        if o.type == 'MESH' and o.name in saved:
            for i, m in enumerate(saved[o.name]):
                o.data.materials[i] = m
    bpy.data.objects.remove(so)
