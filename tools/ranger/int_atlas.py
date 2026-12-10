"""Cabin material library for the Ranger interior: one 4096 x 2560 atlas of 8 x 5 cells of 512 px (base colour, normal, ORM, emissive).
The shader lays one cell per `m` metres of metric UV. Warm off-white scuffed paint and quilting, dark switch plates, bare alloy.
  python3 tools/ranger/int_atlas.py OUTDIR      writes int_base.jpg int_normal.jpg int_orm.jpg int_emissive.jpg and int_atlas.json
(system python: numpy + PIL)"""
import json
import os
import sys

import numpy as np
from PIL import Image

S = 512
COLS, ROWS = 8, 5
CELLS = [('quilt_a', 0.4), ('quilt_b', 0.4), ('wall_panel', 0.5), ('wall_panel_b', 0.5), ('grate', 0.4), ('seat_fabric', 0.4), ('webbing', 0.2),
         ('alloy', 0.5), ('rubber', 0.5), ('switch_plate', 0.25), ('bezel', 0.3), ('cable', 0.1), ('handhold', 0.2), ('lamp', 0.2),
         ('ceiling', 0.5), ('hatch', 0.5), ('locker', 0.5), ('floor_plate', 0.5), ('stripe', 0.3), ('carbon', 0.5), ('leather', 0.3), ('screen', 0.3),
         ('placard', 0.08), ('net', 0.2), ('console', 0.5), ('beam', 0.5), ('bezel_mid', 0.3), ('wall_upper', 0.5), ('wall_lower', 0.5), ('rail', 0.2),
         ('rail_y', 0.2), ('lever', 0.1), ('legend', 0.1), ('cap_red', 0.05), ('cap_amber', 0.05), ('cap_green', 0.05), ('duct', 0.3),
         ('cable_red', 0.1), ('cable_blue', 0.1), ('cable_grey', 0.1)]
rng = np.random.default_rng(11)
yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)


def lp(a, sigma):
    f = np.fft.fft2(a)
    fy = np.fft.fftfreq(S)[:, None]
    fx = np.fft.fftfreq(S)[None, :]
    g = np.exp(-(fx * fx + fy * fy) * (2 * np.pi * sigma) ** 2 / 2)
    return np.real(np.fft.ifft2(f * g))


def noise(sigma, amp=1.0):
    n = lp(rng.standard_normal((S, S)).astype(np.float32), sigma)
    return amp * n / (n.std() + 1e-6)


def sm(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


class C:
    def __init__(self, rgb, rough=0.6, metal=0.0):
        self.base = np.ones((S, S, 3), np.float32) * np.array(rgb, np.float32)
        self.h = np.zeros((S, S), np.float32)
        self.rough = np.full((S, S), rough, np.float32)
        self.metal = np.full((S, S), metal, np.float32)
        self.ao = np.ones((S, S), np.float32)
        self.emi = np.zeros((S, S, 3), np.float32)
        self.ns = 1.0

    def tone(self, k):
        self.base *= k[..., None]


def grime(c, amount=0.25):
    """soot toward the edges, drips, and fine speckle"""
    e = np.minimum(np.minimum(xx, S - 1 - xx), np.minimum(yy, S - 1 - yy)) / S
    edge = 1 - sm(0.0, 0.12, e)
    drip = np.clip(lp(np.repeat(rng.standard_normal((1, S)).astype(np.float32), S, 0), 4) * 6, 0, 1) * sm(0, S, S - yy) * 0.5
    g = amount * 0.55 * (0.5 * edge + 0.5 * np.clip(noise(30, 0.5) + 0.4, 0, 1) + drip * 0.6) + 0.025 * noise(1.2)
    c.tone(np.clip(1 - g, 0.35, 1.2))
    c.base[..., 2] *= 1 - 0.12 * g


def scuffs(c, n=14, tint=0.18):
    for _ in range(n):
        x0, y0 = rng.uniform(0, S, 2)
        a = rng.uniform(0, np.pi)
        L = rng.uniform(30, 140)
        t = np.linspace(0, 1, 60)
        for tt in t:
            x = int(x0 + np.cos(a) * L * tt) % S
            y = int(y0 + np.sin(a) * L * tt) % S
            c.base[y:y + 2, x:x + 2] = c.base[y:y + 2, x:x + 2] * (1 - tint) + tint * np.array([0.35, 0.3, 0.26])
            c.rough[y:y + 2, x:x + 2] = 0.9


def rivets(c, step=64, off=14, r=3.2, col=None):
    for y in range(off, S, step):
        for x in range(off, S, step):
            d = np.hypot(xx - x, yy - y)
            m = d < r
            c.h[m] += 3.0 * (1 - d[m] / r)
            c.base[m] *= 0.8


def rect_inset(c, x0, y0, x1, y1, depth=4, w=3):
    m = (xx > x0) & (xx < x1) & (yy > y0) & (yy < y1)
    edge = m & ((xx < x0 + w) | (xx > x1 - w) | (yy < y0 + w) | (yy > y1 - w))
    c.h[m] -= depth
    c.base[edge] *= 0.55
    c.ao[edge] *= 0.6


def seams(c, ys=(), xs=(), w=2.5, depth=5):
    for y in ys:
        m = np.abs(yy - y) < w
        c.h[m] -= depth
        c.base[m] *= 0.5
        c.ao[m] *= 0.5
    for x in xs:
        m = np.abs(xx - x) < w
        c.h[m] -= depth
        c.base[m] *= 0.5
        c.ao[m] *= 0.5


CREAM = (0.86, 0.83, 0.76)  # warm off-white, padded and grimy, the film cabin


def panel(rgb):
    """clean film-style wall or ceiling panel: flat satin paint, one thin seam frame, a few rivets, almost no grime"""
    c = C(rgb, 0.6, 0.0)
    c.h = 0.3 * noise(2)
    seams(c, xs=(2,), ys=(2,), w=2.2, depth=4)
    rivets(c, 64, 14, 2.6)
    c.base *= (1 + 0.015 * noise(60))[..., None]
    return c


def quilt(rgb, period=512):
    """One padded pillow panel per tile: seam on the border, puffed centre."""
    c = C(rgb, 0.7)
    u = (xx % period) / period
    v = (yy % period) / period
    du, dv = np.abs(u - 0.5) * 2, np.abs(v - 0.5) * 2
    edge = np.maximum(du, dv)
    st = sm(0.975, 0.99, edge)  # a hairline seam (about 1 cm): wider or deeper seams blur into broad bands in the mips
    puff = np.clip(1 - (du ** 3 + dv ** 3) ** 0.5, 0, 1) ** 0.6
    c.h = 5 * puff + 0.4 * noise(3)  # a gentle pillow: a steep bump map reads as broad dark bands at grazing light
    c.base *= (0.95 + 0.06 * puff)[..., None]
    c.base *= (1 - 0.06 * st)[..., None]
    c.ao = 1 - 0.03 * st
    grime(c, 0.08)
    scuffs(c, 4)
    c.ns = 0.9
    return c


def wall(rgb, handle=True, tone=1.0):
    c = C(np.array(rgb) * tone, 0.62, 0.0)
    c.h = 0.8 * noise(2)
    seams(c, xs=(2,), ys=(2,), w=2.4, depth=5)
    seams(c, xs=(256,), ys=(256,), w=1.2, depth=2)
    rivets(c, 64, 14)
    if handle:
        rect_inset(c, 300, 270, 440, 350, 4, 3)
    c.base *= (1 + 0.04 * noise(60))[..., None]
    grime(c, 0.1)
    scuffs(c, 5, 0.1)
    return c


def flat(rgb, rough=0.6, metal=0.0, tex=0.0):
    c = C(rgb, rough, metal)
    if tex:
        c.base *= (1 + tex * noise(1.5))[..., None]
    return c


def brushed(rgb, rough=0.35, metal=0.95):
    c = C(rgb, rough, metal)
    row = np.convolve(rng.standard_normal(S + 4), np.ones(3) / 3, 'valid')[:S].astype(np.float32)
    streak2 = row[:, None] + 0.5 * rng.standard_normal((S, S)).astype(np.float32) * 0.3
    c.h = 0.3 * noise(1)
    c.base *= (1 + 0.05 * (streak2 / (streak2.std() + 1e-6)))[..., None]
    c.rough += 0.08 * noise(8)
    return c


def build():
    cells = {}
    cells['quilt_a'] = quilt((0.8, 0.78, 0.74))
    cells['quilt_b'] = quilt((0.77, 0.75, 0.71))
    cells['wall_panel'] = wall((0.72, 0.70, 0.66))
    cells['wall_panel_b'] = wall((0.69, 0.67, 0.63))
    g = C((0.06, 0.06, 0.065), 0.5, 0.7)
    cell = ((xx % 32) < 22) & ((yy % 32) < 22)
    g.h = np.where(cell, -6, 0).astype(np.float32)
    g.base *= np.where(cell, 0.3, 1.0)[..., None]
    cells['grate'] = g
    f = C((0.52, 0.54, 0.57), 0.85)
    f.h = 1.5 * np.sin(yy * 2 * np.pi / 8) + noise(1.2)
    seams(f, ys=(127, 255, 383), w=2)
    grime(f, 0.18)
    cells['seat_fabric'] = f
    w = C((0.38, 0.4, 0.33), 0.8)
    w.h = 1.2 * np.sin(xx * 2 * np.pi / 6)
    w.base *= (1 + 0.05 * noise(1.5))[..., None]
    cells['webbing'] = w
    cells['alloy'] = brushed((0.74, 0.75, 0.76))
    cells['rubber'] = flat((0.04, 0.04, 0.045), 0.8, 0.0, 0.05)
    sp = C((0.26, 0.27, 0.285), 0.45, 0.4)
    for k in range(8):
        m = (np.abs(xx - (40 + k * 56)) < 1.5) & (yy > 60) & (yy < 90)
        sp.base[m] = 0.8
    sp.base[(np.abs(yy - 300) < 1.5) & (xx > 40) & (xx < 470)] = 0.7
    sp.base[(np.abs(yy - 420) < 1.5) & (xx > 40) & (xx < 470)] = 0.7
    seams(sp, xs=(256,), ys=(256,), w=1.5, depth=3)
    rivets(sp, 480, 16)
    sp.base *= (1 + 0.05 * noise(2))[..., None]
    grime(sp, 0.15)
    cells['switch_plate'] = sp
    cells['bezel'] = brushed((0.5, 0.505, 0.51), 0.4, 0.8)
    cells['cable'] = flat((0.03, 0.03, 0.03), 0.7)
    h = C((0.80, 0.58, 0.10), 0.5)
    grime(h, 0.2)
    cells['handhold'] = h
    lamp = C((0.9, 0.88, 0.8), 0.4)
    lamp.emi = np.ones((S, S, 3), np.float32) * 0.0
    cells['lamp'] = lamp
    cells['ceiling'] = panel((0.7, 0.68, 0.64))
    hatch = wall((0.70, 0.72, 0.74), handle=False)
    rect_inset(hatch, 60, 60, 450, 450, 5, 4)
    cells['hatch'] = hatch
    cells['locker'] = wall((0.66, 0.64, 0.6))
    fp = C((0.3, 0.31, 0.33), 0.5, 0.6)  # grating tile: square holes in a bright frame, tileable on the 64 px pitch
    hole = ((xx % 64) > 10) & ((xx % 64) < 54) & ((yy % 64) > 10) & ((yy % 64) < 54)
    fp.h = np.where(hole, -5, 0).astype(np.float32)
    fp.base *= np.where(hole, 0.22, 1.1)[..., None]
    fp.ao = np.where(hole, 0.5, 1.0).astype(np.float32)
    cells['floor_plate'] = fp
    st = C((0.82, 0.68, 0.08), 0.6)
    band = ((xx + yy) % 128) < 64
    st.base *= np.where(band, 0.05, 1.0)[..., None]
    grime(st, 0.2)
    cells['stripe'] = st
    ca = C((0.035, 0.035, 0.04), 0.35, 0.2)
    wv = (((xx // 8) + (yy // 8)) % 2).astype(np.float32)
    ca.h = 1.5 * wv
    ca.base *= (0.8 + 0.4 * wv)[..., None]
    cells['carbon'] = ca
    le = C((0.5, 0.38, 0.26), 0.95)  # fine short-pile fur: dense strands, no big features
    st = noise(0.7, 1.0)
    le.h = 5 * st + 3 * noise(1.6) + 2 * noise(0.5)
    le.base *= (0.78 + 0.22 * np.clip(0.5 + 0.5 * st, 0, 1) + 0.1 * noise(0.5, 0.5))[..., None]
    le.base[..., 2] *= 0.9
    le.ns = 0.6
    cells['leather'] = le
    cells['screen'] = flat((0.01, 0.012, 0.014), 0.15, 0.0)
    pl = C((0.78, 0.79, 0.8), 0.6)
    for y in (140, 256, 370):
        pl.base[(np.abs(yy - y) < 10) & (xx > 60) & (xx < 440 - (y % 3) * 40)] = 0.18
    cells['placard'] = pl
    nt = C((0.04, 0.045, 0.05), 0.8)
    dia = (np.abs(((xx + yy) % 40) - 20) < 2.5) | (np.abs(((xx - yy) % 40) - 20) < 2.5)
    nt.h = np.where(dia, 3, 0).astype(np.float32)
    cells['net'] = nt
    co = C((0.42, 0.43, 0.46), 0.5, 0.3)  # fine machined panel: low contrast, hairline seams on a 32 px pitch, small rivets
    co.h = 0.4 * noise(1.2)
    seams(co, ys=tuple(range(1, S, 128)), xs=tuple(range(1, S, 128)), w=0.9, depth=2)
    rivets(co, 128, 8, 1.8)
    co.base *= (1 + 0.03 * noise(1.0))[..., None]
    cells['console'] = co
    be = C((0.3, 0.3, 0.31), 0.5, 0.4)
    grime(be, 0.2)
    cells['beam'] = be
    cells['bezel_mid'] = brushed((0.45, 0.46, 0.47), 0.45, 0.7)
    cells['wall_upper'] = wall((0.7, 0.68, 0.64), handle=False)
    cells['wall_lower'] = wall((0.6, 0.58, 0.54), handle=False)
    cells['rail'] = brushed((0.6, 0.61, 0.62), 0.35, 0.9)
    ry = C((0.82, 0.64, 0.05), 0.45, 0.2)
    grime(ry, 0.2)
    cells['rail_y'] = ry
    cells['lever'] = brushed((0.86, 0.87, 0.88), 0.25, 1.0)
    lg = C((0.8, 0.82, 0.84), 0.5)
    lg.base[(np.abs(yy - 256) < 40) & (xx > 80) & (xx < 430)] = 0.1
    lg.emi = np.where(lg.base > 0.5, 0.13, 0.0).astype(np.float32)  # lit dial faces
    cells['legend'] = lg
    cells['cap_red'] = flat((0.75, 0.1, 0.08), 0.35)
    cells['cap_amber'] = flat((0.9, 0.55, 0.06), 0.35)
    cells['cap_green'] = flat((0.15, 0.62, 0.22), 0.35)
    d = C((0.72, 0.74, 0.76), 0.6)
    d.h = 4 * np.sin(yy * 2 * np.pi / 64) ** 2
    grime(d, 0.3)
    cells['duct'] = flat((0.35, 0.35, 0.37), 0.55)  # the window reveal liner: mid grey
    cells['cable_red'] = flat((0.55, 0.08, 0.06), 0.6)
    cells['cable_blue'] = flat((0.1, 0.18, 0.5), 0.6)
    cells['cable_grey'] = flat((0.3, 0.3, 0.3), 0.6)
    return cells


def main(out):
    os.makedirs(out, exist_ok=True)
    cells = build()
    W, H = S * COLS, S * ROWS
    base = np.zeros((H, W, 3), np.float32)
    nrm = np.zeros((H, W, 3), np.float32)
    orm = np.zeros((H, W, 3), np.float32)
    emi = np.zeros((H, W, 3), np.float32)
    lay = {}
    for i, (n, m) in enumerate(CELLS):
        c = cells[n]
        x0, y0 = (i % COLS) * S, (i // COLS) * S
        gy, gx = np.gradient(c.h)
        k = 0.06 * c.ns
        nn = np.stack([-gx * k, gy * k, np.ones_like(gx)], -1)
        nn /= np.linalg.norm(nn, axis=-1, keepdims=True)
        base[y0:y0 + S, x0:x0 + S] = np.clip(c.base, 0, 1)
        nrm[y0:y0 + S, x0:x0 + S] = nn * 0.5 + 0.5
        orm[y0:y0 + S, x0:x0 + S] = np.stack([c.ao, c.rough, c.metal], -1)
        emi[y0:y0 + S, x0:x0 + S] = np.clip(c.emi, 0, 1)
        lay[n] = dict(x=x0, y=y0, m=m)
    cv = lambda a: Image.fromarray((np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8))
    cv(base).save(os.path.join(out, 'int_base.jpg'), quality=88, subsampling=0, optimize=True)
    cv(nrm).save(os.path.join(out, 'int_normal.jpg'), quality=92, subsampling=0, optimize=True)
    cv(orm).save(os.path.join(out, 'int_orm.jpg'), quality=88, subsampling=0, optimize=True)
    cv(emi).save(os.path.join(out, 'int_emissive.jpg'), quality=85, optimize=True)
    json.dump(dict(w=W, h=H, cell=S, cells=lay), open(os.path.join(out, 'int_atlas.json'), 'w'), indent=1)
    print('wrote', out)


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'int'))
