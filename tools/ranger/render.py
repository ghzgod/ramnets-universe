"""Cycles renders of the Ranger exterior from cameras matched to the reference photos.
  blender -b -t 32 -P tools/ranger/render.py -- BLEND OUTDIR [views comma list] [samples] [scale]
BLEND is ranger_geo.blend (procedural materials) or ranger_baked.blend (the baked atlas). Frame: x starboard, y forward (nose +7), z up."""
import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

a = sys.argv[sys.argv.index('--') + 1:]
BLEND, OUT = a[0], a[1]
VIEWS = a[2].split(',') if len(a) > 2 and a[2] != 'all' else None
SAMPLES = int(a[3]) if len(a) > 3 else 96
SCALE = float(a[4]) if len(a) > 4 else 1.5
os.makedirs(OUT, exist_ok=True)

# name: (ref size, mode, position, target, focal mm / ortho width m, roll rad)
CAMS = {
    'top':     dict(size=(1200, 675), ortho=14.76, pos=(0.0, -0.06, 20.0), up=(1, 0, 0), fwd=(0, 0, -1), look=None),
    'side':    dict(size=(800, 499), f=22, pos=(10.6, 1.2, 0.6), look=(-1.0, 1.0, 1.2)),
    'front':   dict(size=(800, 532), f=26, pos=(-0.35, 13.3, 0.30), look=(-0.3, 6.0, 1.05)),
    'rear':    dict(size=(800, 532), f=22, pos=(0.0, -9.6, 1.45), look=(0.0, 0.0, 1.35)),
    'threeq':  dict(size=(800, 532), f=32, pos=(10.5, 14.0, 1.7), look=(-1.5, 3.2, 1.0)),
    'under':   dict(size=(800, 532), f=30, pos=(5.2, 0.9, -0.88), look=(1.0, -2.1, -0.35)),
}
if os.environ.get('CAMS_JSON'):
    import json
    for k, v in json.load(open(os.environ['CAMS_JSON'])).items():
        CAMS[k].update(v)

bpy.ops.wm.open_mainfile(filepath=BLEND)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'
sc.cycles.device = 'CPU'
sc.cycles.samples = SAMPLES
sc.cycles.use_denoising = True
sc.cycles.denoiser = 'OPENIMAGEDENOISE'
sc.cycles.max_bounces = 6
sc.view_settings.view_transform = 'Standard'
sc.render.image_settings.file_format = 'PNG'
sc.render.threads_mode = 'FIXED'
sc.render.threads = 32

# tent: pale ambient dome, overhead flood lamps, black carpet 1.0 m under the belly
w = bpy.data.worlds.new('tent')
w.use_nodes = True
bg = w.node_tree.nodes['Background']
bg.inputs['Color'].default_value = (0.62, 0.64, 0.6, 1)
bg.inputs['Strength'].default_value = 0.4
sc.world = w
for i, (x, y, z, p) in enumerate(((-3, 3, 6.0, 450), (3, -4, 6.0, 350), (-1, 9, 5.5, 300), (6, 6, 5.0, 250))):
    l = bpy.data.lights.new('flood%d' % i, 'AREA')
    l.energy, l.size = p * 0.35, 3.0  # key light down 1.5 stops
    o = bpy.data.objects.new('flood%d' % i, l)
    sc.collection.objects.link(o)
    o.location = (x, y, z)
    o.rotation_euler = (Vector((0, 0, 0)) - Vector((x, y, z))).to_track_quat('-Z', 'Y').to_euler()
fl_ = bpy.data.lights.new('carpet_bounce', 'AREA')
fl_.energy, fl_.size = 260, 9.0  # light bounced off the pale tent floor under the belly
fo = bpy.data.objects.new('carpet_bounce', fl_)
sc.collection.objects.link(fo)
fo.location = (0, 0, -1.0)
fo.rotation_euler = (math.pi, 0, 0)
gm = bpy.data.materials.new('carpet')
gm.diffuse_color = (0.01, 0.01, 0.012, 1)
gm.use_nodes = True
gm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.012, 0.012, 0.013, 1)
gm.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.95
bpy.ops.mesh.primitive_plane_add(size=80, location=(0, 0, -1.1))
gr = bpy.context.active_object
gr.data.materials.append(gm)
gr.visible_camera = True


def aim(cam, pos, look, up=(0, 0, 1)):
    d = (Vector(look) - Vector(pos)).normalized()
    cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()


for name, c in CAMS.items():
    if VIEWS and name not in VIEWS:
        continue
    cd = bpy.data.cameras.new(name)
    cam = bpy.data.objects.new(name, cd)
    sc.collection.objects.link(cam)
    sc.camera = cam
    cam.location = c['pos']
    W_, H_ = c['size']
    sc.render.resolution_x, sc.render.resolution_y = int(W_ * SCALE), int(H_ * SCALE)
    sc.render.resolution_percentage = 100
    cd.sensor_width = 36.0
    if 'ortho' in c:
        cd.type = 'ORTHO'
        cd.ortho_scale = c['ortho']
        R = Vector((0, -1, 0))
        Up = Vector(c['up'])
        back = Vector((0, 0, 1))
        cam.rotation_euler = Matrix((R, Up, back)).transposed().to_euler()
    else:
        cd.lens = c['f']
        aim(cam, c['pos'], c['look'])
    sc.render.filepath = os.path.join(OUT, name + '.png')
    bpy.ops.render.render(write_still=True)
    print('RENDERED', name)
    sc.camera = None
    bpy.data.objects.remove(cam)
