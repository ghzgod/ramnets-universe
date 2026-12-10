"""Builds the whole Ranger craft and exports the raw GLB (textures are attached by pack.py).
  blender -b -t 32 -P tools/ranger/build.py -- UNWRAPPED.blend OUT_RAW.glb
UNWRAPPED.blend comes from bake.py (`ranger_ext` with the ATLAS UV, `ranger_glass`, `ranger_cabin` the hull's inner skin). This script
adds the interior of tools/ranger/interior.py, gives the cabin shell its materials, bakes the cabin irradiance (lamp light with shadows
times ambient occlusion) into vertex colour, and exports: material `ranger` (baked hull atlas), `glass`, and the `i_*` cabin materials."""
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Vector as V
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import interior  # noqa: E402
import params as P  # noqa: E402

a = sys.argv[sys.argv.index('--') + 1:]
SRC, OUT = a[0], a[1]
bpy.ops.wm.open_mainfile(filepath=SRC)
sc = bpy.context.scene
ext, glass, cabin = bpy.data.objects['ranger_ext'], bpy.data.objects['ranger_glass'], bpy.data.objects['ranger_cabin']


def plain(name, color=(0.5, 0.5, 0.5, 1.0)):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.diffuse_color = color
    return m


def single(ob, mat, keep_uv):
    me = ob.data
    for n in [u.name for u in me.uv_layers if u.name != keep_uv]:
        me.uv_layers.remove(me.uv_layers[n])
    me.materials.clear()
    me.materials.append(mat)
    for p in me.polygons:
        p.material_index = 0


single(ext, plain('ranger'), 'ATLAS')
single(glass, plain('glass', (0.02, 0.04, 0.06, 0.5)), 'MUV')


def box_uv(me, uvname='UVMap'):
    uv = me.uv_layers.get(uvname) or me.uv_layers.new(name=uvname)
    for poly in me.polygons:
        n = poly.normal
        ax = [abs(n.x), abs(n.y), abs(n.z)].index(max(abs(n.x), abs(n.y), abs(n.z)))
        for li in poly.loop_indices:
            p = me.vertices[me.loops[li].vertex_index].co
            uv.data[li].uv = (p.y, p.z) if ax == 0 else (p.x, p.z) if ax == 1 else (p.x, p.y)


def subdivide(bm, longest):
    for _ in range(6):
        es = [e for e in bm.edges if e.calc_length() > longest]
        if not es:
            break
        bmesh.ops.subdivide_edges(bm, edges=es, cuts=1, use_grid_fill=True)


# the hull's inner skin: cabin materials by orientation, long faces cut so the vertex lighting has resolution
bm = bmesh.new()
bm.from_mesh(cabin.data)
subdivide(bm, 0.2)
bm.to_mesh(cabin.data)
bm.free()
cabin.data.materials.clear()
shell_mats = ['i_ceiling', 'i_wall_panel', 'i_wall_panel_b', 'i_floor_plate', 'i_wall_upper', 'i_quilt_a', 'i_quilt_b']
for n in shell_mats:
    cabin.data.materials.append(plain(n))
cabin.data.update()
for p in cabin.data.polygons:
    n = p.normal
    if n.z < -0.3:  # the vault: padded quilted panels, the flat metal ceiling only along the centre line
        k = 0 if abs(p.center.x) < 0.1 else (5 if int((p.center.y + 20) / 0.5) % 2 else 6)
    elif n.z > 0.8:
        k = 3
    elif abs(n.y) > 0.9:
        k = 1
    else:  # the side walls: quilted too, in two alternating weaves
        k = 5 if int((p.center.y + 20) / 0.5) % 2 else 6
    p.material_index = k
# consistent texel density: the loft's own metric UV ( metres along the hull, metres of arc round the section ) on the vault and walls,
# box projection only on the floor and the cut faces that have no loft UV
had = cabin.data.uv_layers.get('MUV')
saved = {}
if had:
    for p in cabin.data.polygons:
        saved[p.index] = [tuple(had.data[li].uv) for li in p.loop_indices]
for n in [u.name for u in cabin.data.uv_layers]:
    cabin.data.uv_layers.remove(cabin.data.uv_layers[n])
box_uv(cabin.data)
if saved:
    uvn = cabin.data.uv_layers['UVMap']
    for p in cabin.data.polygons:
        if p.index in saved and p.material_index != 3 and any(abs(c) > 1e-6 for uv in saved[p.index] for c in uv):
            for li, uv in zip(p.loop_indices, saved[p.index]):
                uvn.data[li].uv = uv
cabin.name = 'int_shell'

# the furniture and hardware
ib = interior.build()
objs = [cabin]
mat_objs = {}
for name in ib.mats:
    mat_objs[name] = plain(name)
for grp, bm in ib.bm.items():
    subdivide(bm, 0.2)  # the vertex-baked light needs a vertex every 0.2 m or one dark corner smears across a whole quad
    me = bpy.data.meshes.new(grp)
    bm.to_mesh(me)
    bm.free()
    for name in ib.mats:
        me.materials.append(mat_objs[name])
    box_uv(me)
    ob = bpy.data.objects.new(grp, me)
    sc.collection.objects.link(ob)
    objs.append(ob)

# --- cabin irradiance into vertex colour
dg = bpy.context.evaluated_depsgraph_get()
verts, tris = [], []
for ob in objs:
    me = ob.data
    base = len(verts)
    verts += [v.co.copy() for v in me.vertices]
    me.calc_loop_triangles()
    tris += [tuple(base + i for i in t.vertices) for t in me.loop_triangles]
bvh = BVHTree.FromPolygons(verts, tris)
lights = [(V((L['a'][0], -L['a'][2], L['a'][1])), V((L['b'][0], -L['b'][2], L['b'][1])), V(L['col']), L['k'], L.get('glow', False)) for L in P.CABIN_LIGHTS]
rng = random.Random(3)
dirs = []
for _ in range(14):
    while True:
        d = V((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-1, 1)))
        if 0.1 < d.length <= 1:
            dirs.append(d.normalized())
            break


def irradiance(p, n):
    """the baked light at p, averaged over four jittered points within 5 cm so it stays smooth"""
    t = n.cross(V((0.3, 0.8, 0.5)) if abs(n.z) < 0.9 else V((1, 0, 0))).normalized()
    b = n.cross(t)
    acc = V((0, 0, 0))
    for k, (j1, j2) in enumerate(((0, 0), (0.05, 0), (-0.025, 0.043), (-0.025, -0.043))):
        acc += irradiance_at(p + t * j1 + b * j2, n)
    return acc / 4


def irradiance_at(p, n):
    t = n.cross(V((0.3, 0.8, 0.5)) if abs(n.z) < 0.9 else V((1, 0, 0))).normalized()
    b = n.cross(t)
    hit = 0
    for d in dirs:
        w = t * d.x + b * d.y + n * abs(d.z)
        if bvh.ray_cast(p + n * 0.01, w, 0.7)[0] is not None:
            hit += 1
    ao = 1.0 - 0.15 * hit / len(dirs)
    acc = V((0, 0, 0))
    for a_, b_, col, k, glow in lights:
        ab = b_ - a_
        tt = max(0.0, min(1.0, (p - a_).dot(ab) / max(ab.dot(ab), 1e-4)))
        c = a_ + ab * tt
        d = c - p
        l2 = d.length_squared
        Ld = d / math.sqrt(l2 + 1e-4)
        lam = max(n.dot(Ld), 0.0) * 0.85 + 0.15 * (n.dot(Ld) * 0.5 + 0.5)
        if lam <= 0.02:
            continue
        att = k * 0.8 / (1.0 + l2 * (0.8 if glow else 1.6))
        if att < 0.02:
            continue
        if bvh.ray_cast(p + n * 0.01, Ld, max(math.sqrt(l2) - 0.05, 0.01))[0] is not None:
            att *= 0.6
        acc += col * (att * lam)
    ir = V((0.3, 0.29, 0.27)) * max(ao, 0.7) + acc * 0.5 * (0.35 + 0.65 * ao)
    return ir / 2.6


for ob in objs:
    me = ob.data
    ca = me.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
    vn = [V((0, 0, 0)) for _ in me.vertices]
    for p in me.polygons:
        for vi in p.vertices:
            vn[vi] += p.normal
    for v in me.vertices:
        n = vn[v.index]
        n = n.normalized() if n.length > 1e-6 else V((0, 0, 1))
        c = irradiance(v.co, n)
        ca.data[v.index].color = (min(c.x, 1.0), min(c.y, 1.0), min(c.z, 1.0), 1.0)
    me.color_attributes.active_color = ca
    me.color_attributes.render_color_index = me.color_attributes.find('Col')

tri_total = 0
for ob in [ext, glass] + objs:
    ob.data.calc_loop_triangles()
    tri_total += len(ob.data.loop_triangles)
print('RANGER_BUILD tris', tri_total, {ob.name: len(ob.data.loop_triangles) for ob in [ext, glass] + objs})
for ob in list(bpy.data.objects):
    if ob.type != 'MESH':
        bpy.data.objects.remove(ob)
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_yup=True, export_apply=False, export_image_format='NONE',
                          export_materials='EXPORT', export_normals=True, export_texcoords=True, export_cameras=False, export_lights=False,
                          export_attributes=True, export_vertex_color='ACTIVE', export_extras=False)
print('RANGER_BUILD wrote', OUT)
