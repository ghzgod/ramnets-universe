"""Mesh builder for build_ship.py: collects hull-frame polygons per object, then makes a Blender object with merged
vertices, sharp edges by angle, a bevel and weighted normals, box-projected metric UVs and material slots.
Hull frame: metres, +x starboard, +y up, forward = -z. Blender is Z-up, so a point maps (x, y, z) -> (x, -z, y) and the
glTF exporter's Y-up conversion turns it back into the hull frame."""
import math

import bmesh
import bpy
from mathutils import Vector, geometry

import params as P

MATS = {}


def H(p):
    return (p[0], -p[2], p[1])


def unH(p):
    return (p[0], p[2], -p[1])


def material(name, rgb=(0.5, 0.5, 0.5), emit=None):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*rgb, 1)
    vc = m.node_tree.nodes.new('ShaderNodeVertexColor')
    vc.layer_name = 'AO'
    m.node_tree.links.new(vc.outputs['Color'], b.inputs['Base Color'])
    if emit:
        b.inputs['Emission Color'].default_value = (*emit, 1)
        b.inputs['Emission Strength'].default_value = 1.0
    MATS[name] = m
    return m


def newell(pts):
    n = [0.0, 0.0, 0.0]
    for i in range(len(pts)):
        a, b = pts[i], pts[(i + 1) % len(pts)]
        n[0] += (a[1] - b[1]) * (a[2] + b[2])
        n[1] += (a[2] - b[2]) * (a[0] + b[0])
        n[2] += (a[0] - b[0]) * (a[1] + b[1])
    return P.norm(tuple(n))


def basis(n):
    n = P.norm(n)
    t = (0, 1, 0) if abs(n[1]) < 0.9 else (1, 0, 0)
    u = P.norm(P.cross(t, n))
    v = P.cross(n, u)
    return u, v


class MB:
    def __init__(self, name, bevel=0.006, angle=32, max_edge=None, seg=2):
        self.name, self.bevel, self.angle, self.max_edge, self.seg = name, bevel, angle, max_edge, seg
        self.V, self.F = [], []

    def _v(self, p):
        self.V.append(H(p))
        return len(self.V) - 1

    def poly(self, pts, mat, n=None, toward=None, away=None):
        pts = [tuple(p) for p in pts]
        if len(pts) < 3:
            return
        nn = newell(pts)
        if n is not None and P.dot(nn, n) < 0:
            pts = pts[::-1]
        elif toward is not None or away is not None:
            c = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts), sum(p[2] for p in pts) / len(pts))
            d = P.dot(nn, P.sub(toward, c)) if toward is not None else P.dot(nn, P.sub(c, away))
            if d < 0:
                pts = pts[::-1]
        self.F.append(([self._v(p) for p in pts], mat))

    def quad(self, a, b, c, d, mat, n=None, toward=None):
        self.poly([a, b, c, d], mat, n, toward)

    def tess(self, contour, holes, mat, n):
        """A planar polygon with holes, outward normal n."""
        u, v = basis(n)
        o = contour[0]
        to2 = lambda p: Vector((P.dot(P.sub(p, o), u), P.dot(P.sub(p, o), v), 0))
        lines = [[to2(p) for p in contour]] + [[to2(p) for p in h] for h in holes]
        allp = list(contour) + [p for h in holes for p in h]
        def inside(pt, loop):
            c = False
            for i in range(len(loop)):
                a, b = loop[i], loop[(i + 1) % len(loop)]
                if (a.y > pt.y) != (b.y > pt.y) and pt.x < (b.x - a.x) * (pt.y - a.y) / (b.y - a.y) + a.x:
                    c = not c
            return c
        pts2 = [q for l in lines for q in l]
        for tri in geometry.tessellate_polygon(lines):
            ctr = (pts2[tri[0]] + pts2[tri[1]] + pts2[tri[2]]) / 3
            if any(inside(ctr, h) for h in lines[1:]):
                continue  # the tessellator can fill a hole whose winding it misreads; never let it cover an opening
            self.poly([allp[i] for i in tri], mat, n=n)

    def box(self, c, hx, hy, hz, mat):
        x0, x1, y0, y1, z0, z1 = c[0] - hx, c[0] + hx, c[1] - hy, c[1] + hy, c[2] - hz, c[2] + hz
        for pts, n in (
            ([(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)], (0, 0, 1)), ([(x1, y0, z0), (x0, y0, z0), (x0, y1, z0), (x1, y1, z0)], (0, 0, -1)),
            ([(x1, y0, z1), (x1, y0, z0), (x1, y1, z0), (x1, y1, z1)], (1, 0, 0)), ([(x0, y0, z0), (x0, y0, z1), (x0, y1, z1), (x0, y1, z0)], (-1, 0, 0)),
            ([(x0, y1, z1), (x1, y1, z1), (x1, y1, z0), (x0, y1, z0)], (0, 1, 0)), ([(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)], (0, -1, 0)),
        ):
            self.poly(pts, mat, n=n)

    def disc_pts(self, cx, cy, r, z, n=24, rev=False):
        return [(cx + r * math.cos((-1 if rev else 1) * i / n * 2 * math.pi), cy + r * math.sin((-1 if rev else 1) * i / n * 2 * math.pi), z) for i in range(n)]

    def cyl(self, a, b, r, mat, seg=20, caps=(True, True), r1=None, inside=False):
        """A cylinder between hull points a and b (radius r at a, r1 at b)."""
        r1 = r if r1 is None else r1
        ax = P.norm(P.sub(b, a))
        u, v = basis(ax)
        ring = lambda c, rr: [P.add(c, P.add(P.mul(u, rr * math.cos(i / seg * 2 * math.pi)), P.mul(v, rr * math.sin(i / seg * 2 * math.pi)))) for i in range(seg + 1)]
        ra, rb = ring(a, r), ring(b, r1)
        for i in range(seg):
            q = [ra[i], ra[i + 1], rb[i + 1], rb[i]]
            mid = P.lerp(a, b, 0.5)
            if inside:
                self.poly(q, mat, toward=mid)
            else:
                c = tuple(sum(p[k] for p in q) / 4 for k in range(3))
                self.poly(q, mat, toward=P.add(c, P.sub(c, mid)))
        if caps[0]:
            self.poly(ra[:-1], mat, n=P.mul(ax, -1))
        if caps[1]:
            self.poly(rb[:-1], mat, n=ax)

    def make(self, parent=None):
        bm = bmesh.new()
        vs = [bm.verts.new(p) for p in self.V]
        mats = []
        for idx, m in self.F:
            if m not in mats:
                mats.append(m)
            try:
                f = bm.faces.new([vs[i] for i in idx])
                f.material_index = mats.index(m)
            except ValueError:
                pass
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=2e-5)
        bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-6)
        bm.normal_update()
        if self.max_edge:
            groups = {}
            for e in bm.edges:
                L = e.calc_length()
                if L > self.max_edge:
                    groups.setdefault(int(math.ceil(L / self.max_edge)) - 1, []).append(e)
            for cuts, es in groups.items():
                es = [e for e in es if e.is_valid]
                if es:
                    bmesh.ops.subdivide_edges(bm, edges=es, cuts=cuts, use_grid_fill=True)
            bm.normal_update()
        lim = math.radians(self.angle)
        for e in bm.edges:
            e.smooth = not (len(e.link_faces) != 2 or e.calc_face_angle(0) > lim)
        for f in bm.faces:
            f.smooth = True
        me = bpy.data.meshes.new(self.name)
        bm.to_mesh(me)
        bm.free()
        for m in mats:
            me.materials.append(material(m))
        ob = bpy.data.objects.new(self.name, me)
        bpy.context.scene.collection.objects.link(ob)
        if parent:
            ob.parent = parent
        if self.bevel:
            b = ob.modifiers.new('bevel', 'BEVEL')
            b.width, b.segments, b.limit_method, b.angle_limit = self.bevel, self.seg, 'ANGLE', lim
            b.harden_normals = True
            b.use_clamp_overlap = True
            b.loop_slide = True
        w = ob.modifiers.new('wn', 'WEIGHTED_NORMAL')
        w.keep_sharp = True
        w.weight = 50
        dg = bpy.context.evaluated_depsgraph_get()
        ev = ob.evaluated_get(dg)
        me2 = bpy.data.meshes.new_from_object(ev)
        ob.modifiers.clear()
        old = ob.data
        ob.data = me2
        bpy.data.meshes.remove(old)
        box_uv(me2)
        return ob


def box_uv(me):
    """Metric box-projected UVs in the hull frame (metres). glTF flips v, the engine shader undoes it."""
    uv = me.uv_layers.new(name='UVMap')
    for poly in me.polygons:
        n = unH(poly.normal)
        a = [abs(c) for c in n]
        ax = a.index(max(a))
        for li in poly.loop_indices:
            p = unH(me.vertices[me.loops[li].vertex_index].co)
            uv.data[li].uv = (p[2], p[1]) if ax == 0 else (p[0], p[2]) if ax == 1 else (p[0], p[1])


def clip3(poly, n, d, keep_le=True):
    """Sutherland-Hodgman of a 3D polygon by the plane n.p = d, keeping n.p <= d (or >=)."""
    s = 1 if keep_le else -1
    f = lambda p: s * (d - P.dot(n, p))
    out = []
    for i in range(len(poly)):
        p, q = poly[i], poly[(i + 1) % len(poly)]
        fp, fq = f(p), f(q)
        if fp >= 0:
            out.append(p)
        if (fp >= 0) != (fq >= 0):
            t = fp / (fp - fq)
            out.append(P.lerp(p, q, t))
    return out


def plane_poly(n, d, others):
    """The face of a convex region on plane (n, d): a big square clipped by the other planes (n.p <= d)."""
    u, v = basis(n)
    c = P.mul(n, d)
    poly = [P.add(c, P.add(P.mul(u, a), P.mul(v, b))) for a, b in ((-30, -30), (30, -30), (30, 30), (-30, 30))]
    for o in others:
        poly = clip3(poly, o['n'], o['d'])
        if len(poly) < 3:
            return []
    return poly
