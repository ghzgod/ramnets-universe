"""Interior material library, one 4096 x 2560 atlas of 8 x 5 cells of 512 px (base, normal, ORM, emissive).
Cell names and sizes in metres (a cell is repeated by the shader, one cell per `m` metres of UV)."""
CELL = 512
COLS, ROWS = 8, 5
CELLS = [('quilt_a', 0.5), ('quilt_b', 0.5), ('wall_panel', 0.5), ('wall_panel_b', 0.5), ('grate', 0.4), ('seat_fabric', 0.4), ('webbing', 0.2),
         ('alloy', 0.5), ('rubber', 0.5), ('switch_plate', 0.25), ('bezel', 0.3), ('cable', 0.1), ('handhold', 0.2), ('lamp', 0.2),
         ('ceiling', 0.5), ('hatch', 0.5), ('locker', 0.5), ('floor_plate', 0.5), ('stripe', 0.3), ('carbon', 0.5), ('leather', 0.3), ('screen', 0.3), ('placard', 0.08), ('net', 0.2),
         ('console', 0.5), ('beam', 0.5), ('bezel_mid', 0.3), ('wall_upper', 0.5), ('wall_lower', 0.5), ('rail', 0.2), ('rail_y', 0.2), ('lever', 0.1),
         ('legend', 0.1), ('cap_red', 0.05), ('cap_amber', 0.05), ('cap_green', 0.05), ('duct', 0.3), ('cable_red', 0.1), ('cable_blue', 0.1), ('cable_grey', 0.1)]


def layout():
    return dict(w=CELL * COLS, h=CELL * ROWS, cell=CELL, cells={n: dict(x=(i % COLS) * CELL, y=(i // COLS) * CELL, m=m) for i, (n, m) in enumerate(CELLS)})


# ------------------------------------------------------------------------------------------ generator ( system python: numpy + PIL )
def build(outdir, seed=3):
    import os
    import numpy as np
    from PIL import Image
    import atlas as A

    os.makedirs(outdir, exist_ok=True)
    rng = np.random.default_rng(seed)
    S = CELL
    x, y = A.grid_xy(S, S)
    sm = A.smooth
    N = lambda sy, sx=None, o=1: A.noise(rng, S, S, sy, sx, o)

    def cell(rgb, rough=0.6, metal=0.0):
        c = A.Cell(S, S)
        c.base = np.ones((S, S, 3), np.float32) * np.array(rgb, np.float32)
        c.rough[:] = rough
        c.metal[:] = metal
        c.emi = np.zeros((S, S, 3), np.float32)
        return c

    def periodic_diamond(period):
        a = (x + y) / period
        b = (x - y) / period
        return np.abs((a % 1) - 0.5), np.abs((b % 1) - 0.5)

    def quilt(rgb, seam_rgb, period=128):
        c = cell(rgb, 0.55)
        da, db = periodic_diamond(period)
        st = 1 - sm(0.012, 0.04, np.minimum(da, db))
        puff = np.clip(1 - 2 * np.hypot(da - 0.25, db - 0.25), 0, 1)
        grain = N(3, 3, 2)
        c.height = 9 * puff - 5 * st + 0.6 * grain
        c.base = c.base * (0.85 + 0.2 * puff[..., None]) * (1 + 0.05 * grain[..., None])
        c.base = c.base * (1 - 0.35 * st[..., None]) + np.array(seam_rgb, np.float32) * 0.35 * st[..., None]
        c.ao = 1 - 0.6 * st
        stitch = st * (((x + y) // 6) % 2)
        c.height += 1.2 * stitch
        c.nstrength = 0.8
        return c

    def panel(rgb, rough, tone, plate=True, sd=0.65, sh_=2.5, sa=0.7):
        c = cell(rgb, rough, 0.1)
        g = N(40, 40, 3)
        c.base *= 1 + tone * g[..., None]
        seam = A.seam_lines(x, y, S, S, [2, S - 2], [2, S - 2], 3)
        c.base *= (1 - sd * seam[..., None])
        c.height = -sh_ * seam + 0.5 * N(2, 2)
        c.ao = 1 - sa * seam
        pts = A.edge_fasteners(0, 0, S, S, 64, 16)
        A.fasteners(c, x, y, pts, 4.0)
        # a recessed access plate with a latch
        if not plate:
            return c
        r = 1 - sm(0, 2, A.sd_round_box(x - 330, y - 300, 90, 60, 8))
        rim = r - (1 - sm(0, 2, A.sd_round_box(x - 330, y - 300, 84, 54, 6)))
        c.height += -1.5 * rim
        c.base *= 1 - 0.45 * rim[..., None]
        c.ao *= 1 - 0.5 * rim
        return c

    def grate():
        c = cell((0.05, 0.052, 0.055), 0.5, 0.8)
        px = 32
        bx, by = np.abs((x % px) - px / 2), np.abs((y % px) - px / 2)
        hole = (np.maximum(bx, by) < 11).astype(np.float32)
        holeS = A.blur(hole, 1.2)
        top = 1 - holeS
        c.base = np.ones((S, S, 3), np.float32) * (0.2 * top + 0.012 * holeS)[..., None] * np.array([1, 1.02, 1.05], np.float32)
        c.base *= 0.85 + 0.3 * N(5, 5, 2)[..., None]
        c.height = 3 * top + 0.4 * N(2, 2)
        c.ao = 0.15 + 0.85 * top
        c.metal[:] = 0.9
        c.rough[:] = 0.4
        return c

    def weave(rgb, rough, tone=0.12, period=6):
        c = cell(rgb, rough)
        wv = np.sin(x * 2 * np.pi / period) * np.sin(y * 2 * np.pi / period)
        wv2 = np.sin((x + y * 0.5) * 2 * np.pi / (period * 1.0))
        c.height = 0.8 * wv + 0.4 * wv2 + 0.5 * N(4, 4, 2)
        c.base *= (1 + tone * wv[..., None]) * (1 + 0.08 * N(30, 30, 3)[..., None])
        c.nstrength = 0.9
        return c

    def brushed(rgb, rough):
        c = cell(rgb, rough, 1.0)
        br = N(1.5, 90, 3)
        c.base *= 0.9 + 0.16 * br[..., None]
        c.height = 0.5 * br
        c.rough[:] = rough + 0.08 * br
        return c

    def pad(rgb, velcro):
        # flat padded wall panel: slight pillow, stitched border, corner fasteners, optional velcro patch
        c = cell(rgb, 0.7)
        d = A.sd_round_box(x - 256, y - 256, 236, 236, 18)
        inside = 1 - sm(-2, 3, d)
        pil = np.clip(-d / 90.0, 0, 1)
        fab = N(1.2, 1.2, 2)
        c.height = 3.0 * pil * inside + 0.5 * fab - 3.0 * (1 - inside)
        c.base = c.base * (0.94 + 0.08 * pil[..., None]) * (1 + 0.025 * fab[..., None])
        gap = 1 - sm(0, 4, np.abs(d - 4))
        c.base *= 1 - 0.35 * gap[..., None]
        c.ao = 1 - 0.5 * gap
        dl = np.abs(d + 14)
        st = (1 - sm(0.6, 1.8, dl)) * (((x + y) // 7) % 2)
        c.height += 1.0 * st
        c.base *= 1 - 0.25 * st[..., None]
        A.fasteners(c, x, y, [(48, 48), (464, 48), (48, 464), (464, 464)], 7.0)
        if velcro:
            vr = 1 - sm(0, 2, A.sd_round_box(x - 270, y - 250, 60, 34, 4))
            hook = 0.5 + 0.5 * np.sin(x * 2 * np.pi / 4) * np.sin(y * 2 * np.pi / 4)
            c.base = c.base * (1 - vr[..., None]) + np.array([0.18, 0.18, 0.19], np.float32) * (0.8 + 0.3 * hook[..., None]) * vr[..., None]
            c.height += 1.8 * vr + 0.8 * hook * vr
            c.rough = c.rough * (1 - vr) + 0.95 * vr
        c.nstrength = 0.7
        return c

    C = {}
    C['quilt_a'] = pad((0.27, 0.272, 0.277), False)
    C['quilt_b'] = pad((0.25, 0.25, 0.25), True)
    C['wall_panel'] = panel((0.27, 0.275, 0.28), 0.6, 0.06)
    C['wall_panel_b'] = panel((0.21, 0.213, 0.22), 0.55, 0.06)
    C['grate'] = grate()
    # seat fabric: horizontal channel quilting (ribbed padding between stitched seams), fine weave on top
    sf = weave((0.16, 0.17, 0.2), 0.8, 0.12, 4)
    ch = 128.0
    ph = ((y % ch) / ch)
    pil = np.sin(np.pi * ph) ** 0.6
    sm_line = 1 - sm(0.0, 0.035, np.minimum(ph, 1 - ph))
    st2 = sm_line * (((x // 6) % 2))
    sf.base = sf.base * (0.78 + 0.3 * pil[..., None]) * (1 - 0.35 * sm_line[..., None]) + np.array([0.3, 0.3, 0.3], np.float32) * 0.5 * st2[..., None] * 0.2
    sf.height = sf.height * 0.4 + 9 * pil - 5 * sm_line + 1.2 * st2
    sf.ao = 1 - 0.55 * sm_line
    sf.nstrength = 0.9
    C['seat_fabric'] = sf
    web = weave((0.28, 0.28, 0.285), 0.8, 0.3, 4)
    web.height += 1.2 * np.sin((x + 2 * y) * 2 * np.pi / 8)
    C['webbing'] = web
    C['alloy'] = brushed((0.58, 0.59, 0.6), 0.32)
    rub = cell((0.018, 0.018, 0.02), 0.85)
    rub.height = 0.8 * N(2, 2, 2)
    C['rubber'] = rub
    # switch plate: dark anodised with engraved outlines and tick marks, no lettering
    sp = cell((0.064, 0.066, 0.07), 0.6, 0.2)
    mk = A.seam_lines(x, y, S, S, [40, 470], [40, 470], 2.0) * 0.0
    for gx in range(1, 9):
        mk = np.maximum(mk, (np.abs(x - gx * 56) < 1.2) * (np.abs(y - 20) < 7) * 1.0)
    for gy in (120, 240, 360):
        mk = np.maximum(mk, (np.abs(y - gy) < 1.0) * (np.abs(x - 256) < 200) * 1.0)
    sp.base = sp.base * (1 - mk[..., None]) + np.array([0.6, 0.6, 0.6], np.float32) * mk[..., None] * 0.5
    pl = A.seam_lines(x, y, S, S, [2, 255, S - 2], [2, 255, S - 2], 2.0)
    sp.base *= 1 - 0.5 * pl[..., None]
    sp.height = -1.2 * mk - 2.0 * pl + 0.5 * N(2, 2)
    A.fasteners(sp, x, y, [(26, 26), (486, 26), (26, 486), (486, 486)], 8.0)
    C['switch_plate'] = sp
    bz = cell((0.45, 0.455, 0.46), 0.6, 0.3)
    bz.height = 1.0 * N(1.5, 1.5, 2)
    C['bezel'] = bz
    cb = cell((0.022, 0.022, 0.024), 0.55)
    cb.height = 2.5 * np.sin(x * 2 * np.pi / 16) + 0.5 * N(2, 2)
    C['cable'] = cb
    hh = cell((0.42, 0.42, 0.43), 0.4)
    hh.height = 0.3 * N(3, 3)
    hh.metal[:] = 0.3
    C['handhold'] = hh
    lp = cell((0.9, 0.9, 0.88), 0.3)
    lp.emi = np.ones((S, S, 3), np.float32) * (0.85 + 0.15 * N(40, 40, 2))[..., None]
    lp.height = 0.3 * N(2, 2)
    C['lamp'] = lp
    ce = cell((0.44, 0.44, 0.43), 0.8)
    hole = A.blur(((x % 16 - 8) ** 2 + (y % 16 - 8) ** 2 < 6.5).astype(np.float32), 0.8)
    seam = A.seam_lines(x, y, S, S, [2, S - 2], [2, S - 2], 3)
    ce.base *= (1 - 0.45 * hole[..., None]) * (1 - 0.6 * seam[..., None]) * (1 + 0.05 * N(30, 30, 2)[..., None])
    ce.height = -1.2 * hole - 2 * seam
    ce.ao = 1 - 0.5 * hole - 0.5 * seam
    C['ceiling'] = ce
    ht = panel((0.17, 0.2, 0.17), 0.5, 0.12)
    rib = np.maximum(1 - sm(2, 5, np.abs(x - 256)), 1 - sm(2, 5, np.abs(y - 256)))
    ht.height += 3 * rib
    ht.base *= 1 + 0.15 * rib[..., None]
    C['hatch'] = ht
    lk = panel((0.3, 0.305, 0.31), 0.55, 0.05)
    hnd = 1 - sm(0, 2, A.sd_round_box(x - 420, y - 256, 18, 70, 12))
    lk.height += 3 * hnd
    lk.base *= 1 - 0.3 * hnd[..., None]
    C['locker'] = lk
    fp = cell((0.06, 0.062, 0.064), 0.55, 0.7)
    d1 = np.abs(((x + y) % 48) - 24)
    d2 = np.abs(((x - y) % 48) - 24)
    tread = np.maximum(1 - sm(2, 6, d1), 1 - sm(2, 6, d2)) * (((x // 48 + y // 48) % 2) * 0.0 + 1)
    fp.height = 4 * tread + 0.5 * N(2, 2)
    fp.base *= 0.8 + 0.35 * tread[..., None]
    C['floor_plate'] = fp
    hz = cell((0.6, 0.45, 0.02), 0.6)
    band = (((x + y) // 40) % 2).astype(np.float32)
    hz.base = (np.array([0.62, 0.46, 0.03], np.float32) * (1 - band[..., None]) + np.array([0.02, 0.02, 0.02], np.float32) * band[..., None])
    hz.base *= 1 + 0.1 * N(10, 10, 2)[..., None]
    hz.height = 0.7 * N(2, 2)
    C['stripe'] = hz
    cf = cell((0.03, 0.03, 0.032), 0.35)
    tw = np.sin((x + y) * 2 * np.pi / 24) * np.sin((x - y) * 2 * np.pi / 24)
    cf.base *= 1 + 0.6 * tw[..., None]
    cf.height = 1.2 * tw
    cf.nstrength = 0.5
    C['carbon'] = cf
    lt = cell((0.07, 0.045, 0.03), 0.5)
    cr = N(6, 6, 3)
    lt.base *= 1 + 0.5 * cr[..., None]
    lt.height = 2 * np.maximum(cr, -0.2) + N(2, 2)
    C['leather'] = lt
    sc = cell((0.004, 0.004, 0.005), 0.12)
    sc.height = 0.1 * N(2, 2)
    C['screen'] = sc
    # placard: a small white label, dark text-like bars (engraved, no lettering) and a grey corner mark
    pc = cell((0.62, 0.62, 0.6), 0.6)
    for i, wd in enumerate((380, 300, 340)):
        bar = (np.abs(y - (150 + i * 90)) < 14) * (x > 60) * (x < 60 + wd)
        pc.base = pc.base * (1 - 0.8 * bar[..., None])
    pc.height = -1.0 * (1 - sm(0, 6, np.minimum(np.minimum(x, 511 - x), np.minimum(y, 511 - y)))) + 0.4 * N(2, 2)
    C['placard'] = pc
    # storage net: dark elastic cord diamond mesh over a pocket
    nt = cell((0.05, 0.05, 0.055), 0.8)
    da, db = periodic_diamond(64)
    cord = (1 - sm(0.02, 0.06, np.minimum(da, db)))
    nt.base = nt.base * (0.4 + 0.9 * cord[..., None]) + 0.0
    nt.height = 3.0 * cord
    nt.emi = np.zeros((S, S, 3), np.float32)
    C['net'] = nt

    # round 6 cells: charcoal console face, matte anodised beam, mid grey bezel, two-tone walls, painted rails, legends, caps
    cn = cell((0.064, 0.066, 0.07), 0.6, 0.0)
    cn.base *= 1 + 0.10 * N(1.2, 1.2)[..., None]
    cn.height = 0.35 * N(2, 2)
    C['console'] = cn
    bm = cell((0.058, 0.06, 0.064), 0.7, 0.25)
    bm.base *= 1 + 0.12 * N(0.8, 0.8)[..., None]
    bm.height = 0.12 * N(8, 8)
    bm.nstrength = 0.4
    C['beam'] = bm
    bz2 = cell((0.25, 0.252, 0.26), 0.5, 0.35)
    bz2.height = 0.5 * N(2, 2)
    C['bezel_mid'] = bz2
    wu = panel((0.425, 0.43, 0.435), 0.6, 0.06, plate=False, sd=0.3, sh_=1.1, sa=0.35)
    wu.base *= 1 + 0.03 * N(1, 1)[..., None]
    C['wall_upper'] = wu
    C['wall_lower'] = panel((0.15, 0.152, 0.158), 0.6, 0.06)
    for nm, rgb, mt in (('rail', (0.22, 0.26, 0.31), 0.5), ('rail_y', (0.72, 0.52, 0.03), 0.2)):
        rl = cell(rgb, 0.45, mt)
        rl.height = 0.2 * N(3, 3)
        C[nm] = rl
    for nm, rgb in (('duct', (0.3, 0.302, 0.31)), ('cable_red', (0.5, 0.14, 0.12)), ('cable_blue', (0.12, 0.2, 0.42)), ('cable_grey', (0.2, 0.2, 0.205))):
        dc = cell(rgb, 0.5, 0.5 if nm == 'duct' else 0.0)
        dc.height = 0.15 * N(3, 3)
        C[nm] = dc
    lv = cell((0.78, 0.78, 0.8), 0.3, 1.0)
    br = N(1.5, 90, 3)
    lv.base *= 0.92 + 0.12 * br[..., None]
    lv.height = 0.4 * br
    C['lever'] = lv
    lg = cell((0.7, 0.69, 0.66), 0.55)
    C['legend'] = lg
    for nm, rgb in (('cap_red', (0.55, 0.03, 0.02)), ('cap_amber', (0.8, 0.38, 0.02)), ('cap_green', (0.03, 0.4, 0.07))):
        C[nm] = cell(rgb, 0.45)

    base = np.zeros((CELL * ROWS, CELL * COLS, 3), np.float32)
    nrm = np.zeros_like(base)
    nrm[..., 2] = 1
    nrm = nrm * 0.5 + 0.5
    orm = np.zeros_like(base)
    orm[..., 0], orm[..., 1] = 1, 0.6
    emi = np.zeros_like(base)
    for name, _ in CELLS:
        c = C[name]
        L = layout()['cells'][name]
        x0, y0 = L['x'], L['y']
        base[y0:y0 + S, x0:x0 + S] = np.clip(c.base, 0, 1)
        nrm[y0:y0 + S, x0:x0 + S] = A.normal_from_height(c.height, c.nstrength)
        orm[y0:y0 + S, x0:x0 + S, 0] = np.clip(c.ao, 0, 1)
        orm[y0:y0 + S, x0:x0 + S, 1] = np.clip(c.rough, 0.04, 1)
        orm[y0:y0 + S, x0:x0 + S, 2] = np.clip(c.metal, 0, 1)
        emi[y0:y0 + S, x0:x0 + S] = c.emi

    def srgb(a):
        a = np.clip(a, 0, 1)
        return np.where(a <= 0.0031308, a * 12.92, 1.055 * np.power(a, 1 / 2.4) - 0.055)

    for nm, arr in (('int_base', srgb(base)), ('int_normal', nrm), ('int_orm', orm), ('int_emissive', srgb(emi))):
        Image.fromarray((arr * 255 + 0.5).astype(np.uint8)).save(os.path.join(outdir, nm + '.png'))
    print('interior atlas written to', outdir)


if __name__ == '__main__':
    import sys
    build(sys.argv[1] if len(sys.argv) > 1 else '/tmp/ru_ship/tex')
