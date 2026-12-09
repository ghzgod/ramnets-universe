"""The survey craft, modelled and exported: blender -b -t 2 --python tools/ship/build_ship.py -- OUT.glb
One scene, one hierarchy (root `craft`: exterior meshes, `interior` meshes); hull frame, glTF identity.
Textures are attached afterwards by pack_glb.py (atlas.py and interior_atlas.py make them)."""
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import exterior  # noqa: E402
import mb  # noqa: E402

out = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else '/tmp/ru_ship/craft_raw.glb'
only = os.environ.get('SHIP_PARTS', 'all')

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.unit_settings.scale_length = 1.0
root = bpy.data.objects.new('craft', None)
bpy.context.scene.collection.objects.link(root)
objs = exterior.build(root)
if only in ('all', 'int'):
    import interior
    objs += interior.build(root)
tris = 0
for o in objs:
    o.data.calc_loop_triangles()
    tris += len(o.data.loop_triangles)
print('SHIP tris', tris, [(o.name, len(o.data.polygons)) for o in objs])

bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_yup=True, export_apply=False, export_image_format='NONE',
                          export_materials='EXPORT', export_normals=True, export_texcoords=True, export_cameras=False, export_lights=False,
                          export_attributes=True, export_vertex_color='ACTIVE', export_extras=False)
print('SHIP wrote', out)
