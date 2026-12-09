"""The outside of the craft: skin, deck, belly, stern face with real duct openings, dome with window reveals, ducts,
hatch, RCS ports, radiator, wings, deck hardware, running lights. Hull frame (see mb.py)."""
import math

import params as P
from mb import MB, clip3, plane_poly

TAU = 2 * math.pi


# ------------------------------------------------------------------ planform loop and rings (port of the proven JS loft)
def plan_loop():
    sl = (1.9 - 3.1) / 16.4
    nl = math.hypot(1, sl)
    ns = (1 / nl, -sl / nl)
    zc = P.NOSE_Z + P.R_FRONT
    cx = P.rim_half(zc) - P.R_FRONT
    zs = []
    z = P.STERN_Z
    while z > zc + 0.01:
        zs.append(z)
        z -= 1
    zs += [-7, -6.5, 5.8, 4.6, 0.5, -3.2, -4.6]
    zl = sorted({round(z, 4) for z in zs}, reverse=True)
    star = [dict(x=P.rim_half(z), z=z, nx=ns[0], nz=ns[1], arc=None) for z in zl]
    SEG = 6
    for i in range(SEG + 1):
        t = math.pi / 2 * i / SEG
        c, s = math.cos(t), math.sin(t)
        star.append(dict(x=cx + P.R_FRONT * c, z=zc - P.R_FRONT * s, nx=c, nz=-s, arc=(cx, zc, P.R_FRONT)))
    mir = lambda v: dict(x=-v['x'], z=v['z'], nx=-v['nx'], nz=v['nz'], arc=(-v['arc'][0], v['arc'][1], v['arc'][2]) if v['arc'] else None)
    return star + [mir(v) for v in reversed(star)]


LOOP = plan_loop()
NARC = 8
PROFILE = [(P.RIM_R + P.CH_TOP, P.deck_y_at)]
for k in range(NARC + 1):
    a = math.pi * k / NARC
    PROFILE.append((P.RIM_R * (1 - math.sin(a)), P.RIM_MID + P.RIM_R * math.cos(a)))
PROFILE.append((P.RIM_R + P.CH_BOT, P.belly_y_at))


def ring_of(v, end):
    out = []
    for d, y in PROFILE:
        if v['arc']:
            cx, cz, r = v['arc']
            rr = max(r - d, 0)
            x, z = cx + v['nx'] * rr, cz + v['nz'] * rr
        else:
            x, z = v['x'] - v['nx'] * d, v['z'] - v['nz'] * d
        if end:
            z = P.STERN_Z
        out.append((x, y(z) if callable(y) else y, z))
    return out


RINGS = [ring_of(v, i == 0 or i == len(LOOP) - 1) for i, v in enumerate(LOOP)]


def dedupe2(poly):
    return [p for i, p in enumerate(poly) if math.hypot(p[0] - poly[i - 1][0], p[1] - poly[i - 1][1]) > 1e-6]


def plane_y(a, b, c):
    """y of the plane through three hull points as f(x, z)."""
    n = P.cross(P.sub(b, a), P.sub(c, a))
    if abs(n[1]) < 1e-9:
        return lambda x, z: a[1]
    return lambda x, z: a[1] - (n[0] * (x - a[0]) + n[2] * (z - a[2])) / n[1]


def grow(poly, n, t):
    c = tuple(sum(p[k] for p in poly) / len(poly) for k in range(3))
    out = []
    for i in range(len(poly)):
        a, b, d = poly[i - 1], poly[i], poly[(i + 1) % len(poly)]

        def nrm(p, q):
            e = P.norm(P.sub(q, p))
            o = P.norm(P.cross(n, e))
            return P.mul(o, -1) if P.dot(o, P.sub(p, c)) < 0 else o
        n1, n2 = nrm(a, b), nrm(b, d)
        m = P.add(n1, n2)
        k = t / max(0.3, P.dot(m, n1) / 2) / 2
        out.append(P.add(b, P.mul(m, k)))
    return out


def lift(poly, n, t):
    return [P.add(p, P.mul(n, t)) for p in poly]


def sphere(mb, c, r, mat, nu=10, nv=6):
    rows = []
    for j in range(nv + 1):
        a = math.pi * j / nv
        rows.append([(c[0] + r * math.sin(a) * math.cos(TAU * i / nu), c[1] + r * math.cos(a), c[2] + r * math.sin(a) * math.sin(TAU * i / nu)) for i in range(nu)])
    for j in range(nv):
        for i in range(nu):
            q = [rows[j][i], rows[j][(i + 1) % nu], rows[j + 1][(i + 1) % nu], rows[j + 1][i]]
            cc = tuple(sum(p[k] for p in q) / 4 for k in range(3))
            mb.poly(q, mat, toward=P.add(cc, P.sub(cc, c)))


def build(root):
    hull = MB('hull', bevel=0.005, angle=34, max_edge=0.8)
    trim = MB('trim', bevel=0.004, angle=40, max_edge=1.2)
    fine = MB('trim_fine', bevel=0, angle=45, max_edge=1.2)
    glass = MB('glass', bevel=0, angle=80)
    lights = {k: MB('light_' + k, bevel=0, angle=80) for k in ('port', 'starboard', 'strobe')}
    UPN, DOWN = (0, 1, 0), (0, -1, 0)

    # ---- the swept skin: top chamfer (black tile, cut out under the dome), rim, belly chamfer
    for i in range(len(LOOP) - 1):
        R0, R1 = RINGS[i], RINGS[i + 1]
        for k in range(len(PROFILE) - 1):
            q = [R0[k], R0[k + 1], R1[k + 1], R1[k]]
            mid = (0, -0.3, (R0[0][2] + R1[0][2]) / 2)
            if k == 0 and max(q[0][2], q[2][2]) > -4.7 and min(q[0][2], q[2][2]) < 5.9:
                fy = plane_y(q[0], q[1], q[3])
                for piece in P.diff_convex([(p[0], p[2]) for p in q], P.FOOT):
                    hull.poly([(x, fy(x, z), z) for x, z in piece], 'tile', n=(0, 1, 0))
                continue
            hull.poly(q, 'tile', away=(0, -0.3, max(-6, min(5, mid[2]))))

    # ---- deck (blanket): flat minus the dome footprint, ramp, nose
    a_ring = dedupe2([(r[0][0], r[0][2]) for r in RINGS])
    d_ring = dedupe2([(r[-1][0], r[-1][2]) for r in RINGS])
    flat = P.clip2(a_ring, 0, 1, -6.5)
    ramp = P.clip2(P.clip2(a_ring, 0, 1, -8.4), 0, -1, 6.5)
    nose = P.clip2(a_ring, 0, -1, 8.4)
    for piece in P.diff_convex(flat, P.FOOT):
        hull.poly([(x, P.DECK_Y, z) for x, z in piece], 'blanket', n=UPN)
    hull.poly([(x, P.deck_y_at(z), z) for x, z in ramp], 'blanket', n=UPN)
    hull.poly([(x, 0.05, z) for x, z in nose], 'blanket', n=UPN)
    # ---- belly (tile)
    bf = P.clip2(d_ring, 0, 1, -7)
    br = P.clip2(P.clip2(d_ring, 0, 1, -8.6), 0, -1, 7)
    bn = P.clip2(d_ring, 0, -1, 8.6)
    hull.poly([(x, -0.95, z) for x, z in bf], 'tile', n=DOWN)
    hull.poly([(x, P.belly_y_at(z), z) for x, z in br], 'tile', n=DOWN)
    hull.poly([(x, -0.55, z) for x, z in bn], 'tile', n=DOWN)

    # ---- stern face with the hatch, two engine ducts and four RCS holes cut through it
    Z = P.STERN_Z
    s0, s1 = RINGS[0], RINGS[-1]
    contour = [(p[0], p[1], Z) for p in s0] + [(p[0], p[1], Z) for p in reversed(s1)]
    H = P.HATCH
    holes = [[(x, y, Z) for x, y, _ in hull_circle(H['x'], H['y'], H['r'], 32, True)]]
    for n in P.NOZZLES:
        holes.append([(n['x'] - n['w'] / 2, n['y'] - n['h'] / 2, Z), (n['x'] - n['w'] / 2, n['y'] + n['h'] / 2, Z), (n['x'] + n['w'] / 2, n['y'] + n['h'] / 2, Z), (n['x'] + n['w'] / 2, n['y'] - n['h'] / 2, Z)])
    for h in P.STERN_HOLES:
        holes.append([(x, y, Z) for x, y, _ in hull_circle(h['x'], h['y'], h['r'], 14, True)])
    hull.tess(contour, holes, 'blanket', (0, 0, 1))

    # hatch: a raised collar, a door recessed in it with 8 seams, a hand wheel and a sight port
    hx, hy, hr = H['x'], H['y'], H['r']
    ringO = hr + 0.12
    ring_z = Z + 0.09
    trim.cyl((hx, hy, Z), (hx, hy, ring_z), ringO, 'alloy', 32, caps=(False, False))
    for i in range(32):
        a0, a1 = TAU * i / 32, TAU * (i + 1) / 32
        pt = lambda r, a, z: (hx + r * math.cos(a), hy + r * math.sin(a), z)
        trim.poly([pt(hr, a0, ring_z), pt(ringO, a0, ring_z), pt(ringO, a1, ring_z), pt(hr, a1, ring_z)], 'alloy', n=(0, 0, 1))
        trim.poly([pt(hr, a0, Z - 0.02), pt(hr, a0, ring_z), pt(hr, a1, ring_z), pt(hr, a1, Z - 0.02)], 'alloy', toward=(hx, hy, Z + 0.04))
    door_z = Z + 0.035
    trim.cyl((hx, hy, door_z - 0.02), (hx, hy, door_z), hr - 0.012, 'pod', 32, caps=(False, True))
    for k in range(8):
        a = TAU * (k + 0.5) / 8
        c, s = math.cos(a), math.sin(a)
        seam(trim, hx, hy, a, 0.06, hr - 0.03, door_z + 0.002)
    trim.cyl((hx, hy, door_z), (hx, hy, door_z + 0.05), 0.09, 'alloy', 16)
    trim.cyl((hx, hy, door_z + 0.04), (hx, hy, door_z + 0.07), 0.15, 'alloy', 5, caps=(True, True))
    trim.cyl((hx, hy + 0.32, door_z), (hx, hy + 0.32, door_z + 0.012), 0.05, 'gasket', 14)

    # engine ducts: dark walls, ribs, the lip frame proud of the face, a throat plane at the back, both open to the sky
    for n in P.NOZZLES:
        zb = Z - P.DUCT_DEPTH
        x0, x1, y0, y1 = n['x'] - n['w'] / 2, n['x'] + n['w'] / 2, n['y'] - n['h'] / 2, n['y'] + n['h'] / 2
        c = (n['x'], n['y'], (Z + zb) / 2)
        for pts in (
            [(x0, y0, Z), (x1, y0, Z), (x1, y0, zb), (x0, y0, zb)], [(x0, y1, Z), (x1, y1, Z), (x1, y1, zb), (x0, y1, zb)],
            [(x0, y0, Z), (x0, y1, Z), (x0, y1, zb), (x0, y0, zb)], [(x1, y0, Z), (x1, y1, Z), (x1, y1, zb), (x1, y0, zb)],
        ):
            trim.poly(pts, 'duct', toward=c)
        trim.poly([(x0, y0, zb), (x1, y0, zb), (x1, y1, zb), (x0, y1, zb)], 'duct', n=(0, 0, 1))
        for k in range(3):  # stiffener rings
            z = Z - 0.12 - k * 0.15
            for (cx, cy, hx_, hy_) in ((n['x'], y0 + 0.012, n['w'] / 2, 0.012), (n['x'], y1 - 0.012, n['w'] / 2, 0.012), (x0 + 0.012, n['y'], 0.012, n['h'] / 2), (x1 - 0.012, n['y'], 0.012, n['h'] / 2)):
                trim.box((cx, cy, z), hx_, hy_, 0.018, 'alloy')
        t, L = 0.06, Z + P.LIP
        zm = (Z + L) / 2
        trim.box((n['x'], y1 + t / 2, zm), n['w'] / 2 + t, t / 2, P.LIP / 2, 'carbon')
        trim.box((n['x'], y0 - t / 2, zm), n['w'] / 2 + t, t / 2, P.LIP / 2, 'carbon')
        trim.box((x0 - t / 2, n['y'], zm), t / 2, n['h'] / 2, P.LIP / 2, 'carbon')
        trim.box((x1 + t / 2, n['y'], zm), t / 2, n['h'] / 2, P.LIP / 2, 'carbon')
        # bolted lip: a bolt row along each edge, corner gussets, a heat-seal strip round the inside of the lip
        for (gx, gy) in ((x0 - t, y0 - t), (x1 + t, y0 - t), (x0 - t, y1 + t), (x1 + t, y1 + t)):
            trim.box((gx, gy, Z + P.LIP / 2), 0.035, 0.035, P.LIP / 2 + 0.01, 'alloy')
        for (sx_, sy_, hx_, hy_) in ((n['x'], y1 - 0.004, n['w'] / 2, 0.004), (n['x'], y0 + 0.004, n['w'] / 2, 0.004)):
            trim.box((sx_, sy_, Z + 0.03), hx_, hy_, 0.03, 'gasket')
        # heat-discoloured lip band (the tempered duct material), then a row of segment plates and fasteners layered on the lip
        zf = Z + P.LIP
        for (cx_, cy_, hx_, hy_) in ((n['x'], y1 + t * 0.5, n['w'] / 2 + t, t * 0.38), (n['x'], y0 - t * 0.5, n['w'] / 2 + t, t * 0.38), (x0 - t * 0.5, n['y'], t * 0.38, n['h'] / 2), (x1 + t * 0.5, n['y'], t * 0.38, n['h'] / 2)):
            fine.box((cx_, cy_, zf + 0.002), hx_, hy_, 0.004, 'duct')
        for row, (zr_, mats_) in enumerate(((Z - 0.05, ('duct', 'duct')), (Z - 0.21, ('duct', 'duct')), (Z - 0.37, ('duct', 'duct')))):
            for side, (yy, sgn_) in enumerate(((y1, 1), (y0, -1))):
                for k in range(10):  # overlapping segment plates inside the top and bottom walls, each stepped proud of the next
                    xc = x0 + (x1 - x0) * (k + 0.5) / 10
                    fine.box((xc, yy - sgn_ * (0.01 + 0.011 * (k % 2)), zr_), (x1 - x0) / 20 - 0.004, 0.006, 0.065, mats_[k % 2])
            for side, xx in enumerate((x0, x1)):
                sg_ = 1 if side == 0 else -1
                for k in range(6):
                    yc = y0 + (y1 - y0) * (k + 0.5) / 6
                    fine.box((xx + sg_ * (0.01 + 0.011 * (k % 2)), yc, zr_), 0.006, (y1 - y0) / 12 - 0.004, 0.065, mats_[k % 2])
        for k in range(1, 12):
            for (bx, by) in ((x0 + (x1 - x0) * k / 12, y1 + t * 0.5), (x0 + (x1 - x0) * k / 12, y0 - t * 0.5)):
                fine.cyl((bx, by, zf + 0.004), (bx, by, zf + 0.014), 0.0085, 'alloy', 5)
        for k in range(1, 6):
            for (bx, by) in ((x0 - t * 0.5, y0 + (y1 - y0) * k / 6), (x1 + t * 0.5, y0 + (y1 - y0) * k / 6)):
                fine.cyl((bx, by, zf + 0.004), (bx, by, zf + 0.014), 0.0085, 'alloy', 5)

    # tail RCS ports: recessed soot cups with a bright ring and a nozzle cone
    for h in P.STERN_HOLES:
        c0 = (h['x'], h['y'], Z)
        trim.cyl(c0, (h['x'], h['y'], Z - 0.07), h['r'], 'soot', 14, caps=(False, True), inside=True)
        trim.cyl((h['x'], h['y'], Z - 0.07), (h['x'], h['y'], Z - 0.02), h['r'] * 0.6, 'alloy', 12, caps=(False, False), r1=h['r'] * 0.3, inside=False)
        trim.cyl((h['x'], h['y'], Z + 0.012), (h['x'], h['y'], Z + 0.0), h['r'] + 0.025, 'alloy', 14, caps=(False, False))
        ringflat(trim, h['x'], h['y'], h['r'], h['r'] + 0.025, Z + 0.012, 14, 'alloy')
        ringflat(trim, h['x'], h['y'], h['r'] + 0.025, h['r'] + 0.12, Z + 0.006, 14, 'soot')  # scorched halo
        ringflat(fine, h['x'], h['y'], h['r'] + 0.025, h['r'] + 0.05, Z + 0.016, 14, 'duct')  # heat-discoloured lip
        ringflat(fine, h['x'], h['y'], h['r'] + 0.05, h['r'] + 0.075, Z + 0.011, 14, 'alloy')  # stepped retaining ring
        for k in range(8):  # petals: overlapping segments round the throat
            a0_, a1_ = TAU * k / 8 + 0.03, TAU * (k + 1) / 8 - 0.03
            rr0, rr1 = h['r'] * (0.62 + 0.05 * (k % 2)), h['r'] * 0.97
            zp = Z - 0.004 - 0.003 * (k % 2)
            fine.poly([(h['x'] + rr0 * math.cos(a0_), h['y'] + rr0 * math.sin(a0_), zp), (h['x'] + rr1 * math.cos(a0_), h['y'] + rr1 * math.sin(a0_), zp),
                       (h['x'] + rr1 * math.cos(a1_), h['y'] + rr1 * math.sin(a1_), zp), (h['x'] + rr0 * math.cos(a1_), h['y'] + rr0 * math.sin(a1_), zp)], 'alloy' if k % 2 else 'duct', n=(0, 0, 1))
        for k in range(10):
            ang = TAU * (k + 0.5) / 10
            px_, py_ = h['x'] + (h['r'] + 0.0625) * math.cos(ang), h['y'] + (h['r'] + 0.0625) * math.sin(ang)
            fine.cyl((px_, py_, Z + 0.012), (px_, py_, Z + 0.022), 0.0055, 'alloy', 5)
        trim.cyl((h['x'], h['y'], Z + 0.006), (h['x'], h['y'], Z + 0.016), h['r'] + 0.06, 'gasket', 14, caps=(False, False))

    # ---- dome: facets and crown with window openings, skirts to the deck
    PANES = P.PANES
    for f in P.FACETS:
        ps = [p for p in PANES if p['kind'] == 'facet' and p['idx'] == f['i']]
        if ps:
            hull.tess(f['quad'], [p['poly'][::-1] for p in ps], 'blanket', f['n'])
        else:
            hull.poly(f['quad'], 'blanket', n=f['n'])
    for c in P.CROWNS:
        ps = [p for p in PANES if p['kind'] == 'crown'] if c['i'] == 0 else []
        if ps:
            hull.tess(c['tri'], [p['poly'][::-1] for p in ps], 'blanket', c['n'])
        else:
            hull.poly(c['tri'], 'blanket', n=c['n'])
    for i in range(len(P.FOOT)):
        a, b = P.FOOT[i], P.FOOT[(i + 1) % len(P.FOOT)]
        hull.poly([(a[0], 0.05, a[1]), (b[0], 0.05, b[1]), (b[0], P.DECK_Y, b[1]), (a[0], P.DECK_Y, a[1])], 'blanket', away=P.MID_IN)
    # window frames, reveals, glass
    for p in PANES:
        n = p['n']
        poly = p['poly']
        cen = tuple(sum(q[k] for q in poly) / len(poly) for k in range(3))
        fr_out = lift(grow(poly, n, 0.064), n, 0.012)
        hole = lift(poly, n, 0.012)
        trim.tess(fr_out, [hole[::-1]], 'anodised', n)
        fr0 = grow(poly, n, 0.08)  # the lighter machined chamfer down to the skin
        for k in range(len(fr_out)):
            j = (k + 1) % len(fr_out)
            trim.poly([fr0[k], fr0[j], fr_out[j], fr_out[k]], 'alloy', away=cen)
        mid = lift(poly, n, -P.WALL / 2)
        for k in range(len(poly)):
            j = (k + 1) % len(poly)
            trim.poly([hole[k], hole[j], mid[j], mid[k]], 'anodised', toward=P.add(cen, P.mul(n, -0.03)))
        # a thin retaining lip round the glass
        lipp = grow(mid, n, -0.014)
        trim.tess(grow(mid, n, 0.0), [lipp[::-1]], 'gasket', n)
        glass.poly(lift(poly, n, -P.WALL / 2 + 0.002), 'glass', n=n)
    # ---- radiator tray with fins on the aft deck
    hw = lambda z: P.rim_half(z) - (P.RIM_R + P.CH_TOP) - 0.1
    z0, z1, y = 5.95, 7.3, P.DECK_Y + 0.006
    trim.poly([(-hw(z0), y, z0), (hw(z0), y, z0), (hw(z1), y, z1), (-hw(z1), y, z1)], 'carbon', n=UPN)
    for k in range(14):
        z = z0 + 0.1 + k * (z1 - z0 - 0.2) / 13
        trim.box((0, y + 0.05, z), hw(z) - 0.04, 0.05, 0.017, 'alloy')
    # ---- deck hardware: access panels with bolts, a vent grille, an antenna blade
    for (cx, cz, w, d) in ((-0.95, -5.6, 0.5, 0.36), (0.95, -5.6, 0.5, 0.36), (0.0, -6.15, 0.7, 0.3)):
        trim.box((cx, P.DECK_Y + 0.004, cz), w / 2 + 0.03, 0.004, d / 2 + 0.03, 'alloy')
        trim.box((cx, P.DECK_Y + 0.01, cz), w / 2 - 0.005, 0.004, d / 2 - 0.005, 'batten')
        for sx in (-1, 1):
            for sz in (-1, 1):
                trim.cyl((cx + sx * (w / 2 - 0.03), P.DECK_Y + 0.014, cz + sz * (d / 2 - 0.03)), (cx + sx * (w / 2 - 0.03), P.DECK_Y + 0.02, cz + sz * (d / 2 - 0.03)), 0.011, 'alloy', 6)
    for k in range(9):
        trim.box((0.0, P.DECK_Y + 0.012, -5.15 + k * 0.045), 0.3, 0.008, 0.012, 'gasket')
    trim.box((0.0, P.CROWN_PEAK + 0.12, 1.45), 0.012, 0.12, 0.06, 'alloy')
    # ---- nose RCS pods: carbon blocks with recessed soot ports
    nose_pods(trim)
    # ---- wings
    tips = [wing(trim, sx) for sx in (-1, 1)]
    sphere(lights['port'], (tips[0][0], tips[0][1] + 0.06, tips[0][2] - 0.1), 0.05, 'light_port')
    sphere(lights['starboard'], (tips[1][0], tips[1][1] + 0.06, tips[1][2] - 0.1), 0.05, 'light_starboard')
    sphere(lights['strobe'], (0, P.CROWN_PEAK + 0.04, 0.6), 0.07, 'light_strobe')
    # ---- deck relief: raised cross battens with fastener rows over the blanket, outside the dome footprint
    def in_foot(px_, pz_):
        sg = [(P.FOOT[i][0] - px_) * (P.FOOT[(i + 1) % len(P.FOOT)][1] - pz_) - (P.FOOT[(i + 1) % len(P.FOOT)][0] - px_) * (P.FOOT[i][1] - pz_) for i in range(len(P.FOOT))]
        return all(v > 0 for v in sg) or all(v < 0 for v in sg)
    # hardware rectangles on the forward deck (cx, cz, half w, half d) that battens must not cross
    hw_rects = [(-0.95, -5.6, 0.31, 0.21), (0.95, -5.6, 0.31, 0.21), (0.0, -6.15, 0.41, 0.19), (0.0, -5.15, 0.36, 0.22),
                (-1.55, -5.2, 0.3, 0.38), (1.55, -5.2, 0.3, 0.38)]
    BW, BH = 0.025, 0.03  # batten half width (5 cm) and height proud of the deck
    for zb_ in [-6.3 + 0.6 * k for k in range(20)]:
        hwb = P.rim_half(zb_) - (P.RIM_R + P.CH_TOP) - 0.18
        nseg = max(1, int(2 * hwb / 0.5))
        sl = 2 * hwb / nseg
        for k in range(nseg):
            xb_ = -hwb + sl * (k + 0.5)
            hl = sl / 2 - 0.02
            if in_foot(xb_, zb_) or in_foot(xb_ - hl, zb_) or in_foot(xb_ + hl, zb_) or 5.0 < zb_ < 5.95 and abs(xb_) < 1.2 or zb_ > 5.4:
                continue
            if any(abs(xb_ - rx) < rw + hl and abs(zb_ - rz) < rd + BW for rx, rz, rw, rd in hw_rects):
                continue
            fine.box((xb_, P.DECK_Y + BH / 2, zb_), hl, BH / 2, BW, 'batten')
            # a soft contact shadow on the forward side: a dark strip standing in for the occluded deck
            fine.poly([(xb_ - hl, P.DECK_Y + 0.001, zb_ - BW), (xb_ + hl, P.DECK_Y + 0.001, zb_ - BW), (xb_ + hl, P.DECK_Y + 0.001, zb_ - BW - 0.02), (xb_ - hl, P.DECK_Y + 0.001, zb_ - BW - 0.02)], 'anodised', n=(0, 1, 0))
    # battens down the nose ramp, following its slope
    def ramp_batten(x0_, x1_, zc_):
        yb = lambda z_: P.deck_y_at(z_)
        za, zb2 = zc_ - BW, zc_ + BW
        pts = {k: (x, yb(z) + h, z) for k, (x, z, h) in {'a0': (x0_, za, 0), 'a1': (x1_, za, 0), 'b0': (x0_, zb2, 0), 'b1': (x1_, zb2, 0),
                                                           'c0': (x0_, za, BH), 'c1': (x1_, za, BH), 'd0': (x0_, zb2, BH), 'd1': (x1_, zb2, BH)}.items()}
        ctr = ((x0_ + x1_) / 2, yb(zc_) + BH / 2, zc_)
        for q in (('c0', 'c1', 'd1', 'd0'), ('a0', 'a1', 'c1', 'c0'), ('b0', 'b1', 'd1', 'd0'), ('a0', 'b0', 'd0', 'c0'), ('a1', 'b1', 'd1', 'c1')):
            fine.poly([pts[k] for k in q], 'batten', away=ctr)
        sh = [(x0_, yb(za - 0.02) + 0.001, za - 0.02), (x1_, yb(za - 0.02) + 0.001, za - 0.02), (x1_, yb(za) + 0.001, za), (x0_, yb(za) + 0.001, za)]
        fine.poly(sh, 'anodised', n=(0, 1, 0))
    for zr_ in (-8.25, -7.8, -7.35, -6.9, -6.6):
        hwb = P.rim_half(zr_) - (P.RIM_R + P.CH_TOP) - 0.18
        nseg = max(1, int(2 * hwb / 0.5))
        sl = 2 * hwb / nseg
        for k in range(nseg):
            x0_ = -hwb + sl * k + 0.02
            ramp_batten(x0_, x0_ + sl - 0.04, zr_)
    # hatch outlines and access-panel seams with darker gap lines on the forward deck
    def outline(cx, cz, hw_, hd_, g=0.007):
        for (ax_, az_, hx2, hz2) in ((cx, cz - hd_, hw_, g), (cx, cz + hd_, hw_, g), (cx - hw_, cz, g, hd_), (cx + hw_, cz, g, hd_)):
            fine.box((ax_, P.DECK_Y + 0.003, az_), hx2, 0.003, hz2, 'gasket')
    for (rx, rz, rw, rd) in hw_rects[4:]:
        outline(rx, rz, rw - 0.03, rd - 0.03)
        fine.box((rx, P.DECK_Y + 0.008, rz), rw - 0.07, 0.005, rd - 0.07, 'batten')
        for sx_ in (-1, 1):
            fine.box((rx + sx_ * (rw - 0.1), P.DECK_Y + 0.016, rz), 0.025, 0.006, 0.04, 'alloy')  # latch
    for (cx_, cz_, w_, d_) in ((-0.95, -5.6, 0.5, 0.36), (0.95, -5.6, 0.5, 0.36), (0.0, -6.15, 0.7, 0.3)):
        outline(cx_, cz_, w_ / 2 + 0.05, d_ / 2 + 0.05, 0.006)
    for zs_ in (-6.38, -4.78):  # long access-panel seams across the forward deck
        hws = P.rim_half(zs_) - (P.RIM_R + P.CH_TOP) - 0.2
        fine.box((0.0, P.DECK_Y + 0.0025, zs_), hws, 0.0025, 0.006, 'gasket')
    objs = [hull.make(root), trim.make(root), glass.make(root), fine.make(root)] + [m.make(root) for m in lights.values()]
    objs[2].name = 'glass'
    return objs


def seam(mb, cx, cy, a, r0, r1, z, w=0.007):
    c, s = math.cos(a), math.sin(a)
    o = lambda r, side: (cx + r * c - side * w * s, cy + r * s + side * w * c, z)
    mb.poly([o(r0, -1), o(r0, 1), o(r1, 1), o(r1, -1)], 'gasket', n=(0, 0, 1))


def hull_circle(cx, cy, r, n, rev):
    return [(cx + r * math.cos((-1 if rev else 1) * i / n * TAU), cy + r * math.sin((-1 if rev else 1) * i / n * TAU), 0) for i in range(n)]


def ringflat(mb, cx, cy, r0, r1, z, n, mat):
    for i in range(n):
        a0, a1 = TAU * i / n, TAU * (i + 1) / n
        mb.poly([(cx + r0 * math.cos(a0), cy + r0 * math.sin(a0), z), (cx + r1 * math.cos(a0), cy + r1 * math.sin(a0), z), (cx + r1 * math.cos(a1), cy + r1 * math.sin(a1), z), (cx + r0 * math.cos(a1), cy + r0 * math.sin(a1), z)], mat, n=(0, 0, 1))


def nose_pods(mb):
    """Chamfered carbon-free composite blocks: a thruster cluster on top, single ports on the front and outer side."""
    hx, hy, hz = P.NOSE_POD_HALF
    ch = 0.022
    for side in (-1, 1):
        cx = side * (P.rim_half(P.NOSE_POD_Z) - 0.3)
        c = (cx, P.NOSE_POD_Y, P.NOSE_POD_Z)
        hh = (hx, hy, hz)
        axes = ((1, 0, 0), (0, 1, 0), (0, 0, 1))
        for ia in range(3):  # edge chamfers and corner facets
            for ib in range(ia + 1, 3):
                ic = 3 - ia - ib
                for sa in (-1, 1):
                    for sb in (-1, 1):
                        def pnt(ta, tb, tc):
                            return tuple(c[k] + axes[ia][k] * sa * ta + axes[ib][k] * sb * tb + axes[ic][k] * tc for k in range(3))
                        p1 = lambda tc: pnt(hh[ia], hh[ib] - ch, tc)
                        p2 = lambda tc: pnt(hh[ia] - ch, hh[ib], tc)
                        e = hh[ic] - ch
                        mb.poly([p1(-e), p1(e), p2(e), p2(-e)], 'pod', away=c)
        for sx in (-1, 1):
            for sy in (-1, 1):
                for sz in (-1, 1):
                    q = lambda a, b, d: (c[0] + sx * a, c[1] + sy * b, c[2] + sz * d)
                    mb.poly([q(hx, hy - ch, hz - ch), q(hx - ch, hy, hz - ch), q(hx - ch, hy - ch, hz)], 'pod', away=c)
        faces = [
            ((0, 1, 0), (cx, c[1] + hy, c[2]), (1, 0, 0), (0, 0, 1), hx, hz, 4),
            ((0, -1, 0), (cx, c[1] - hy, c[2]), (1, 0, 0), (0, 0, 1), hx, hz, 0),
            ((0, 0, -1), (cx, c[1], c[2] - hz), (1, 0, 0), (0, 1, 0), hx, hy, 1),
            ((0, 0, 1), (cx, c[1], c[2] + hz), (1, 0, 0), (0, 1, 0), hx, hy, 0),
            ((side, 0, 0), (cx + side * hx, c[1], c[2]), (0, 0, 1), (0, 1, 0), hz, hy, 1),
            ((-side, 0, 0), (cx - side * hx, c[1], c[2]), (0, 0, 1), (0, 1, 0), hz, hy, 0),
        ]
        for n, fc, u, v, hu, hv, nport in faces:
            pt = lambda a, b, h=0.0: P.add(P.add(fc, P.add(P.mul(u, a), P.mul(v, b))), P.mul(n, h))
            iu, iv = hu - ch, hv - ch
            outer = [pt(-iu, -iv), pt(iu, -iv), pt(iu, iv), pt(-iu, iv)]
            if not nport:
                mb.poly(outer, 'pod', n=n)
                continue
            r = 0.055 if nport == 4 else 0.062
            spots = [(-0.1, -0.2), (0.1, -0.2), (-0.1, 0.2), (0.1, 0.2)] if nport == 4 else [(0.0, 0.0)]
            circ = lambda a, b, rr, h=0.0, rev=False: [pt(a + rr * math.cos((-1 if rev else 1) * i / 16 * TAU), b + rr * math.sin((-1 if rev else 1) * i / 16 * TAU), h) for i in range(16)]
            mb.tess(outer, [circ(a, b, r + 0.02, 0.0, True) for a, b in spots], 'pod', n)
            # raised doubler plate round the cluster, fastened
            pu, pv = (0.2, 0.3) if nport == 4 else (0.1, 0.1)
            dh = 0.012
            plate = [pt(-pu, -pv, dh), pt(pu, -pv, dh), pt(pu, pv, dh), pt(-pu, pv, dh)]
            mb.tess(plate, [circ(a, b, r + 0.02, dh, True) for a, b in spots], 'alloy', n)
            for k in range(4):
                p0, p1_ = plate[k], plate[(k + 1) % 4]
                mb.poly([p0, p1_, P.sub(p1_, P.mul(n, dh)), P.sub(p0, P.mul(n, dh))], 'alloy', away=fc)
            for k in range(4 if nport == 1 else 10):
                if nport == 1:
                    a_, b_ = ((-1, -1), (1, -1), (1, 1), (-1, 1))[k][0] * (pu - 0.02), ((-1, -1), (1, -1), (1, 1), (-1, 1))[k][1] * (pv - 0.02)
                else:
                    a_, b_ = ((-pu + 0.025, -pv + 0.025), (pu - 0.025, -pv + 0.025), (-pu + 0.025, pv - 0.025), (pu - 0.025, pv - 0.025), (0, -pv + 0.025), (0, pv - 0.025), (-pu + 0.025, 0), (pu - 0.025, 0), (0, -0.1), (0, 0.1))[k]
                mb.cyl(pt(a_, b_, dh), pt(a_, b_, dh + 0.007), 0.009, 'alloy', 6)
            for a, b in spots:
                # counterbore wall, heat-tinted lip ring, recessed soot cup with a heat-tinted conical throat and a dark plate behind
                mb.cyl(pt(a, b, dh), pt(a, b, 0.004), r + 0.02, 'alloy', 16, caps=(False, False), inside=True)
                lipo, lipm, lipi = circ(a, b, r + 0.02, 0.004), circ(a, b, r + 0.007, 0.004, True), circ(a, b, r, 0.004, True)
                mb.tess(lipo, [lipm], 'heat', n)  # straw-bronze outer band
                mb.tess([P.add(p_, (0, 0, 0)) for p_ in circ(a, b, r + 0.007, 0.004)], [lipi], 'blued', n)  # narrow blued band at the throat
                mb.cyl(pt(a, b, 0.004), pt(a, b, -0.08), r, 'soot', 16, caps=(False, False), inside=True)
                mb.cyl(pt(a, b, -0.03), pt(a, b, -0.075), r * 0.9, 'soot', 16, caps=(False, False), r1=r * 0.45, inside=True)
                mb.poly(circ(a, b, r * 0.45, -0.075), 'soot', n=P.mul(n, 1))


def wing(mb, sx):
    Y, th, bev = -0.3, 0.03, 0.05
    rx = lambda z: sx * (P.rim_half(z) - 0.12)
    tx = lambda z: sx * (P.rim_half(z) + 2.6)
    R0, R1, T1, T0 = (rx(1), Y, 1), (rx(5.2), Y, 5.2), (tx(1.5), Y, 1.5), (tx(0.6), Y, 0.6)
    outline = [R0, T0, T1, R1]
    poly2 = [(p[0], p[2]) for p in outline]
    ins = P.inset_convex(poly2, bev)
    top = [(x, Y + th, z) for x, z in ins]
    bot = [(x, Y - th, z) for x, z in ins]
    mb.poly(top, 'carbon', n=(0, 1, 0))
    mb.poly(bot, 'carbon', n=(0, -1, 0))
    ol_top = [(p[0], Y + 0.012, p[2]) for p in outline]
    ol_bot = [(p[0], Y - 0.012, p[2]) for p in outline]
    # insets come back ccw-ordered; pair by nearest outline corner
    def near(p, lst):
        return min(lst, key=lambda q: (q[0] - p[0]) ** 2 + (q[2] - p[2]) ** 2)
    pairs = [(t, near(t, ol_top)) for t in top]
    for k in range(len(top)):
        j = (k + 1) % len(top)
        mb.poly([top[k], top[j], pairs[j][1], pairs[k][1]], 'carbon', n=(0, 1, 0))
    pb = [(b, near(b, ol_bot)) for b in bot]
    for k in range(len(bot)):
        j = (k + 1) % len(bot)
        mb.poly([bot[k], bot[j], pb[j][1], pb[k][1]], 'carbon', n=(0, -1, 0))
    for k in range(len(outline)):
        j = (k + 1) % len(outline)
        mb.poly([ol_bot[k], ol_bot[j], ol_top[j], ol_top[k]], 'carbon', away=(sum(p[0] for p in outline) / 4, Y, sum(p[2] for p in outline) / 4))
    # leading edge strip
    return (sx * (P.rim_half(1) + 2.6), Y, 1.0)
