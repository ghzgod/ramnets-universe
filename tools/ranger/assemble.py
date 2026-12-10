"""Builds ranger_baked.blend: the unwrapped hull wearing the packed JPEG atlas as one PBR material (for renders and export).
  blender -b -t 32 -P tools/ranger/assemble.py -- UNWRAPPED.blend TEXDIR OUT.blend        (TEXDIR has ranger_base.jpg ranger_normal.jpg ranger_orm.jpg)"""
import os
import sys

import bpy

SRC, TEX, OUT = sys.argv[sys.argv.index('--') + 1:][:3]
bpy.ops.wm.open_mainfile(filepath=SRC)
E_ = bpy.data.objects['ranger_ext']
m = bpy.data.materials.new('ranger_ext')
m.use_nodes = True
T = m.node_tree
b = T.nodes['Principled BSDF']
uv = T.nodes.new('ShaderNodeUVMap')
uv.uv_map = 'ATLAS'


def img(name, cs):
    n = T.nodes.new('ShaderNodeTexImage')
    n.image = bpy.data.images.load(os.path.join(TEX, name))
    n.image.colorspace_settings.name = cs
    n.interpolation = 'Cubic'
    T.links.new(uv.outputs[0], n.inputs['Vector'])
    return n


base = img('ranger_base.jpg', 'sRGB')
orm = img('ranger_orm.jpg', 'Non-Color')
nrm = img('ranger_normal.jpg', 'Non-Color')
sp = T.nodes.new('ShaderNodeSeparateColor')
T.links.new(orm.outputs['Color'], sp.inputs['Color'])
nm = T.nodes.new('ShaderNodeNormalMap')
nm.uv_map = 'ATLAS'
T.links.new(nrm.outputs['Color'], nm.inputs['Color'])
T.links.new(base.outputs['Color'], b.inputs['Base Color'])
T.links.new(sp.outputs['Green'], b.inputs['Roughness'])
T.links.new(sp.outputs['Blue'], b.inputs['Metallic'])
T.links.new(nm.outputs['Normal'], b.inputs['Normal'])
E_.data.materials.clear()
E_.data.materials.append(m)
for p in E_.data.polygons:
    p.material_index = 0
bpy.ops.wm.save_as_mainfile(filepath=OUT)
