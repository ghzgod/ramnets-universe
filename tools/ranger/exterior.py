"""The Interstellar Ranger exterior, built from scratch in Blender (fix pass 12).
  blender -b -t 32 -P tools/ranger/exterior.py -- OUTDIR
Frame: blender x starboard, y forward (nose +7, tail -7), z up, belly plane z = 0 (landing pads at z = -1.1).
Hull: a lofted cream pillow body (dome, rounded shoulder, rounded lower edge, charred skirt), a 0.4 m rounded nose cap with a white
mounting panel, ring hatch and two hexagonal pockets, a tail block with a canted corner facet carrying three oval holes per corner, thin
19 degree fin blades with a deck plate of three recessed louvre rows, raked landing gear. Windows are bevelled panes cut through the skin
from tools/ranger/windows.json.
Output: OUTDIR/ranger_geo.blend (objects with procedural bake materials, UV `MUV` = metric panel UV) and OUTDIR/exterior_stats.json."""
import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import ranger_mats as RM  # noqa: E402
import shape as SH  # noqa: E402
from shape import HALF, W, XC, XE, ZH, CROWN, SKIRT_Z, SH_D, RZ, RX, top, blade_top, blade_w, blade_in, BLADE_T  # noqa: E402

OUT = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else '/tmp/ranger_out'
os.makedirs(OUT, exist_ok=True)

SL = ['cream', 'collar', 'tile_black', 'blade', 'alloy', 'deck', 'engine', 'nozzle', 'slats', 'shell_in',
      'gear', 'pad', 'hatch', 'disc', 'handle', 'glass', 'port', 'panel', 'decal_blue', 'decal_flag', 'decal_haz', 'decal_stencil', 'scorch']
SLI = {n: i for i, n in enumerate(SL)}
WALL = SH.WALL_T
U_FACE = 0.5
R_NOSE = 0.4
CAV0, CAV1 = SH.CAV0, SH.CAV1
FY = HALF - U_FACE  # y of the nose face plane

bpy.ops.wm.read_factory_settings(use_empty=True)
for n in SL:
    RM.make_material(n)


def B(p):  # plan (x, y_up, u) -> blender
    return (p[0], HALF - p[2], p[1])


# ------------------------------------------------------------------------------------------------ the hull loft
ND = 12


def half_ring(u, d=0.0):
    xc, xe, zh, ct = XC(u), XE(u), ZH(u), CROWN(u)
    pts = []
    for k in range(ND + 1):
        s = 1 - (1 - k / ND) ** 1.5
        ax = xe * s
        pts.append([ax, top(u, ax), 'dome'])
    for k in range(1, 7):
        ax = xe + (xc - xe) * k / 6
        pts.append([ax, top(u, ax), 'sh'])
    zs = pts[-1][1]
    tl, zb = SH.FLANK_RUN, SH.FLANK_ZB
    for k in (1, 2, 3):  # the flank: a straight slope inward toward the belly
        f = k / 4
        pts.append([xc - tl * f, zs + (zb - zs) * f, 'wall'])
    pts.append([xc - tl, zb, 'skirt'])
    pts += [[xc - tl - 0.06, 0.13, 'skirt'], [xc - tl - 0.2, 0.0, 'skirt']]
    pts += [[(xc - tl - 0.2) * 0.5, 0.0, 'belly'], [0.0, 0.0, 'end']]
    if d > 0:
        for p in pts:
            dz = 0.15 * d
            p[0] *= max(1 - d / xc, 0)
            p[1] = dz + p[1] * (ct - 2 * dz) / ct
    return pts


def arcs(half):
    a, out = 0.0, [0.0]
    for i in range(1, len(half)):
        a += math.hypot(half[i][0] - half[i - 1][0], half[i][1] - half[i - 1][1])
        out.append(a)
    return out


def full_ring(half):
    M = len(half)
    idx = list(range(M)) + list(range(M - 2, 0, -1))
    sign = [1] * M + [-1] * (M - 2)
    return idx, sign


def zone(u, ax, z, tag, k=0):
    if u > 13.3:
        return 'engine'
    if tag in ('belly', 'end'):
        return 'tile_black'
    if tag == 'dome':
        if u >= 10.59:
            return 'deck'
        if u < 1.55 and k >= (10 if u >= 0.95 else 7):
            return 'collar'
        return 'cream'
    if u >= 10.59:
        return 'engine'
    if u < 1.55:
        return 'collar'
    if z < SKIRT_Z:
        return 'collar'
    if 1.5 <= u <= 3.5 and 0.3 <= z <= 1.12:
        return 'collar'  # forward flank RCS panel
    return 'cream'


def loft(bm, stations, inner=False):
    uvl = bm.loops.layers.uv['MUV']
    rows, metas = [], []
    for (u, d) in stations:
        if inner:
            xi = SH.cav_half(u)
            pts = []
            for k in range(16):
                ax = xi * k / 15
                pts.append([ax, top(u, ax) - WALL, 'cav'])
            pts += [[xi, SH.FLOOR, 'cav'], [xi * 0.5, SH.FLOOR, 'cav'], [0.0, SH.FLOOR, 'end']]
            half = pts
        else:
            half = half_ring(u, d)
        idx, sign = full_ring(half)
        ar = arcs(half)
        vs = [bm.verts.new((half[i][0] * s, HALF - u, half[i][1])) for i, s in zip(idx, sign)]
        rows.append(vs)
        metas.append((u, half, idx, sign, ar))
    faces = []
    for r in range(len(rows) - 1):
        a, b = rows[r], rows[r + 1]
        ma, mb = metas[r], metas[r + 1]
        n = len(a)
        for i in range(n):
            j = (i + 1) % n
            try:
                f = bm.faces.new((a[i], a[j], b[j], b[i]))
            except ValueError:
                continue
            ii, jj = ma[2][i], ma[2][j]
            lo = min(ii, jj) if abs(ii - jj) == 1 else ii
            tag = ma[1][lo][2]
            cu = (ma[0] + mb[0]) / 2
            cx = (abs(a[i].co.x) + abs(a[j].co.x)) / 2
            cz = (a[i].co.z + a[j].co.z + b[i].co.z + b[j].co.z) / 4
            f.material_index = SLI['shell_in'] if inner else SLI[zone(cu, cx, cz, tag, lo)]
            vals = ((ma, i), (ma, j), (mb, j), (mb, i))
            for l, (mm, q) in zip(f.loops, vals):
                l[uvl].uv = (mm[0], mm[4][mm[2][q]])
            faces.append(f)
    return rows, metas, faces


def cap(bm, row, mat, uvl):
    f = bm.faces.new(row)
    f.material_index = SLI[mat]
    for l in f.loops:
        l[uvl].uv = (l.vert.co.x + 5.0, l.vert.co.z + 5.0)
    return f


def build_hull():
    bm = bmesh.new()
    bm.loops.layers.uv.new('MUV')
    uvl = bm.loops.layers.uv['MUV']
    st = []
    for t in (0, 18, 36, 54, 72, 90):
        a = math.radians(t)
        st.append((U_FACE + R_NOSE * (1 - math.cos(a)), R_NOSE * (1 - math.sin(a))))
    us = {round(0.9 + 0.3 * i, 3) for i in range(44)}
    us |= {1.5, 2.45, 2.9, 3.5, 4.0, 9.0, 10.3, 10.57, 10.62, 11.0, 13.28, 13.3, 13.31, 14.0}
    us = sorted(x for x in us if 0.9 < x <= 14.0 and abs(x - 0.9) > 1e-6)
    st += [(0.9, 0.0)] + [(u, 0.0) for u in us]
    rows, metas, faces = loft(bm, st)
    cap(bm, rows[0][::-1], 'collar', uvl)
    cap(bm, rows[-1], 'engine', uvl)
    ist = [(u, 0) for u in (CAV0, 2.0, 2.4, 2.8, 3.2, 3.6, 4.0, 4.5, 5.0, 5.5, 5.9, 6.25, 6.6, 7.0, 7.5, 8.0, 8.4, 8.75, 9.0, 9.2, 9.35, CAV1)]
    irows, imetas, ifaces = loft(bm, ist, inner=True)
    cap(bm, irows[0], 'shell_in', uvl)
    cap(bm, irows[-1][::-1], 'shell_in', uvl)
    outer = [f for f in bm.faces if f.material_index != SLI['shell_in']]
    inner = [f for f in bm.faces if f.material_index == SLI['shell_in']]
    bmesh.ops.recalc_face_normals(bm, faces=outer)
    bmesh.ops.recalc_face_normals(bm, faces=inner)
    bm.normal_update()
    probe = max(inner, key=lambda f: f.calc_center_median().z)
    if probe.normal.z > 0:
        bmesh.ops.reverse_faces(bm, faces=inner)
    lim = math.radians(32)
    for e in bm.edges:
        e.smooth = not (len(e.link_faces) != 2 or e.calc_face_angle(0) > lim)
    for f in bm.faces:
        f.smooth = True
    me = bpy.data.meshes.new('ranger_hull')
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new('ranger_hull', me)
    bpy.context.scene.collection.objects.link(ob)
    for n in SL:
        me.materials.append(bpy.data.materials[n])
    return ob


def collect(ob, apply_mods=True):
    dg = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(dg)
    me2 = bpy.data.meshes.new_from_object(ev)
    ob.modifiers.clear()
    old = ob.data
    ob.data = me2
    bpy.data.meshes.remove(old)
    return ob


def bevel(ob, width=0.012, seg=2, angle=32):
    b = ob.modifiers.new('bevel', 'BEVEL')
    b.width, b.segments, b.limit_method, b.angle_limit = width, seg, 'ANGLE', math.radians(angle)
    b.harden_normals = True
    b.use_clamp_overlap = True
    w = ob.modifiers.new('wn', 'WEIGHTED_NORMAL')
    w.keep_sharp = True
    collect(ob)


def box_uv(me):
    """metric box-projected MUV (metres) where the object has none"""
    uv = me.uv_layers.get('MUV') or me.uv_layers.new(name='MUV')
    for poly in me.polygons:
        n = poly.normal
        a = [abs(n.x), abs(n.y), abs(n.z)]
        ax = a.index(max(a))
        for li in poly.loop_indices:
            p = me.vertices[me.loops[li].vertex_index].co
            uv.data[li].uv = (p.y, p.z) if ax == 0 else (p.x, p.y) if ax == 2 else (p.x, p.z)


def fix_zero_uv(me):
    uv = me.uv_layers['MUV']
    fixed = 0
    for poly in me.polygons:
        if all(abs(uv.data[li].uv[0]) < 1e-9 and abs(uv.data[li].uv[1]) < 1e-9 for li in poly.loop_indices):
            n = poly.normal
            a = [abs(n.x), abs(n.y), abs(n.z)]
            ax = a.index(max(a))
            for li in poly.loop_indices:
                p = me.vertices[me.loops[li].vertex_index].co
                uv.data[li].uv = (p.y, p.z) if ax == 0 else (p.x, p.y) if ax == 2 else (p.x, p.z)
            fixed += 1
    return fixed


class MB:
    def __init__(self, name, mat):
        self.name, self.bm, self.mat = name, bmesh.new(), mat
        self.bm.loops.layers.uv.new('MUV')

    def v(self, p):
        return self.bm.verts.new(p)

    def face(self, pts, mat=None):
        try:
            f = self.bm.faces.new([self.v(p) for p in pts])
        except ValueError:
            return None
        f.material_index = SLI[mat or self.mat]
        return f

    def box(self, c, h, mat=None, rot=None):
        """axis-aligned box centred c, half sizes h; rot = 3x3 matrix"""
        pts = []
        for sx in (-1, 1):
            for sy in (-1, 1):
                for sz in (-1, 1):
                    p = Vector((sx * h[0], sy * h[1], sz * h[2]))
                    if rot is not None:
                        p = rot @ p
                    pts.append((c[0] + p.x, c[1] + p.y, c[2] + p.z))
        order = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
        vs = [self.v(p) for p in pts]
        for o in order:
            f = self.bm.faces.new([vs[i] for i in o])
            f.material_index = SLI[mat or self.mat]
        return vs

    def cyl(self, a, b, r, mat=None, seg=16, caps=True, r2=None):
        a, b = Vector(a), Vector(b)
        ax = (b - a).normalized()
        t = Vector((1, 0, 0)) if abs(ax.x) < 0.9 else Vector((0, 1, 0))
        e1 = ax.cross(t).normalized()
        e2 = ax.cross(e1)
        r2 = r if r2 is None else r2
        ra, rb = [], []
        for i in range(seg):
            th = 2 * math.pi * i / seg
            d = e1 * math.cos(th) + e2 * math.sin(th)
            ra.append(self.v(a + d * r))
            rb.append(self.v(b + d * r2))
        for i in range(seg):
            j = (i + 1) % seg
            f = self.bm.faces.new((ra[i], ra[j], rb[j], rb[i]))
            f.material_index = SLI[mat or self.mat]
        if caps:
            for ring, flip in ((ra, True), (rb, False)):
                f = self.bm.faces.new(ring[::-1] if flip else ring)
                f.material_index = SLI[mat or self.mat]

    def make(self, bev=0.01, seg=2, smooth=True, angle=32, link=True, uvbox=True, recalc=True):
        bm = self.bm
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
        if recalc:
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        lim = math.radians(angle)
        for e in bm.edges:
            e.smooth = not (len(e.link_faces) != 2 or e.calc_face_angle(0) > lim)
        for f in bm.faces:
            f.smooth = smooth
        me = bpy.data.meshes.new(self.name)
        bm.to_mesh(me)
        bm.free()
        for n in SL:
            me.materials.append(bpy.data.materials[n])
        ob = bpy.data.objects.new(self.name, me)
        bpy.context.scene.collection.objects.link(ob)
        if bev:
            bevel(ob, bev, seg, angle)
        if uvbox:
            box_uv(ob.data)
        return ob


def surf_prism(poly, below, above, mat, name, shape=None, sub=2):
    """a cutter whose floor follows the skin: poly is (u, lateral) metres; floor = skin - below, roof = skin + above"""
    bm = bmesh.new()
    bm.loops.layers.uv.new('MUV')
    pts = [(lat, HALF - u) for u, lat in poly]
    vs = [bm.verts.new((x, y, 0.0)) for x, y in pts]
    try:
        f = bm.faces.new(vs)
    except ValueError:
        vs = vs[::-1]
        f = bm.faces.new(vs)
    res = bmesh.ops.triangulate(bm, faces=[f])
    es = list(bm.edges)
    if sub:
        bmesh.ops.subdivide_edges(bm, edges=es, cuts=sub, use_grid_fill=False)
    # extrude
    geom = list(bm.faces)
    ex = bmesh.ops.extrude_face_region(bm, geom=geom)
    newv = [g for g in ex['geom'] if isinstance(g, bmesh.types.BMVert)]
    nv = set(newv)
    for v in bm.verts:
        u = HALF - v.co.y
        ax = abs(v.co.x)
        s = (shape or top)(u, ax)
        v.co.z = s + above if v in nv else s - below
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        f.material_index = SLI[mat]
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for n in SL:
        me.materials.append(bpy.data.materials[n])
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def prism_dir(poly2, origin, e1, e2, n, d0, d1, mat, name):
    """poly2 in (a, b) coordinates on the plane origin + a*e1 + b*e2, extruded along n from d0 to d1"""
    bm = bmesh.new()
    vs = [bm.verts.new(Vector(origin) + e1 * a + e2 * b + n * d0) for a, b in poly2]
    try:
        f = bm.faces.new(vs)
    except ValueError:
        f = bm.faces.new(vs[::-1])
    ex = bmesh.ops.extrude_face_region(bm, geom=[f])
    nv = [g for g in ex['geom'] if isinstance(g, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, verts=nv, vec=n * (d1 - d0))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for ff in bm.faces:
        ff.material_index = SLI[mat]
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for nn in SL:
        me.materials.append(bpy.data.materials[nn])
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def join(obs, name):
    for o in obs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = obs[0]
    with bpy.context.temp_override(active_object=obs[0], selected_editable_objects=obs, selected_objects=obs):
        bpy.ops.object.join()
    obs[0].name = name
    return obs[0]


def bool_cut(target, cutter, label, keep=False):
    m = target.modifiers.new(label, 'BOOLEAN')
    m.operation = 'DIFFERENCE'
    m.operand_type = 'OBJECT'
    m.object = cutter
    m.solver = 'EXACT'
    m.use_self = True
    try:
        m.material_mode = 'INDEX'
    except Exception:
        pass
    collect(target)
    if not keep:
        bpy.data.objects.remove(cutter)


def circle(cx, cy, rx, ry, n=20, tilt=0.0):
    t = math.radians(tilt)
    return [(cx + rx * math.cos(2 * math.pi * i / n) * math.cos(t) - ry * math.sin(2 * math.pi * i / n) * math.sin(t),
             cy + rx * math.cos(2 * math.pi * i / n) * math.sin(t) + ry * math.sin(2 * math.pi * i / n) * math.cos(t)) for i in range(n)]



# ------------------------------------------------------------------------------------------------ small builders
def poly_extrude(mb, poly, z0, z1, mat):
    """extrude a plan polygon [(x, y)] from z0 to z1 inside an MB"""
    bm = mb.bm
    lo = [bm.verts.new((x, y, z0)) for x, y in poly]
    hi = [bm.verts.new((x, y, z1)) for x, y in poly]
    n = len(poly)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((lo[i], lo[j], hi[j], hi[i])).material_index = SLI[mat]
    bm.faces.new(hi).material_index = SLI[mat]
    bm.faces.new(lo[::-1]).material_index = SLI[mat]


def resample(poly, maxlen):
    out = []
    n = len(poly)
    for i in range(n):
        a, b = poly[i], poly[(i + 1) % n]
        L = math.hypot(b[0] - a[0], b[1] - a[1])
        k = max(1, int(math.ceil(L / maxlen)))
        for s in range(k):
            t = s / k
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return out


def inset(poly, d):
    """mitre inset of a simple polygon by d (inward)"""
    n = len(poly)
    area = sum(poly[i][0] * poly[(i + 1) % n][1] - poly[(i + 1) % n][0] * poly[i][1] for i in range(n))
    sg = 1.0 if area > 0 else -1.0
    ns = []
    for i in range(n):
        a, b = poly[i], poly[(i + 1) % n]
        ex, ey = b[0] - a[0], b[1] - a[1]
        L = math.hypot(ex, ey) or 1.0
        ns.append((-ey / L * sg, ex / L * sg))
    out = []
    for i in range(n):
        n0, n1 = ns[i - 1], ns[i]
        mx, my = n0[0] + n1[0], n0[1] + n1[1]
        k = 1.0 + n0[0] * n1[0] + n0[1] * n1[1]
        k = max(k, 0.3)
        out.append((poly[i][0] + mx / k * d, poly[i][1] + my / k * d))
    return out


def fixn(f, hint):
    if f.normal.dot(Vector(hint)) < 0:
        f.normal_flip()


def quad_patch(mb, c, e1, e2, hw, hh, mat, hint, nu=1, nv=1):
    """flat decal quad centred c, axes e1 (width) and e2 (height); UV 0..1"""
    bm = mb.bm
    uvl = bm.loops.layers.uv['MUV']
    c, e1, e2 = Vector(c), Vector(e1), Vector(e2)
    vs = [[bm.verts.new(c + e1 * (hw * (2 * i / nu - 1)) + e2 * (hh * (2 * j / nv - 1))) for j in range(nv + 1)] for i in range(nu + 1)]
    for i in range(nu):
        for j in range(nv):
            f = bm.faces.new((vs[i][j], vs[i + 1][j], vs[i + 1][j + 1], vs[i][j + 1]))
            f.material_index = SLI[mat]
            fixn(f, hint)
    # UV per loop from the vertex position (planar projection)
    for f in bm.faces:
        if f.material_index != SLI[mat]:
            continue
        for l in f.loops:
            d = l.vert.co - c
            l[uvl].uv = (0.5 + d.dot(e1) / (2 * hw), 0.5 + d.dot(e2) / (2 * hh))


def skin_patch(mb, u0, lat0, ru, rl, mat, inner=0.0, nr=3, ns=24, sd=1):
    """elliptical (or annular) decal conforming to the cream skin; ru metres along the hull, rl across"""
    bm = mb.bm
    uvl = bm.loops.layers.uv['MUV']
    rings = []
    for r in range(nr + 1):
        rho = inner + (1.0 - inner) * r / nr
        row = []
        for s in range(ns):
            a = 2 * math.pi * s / ns
            u = u0 + ru * rho * math.cos(a)
            ax = abs(lat0 + rl * rho * math.sin(a))
            row.append((bm.verts.new((sd * ax, HALF - u, top(u, ax) + 0.004)), rho, a))
        rings.append(row)
    for r in range(nr):
        for s in range(ns):
            t = (s + 1) % ns
            vv = [rings[r][s], rings[r][t], rings[r + 1][t], rings[r + 1][s]]
            f = bm.faces.new([x[0] for x in vv])
            f.material_index = SLI[mat]
            fixn(f, (0, 0, 1))
            for l, (v, rho, a) in zip(f.loops, vv):
                l[uvl].uv = (0.5 + 0.5 * rho * math.cos(a), 0.5 + 0.5 * rho * math.sin(a))
    if inner == 0.0:
        pass



# ------------------------------------------------------------------------------------------------ build
hull = build_hull()
bevel(hull, 0.012, 2, 32)
print('hull after loft', len(hull.data.polygons))

WJ = json.load(open(os.path.join(HERE, 'windows.json')))
WIN = WJ['windows']
BEV = WJ.get('bevel', 0.03)

PZ = 0.85  # nose panel / hatch centre height
PCX, PHW, PHH, PCZ, PCH = 1.75, 0.55, 0.45, 0.9, 0.17  # hexagonal pockets: 1.1 wide x 0.9 tall
pocket_poly = [(-PHW + PCH, -PHH), (PHW - PCH, -PHH), (PHW, -PHH + PCH), (PHW, PHH - PCH), (PHW - PCH, PHH), (-PHW + PCH, PHH), (-PHW, PHH - PCH), (-PHW, -PHH + PCH)]

FL_U0, FL_SL = 2.6, 0.12  # flank frame: plane through the wall at u = 2.6, normal tilted by the flare


def wall_frame(sd):
    k = math.hypot(FL_SL, 1.0)
    e1 = Vector((sd * FL_SL, -1.0, 0.0)).normalized()
    n = Vector((sd * 1.0, FL_SL, 0.0)).normalized()
    org = Vector((sd * XC(FL_U0), HALF - FL_U0, 0.0))
    return org, e1, Vector((0, 0, 1)), n, k


def wall_local(sd, u):
    """frame of the true hull wall at u (for decals)"""
    sl = (XC(u + 0.1) - XC(u - 0.1)) / 0.2
    e1 = Vector((sd * sl, -1.0, 0.0)).normalized()
    n = Vector((sd * 1.0, sl, 0.0)).normalized()
    return Vector((sd * XC(u), HALF - u, 0.0)), e1, n


def wall_oval_cutters(sd, name):
    org, e1, e2, n, k = wall_frame(sd)
    out = []
    for (u, zc, rx, rz) in ((1.95, 0.62, 0.23, 0.29), (2.6, 0.62, 0.23, 0.29), (3.2, 0.5, 0.1, 0.1), (3.2, 0.8, 0.1, 0.1)):
        poly = circle((u - FL_U0) * k, zc, rx, rz, 20)
        out.append(prism_dir(poly, org, e1, e2, n, -0.4, 0.44, 'collar', name))
    return out


# group 1: through-cuts (windows, ports) into the cabin
def opens_into_cabin(w):
    """a pane is cut through the skin only where the whole polygon sits over the cabin; the rest are recessed dark panes in solid hull"""
    return all(SH.cav_half(u) - 0.12 > abs(x) and u < SH.CAV1 - 0.12 for u, x in w['poly'])


for w in WIN:
    w['through'] = w['kind'] in ('window', 'port') and opens_into_cabin(w)
print('windows through', sum(w['through'] for w in WIN), 'blind', sum((w['kind'] in ('window', 'port')) and not w['through'] for w in WIN))
g1 = [surf_prism(w['poly'], 0.45, 0.35, 'cream', 'cut_' + w['id'], sub=1) for w in WIN if w['through']]
bool_cut(hull, join(g1, 'cut_windows'), 'win')
print('hull after windows', len(hull.data.polygons))

# group 2: blind cavities: RCS holes, hexagonal nose pockets (0.6 m deep), flank ovals
g2 = [surf_prism(w['poly'], 0.12, 0.3, 'nozzle', 'cut_' + w['id'], sub=0) for w in WIN if w['kind'] == 'rcs_hole']
g2 += [surf_prism(w['poly'], 0.06, 0.3, 'tile_black', 'cut_' + w['id'], sub=1) for w in WIN if w['kind'] in ('window', 'port') and not w['through']]
for sd in (1, -1):
    pp = [(a * sd, b) for a, b in pocket_poly]
    if sd < 0:
        pp = pp[::-1]
    g2.append(prism_dir(pp, (sd * PCX, FY + 0.3, PCZ), Vector((1, 0, 0)), Vector((0, 0, 1)), Vector((0, -1, 0)), 0.0, 0.3 + 0.22, 'collar', 'cut_pocket_%d' % sd))
    g2 += wall_oval_cutters(sd, 'cut_oval')
bool_cut(hull, join(g2, 'cut_blind'), 'blind')
print('hull after blind', len(hull.data.polygons))

# group 3: three shallow tilted oval holes per rear corner, cut into the canted black facet of the tail block
NOZ_U = (11.7, 12.55, 13.4)
NOZ_AX = lambda u: 0.5 * (XE(u) + XC(u))
g3 = []
for sd in (1, -1):
    for u in NOZ_U:
        g3.append(surf_prism([(a, sd * b) for a, b in circle(u, NOZ_AX(u), 0.2, 0.14, 20)], 0.12, 0.3, 'nozzle', 'cut_nz', sub=1))
bool_cut(hull, join(g3, 'cut_nozzles'), 'nozzles')
fz = fix_zero_uv(hull.data)
print('hull final', len(hull.data.polygons), 'zero-uv faces fixed', fz)
hull.data.update()

parts = [hull]


# ------------------------------------------------------------------------------------------------ fin blades
def wing_us():
    return sorted({2.9, 3.3, 3.8, 4.3, 4.8, 5.4, 6.0, 6.6, 7.2, 7.8, 8.4, 9.0, 9.5, 10.0, 10.5, 11.0, 11.5, 12.0, 12.5, 13.0, 13.4, 13.7, 14.0})


NXW = 7
LIPW = 0.1


def build_wing(sd):
    bm = bmesh.new()
    uvl = bm.loops.layers.uv.new('MUV')
    T = BLADE_T
    rr = []
    for u in wing_us():
        w_, ai = W(u), blade_in(u)
        xs = [ai + (w_ - ai) * k / NXW for k in range(NXW + 1)]
        pts = [(x, blade_top(u, x), 'top', (u, x)) for x in xs]
        pts[-1] = (w_, blade_top(u, w_), 'edge', (u, 0.0))
        pts.append((w_, blade_top(u, w_) - T, 'lipbot', (u, 0.1)))
        lx = w_ - min(LIPW, 0.5 * (w_ - ai))
        pts.append((lx, blade_top(u, lx) - T, 'bottom', (u, 0.2)))
        for k in range(1, NXW):
            x = lx - (lx - ai) * k / NXW
            pts.append((x, blade_top(u, x) - T, 'bottom', (u, x)))
        pts.append((ai, blade_top(u, ai) - T, 'inner', (u, ai)))
        rr.append(([bm.verts.new((sd * p[0], HALF - u, p[1])) for p in pts], pts))
    cnt = len(rr[0][1])
    mat = {'top': 'blade', 'edge': 'blade', 'lipbot': 'blade', 'bottom': 'tile_black', 'inner': 'blade'}
    for r in range(len(rr) - 1):
        (a, pa), (b, pb) = rr[r], rr[r + 1]
        for i in range(cnt):
            j = (i + 1) % cnt
            f = bm.faces.new((a[i], a[j], b[j], b[i]))
            f.material_index = SLI[mat[pa[i][2]]]
            for l, (q, i2) in zip(f.loops, ((pa, i), (pa, j), (pb, j), (pb, i))):
                l[uvl].uv = q[i2][3]
    for ring, pts in (rr[0], rr[-1]):
        f = bm.faces.new(ring)
        f.material_index = SLI['blade']
        for l, p in zip(f.loops, pts):
            l[uvl].uv = (p[0], p[1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for e in bm.edges:
        e.smooth = not (len(e.link_faces) != 2 or e.calc_face_angle(0) > math.radians(40))
    for f in bm.faces:
        f.smooth = True
    me = bpy.data.meshes.new('wing%d' % sd)
    bm.to_mesh(me)
    bm.free()
    for nm in SL:
        me.materials.append(bpy.data.materials[nm])
    ob = bpy.data.objects.new('ranger_blade_%s' % ('s' if sd > 0 else 'p'), me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


wings = [build_wing(sd) for sd in (1, -1)]
for wg in wings:
    bevel(wg, 0.01, 2, 40)
    fix_zero_uv(wg.data)
parts += wings

# ------------------------------------------------------------------------------------------------ louvre deck plate on the blade top
# dark flat deck plate 4.8 to 9.5 m, 0.86 m wide, holding three recessed louvre rows each in an aluminium frame with a pale inset
SU0, SU1 = 4.8, 9.5
ROWS = [(0.07, 0.29), (0.34, 0.56), (0.61, 0.83)]  # distance from the blade outer edge (m)
UN = 20  # samples along u


def bp(u, d, sd, dz):
    ax = W(u) - d
    return (sd * ax, HALF - u, blade_top(u, ax) + dz)


def strip(mb, d0, d1, u0, u1, sd, dz, mat, n=UN):
    """a quad strip on the blade top between two outer-edge distances, raised by dz"""
    bm = mb.bm
    us = [u0 + (u1 - u0) * i / n for i in range(n + 1)]
    A = [bm.verts.new(bp(u, d0, sd, dz)) for u in us]
    Bv = [bm.verts.new(bp(u, d1, sd, dz)) for u in us]
    out = []
    for i in range(n):
        f = bm.faces.new((A[i], A[i + 1], Bv[i + 1], Bv[i]))
        f.material_index = SLI[mat]
        fixn(f, (0, 0, 1))
        out.append(f)
    return out


pl = MB('ranger_louvre_plate', 'collar')
fm = MB('ranger_louvre_frames', 'alloy')
lv = MB('ranger_louvres', 'slats')
for sd in (1, -1):
    # deck plate: raised dark panel with chamfered edge
    strip(pl, 0.0, 0.9, SU0 - 0.06, SU1 + 0.06, sd, 0.016, 'collar')
    for (d0, d1) in ROWS:
        # aluminium frame: four raised strips round the row, pale inset floor, recessed slot field
        fw = 0.035
        strip(fm, d0 - fw, d0, SU0 - 0.03, SU1 + 0.03, sd, 0.032, 'alloy')
        strip(fm, d1, d1 + fw, SU0 - 0.03, SU1 + 0.03, sd, 0.032, 'alloy')
        strip(fm, d0, d1, SU0 - 0.03, SU0, sd, 0.032, 'alloy', n=1)
        strip(fm, d0, d1, SU1, SU1 + 0.03, sd, 0.032, 'alloy', n=1)
        strip(lv, d0, d1, SU0, SU1, sd, 0.006, 'slats')  # recessed floor
        # slats: bars across the row in 12 cells, 7 bars per cell
        ncell = 12
        cl = (SU1 - SU0) / ncell
        for c in range(ncell):
            for b in range(7):
                ub = SU0 + c * cl + cl * 0.08 + (cl * 0.84) * (b + 0.5) / 7
                bw = cl * 0.84 / 7 * 0.45
                ax0, ax1 = W(ub) - d1 + 0.012, W(ub) - d0 - 0.012
                zc = blade_top(ub, 0.5 * (ax0 + ax1)) + 0.018
                lv.box((sd * 0.5 * (ax0 + ax1), HALF - ub, zc), (0.5 * (ax1 - ax0), bw, 0.009), None, Matrix.Rotation(-sd * math.atan(SH.TAN_BL), 3, 'Y'))
parts += [pl.make(bev=0.004, seg=1, angle=60, recalc=False, uvbox=True), fm.make(bev=0.0, angle=60, recalc=False), lv.make(bev=0.0, angle=60, recalc=False)]

# ------------------------------------------------------------------------------------------------ radiator ribs across the forward deck
sl = MB('ranger_radiator', 'slats')
for k in range(14):
    u = 1.0 + k * 0.1
    for j in range(-5, 5):
        x0, x1 = j * 0.34, (j + 1) * 0.34
        zz = lambda x, uu=u: top(uu, abs(x))
        vb = [sl.v(B((x0, zz(x0) - 0.01, u))), sl.v(B((x1, zz(x1) - 0.01, u))), sl.v(B((x1, zz(x1) - 0.01, u + 0.04))), sl.v(B((x0, zz(x0) - 0.01, u + 0.04)))]
        vu = [sl.v(B((x0, zz(x0) + 0.022, u))), sl.v(B((x1, zz(x1) + 0.022, u))), sl.v(B((x1, zz(x1) + 0.014, u + 0.04))), sl.v(B((x0, zz(x0) + 0.014, u + 0.04)))]
        sl.bm.faces.new(vu).material_index = SLI['slats']
        for i in range(4):
            q = (i + 1) % 4
            sl.bm.faces.new((vb[i], vb[q], vu[q], vu[i])).material_index = SLI['slats']
# no radiator grilles on the collars

# ------------------------------------------------------------------------------------------------ nose: mounting panel, hatch, flipper ports, pocket baffles
PY = FY + 0.1  # panel front face
pw, ph, pr = 1.15, 0.7, 0.18
pp = []
for (cx, cz, a0) in ((pw - pr, ph - pr, 0), (-pw + pr, ph - pr, 90), (-pw + pr, -ph + pr, 180), (pw - pr, -ph + pr, 270)):
    for k in range(7):
        a = math.radians(a0 + 90 * k / 6)
        pp.append((cx + pr * math.cos(a), cz + pr * math.sin(a)))
pnl = prism_dir(pp, (0, FY, PZ), Vector((1, 0, 0)), Vector((0, 0, 1)), Vector((0, 1, 0)), -0.03, 0.1, 'panel', 'ranger_panel')
bevel(pnl, 0.02, 2, 40)
box_uv(pnl.data)
parts.append(pnl)

# hatch: dark recessed ring, bright aluminium band, 20 large latch clamps, 12 spokes with hub and linkage rods, translucent grey disc
HR_O, HR_B, HR_I = 0.78, 0.6, 0.5
Y0, Y1 = PY - 0.02, PY + 0.07
dkr = MB('ranger_hatch_recess', 'collar')
nseg = 48
for i in range(nseg):
    a0, a1 = 2 * math.pi * i / nseg, 2 * math.pi * (i + 1) / nseg
    p = lambda r, a, y: (r * math.cos(a), y, PZ + r * math.sin(a))
    f = dkr.bm.faces.new([dkr.v(p(HR_B, a0, PY + 0.004)), dkr.v(p(HR_B, a1, PY + 0.004)), dkr.v(p(HR_O, a1, PY + 0.004)), dkr.v(p(HR_O, a0, PY + 0.004))])
    f.material_index = SLI['collar']
    fixn(f, (0, 1, 0))
parts.append(dkr.make(bev=0, uvbox=True, recalc=False))
hatch = MB('ranger_hatch', 'hatch')
for i in range(nseg):
    a0, a1 = 2 * math.pi * i / nseg, 2 * math.pi * (i + 1) / nseg
    p = lambda r, a, y: (r * math.cos(a), y, PZ + r * math.sin(a))
    for (ra, y0, y1) in ((HR_B, Y0, Y1), (HR_I, Y1, Y0)):
        hatch.bm.faces.new([hatch.v(p(ra, a0, y0)), hatch.v(p(ra, a1, y0)), hatch.v(p(ra, a1, y1)), hatch.v(p(ra, a0, y1))])
    hatch.bm.faces.new([hatch.v(p(HR_I, a1, Y1)), hatch.v(p(HR_I, a0, Y1)), hatch.v(p(HR_B, a0, Y1)), hatch.v(p(HR_B, a1, Y1))])
for k in range(8):  # a plain dock ring: eight low latch blocks on the band, no spokes or linkage
    a = 2 * math.pi * (k + 0.5) / 8
    rc = HR_B + 0.02
    c = (rc * math.cos(a), PY + 0.085, PZ + rc * math.sin(a))
    hatch.box(c, (0.07, 0.02, 0.04), None, Matrix.Rotation(-a, 3, 'Y'))
hatch.cyl((0, PY + 0.08, PZ), (0, PY + 0.0, PZ), 0.1, seg=18, r2=0.09)  # centre boss
parts.append(hatch.make(bev=0.004, seg=1))
dish = MB('ranger_dish', 'collar')
dish.cyl((0, PY - 0.0, PZ), (0, PY + 0.02, PZ), HR_I + 0.005, seg=36)
parts.append(dish.make(bev=0))
disc = MB('ranger_hatch_disc', 'disc')
disc.cyl((0, PY + 0.085, PZ), (0, PY + 0.1, PZ), HR_I - 0.005, seg=48)
disc_ob = disc.make(bev=0)

# four round flipper ports in the panel corners, yellow handles
fp = MB('ranger_flippers', 'hatch')
hd = MB('ranger_handles', 'handle')
dk = MB('ranger_flipper_dark', 'collar')
for sx in (-1, 1):
    for sz in (-1, 1):
        cx, cz = sx * 0.96, PZ + sz * 0.5
        fp.cyl((cx, PY - 0.03, cz), (cx, PY + 0.035, cz), 0.125, seg=24)
        dk.cyl((cx, PY + 0.03, cz), (cx, PY + 0.04, cz), 0.095, seg=20)
parts += [fp.make(bev=0.004, seg=1), dk.make(bev=0)]

# pocket baffle: one wedge standing on the pocket floor (no louvres)
bf = MB('ranger_baffles', 'collar')
YB = FY - 0.6 + 0.04
for sd in (1, -1):
    cxp = sd * PCX
    zb, zt0, zt1 = PCZ - 0.2, PCZ - 0.08, PCZ + 0.12
    hw0, hw1 = 0.36, 0.28
    yb_back, yb_front = YB, FY - 0.2
    A = [bf.v((cxp - hw0, yb_front, zb)), bf.v((cxp + hw0, yb_front, zb)), bf.v((cxp + hw0, yb_back, zb)), bf.v((cxp - hw0, yb_back, zb))]
    Bv = [bf.v((cxp - hw1, yb_front, zt0)), bf.v((cxp + hw1, yb_front, zt0)), bf.v((cxp + hw1, yb_back, zt1)), bf.v((cxp - hw1, yb_back, zt1))]
    for ids in ((A[0], A[3], A[2], A[1]), (A[0], A[1], Bv[1], Bv[0]), (A[1], A[2], Bv[2], Bv[1]), (A[2], A[3], Bv[3], Bv[2]), (A[3], A[0], Bv[0], Bv[3]), (Bv[0], Bv[1], Bv[2], Bv[3])):
        bf.bm.faces.new(ids).material_index = SLI['collar']
parts.append(bf.make(bev=0.01, seg=1, angle=40))

# ------------------------------------------------------------------------------------------------ decals
dec = MB('ranger_decals', 'decal_blue')
nrm = (0, 1, 0)
quad_patch(dec, (-0.55, PY + 0.004, PZ + 0.5), (1, 0, 0), (0, 0, 1), 0.27, 0.045, 'decal_stencil', nrm)  # RF-31D stencil strip (abstract bars)
quad_patch(dec, (-0.75, PY + 0.004, PZ - 0.52), (1, 0, 0), (0, 0, 1), 0.12, 0.085, 'decal_blue', nrm)
quad_patch(dec, (0.75, PY + 0.004, PZ - 0.52), (1, 0, 0), (0, 0, 1), 0.14, 0.085, 'decal_flag', nrm)
for sd in (1, -1):
    # flank black panel: RF-31D stencil strip and caution decal; NASA roundel on the cream wall behind it
    for (u, z, hu, hz, mat) in ((2.3, 1.0, 0.45, 0.05, 'decal_stencil'), (1.8, 1.0, 0.1, 0.06, 'decal_haz'), (3.9, 0.96, 0.17, 0.17, 'decal_blue')):
        org, e1, n = wall_local(sd, u)
        quad_patch(dec, org + Vector((0, 0, z)) + n * 0.004, e1, (0, 0, 1), hu, hz, mat, n)
    # recessed black panel and caution decal behind the shoulder RCS cluster
parts.append(dec.make(bev=0.0, uvbox=False, recalc=False))

# ------------------------------------------------------------------------------------------------ landing gear: raked struts, twin hydraulic rods, barrel hinge, flat dark paddle
gear = MB('ranger_gear', 'gear')
pads = MB('ranger_pads', 'pad')
doors = MB('ranger_gear_doors', 'tile_black')
LEGS = [(1.5, 1.2, 1), (1.5, 1.2, -1), (9.0, 0.9, 1), (9.0, 0.9, -1)]  # (u, hinge x, side)
PAD_BOT, PAD_TOP = -1.1, -1.05
RAKE = math.radians(30)
LEN_S = 1.0 / math.cos(RAKE)
for (u, hxa, sd) in LEGS:
    hx, hy = sd * hxa, HALF - u
    hz0 = -0.02
    kx, kz = hx + sd * LEN_S * math.sin(RAKE), hz0 - LEN_S * math.cos(RAKE) + 0.02  # ankle
    gear.cyl((hx, hy - 0.2, hz0), (hx, hy + 0.2, hz0), 0.12, seg=16)  # hinge barrel at the belly
    gear.cyl((hx, hy, hz0), (kx, hy, kz + 0.08), 0.14, seg=14)  # main strut
    # twin hydraulic rods from a point further inboard on the belly to the strut's lower third
    for oy in (-0.2, 0.2):
        ax0 = (hx - sd * 0.55, hy + oy, 0.0)
        mid = (hx + sd * (LEN_S * math.sin(RAKE)) * 0.55, hy + oy * 0.55, hz0 - LEN_S * math.cos(RAKE) * 0.55)
        gear.cyl(ax0, (ax0[0] + (mid[0] - ax0[0]) * 0.55, ax0[1] + (mid[1] - ax0[1]) * 0.55, ax0[2] + (mid[2] - ax0[2]) * 0.55), 0.085, seg=12)  # cylinder
        gear.cyl((ax0[0] + (mid[0] - ax0[0]) * 0.5, ax0[1] + (mid[1] - ax0[1]) * 0.5, ax0[2] + (mid[2] - ax0[2]) * 0.5), mid, 0.04, seg=8, mat='hatch')  # rod
    gear.cyl((kx, hy - 0.16, kz + 0.05), (kx, hy + 0.16, kz + 0.05), 0.11, seg=18)  # ankle pivot barrel
    # paddle foot 0.7 x 0.5 m, flat dark, long axis outward
    fx = kx
    pad = [(fx - sd * 0.12, hy - 0.25), (fx + sd * 0.5, hy - 0.2), (fx + sd * 0.58, hy - 0.1), (fx + sd * 0.58, hy + 0.1), (fx + sd * 0.5, hy + 0.2), (fx - sd * 0.12, hy + 0.25)]
    poly_extrude(pads, pad, PAD_BOT, PAD_TOP, 'pad')
    gear.cyl((kx, hy, kz + 0.05), (kx, hy, PAD_TOP), 0.05, seg=10)  # ankle post to the paddle
    doors.box((hx + sd * 0.1, hy, -0.012), (0.28, 0.4, 0.012))
parts += [doors.make(bev=0.004, seg=1)]  # no landing gear: the reference craft flies, it has no legs

# ------------------------------------------------------------------------------------------------ glass panes in bevelled aluminium frames
gl = MB('ranger_glass_win', 'glass')
gp = MB('ranger_glass_port', 'port')
fr = MB('ranger_pane_frames', 'alloy')
for w in WIN:
    if w['kind'] not in ('window', 'port'):
        continue
    tgt = gl if w['kind'] == 'window' else gp
    pl_ = resample([tuple(p) for p in w['poly']], 0.14)
    inn = inset(pl_, BEV)
    bm = tgt.bm
    zo = lambda p, dz: (p[1], HALF - p[0], top(p[0], abs(p[1])) + dz)
    vo = [fr.v(zo(p, 0.003)) for p in pl_]
    vi = [fr.v(zo(p, -0.05)) for p in inn]
    n = len(pl_)
    for i in range(n):
        j = (i + 1) % n
        f = fr.bm.faces.new((vo[i], vo[j], vi[j], vi[i]))
        f.material_index = SLI['alloy']
        fixn(f, (0, 0, 1))
    pv = [bm.verts.new(zo(p, -0.05)) for p in inn]
    try:
        f = bm.faces.new(pv)
    except ValueError:
        f = bm.faces.new(pv[::-1])
    r = bmesh.ops.triangulate(bm, faces=[f])
    es = list({e for ff in r['faces'] for e in ff.edges})
    bmesh.ops.subdivide_edges(bm, edges=es, cuts=2, use_grid_fill=False)
    for v in bm.verts:
        v.co.z = top(HALF - v.co.y, abs(v.co.x)) - 0.05
    for ff in bm.faces:
        ff.material_index = SLI[tgt.mat]
        fixn(ff, (0, 0, 1))
gw = gl.make(bev=0, angle=60, recalc=False)
gpo = gp.make(bev=0, angle=60, recalc=False)
fro = fr.make(bev=0, angle=60, recalc=False)
parts.append(fro)

# ------------------------------------------------------------------------------------------------ outputs
# The model was built hatch end first (u = 0 at the hatch). The real Ranger carries the hatch and the two engine pockets aft and flies
# narrow end first, so the whole scene turns half a turn about the vertical axis: the narrow end (fin tips) is blender +y = hull -z = forward.
ROT = Matrix.Rotation(math.pi, 4, 'Z')
for _o in bpy.context.scene.objects:
    if _o.type == 'MESH':
        _mw = _o.matrix_world.copy()
        _o.data.transform(ROT @ _mw)
        _o.matrix_world = Matrix()
        _o.data.update()
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, 'ranger_geo.blend'))
parts.append(disc_ob)  # the hatch disc is solid hull, not glass
GLASS = (gw, gpo)
tris, rep = 0, {}
for o in parts + list(GLASS):
    o.data.calc_loop_triangles()
    n = len(o.data.loop_triangles)
    rep[o.name] = n
    if o not in GLASS:
        tris += n
rep['exterior_total_tris'] = tris
rep['glass_tris'] = sum(rep[o.name] for o in GLASS)
json.dump(rep, open(os.path.join(OUT, 'exterior_stats.json'), 'w'), indent=1)
print('RANGER tris', tris, rep)
