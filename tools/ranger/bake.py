"""Bakes the procedural Ranger materials into one 4096 atlas (Cycles CPU).
  blender -b -t 32 -P tools/ranger/bake.py -- IN.blend OUTDIR [res=4096] [normal_samples=16] [ao_samples=32]
Writes OUTDIR/bc.png rough.png metal.png normal.png ao.png and OUTDIR/ranger_unwrapped.blend (joined `ranger_ext` with UV `ATLAS`,
`ranger_glass`, `ranger_cabin`). Pack to JPEG with tools/ranger/pack_tex.py."""
import math
import os
import sys
import time

import bpy

a = sys.argv[sys.argv.index('--') + 1:]
SRC, OUT = a[0], a[1]
RES = int(a[2]) if len(a) > 2 else 4096
NS = int(a[3]) if len(a) > 3 else 16
AOS = int(a[4]) if len(a) > 4 else 32
os.makedirs(OUT, exist_ok=True)
bpy.ops.wm.open_mainfile(filepath=SRC)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'
sc.cycles.device = 'CPU'
sc.render.threads_mode = 'FIXED'
sc.render.threads = 32
sc.render.bake.margin = 12
sc.render.bake.margin_type = 'EXTEND'
t0 = time.time()


def log(*x):
    print('BAKE %6.0fs' % (time.time() - t0), *x, flush=True)


def sel(obs, act):
    for o in bpy.data.objects:
        o.select_set(False)
    for o in obs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = act


objs = [o for o in sc.objects if o.type == 'MESH']
glass = [o for o in objs if o.name.startswith('ranger_glass')]
ext = [o for o in objs if o not in glass]
sel(glass, glass[0])
with bpy.context.temp_override(active_object=glass[0], selected_editable_objects=glass, selected_objects=glass):
    bpy.ops.object.join()
glass[0].name = 'ranger_glass'
sel(ext, ext[0])
with bpy.context.temp_override(active_object=ext[0], selected_editable_objects=ext, selected_objects=ext):
    bpy.ops.object.join()
E_ = ext[0]
E_.name = 'ranger_ext'

# cabin shell (the void faces) leaves the bake mesh
sel([E_], E_)
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='DESELECT')
E_.active_material_index = [m.name for m in E_.data.materials].index('shell_in')
bpy.ops.object.material_slot_select()
bpy.ops.mesh.separate(type='SELECTED')
bpy.ops.object.mode_set(mode='OBJECT')
cabin = [o for o in bpy.context.selected_objects if o != E_][0] if len([o for o in bpy.context.selected_objects if o != E_]) else None
for o in bpy.data.objects:
    if o.type == 'MESH' and o not in (E_, glass[0]):
        o.name = 'ranger_cabin'
        cabin = o

# drop slots that no face uses
used = {p.material_index for p in E_.data.polygons}
log('materials in use', [E_.data.materials[i].name for i in sorted(used)])

# unwrap into one atlas
sel([E_], E_)
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
uvl = E_.data.uv_layers.new(name='ATLAS')
E_.data.uv_layers.active = uvl
uvl.active_render = True
bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.0, area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
bpy.ops.uv.average_islands_scale()
bpy.ops.uv.pack_islands(rotate=True, margin=0.0012)
bpy.ops.object.mode_set(mode='OBJECT')
# texel density report
area3, area2 = 0.0, 0.0
uvd = E_.data.uv_layers['ATLAS'].data
for p in E_.data.polygons:
    area3 += p.area
    pts = [uvd[i].uv for i in p.loop_indices]
    s = 0.0
    for i in range(len(pts)):
        j = (i + 1) % len(pts)
        s += pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1]
    area2 += abs(s) / 2
log('3D area m2', round(area3, 1), 'uv fill', round(area2, 3), 'texels/m', round(math.sqrt(area2 * RES * RES / area3), 1), 'mm/texel', round(1000 / math.sqrt(area2 * RES * RES / area3), 2))

# bake targets
imgs = {}
for k, cs in (('bc', 'sRGB'), ('rough', 'Non-Color'), ('metal', 'Non-Color'), ('normal', 'Non-Color'), ('ao', 'Non-Color')):
    im = bpy.data.images.new('rg_' + k, RES, RES, alpha=False, float_buffer=False)
    im.colorspace_settings.name = cs
    if k == 'normal':
        im.generated_color = (0.5, 0.5, 1.0, 1.0)
    imgs[k] = im
mats = [m for m in E_.data.materials if m and 'probe' not in m.name and m.use_nodes and any(n.name == 'probe_bc' for n in m.node_tree.nodes)]
nodes = {}
for m in mats:
    n = m.node_tree.nodes.new('ShaderNodeTexImage')
    n.name = 'bake_target'
    nodes[m.name] = n


def target(img):
    for m in mats:
        n = nodes[m.name]
        n.image = img
        m.node_tree.nodes.active = n
        n.select = True


def route(tag):
    for m in mats:
        T = m.node_tree
        out = [n for n in T.nodes if n.type == 'OUTPUT_MATERIAL'][0]
        if tag == 'bsdf':
            src = [n for n in T.nodes if n.type == 'BSDF_PRINCIPLED'][0].outputs['BSDF']
        else:
            src = T.nodes['probe_' + tag].outputs['Emission']
        T.links.new(src, out.inputs['Surface'])


def save(k):
    im = imgs[k]
    im.filepath_raw = os.path.join(OUT, k + '.png')
    im.file_format = 'PNG'
    im.save()
    log('saved', k)


sel([E_], E_)
for k, samples in (('bc', 6), ('rough', 4), ('metal', 4)):
    sc.cycles.samples = samples
    route(k)
    target(imgs[k])
    bpy.ops.object.bake(type='EMIT')
    save(k)
route('bsdf')
sc.cycles.samples = NS
target(imgs['normal'])
sc.render.bake.normal_space = 'TANGENT'
bpy.ops.object.bake(type='NORMAL')
save('normal')
sc.cycles.samples = AOS
sc.world = bpy.data.worlds.new('aoworld') if sc.world is None else sc.world
sc.world.light_settings.distance = 0.9
target(imgs['ao'])
bpy.ops.object.bake(type='AO')
save('ao')
for m in mats:
    m.node_tree.nodes.remove(nodes[m.name])
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, 'ranger_unwrapped.blend'))
log('done')
