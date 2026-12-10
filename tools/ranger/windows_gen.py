"""Writes windows.json: the cut shapes of the Ranger cockpit windows, ports and shoulder dimples.
Source: pixel tracing of the plan reference (prior/extra_ref12.jpg, 1200x675, 81.3 px per metre, nose tip at x=26, centreline y=337).
Top half (port side in the image) traced, mirrored for the other side. Output frame: u = metres aft of the nose tip, v = lateral
metres (+ starboard), a prism is cut vertically (hull z up) through the skin at each polygon.
  python3 tools/ranger/windows_gen.py"""
import json
import math
import os

S, X0, YC = 81.3, 26.0, 337.0

# pixel polygons, image top half (lateral positive in the ref = port; the model mirrors so both sides exist)
WIN = {
    'cockpit_fwd_oval': [[258, 276], [264, 306], [304, 298], [312, 282], [309, 273], [264, 270]],
    'cockpit_big_a': [[338, 262], [337, 273], [345, 303], [425, 320], [436, 316], [438, 303], [435, 287], [401, 264], [388, 259], [342, 259]],
    'cockpit_big_b': [[559, 269], [531, 258], [507, 267], [488, 282], [490, 315], [494, 318], [557, 315], [561, 309]],
    'mid_a': [[611, 201], [633, 204], [640, 213], [639, 233], [623, 236], [605, 231], [603, 222]],
    'mid_b': [[643, 214], [668, 213], [683, 230], [682, 239], [650, 240], [641, 228]],
    'mid_c': [[642, 258], [668, 249], [698, 243], [704, 255], [707, 300], [707, 315], [694, 321], [660, 318], [641, 310], [640, 280]],
    'mid_d': [[610, 258], [633, 260], [638, 268], [637, 298], [632, 305], [628, 304], [615, 290], [607, 272]],
    'mid_e': [[566, 268], [587, 265], [596, 270], [617, 303], [616, 319], [610, 326], [580, 326], [575, 312], [565, 276]],
    'mid_f': [[640, 324], [655, 319], [674, 320], [676, 330], [660, 333], [642, 332]],
    'aft_slot': [[737, 219], [738, 299], [764, 299], [765, 242]],
}
PORTS = {  # small bright framed side ports
    'port_a': [[431, 217], [478, 210], [482, 222], [487, 240], [481, 246], [456, 240], [434, 226]],
    'port_b': [[508, 208], [540, 204], [557, 211], [553, 224], [545, 227], [517, 226], [507, 218]],
}
# RCS clusters on the forward shoulders: 7 round holes (1 centre + 6 on a 0.2 m ring), 0.1 m holes, centred (u, lateral) metres
RCS_CLUSTERS = {}  # the 7-hole shoulder discs are gone
RCS_HOLE_D = 0.12
RCS_RING_R = 0.21
BEVEL = 0.03  # frame bevel width of every pane (m)


def chaikin(p, it=1, k=0.07):
    for _ in range(it):
        q = []
        n = len(p)
        for i in range(n):
            a, b = p[i], p[(i + 1) % n]
            q.append([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k])
            q.append([a[0] + (b[0] - a[0]) * (1 - k), a[1] + (b[1] - a[1]) * (1 - k)])
        p = q
    return p


SHRINK = {'cockpit_fwd_oval': 0.76}  # the small oval pair is about 0.5 m


def scale_px(px, k):
    cx = sum(p[0] for p in px) / len(px)
    cy = sum(p[1] for p in px) / len(px)
    return [[cx + (x - cx) * k, cy + (y - cy) * k] for x, y in px]


def tom(px):
    return [[round((x - X0) / S, 4), round((YC - y) / S, 4)] for x, y in px]


def ellipse(cx, cy, rx, ry, tilt, n=20):
    t = math.radians(tilt)
    pts = []
    for i in range(n):
        a = 2 * math.pi * i / n
        x, y = rx * math.cos(a), ry * math.sin(a)
        pts.append([cx + x * math.cos(t) - y * math.sin(t), cy + x * math.sin(t) + y * math.cos(t)])
    return pts


def mirror(poly):
    return [[u, -v] for u, v in reversed(poly)]


out = []
for name, px in WIN.items():
    poly = tom(scale_px(px, SHRINK.get(name, 1.0)))  # crisp polygons, no corner rounding
    out.append(dict(id=name + '_p', kind='window', poly=poly))
    out.append(dict(id=name + '_s', kind='window', poly=mirror(poly)))
for name, px in PORTS.items():
    poly = tom(px)
    out.append(dict(id=name + '_p', kind='port', poly=poly))
    out.append(dict(id=name + '_s', kind='port', poly=mirror(poly)))
for name, (cu, cv) in RCS_CLUSTERS.items():
    for sd, tag in ((1, 'p'), (-1, 's')):
        hs = [(0.0, 0.0)] + [(RCS_RING_R * math.cos(math.radians(60 * k)), RCS_RING_R * math.sin(math.radians(60 * k))) for k in range(6)]
        for i, (du, dv) in enumerate(hs):
            poly = [[round(cu + du + RCS_HOLE_D / 2 * math.cos(2 * math.pi * j / 12), 4), round(sd * cv + dv + RCS_HOLE_D / 2 * math.sin(2 * math.pi * j / 12), 4)] for j in range(12)]
            out.append(dict(id='%s_%s%d' % (name, tag, i), kind='rcs_hole', poly=poly))
doc = dict(
    note='Cut shapes through the hull skin, vertical prisms. u = metres aft of the nose tip (hatch tip = 0, tail = 14), v = lateral metres, +v starboard, the model is mirror symmetric. kind: window (flat polygon pane, glass), port (small bright framed side port), rcs_hole (0.1 m round hole, 7 per cluster, blind). Each pane is cut through the skin and carries a 0.03 m bevel frame.',
    length=14.0, frame='hull: x starboard, y up, forward -z; blender: x starboard, y forward (nose +7), z up; blender_y = 7 - u',
    bevel=BEVEL, windows=out)
here = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(here, 'windows.json'), 'w') as f:
    json.dump(doc, f, indent=1)
print(len(out), 'shapes,', sum(1 for w in out if w['kind'] in ('window', 'port')), 'through-cuts')
