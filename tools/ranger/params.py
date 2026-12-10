"""Ranger craft numbers, one source for the Blender interior and the app. Hull frame (glTF): metres, +x starboard, +y up from the belly
plane, forward = -z (the narrow end with the fin tips), z = 7 - u (u = metres from the aft hatch end). `python3 tools/ranger/params.py` writes src/ship/shipConstants.js."""
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import shape as SH  # noqa: E402

LEN = 14.0
NOSE_Z, STERN_Z = -7.0, 7.0
FLOOR = SH.FLOOR  # top of the cabin deck above the belly plane
WALL = SH.WALL_T
EYE_U = 8.1  # metres from the hatch end ( z = 7 - u )
SEAT = dict(x=-0.6, y=1.36, z=round(7.0 - EYE_U, 3))  # the pilot's eye in the hull frame
SEAT2_X = 0.6
EXIT_Z = 7.05  # the two engine pockets flank the hatch at the aft end
THROAT_Z = 5.95
NOZZLES = [dict(name='port', x=-1.75, y=0.9, w=0.95, h=0.75), dict(name='starboard', x=1.75, y=0.9, w=0.95, h=0.75)]
STERN_HOLES = [dict(x=-1.35, y=0.8, r=0.1), dict(x=1.35, y=0.8, r=0.1), dict(x=-1.35, y=0.4, r=0.1), dict(x=1.35, y=0.4, r=0.1)]  # nose block holes
HATCH = dict(x=0.0, y=0.85, r=0.8)
TARS_BAY = dict(x=0.85, u=4.2, w=0.95, h=1.9, d=0.3)  # the clear floor bay; Tars stands in it facing forward toward the seats


def Z(u):
    """hull z of the point u metres from the hatch end"""
    return 7.0 - u


def ceil_u(u, x):
    """cabin ceiling height (hull y) over the plan point (x, u)"""
    return SH.top(u, abs(x)) - WALL


def cavity_half(u):
    return SH.cav_half(u)


def _wa(x0, u0, x1, u1):
    return (FLOOR, x0, Z(u1), x1, Z(u0))


WALK_AREAS = [  # floor, x0, z0, x1, z1 (hull frame)
    _wa(-0.55, 1.75, 0.55, 2.95),  # airlock
    _wa(-1.15, 2.9, 1.15, 3.95),  # aft cabin, before the Tars bay
    _wa(-1.15, 3.9, 0.3, 4.45),  # past the Tars bay on the port side
    _wa(-1.15, 4.4, 1.15, 5.95),  # cabin
    _wa(-1.2, 5.9, 1.2, 7.75),  # the step in to the cockpit and the open floor behind the seats
    _wa(-1.2, 7.7, -0.9, 8.9),  # the pilot's stand-up spot, port of the seat
    _wa(-0.28, 7.7, 0.28, 8.9),  # between the seats
]
STAND = [-1.15, FLOOR, round(Z(8.25), 3)]  # where the pilot steps out of the seat

WARM, COOL, AMBER = [0.98, 0.93, 0.84], [0.55, 0.68, 1.0], [1.0, 0.55, 0.12]


def _L(x0, u0, x1, u1, y, col, k, **kw):
    return dict(a=[x0, round(y(x0, u0) if callable(y) else y, 3), round(Z(u0), 3)], b=[x1, round(y(x1, u1) if callable(y) else y, 3), round(Z(u1), 3)], col=col, k=k, **kw)


CABIN_LIGHTS = [
    _L(-1.35, 3.0, -1.35, 5.8, lambda x, u: ceil_u(u, x) - 0.05, WARM, 1.9),  # ceiling strips over the cryobed rows
    _L(1.35, 3.0, 1.35, 5.8, lambda x, u: ceil_u(u, x) - 0.05, WARM, 1.9),
    _L(0.0, 2.9, 0.0, 6.0, lambda x, u: ceil_u(u, x) - 0.05, WARM, 1.5),  # aisle strip
    _L(-0.9, 7.85, 0.9, 7.85, lambda x, u: ceil_u(u, x) - 0.05, WARM, 1.3),  # cockpit overhead, behind the seats
    _L(-0.9, 9.05, 0.9, 9.05, 1.15, COOL, 1.3, virtual=True),  # dash glow
    _L(-0.8, 9.0, 0.8, 9.0, 1.6, WARM, 1.5, virtual=True),  # daylight through the roof windows
    _L(-0.3, 2.3, 0.3, 2.3, 1.55, COOL, 1.1),  # airlock
    _L(0.4, 4.15, 1.3, 4.15, 2.0, COOL, 0.9),  # Tars bay
    _L(-1.3, 4.5, 1.3, 4.5, 0.55, AMBER, 1.2, glow=True),  # cryobed glow
]


def rcs_thrusters():
    out = []
    for s in (-1, 1):
        out += [dict(pos=(s * 1.85, 1.5, 3.95), dir=(0, 1, 0)), dict(pos=(s * 1.85, 1.3, 3.95), dir=(0, -1, 0)),
                dict(pos=(s * 1.5, 0.8, 6.5), dir=(0, 0, 1)), dict(pos=(s * 2.6, 0.7, 4.7), dir=(s, 0, 0))]
    for h in STERN_HOLES:
        out.append(dict(pos=(h['x'], h['y'], -STERN_Z - 0.03), dir=(0, 0, -1)))
    for t in out:
        p, d = t['pos'], t['dir']
        t['torque'] = (p[2] * d[1] - p[1] * d[2], p[0] * d[2] - p[2] * d[0], p[1] * d[0] - p[0] * d[1])
    return out


def ceiling_planes():
    """tangent planes of the cabin ceiling: the lowest of them is the ceiling (it is close to concave)"""
    out = []
    e = 0.05
    for u in (2.0, 3.0, 4.0, 5.0, 5.9, 6.3, 6.6, 7.0, 7.5, 8.0, 8.4, 8.8, 9.2, 9.6, 10.0, 10.35):
        for x in (-2.0, -1.4, -0.7, 0.0, 0.7, 1.4, 2.0):
            if abs(x) > cavity_half(u) - 0.1:
                continue
            y0 = ceil_u(u, x)
            gx = (ceil_u(u, x + e) - ceil_u(u, x - e)) / (2 * e)
            gz = -(ceil_u(u + e, x) - ceil_u(u - e, x)) / (2 * e)  # per metre of z (z = 7 - u)
            out.append(dict(n=[-gx, 1.0, -gz], d=y0 - gx * x - gz * Z(u)))
    return out


def hull_table():
    return [dict(z=round(Z(u), 3), w=round(SH.W(u), 3)) for u in (14.0, 10.0, 6.0, 3.0, 0.9, 0.0)]


def atlas_layout():
    return dict(int=json.load(open(os.path.join(HERE, 'int', 'int_atlas.json'))))


def emit_js(path):
    th = rcs_thrusters()
    d = dict(
        SEAT=SEAT, NOZZLES=NOZZLES, EXIT_Z=EXIT_Z, THROAT_Z=THROAT_Z, STERN_HOLES=STERN_HOLES, STERN_Z=STERN_Z, HATCH=HATCH,
        HULL=hull_table(), CABIN_LIGHTS=CABIN_LIGHTS,
        RCS=[dict(pos=list(t['pos']), dir=list(t['dir']), torque=list(t['torque'])) for t in th],
        WALK=dict(eye=1.65, floor=FLOOR, stand=STAND, areas=[dict(floor=a[0], x0=a[1], z0=a[2], x1=a[3], z1=a[4]) for a in WALK_AREAS], ceiling=ceiling_planes()),
        BOUNDS=dict(noseZ=NOSE_Z, sternZ=STERN_Z), TARS=dict(x=TARS_BAY['x'], z=round(Z(TARS_BAY['u']), 3)),
        ATLAS=atlas_layout(),
    )
    src = ('// Generated by tools/ranger/params.py ( python3 tools/ranger/params.py ): the craft numbers the flight, camera and walking code read.\n'
           '// Hull frame, metres, +x starboard, +y up from the belly plane, forward = -z. Do not edit by hand.\n'
           'export const SHIP_CONSTANTS = ' + json.dumps(d, indent='\t') + ';\n')
    with open(path, 'w') as f:
        f.write(src)


if __name__ == '__main__':
    root = os.path.abspath(os.path.join(HERE, '..', '..'))
    emit_js(os.path.join(root, 'src', 'ship', 'shipConstants.js'))
    print('wrote src/ship/shipConstants.js')
