"""Ranger hull and fin-blade shape tables. Frame: u = metres aft of the nose face tip (0..14), x = lateral (+ starboard), z = up from the
belly plane. Blender y = HALF - u.
Plan widths (prior/extra_ref12.jpg, 81.3 px/m): nose block 4.75 m wide, one continuous 9.8 degree flare per side to the 6.5 m maximum at
6.0 m, then a 12 degree taper to the 3.1 m tail face. W(u) is the silhouette (blade outer edge). The cream pillow body is narrower than the
silhouette by the blade overhang OVH(u)."""
import bisect
import math

LEN = 14.0
HALF = 7.0
U_WING0 = 2.9
BLADE_T = 0.34  # a thick angular wedge, not a sheet
TAN_BL = math.tan(math.radians(2.5))  # blade slope up and outward: a broad flat delta
SH_D = 0.30  # drop of the rounded shoulder below the dome edge
TD12 = math.tan(math.radians(12.0))


def tab(pts):
    us = [p[0] for p in pts]

    def f(u):
        if u <= us[0]:
            return pts[0][1]
        if u >= us[-1]:
            return pts[-1][1]
        i = bisect.bisect_right(us, u) - 1
        (u0, a), (u1, b) = pts[i], pts[i + 1]
        t = (u - u0) / (u1 - u0) if u1 > u0 else 0
        return a + (b - a) * t
    return f


def sm(t):
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)


def W(u):
    """silhouette half width: chamfered nose corner (45 degrees), continuous flare to 3.26 at 6.0 m, then the 12 degree taper"""
    if u <= 0.5:
        return 2.0
    if u <= 0.9:
        return 2.0 + 0.375 * (u - 0.5) / 0.4
    if u <= 6.0:
        return 2.375 + (3.26 - 2.375) * (u - 0.9) / 5.1
    return 3.26 - (u - 6.0) * TD12


def OVH(u):
    """how far the blade outer edge stands out past the cream body"""
    if u <= U_WING0:
        return 0.0
    if u <= 6.0:
        return 0.61 * (u - U_WING0) / (6.0 - U_WING0)
    return max(0.2, 0.61 - (u - 6.0) * 0.0512)


def XC(u):
    """half width of the cream pillow body"""
    return W(u) - OVH(u)


def XE(u):
    """lateral where the dome ends and the rounded (forward) or canted (aft block) shoulder starts"""
    base = XC(u) - 0.5
    aft = 0.62 * XC(u)
    return base + (aft - base) * sm((u - 9.0) / 1.57)


CROWN = tab([(0.5, 1.7), (1.6, 1.82), (2.6, 2.02), (3.5, 2.2), (5.0, 2.3), (6.5, 2.3), (8.0, 2.18), (8.45, 2.08), (8.95, 1.76), (9.4, 1.4),
             (9.55, 1.29), (9.62, 1.26), (13.28, 1.26), (13.3, 1.28), (14.0, 1.26)])  # the roof dives over the cockpit to the nose deck
ZH = tab([(0.5, 1.42), (2.0, 1.42), (3.0, 1.32), (6.0, 1.28), (9.0, 1.22), (10.55, 1.2), (10.62, 1.26), (14.0, 1.24)])
P_DOME = 2.8
SKIRT_Z = 0.28  # top of the charred skirt (belly rounding)
RZ, RX = 0.8, 0.5  # (old rounding radii, unused: the flank is a straight slope now)
FLANK_RUN = 0.38  # the flank slopes inward by this much between the shoulder and the lower edge
FLANK_ZB = 0.25  # height of the lower edge
WALL_T = 0.12  # skin thickness over the cabin
FLOOR = 0.25  # top of the cabin deck above the belly plane
CAV0, CAV1 = 1.62, 9.5  # the cabin runs from the airlock pod to the forward bulkhead ( u from the hatch end )


def cav_half(u):
    """half width of the cabin: wide aft cabin, a step in to the 2.6 m cockpit, tapering into the nose behind the forward bulkhead"""
    if u < CAV0 or u > CAV1:
        return 0.0
    if u <= 5.9:
        return 1.75
    if u <= 6.6:
        return 1.75 - 0.45 * sm((u - 5.9) / 0.7)
    if u <= 8.4:
        return 1.3
    if u <= 8.9:
        return 1.3
    return 1.3 - 0.45 * (u - 8.9) / (CAV1 - 8.9)  # the cabin runs on under the sloping nose roof, narrowing to the sill


def top(u, ax):
    """top surface height of the cream skin at (u, |x|)"""
    xc, xe, zh, ct = XC(u), XE(u), ZH(u), CROWN(u)
    if ax <= xe:
        t = ax / xe
        return zh + (ct - zh) * max(1 - t ** P_DOME, 0.0) ** 0.5
    s = min((ax - xe) / (xc - xe), 1.0)
    b = sm((u - 9.0) / 1.57)
    zr = zh - SH_D * (1 - math.sqrt(max(1 - s * s, 0.0)))
    zl = zh - SH_D * s
    return zr + (zl - zr) * b


def blade_w(u):
    """blade width in plan, inner edge to outer edge"""
    if u <= U_WING0:
        return 0.0
    full = W(u) - XE(u)
    if u <= 9.5:
        return max(0.03, full * sm((u - U_WING0) / 1.2))
    s = min((u - 9.5) / 4.5, 1.0)
    return max(0.05, full * (1 - s ** 1.5))


def blade_in(u):
    return W(u) - blade_w(u)


def blade_top(u, ax):
    """top surface of the fin blade: rises up and outward at 19 degrees from the dome edge, tip up-swept toward the stern"""
    ai = blade_in(u)
    bw = max(W(u) - ai, 1e-6)
    f = min(max((ax - ai) / bw, 0.0), 1.0)
    up = 0.55 * sm((u - 9.8) / 4.2) ** 1.5 * f  # the blade tips sweep up toward the nose
    return ZH(u) + 0.03 + TAN_BL * (ax - XE(u)) + up


def hb(p):
    """plan/hull (x, z, u) -> blender (x, y_fwd, z_up)"""
    return (p[0], HALF - p[2], p[1])
