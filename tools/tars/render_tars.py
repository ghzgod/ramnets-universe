"""Render front / three-quarter / side views of the exported GLB (Cycles CPU).
blender -b -t 32 -P render_tars.py -- /config/tars/out/tars.glb /config/tars/out/render
"""
import bpy, sys, os, math
from mathutils import Vector
glb, outdir = sys.argv[sys.argv.index("--") + 1:][:2]
os.makedirs(outdir, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=glb)
sc = bpy.context.scene
sc.render.engine = "CYCLES"; sc.cycles.device = "CPU"; sc.cycles.samples = 96
sc.cycles.use_denoising = True
sc.render.threads_mode = "FIXED"; sc.render.threads = 32
sc.render.resolution_x, sc.render.resolution_y = 800, 1200
sc.view_settings.view_transform = "AgX"
# gradient studio world with a dim room feel
w = bpy.data.worlds.new("w"); sc.world = w; w.use_nodes = True
bg = w.node_tree.nodes["Background"]; bg.inputs[0].default_value = (0.03, 0.035, 0.045, 1); bg.inputs[1].default_value = 1.0
# floor
bpy.ops.mesh.primitive_plane_add(size=12); fl = bpy.context.object
fm = bpy.data.materials.new("floor"); fm.use_nodes = True
fp = fm.node_tree.nodes["Principled BSDF"]; fp.inputs["Base Color"].default_value = (0.04, 0.04, 0.045, 1); fp.inputs["Roughness"].default_value = 0.35
fl.data.materials.append(fm)
def area(loc, energy, size, color=(1, 1, 1)):
    bpy.ops.object.light_add(type="AREA", location=loc)
    l = bpy.context.object; l.data.energy = energy; l.data.size = size; l.data.color = color
    d = Vector((0, 0, 0.9)) - Vector(loc)
    l.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
area((-2.5, 3.5, 3.0), 500, 3.0, (1.0, 0.95, 0.9))
area((3.0, 2.5, 1.2), 250, 2.0, (0.75, 0.85, 1.0))
area((0.0, -3.0, 3.0), 200, 3.0)
area((0.5, 4.5, 2.6), 30, 2.0, (1.0, 0.97, 0.92))   # big front softbox so polished steel has something to reflect
area((-3.5, 2.0, 1.4), 60, 1.5, (0.85, 0.9, 1.0))
bpy.ops.object.camera_add(); cam = bpy.context.object; sc.camera = cam
cam.data.lens = 60
def shoot(name, loc, target):
    cam.location = loc
    cam.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    sc.render.filepath = os.path.join(outdir, name + ".png")
    bpy.ops.render.render(write_still=True)
# glTF import converts to Blender Z-up: TARS front faces +Y here
shoot("front", (0, 5.6, 0.95), (0, 0, 0.92))
shoot("threequarter", (3.2, 4.2, 1.15), (0, 0, 0.9))
shoot("side", (5.6, 0.0, 0.95), (0, 0, 0.9))
