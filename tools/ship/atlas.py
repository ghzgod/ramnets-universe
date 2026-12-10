"""Exterior material library for the craft, written as one 4096 atlas: base colour, normal, ORM ( AO, roughness, metal ).

Each cell is a heightfield model of a real part, lit-free: the normal map is its slope, the AO map the occlusion of its
gaps and fasteners, the colour the sampled tone of the reference photos ( black HRSI tile, white blanket, carbon, nickel ).
Cells are used one per quad ( the build script maps every tile or panel to a cell ), so nothing repeats by wrapping.

  python3 tools/ship/atlas.py [outdir]     ( system python: numpy + PIL )

Atlas layout ( pixels, origin top left ):
  tiles   x 0..3072,    y 0..2560      12 x 10 cells of 256 px  = 150 mm tiles ( 1.7 px / mm )
  panels  x 0..3840,    y 2560..4096   5 x 3 cells of 768 x 512 = 900 x 600 mm deck panels and blankets
  parts   x 3072..4096, y 0..2560      2 x 5 cells of 512      = 500 mm swatches ( carbon, alloy, duct, gasket ... )
"""
import os
import sys

import numpy as np
from PIL import Image

ATLAS = 4096
TILE_PX, TILE_COLS, TILE_ROWS = 256, 12, 10
PANEL_W, PANEL_H, PANEL_COLS, PANEL_ROWS = 768, 512, 5, 3
PANEL_Y0 = 2560
PART_PX, PART_X0 = 512, 3072
PARTS = ['carbon_a', 'carbon_b', 'alloy', 'duct', 'composite', 'gasket', 'soot', 'throat', 'paint_grey', 'paint_white']
TILE_MM, PANEL_MM = 150.0, (900.0, 600.0)
PART_MM = 500.0


def tile_rect(k):
    return ((k % TILE_COLS) * TILE_PX, (k // TILE_COLS) * TILE_PX, TILE_PX, TILE_PX)


def panel_rect(k):
    return ((k % PANEL_COLS) * PANEL_W, PANEL_Y0 + (k // PANEL_COLS) * PANEL_H, PANEL_W, PANEL_H)


def part_rect(name):
    k = PARTS.index(name)
    return (PART_X0 + (k % 2) * PART_PX, (k // 2) * PART_PX, PART_PX, PART_PX)


N_TILES = TILE_COLS * TILE_ROWS
N_PANELS = PANEL_COLS * PANEL_ROWS


# ------------------------------------------------------------------------------------------ helpers
def smooth(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def noise(rng, h, w, sy, sx=None, octaves=1, persistence=0.5):
    """Smooth value noise in -1..1 with feature size ( sy, sx ) pixels, summed over octaves."""
    sx = sx or sy
    out = np.zeros((h, w), np.float32)
    amp, tot = 1.0, 0.0
    for o in range(octaves):
        gy, gx = max(2, int(h / sy * 2 ** o) + 2), max(2, int(w / sx * 2 ** o) + 2)
        g = rng.random((gy, gx)).astype(np.float32) * 2 - 1
        im = Image.fromarray(g, mode='F').resize((w, h), Image.BICUBIC)
        out += amp * np.asarray(im)
        tot += amp
        amp *= persistence
    return out / tot


def blur(a, r):
    if r <= 0.1:
        return a
    k = int(r * 3) | 1
    x = np.arange(k) - k // 2
    g = np.exp(-(x ** 2) / (2 * r * r)).astype(np.float32)
    g /= g.sum()
    p = k // 2
    a2 = np.pad(a, ((p, p), (p, p)) + ((0, 0),) * (a.ndim - 2), mode='edge')
    a2 = sum(g[i] * a2[:, i:i + a.shape[1]] for i in range(k))
    a2 = sum(g[i] * a2[i:i + a.shape[0]] for i in range(k))
    return a2


def normal_from_height(h, strength):
    """Tangent-space normal ( glTF: +x right, +y up the image, +z out ) from a height in pixel units."""
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 0.5  # down the image
    n = np.stack([-dx * strength, dy * strength, np.ones_like(h)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return n * 0.5 + 0.5


def sd_round_box(x, y, hx, hy, r):
    qx, qy = np.abs(x) - (hx - r), np.abs(y) - (hy - r)
    return np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0) - r


def disc(x, y, cx, cy, r, soft=1.0):
    return 1 - smooth(r - soft, r + soft, np.hypot(x - cx, y - cy))


def grid_xy(h, w):
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    return x, y


# ------------------------------------------------------------------------------------------ cells
class Cell:
    def __init__(self, h, w):
        self.h, self.w = h, w
        self.base = np.zeros((h, w, 3), np.float32)  # linear
        self.height = np.zeros((h, w), np.float32)  # pixels
        self.rough = np.full((h, w), 0.5, np.float32)
        self.metal = np.zeros((h, w), np.float32)
        self.ao = np.ones((h, w), np.float32)
        self.nstrength = 1.0


def tile_cell(rng, k):
    S = TILE_PX
    c = Cell(S, S)
    x, y = grid_xy(S, S)
    cx = cy = S / 2
    m = 1.6 + rng.random() * 0.5  # half gap, pixels ( about 1.5 to 2.5 mm between tiles )
    r = 9 + rng.random() * 6
    d = sd_round_box(x - cx, y - cy, S / 2 - m, S / 2 - m, r)
    body = 1 - smooth(-0.8, 0.8, d)
    bevel = smooth(0, 7, -d)  # the rounded edge of the coated tile
    # tone: the coating dust and char vary tile to tile ( refs: charcoal 0.04..0.10 linear, brown-grey scorch, pale dust )
    tone = 1 + np.clip(rng.normal(0, 0.03), -0.06, 0.06)  # tile to tile within 6 percent
    warm = np.clip(rng.normal(0, 0.05), -0.1, 0.1)
    streak = np.clip(noise(rng, S, S, 90, 5, 3, 0.55) * 1.4 + 0.1, 0, 1)
    dust = np.clip(noise(rng, S, S, 40, 40, 3) * 1.5, 0, 1) * (rng.random() < 0.3)
    pores = noise(rng, S, S, 2.0, 2.0)
    grain = noise(rng, S, S, 1.2, 1.2)
    alb = 0.05 * tone * (1 + 0.16 * pores + 0.12 * grain) + 0.006 * streak + 0.008 * dust
    col = np.stack([alb * (1 + 0.5 * warm), alb * (1 + 0.1 * warm), alb * (1 - 0.3 * warm + 0.12)], -1)
    # glossy coating: a rough, mottled sheen
    rough = 0.82 + 0.08 * noise(rng, S, S, 30, 30, 2) + 0.05 * pores
    height = body * (2.5 + 2.2 * bevel + 0.5 * pores + 0.45 * grain + 0.6 * noise(rng, S, S, 24, 24, 2))
    # gap filler: pale woven strip at the bottom of the gap
    gap = 1 - body
    weave = 0.5 + 0.5 * np.sin((x + y) * 1.7)
    filler_h = 0.5 + 0.35 * weave
    height = np.where(gap > 0.5, filler_h, height)
    # variety: some tiles scorched brown-grey, some dusted pale, a few replaced (new, near-black, crisp)
    kind = rng.random()
    if kind < 0.10:
        sc = np.clip(noise(rng, S, S, 60, 60, 3) * 1.3 + 0.4, 0, 1) * body
        col = col * (1 - 0.5 * sc[..., None]) + sc[..., None] * np.array([0.075, 0.06, 0.05], np.float32) * 0.5
    elif kind < 0.30:
        dd = np.clip(noise(rng, S, S, 50, 50, 3) * 1.4 + 0.3, 0, 1) * body
        col = col + dd[..., None] * np.array([0.016, 0.015, 0.014], np.float32)
        rough = rough
    elif kind < 0.36:
        col = col * 0.55
    pale = rng.random() < 0.2  # the odd lighter gap-filler strip
    filler_col = (np.array([0.2, 0.185, 0.16], np.float32) * (0.6 + 0.4 * weave[..., None]) if pale else np.array([0.012, 0.012, 0.013], np.float32))
    col = col * body[..., None] + filler_col * gap[..., None]
    rough = np.where(gap > 0.5, 0.92, rough)
    ao = 1 - 0.85 * (1 - smooth(0, 5.5, np.maximum(d, 0) * 0 + (S / 2 - m - np.maximum(np.abs(x - cx), np.abs(y - cy)))) * 0.0)
    edge = smooth(0, 5, -d)
    ao = np.where(gap > 0.5, 0.18, 0.55 + 0.45 * edge)
    # instrumentation plugs and fastener holes ( ref: round plugs about 8 mm, pale rim )
    n_plug = 0  # no round plugs: they read as polka dots at distance
    for _ in range(n_plug):
        px, py = rng.uniform(34, S - 34, 2)
        pr = rng.uniform(5.5, 9.5)
        rim = disc(x, y, px, py, pr + 2.2, 0.8) - disc(x, y, px, py, pr, 0.8)
        core = disc(x, y, px, py, pr, 0.8)
        col = col * (1 - rim[..., None] * 0.9) + rim[..., None] * np.array([0.16, 0.15, 0.14], np.float32) * (0.6 + 0.8 * rng.random())
        col = col * (1 - core[..., None] * 0.8) + core[..., None] * 0.8 * np.array([0.028, 0.027, 0.027], np.float32)
        height = height - 2.6 * core + 0.6 * rim
        ao = ao * (1 - 0.45 * core)
        rough = np.where(core > 0.5, 0.35, rough)
    # a few tiles are chipped or eroded at a corner
    if False:
        cxp, cyp = rng.choice([S * 0.12, S * 0.88]), rng.choice([S * 0.12, S * 0.88])
        ch = disc(x, y, cxp, cyp, rng.uniform(12, 26), 3) * body
        col = col * (1 - ch[..., None]) + ch[..., None] * np.array([0.26, 0.22, 0.18], np.float32)
        height = height - 2.0 * ch
        rough = np.where(ch > 0.3, 0.9, rough)
    # light scratches
    for _ in range(rng.integers(0, 3)):
        a = rng.uniform(0, np.pi)
        px, py = rng.uniform(20, S - 20, 2)
        dd = np.abs((x - px) * np.sin(a) - (y - py) * np.cos(a))
        along = np.abs((x - px) * np.cos(a) + (y - py) * np.sin(a))
        sc = (1 - smooth(0.2, 0.9, dd)) * (1 - smooth(18, 40, along)) * body
        col = col + sc[..., None] * 0.05
        rough = np.where(sc > 0.2, 0.3, rough)
    c.base, c.height, c.rough, c.ao = col, height, rough, ao
    c.nstrength = 0.5
    return c


def seam_lines(x, y, w, h, xs, ys, width=1.4):
    m = np.zeros((h, w), np.float32)
    for sx in xs:
        m = np.maximum(m, 1 - smooth(width * 0.4, width, np.abs(x - sx)))
    for sy in ys:
        m = np.maximum(m, 1 - smooth(width * 0.4, width, np.abs(y - sy)))
    return m


def fasteners(c, x, y, pts, r=3.2):
    for px, py in pts:
        f = disc(x, y, px, py, r, 0.7)
        ring = disc(x, y, px, py, r + 1.4, 0.7) - f
        c.base = c.base * (1 - 0.5 * ring[..., None]) * (1 - 0.15 * f[..., None])
        c.height = c.height - 1.6 * f - 0.4 * ring
        c.ao = c.ao * (1 - 0.35 * ring) * (1 - 0.2 * f)
        c.rough = np.where(f > 0.4, 0.4, c.rough)


def edge_fasteners(x0, y0, x1, y1, pitch, inset):
    pts = []
    for px in np.arange(x0 + inset, x1 - inset + 1, pitch):
        pts += [(px, y0 + inset), (px, y1 - inset)]
    for py in np.arange(y0 + inset + pitch, y1 - inset - pitch + 1, pitch):
        pts += [(x0 + inset, py), (x1 - inset, py)]
    return pts


def panel_cell(rng, k):
    """900 x 600 mm: kinds by index, painted composite, quilted blanket, access panel, grit walkway."""
    W, H = PANEL_W, PANEL_H
    c = Cell(H, W)
    x, y = grid_xy(H, W)
    kind = 'quilt'  # the deck is near-uniform quilted blanket; structural panels are separate part materials
    orange = noise(rng, H, W, 3, 3)
    grime_flow = noise(rng, H, W, 140, 7, 3)  # streaks run along the flight direction ( the image vertical )
    spot = noise(rng, H, W, 50, 50, 3)
    base_w = np.array([0.69, 0.675, 0.64], np.float32)
    col = np.broadcast_to(base_w, (H, W, 3)).copy()
    height = 0.12 * orange
    rough = np.full((H, W), 0.62, np.float32) + 0.06 * orange
    ao = np.ones((H, W), np.float32)
    c.base, c.height, c.rough, c.ao = col, height, rough, ao

    def paint_layout(x0, y0, x1, y1, cols_n, rows_n):
        xs = [x0 + (x1 - x0) * i / cols_n for i in range(1, cols_n)]
        ys = [y0 + (y1 - y0) * j / rows_n for j in range(1, rows_n)]
        s = seam_lines(x, y, W, H, xs, ys, 1.5)
        c.base *= (1 - 0.62 * s)[..., None]
        c.height -= 2.2 * s
        c.ao *= 1 - 0.7 * s
        c.rough = np.where(s > 0.3, 0.8, c.rough)
        pts = []
        xe = [x0] + xs + [x1]
        ye = [y0] + ys + [y1]
        for i in range(len(xe) - 1):
            for j in range(len(ye) - 1):
                pts += edge_fasteners(xe[i], ye[j], xe[i + 1], ye[j + 1], 34 + 4 * rng.random(), 14)
        fasteners(c, x, y, pts)

    def quilt_layout(x0, y0, x1, y1, pw, ph):
        nx, ny = int((x1 - x0) / pw), int((y1 - y0) / ph)
        pw, ph = (x1 - x0) / nx, (y1 - y0) / ny
        u = np.clip((x - x0) / pw, 0, nx) ; v = np.clip((y - y0) / ph, 0, ny)
        fu, fv = u - np.floor(u), v - np.floor(v)
        inside = ((x >= x0) & (x < x1) & (y >= y0) & (y < y1))
        bulge = (np.sin(np.pi * fu) * np.sin(np.pi * fv)) ** 0.55
        bulge *= 1 + 0.25 * noise(rng, H, W, 40, 40)
        stitch = np.minimum(np.abs(fu - 0.5) * 2, np.abs(fv - 0.5) * 2)  # 1 at the seams between pillows
        seam = smooth(0.90, 0.985, stitch)
        dash = (np.sin((x + y) * 0.62) > -0.3)  # running stitch
        wv = 0.5 + 0.5 * np.sin(x * 2.1) * np.sin(y * 2.1)  # woven cloth
        qh = (bulge * 3.2 + 0.35 * wv - 2.2 * seam * dash) * inside
        c.height = np.where(inside, qh, c.height)
        cloth = np.array([0.69, 0.675, 0.64], np.float32) * (0.97 + 0.05 * wv[..., None])
        cloth = cloth * (0.93 + 0.07 * bulge[..., None])
        cloth = cloth * (1 - 0.12 * (seam * dash)[..., None])
        c.base = np.where(inside[..., None], cloth, c.base)
        c.rough = np.where(inside, 0.88, c.rough)
        c.ao = np.where(inside, 0.8 + 0.2 * bulge, c.ao)
        c.ao *= 1 - 0.18 * seam * inside
        # the blanket's perimeter: a tan tape edge and a seam gap
        band = np.minimum(np.minimum(x - x0, x1 - x), np.minimum(y - y0, y1 - y))
        tape = inside * (1 - smooth(3, 6, band))  # the blanket hem: a faint darker edge and a low lip
        c.base = c.base * (1 - 0.1 * tape[..., None])
        c.height += 1.2 * tape * (inside)

    if kind == 'paint':
        nx, ny = rng.choice([1, 2, 3]), rng.choice([1, 2])
        paint_layout(6, 6, W - 6, H - 6, nx, ny)
        c.nstrength = 0.7
    elif kind == 'quilt':
        quilt_layout(3, 3, W - 3, H - 3, 192, 256)
        c.nstrength = 0.4
        # panel-to-panel variation: a warm or cool tint per blanket, a faded wash, dark seam stains and a scuffed corner
        tint = np.array([rng.uniform(-0.05, 0.05), rng.uniform(-0.04, 0.04), rng.uniform(-0.07, 0.03)], np.float32)
        wash = noise(rng, H, W, 220, 220, 3)
        stain = noise(rng, H, W, 40, 160, 3)
        c.base = c.base * (1 + tint + 0.09 * (wash - 0.5)[..., None] - 0.16 * np.clip(stain - 0.62, 0, 1)[..., None] * 3.0)
        if rng.random() < 0.35:
            sc = disc(x, y, rng.uniform(0.2, 0.8) * W, rng.uniform(0.2, 0.8) * H, rng.uniform(30, 70), 40)
            c.base = c.base * (1 - 0.22 * sc[..., None])
        # blanket seam where two panels meet along a cell edge
        sm = seam_lines(x, y, W, H, [2], [], 3.0)
        c.base *= (1 - 0.22 * sm)[..., None]
        c.ao *= 1 - 0.3 * sm
    elif kind == 'access':
        paint_layout(6, 6, W - 6, H - 6, 1, 1)
        ax0, ay0, ax1, ay1 = W * 0.3, H * 0.25, W * 0.7, H * 0.75
        d = sd_round_box(x - (ax0 + ax1) / 2, y - (ay0 + ay1) / 2, (ax1 - ax0) / 2, (ay1 - ay0) / 2, 7)
        inside = 1 - smooth(-0.8, 0.8, d)
        ring = (1 - smooth(1.0, 2.4, np.abs(d)))
        c.height = c.height + 1.8 * inside - 3 * ring
        c.base *= (1 - 0.55 * ring)[..., None]
        c.ao *= 1 - 0.6 * ring
        pts = [(ax0 + 16, ay0 + 16), (ax1 - 16, ay0 + 16), (ax0 + 16, ay1 - 16), (ax1 - 16, ay1 - 16), ((ax0 + ax1) / 2, ay0 + 16), ((ax0 + ax1) / 2, ay1 - 16)]
        fasteners(c, x, y, pts, 3.6)
        hnd = sd_round_box(x - (ax0 + ax1) / 2, y - (ay0 + ay1) / 2, 34, 8, 4)
        hm = 1 - smooth(-0.8, 0.8, hnd)
        c.base = c.base * (1 - hm[..., None]) + hm[..., None] * np.array([0.32, 0.33, 0.35], np.float32)
        c.metal = np.where(hm > 0.5, 1.0, c.metal)
        c.height += 2.4 * hm
        c.rough = np.where(hm > 0.5, 0.38, c.rough)
    elif kind == 'mixed':
        paint_layout(6, 6, W - 6, H * 0.45, 2, 1)
        quilt_layout(8, H * 0.45 + 4, W - 8, H - 8, 96, 96)
        c.nstrength = 0.6
    else:  # grit walkway: a dark non-slip patch in a painted frame
        paint_layout(6, 6, W - 6, H - 6, 1, 1)
        gx0, gy0, gx1, gy1 = W * 0.12, H * 0.14, W * 0.88, H * 0.86
        inside = ((x > gx0) & (x < gx1) & (y > gy0) & (y < gy1)).astype(np.float32)
        grit = rng.random((H, W)).astype(np.float32)
        c.base = c.base * (1 - inside[..., None]) + inside[..., None] * (np.array([0.07, 0.07, 0.075], np.float32) * (0.6 + 0.9 * grit[..., None]))
        c.height += inside * (1.2 * grit)
        c.rough = np.where(inside > 0.5, 0.95, c.rough)
        c.nstrength = 0.8
    # weathering: aft-running streaks, soot at the lower edge, a few stains ( refs: greys, never clean )
    gr = np.clip(grime_flow * 1.3 + 0.12, 0, 1) * (0.5 + 0.5 * rng.random())
    c.base *= (1 - 0.04 * gr)[..., None]
    c.base *= (1 - 0.02 * np.clip(spot, 0, 1))[..., None]
    c.base *= np.array([1.0, 0.985, 0.95], np.float32) ** (np.clip(spot, 0, 1)[..., None] * 2)
    return c


def carbon_cell(rng, name):
    S = PART_PX
    c = Cell(S, S)
    x, y = grid_xy(S, S)
    p = 8.0
    u, v = (x + y) / p, (x - y) / p
    tw = ((np.floor(u) + np.floor(v)) % 2 == 0)
    fine = 0.5 + 0.5 * np.sin(u * 2 * np.pi * 2) * np.sin(v * 2 * np.pi * 2)
    hgt = np.where(tw, 0.9 + 0.5 * fine, 0.4 + 0.5 * (1 - fine))
    hgt = hgt + 0.15 * noise(rng, S, S, 1.5)
    shade = np.where(tw, 1.0, 0.7)
    base = 0.034 * shade * (0.85 + 0.3 * fine)
    c.base = np.stack([base, base * 1.02, base * 1.08], -1)
    c.height = hgt * 1.5
    c.rough = np.where(tw, 0.24, 0.34) + 0.04 * noise(rng, S, S, 12, 12)
    c.ao = 0.78 + 0.22 * np.clip(hgt, 0, 1.2) / 1.2
    c.nstrength = 0.9
    if name == 'carbon_b':
        for _ in range(7):  # scuffs
            a = rng.uniform(0, np.pi)
            px, py = rng.uniform(40, S - 40, 2)
            dd = np.abs((x - px) * np.sin(a) - (y - py) * np.cos(a))
            along = np.abs((x - px) * np.cos(a) + (y - py) * np.sin(a))
            sc = (1 - smooth(0.4, 1.4, dd)) * (1 - smooth(30, 90, along))
            c.base += sc[..., None] * 0.03
            c.rough = np.where(sc > 0.2, 0.5, c.rough)
    return c


def alloy_cell(rng, mode):
    S = PART_PX
    c = Cell(S, S)
    x, y = grid_xy(S, S)
    brush = noise(rng, S, S, 90, 1.3, 2)
    t = np.clip(0.5 + 0.5 * noise(rng, S, S, 120, 120, 2), 0, 1)
    if mode == 'alloy':
        base = 0.40 * (0.9 + 0.12 * brush) * (0.85 + 0.2 * t)
        c.base = np.stack([base, base * 1.01, base * 1.04], -1)
        c.metal[:] = 1.0
        c.rough = 0.36 + 0.1 * brush
    elif mode == 'duct':
        # temper colours of heat-soaked nickel alloy along the flow ( x = depth ): silver, straw, bronze, blue, near black
        s = x / S
        pal = np.array([[0.45, 0.45, 0.46], [0.55, 0.42, 0.18], [0.42, 0.2, 0.09], [0.1, 0.14, 0.3], [0.03, 0.03, 0.035]], np.float32)
        f = np.clip(s * 4 + 0.35 * noise(rng, S, S, 60, 60, 2), 0, 3.999)
        i = f.astype(int)
        fr = (f - i)[..., None]
        col = pal[i] * (1 - fr) + pal[i + 1] * fr
        c.base = col * (0.85 + 0.2 * brush[..., None])
        c.metal[:] = 0.92
        c.rough = 0.42 + 0.14 * brush + 0.2 * s
        sooty = np.clip(noise(rng, S, S, 200, 14, 2) + 0.3, 0, 1)
        c.base *= (1 - 0.5 * sooty * s)[..., None]
    c.height = 0.5 * brush
    c.nstrength = 0.6
    c.ao = np.full((S, S), 0.95, np.float32)
    return c


def composite_cell(rng, name):
    S = PART_PX
    c = Cell(S, S)
    x, y = grid_xy(S, S)
    sp = noise(rng, S, S, 3, 3)
    if name == 'composite':
        v = 0.085
        c.base = np.stack([np.full((S, S), v), np.full((S, S), v), np.full((S, S), v * 1.05)], -1) * (0.9 + 0.1 * sp[..., None])
        s = seam_lines(x, y, S, S, [S / 2], [S / 2], 1.5)
        c.base *= (1 - 0.6 * s)[..., None]
        c.height = 0.15 * sp - 2 * s
        c.ao = 1 - 0.7 * s
        pts = []
        for ox in (0, S / 2):
            for oy in (0, S / 2):
                pts += edge_fasteners(ox + 3, oy + 3, ox + S / 2 - 3, oy + S / 2 - 3, 40, 14)
        c.rough[:] = 0.55
        fasteners(c, x, y, pts, 3.4)
    elif name == 'gasket':
        v = 0.022
        c.base = np.stack([np.full((S, S), v)] * 3, -1) * (0.8 + 0.4 * (sp[..., None] * 0.5 + 0.5))
        c.height = 0.6 * sp
        c.rough[:] = 0.82
    elif name == 'paint_grey':
        v = 0.22
        c.base = np.stack([np.full((S, S), v), np.full((S, S), v), np.full((S, S), v * 1.04)], -1) * (0.93 + 0.1 * sp[..., None])
        c.height = 0.15 * sp
        c.rough[:] = 0.55
    elif name == 'paint_white':
        v = 0.6
        c.base = np.stack([np.full((S, S), v), np.full((S, S), v * 0.98), np.full((S, S), v * 0.94)], -1) * (0.93 + 0.1 * sp[..., None])
        s = seam_lines(x, y, S, S, [S / 2], [], 1.5)
        c.base *= (1 - 0.6 * s)[..., None]
        c.height = 0.12 * sp - 2 * s
        c.ao = 1 - 0.7 * s
        c.rough[:] = 0.6
        fasteners(c, x, y, [(px, py) for px in np.arange(24, S - 8, 40) for py in (16, S - 16)], 3.2)
    elif name == 'soot':  # black ceramic around a thruster port, soot fanning outward from the centre
        r = np.hypot(x - S / 2, y - S / 2) / (S / 2)
        v = 0.03
        c.base = np.stack([np.full((S, S), v)] * 3, -1) * (0.7 + 0.6 * (sp[..., None] * 0.5 + 0.5))
        fan = np.clip(1 - r, 0, 1)
        c.base += (0.05 * fan * (0.5 + 0.5 * noise(rng, S, S, 200, 8)))[..., None]
        c.base *= (1 - 0.5 * np.clip(1 - r / 0.45, 0, 1))[..., None]
        c.height = 0.5 * sp
        c.rough[:] = 0.75
    elif name == 'throat':
        s = x / S
        base = np.stack([0.16 * (1 - 0.7 * s), 0.07 * (1 - 0.7 * s), 0.03 * (1 - 0.7 * s)], -1) + 0.02
        c.base = base * (0.7 + 0.6 * (sp[..., None] * 0.5 + 0.5))
        c.metal[:] = 0.6
        c.rough[:] = 0.55
        c.height = 0.8 * sp
    c.nstrength = 0.7
    return c


# ------------------------------------------------------------------------------------------ atlas
def build(outdir, seed=1):
    os.makedirs(outdir, exist_ok=True)
    rng = np.random.default_rng(seed)
    base = np.zeros((ATLAS, ATLAS, 3), np.float32)
    nrm = np.zeros((ATLAS, ATLAS, 3), np.float32)
    nrm[..., 2] = 1
    orm = np.zeros((ATLAS, ATLAS, 3), np.float32)
    orm[..., 0] = 1
    orm[..., 1] = 0.6
    nrm = nrm * 0.5 + 0.5

    def put(c, rect):
        x0, y0, w, h = rect
        n = normal_from_height(c.height, c.nstrength)
        base[y0:y0 + h, x0:x0 + w] = np.clip(c.base, 0, 1)
        nrm[y0:y0 + h, x0:x0 + w] = n
        orm[y0:y0 + h, x0:x0 + w, 0] = np.clip(c.ao, 0, 1)
        orm[y0:y0 + h, x0:x0 + w, 1] = np.clip(c.rough, 0.04, 1)
        orm[y0:y0 + h, x0:x0 + w, 2] = np.clip(c.metal, 0, 1)

    for k in range(N_TILES):
        put(tile_cell(rng, k), tile_rect(k))
    for k in range(N_PANELS):
        put(panel_cell(rng, k), panel_rect(k))
    for name in PARTS:
        if name.startswith('carbon'):
            c = carbon_cell(rng, name)
        elif name in ('alloy', 'duct'):
            c = alloy_cell(rng, name)
        else:
            c = composite_cell(rng, name)
        put(c, part_rect(name))

    def srgb(a):
        a = np.clip(a, 0, 1)
        return np.where(a <= 0.0031308, a * 12.92, 1.055 * np.power(a, 1 / 2.4) - 0.055)

    Image.fromarray((srgb(base) * 255 + 0.5).astype(np.uint8)).save(os.path.join(outdir, 'hull_base.png'))
    Image.fromarray((nrm * 255 + 0.5).astype(np.uint8)).save(os.path.join(outdir, 'hull_normal.png'))
    Image.fromarray((orm * 255 + 0.5).astype(np.uint8)).save(os.path.join(outdir, 'hull_orm.png'))
    print('atlas written to', outdir)


if __name__ == '__main__':
    build(sys.argv[1] if len(sys.argv) > 1 else '/tmp/ru_ship/tex')
