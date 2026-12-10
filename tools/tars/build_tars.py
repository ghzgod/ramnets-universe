"""Build TARS (four monolith segments) in Blender, bake brushed-aluminium maps, export GLB.

Run in the blender container:
  blender -b -t 32 -P build_tars.py -- /config/tars/out
Contract: metres, +Y up (glTF), TARS faces -Z, origin at floor centre, root node "tars".
Blender space here: +Y is the front of TARS, +Z up (the exporter converts to glTF Y-up).
"""
import bpy, bmesh, math, sys, os
import numpy as np
from mathutils import Matrix, Vector

OUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "/config/tars/out"
os.makedirs(OUT, exist_ok=True)
TEX = 2048

W, D, GAP = 0.218, 0.23, 0.0125    # four equal bars: 0.91 m wide x 0.23 m deep x 1.83 m high (1:4:8), thin dark seams
PITCH = W + GAP
HEIGHTS = [1.83, 1.83, 1.83, 1.83]  # all four bars the same height: one flat monolith at rest
SPLIT, SGAP = 0.45, 0.008           # horizontal seam position (fraction) and width
BEV = 0.004                         # chamfer
GW, GD = 0.004, 0.004
CX = [(1.5 - i) * PITCH for i in range(4)]  # segment 0 = +X = player's left when facing TARS

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene

# ---------------------------------------------------------------- geometry
def add_box(bm, x0, x1, y0, y1, z0, z1, mat):
    r = bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Translation(
        ((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)) @ Matrix.Diagonal(
        (x1 - x0, y1 - y0, z1 - z0, 1.0)))
    for v in r["verts"]:
        for f in v.link_faces:
            f.material_index = mat

def add_cyl(bm, center, radius, depth, axis, segs, mat):
    rot = Matrix.Identity(4)
    if axis == "y":
        rot = Matrix.Rotation(math.radians(-90), 4, "X")
    elif axis == "x":
        rot = Matrix.Rotation(math.radians(90), 4, "Y")
    r = bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs,
                              radius1=radius, radius2=radius, depth=depth,
                              matrix=Matrix.Translation(center) @ rot)
    for v in r["verts"]:
        for f in v.link_faces:
            f.material_index = mat

def front_faces(bm):
    return [f for f in bm.faces if f.normal.y > 0.99 and abs(f.calc_center_median().y - D / 2) < 1e-4]

def make_block(cx, z0, z1, grooves):
    bm = bmesh.new()
    add_box(bm, cx - W / 2, cx + W / 2, -D / 2, D / 2, z0, z1, 0)
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=BEV, offset_type="OFFSET",
                    segments=1, affect="EDGES")
    bm.normal_update()
    for gx in grooves:
        for sx in (gx - GW / 2, gx + GW / 2):
            ff = front_faces(bm)
            geom = list(ff) + list({e for f in ff for e in f.edges}) + list({v for f in ff for v in f.verts})
            bmesh.ops.bisect_plane(bm, geom=geom, dist=1e-5, plane_co=(sx, 0, 0), plane_no=(1, 0, 0))
        bm.normal_update()
    strips = [f for f in front_faces(bm) if any(abs(f.calc_center_median().x - gx) < GW / 2 for gx in grooves)]
    if strips:
        res = bmesh.ops.extrude_discrete_faces(bm, faces=strips)
        nf = res["faces"]
        vs = {v for f in nf for v in f.verts}
        bmesh.ops.translate(bm, vec=(0, -GD, 0), verts=list(vs))
        for f in nf:
            f.material_index = 1
            for e in f.edges:
                for lf in e.link_faces:
                    lf.material_index = 1
    bm.normal_update()
    return bm

blocks = {}   # name -> bmesh
zsplit = []
for i in range(4):
    h = HEIGHTS[i]
    zs = h * SPLIT
    zsplit.append(zs)
    grooves = []  # no vertical grooves: the face is plain brushed metal
    blocks[f"tars_s{i}_bot"] = make_block(CX[i], 0.0, zs - SGAP / 2, grooves)
    blocks[f"tars_s{i}_top"] = make_block(CX[i], zs + SGAP / 2, h, grooves)

# split-gap core and bracket per segment (articulation between top and bottom block)
for i in range(4):
    bm = blocks[f"tars_s{i}_bot"]
    zs = zsplit[i]
    add_box(bm, CX[i] - W / 2 + 0.012, CX[i] + W / 2 - 0.012, -D / 2 + 0.025, D / 2 - 0.025,
            zs - SGAP / 2 - 0.0005, zs + SGAP / 2 + 0.0005, 1)

# dark web filling each vertical seam (recessed, so the seam reads as a thin dark line), per block so it follows the hinge
for i in range(3):
    for part in ("bot", "top"):
        bm = blocks[f"tars_s{i}_{part}"]
        zlo = 0.0 if part == "bot" else zsplit[i] + SGAP / 2
        zhi = zsplit[i] - SGAP / 2 if part == "bot" else HEIGHTS[i]
        add_box(bm, CX[i] - PITCH + W / 2 - 0.001, CX[i] - W / 2 + 0.001, -D / 2 + 0.03, D / 2 - 0.012, zlo + 0.004, zhi - 0.004, 1)

# display bezel on the upper front of the two inner segments
H1 = HEIGHTS[1]
DX0, DX1 = -0.15, 0.15  # the dark window high on the two inner bars, 0.3 x 0.1 m
DZ0, DZ1 = 1.67, 1.77
FB, FH = 0.004, 0.002
YF = D / 2
def frame_piece(x0, x1, z0, z1):
    name = "tars_s2_top" if (x0 + x1) / 2 < 0 else "tars_s1_top"
    add_box(blocks[name], x0, x1, YF - 0.001, YF + FH, z0, z1, 1)
frame_piece(DX0 - FB, DX0, DZ0 - FB, DZ1 + FB)
frame_piece(DX1, DX1 + FB, DZ0 - FB, DZ1 + FB)
frame_piece(DX0 - FB, 0, DZ1, DZ1 + FB); frame_piece(0, DX1 + FB, DZ1, DZ1 + FB)
frame_piece(DX0 - FB, 0, DZ0 - FB, DZ0); frame_piece(0, DX1 + FB, DZ0 - FB, DZ0)

# ---------------------------------------------------------------- UV atlas (metal faces only)
for bm in blocks.values():
    bm.normal_update()
    bm.loops.layers.uv.new("UVMap")

def proj(co, axis):
    return (co.y, co.z) if axis == 0 else (co.x, co.z) if axis == 1 else (co.x, co.y)

groups = []   # (bm, axis, sign, faces, minx, miny, w, h)
PAD = 0.008
for name, bm in blocks.items():
    d = {}
    for f in bm.faces:
        if f.material_index != 0:
            continue
        n = f.normal
        a = max(range(3), key=lambda k: abs(n[k]))
        d.setdefault((a, n[a] > 0), []).append(f)
    for (a, s), fs in d.items():
        pts = [proj(v.co, a) for f in fs for v in f.verts]
        mnx, mny = min(p[0] for p in pts), min(p[1] for p in pts)
        mxx, mxy = max(p[0] for p in pts), max(p[1] for p in pts)
        groups.append([bm, a, fs, mnx, mny, mxx - mnx + 2 * PAD, mxy - mny + 2 * PAD])
order = sorted(groups, key=lambda g: -g[6])
placed = None
Wm = 0.8
while placed is None:
    x = y = shelf = 0.0
    pos = {}
    for g in order:
        if x + g[5] > Wm:
            x = 0.0; y += shelf; shelf = 0.0
        pos[id(g)] = (x, y)
        x += g[5]; shelf = max(shelf, g[6])
    if y + shelf <= Wm:
        placed = pos
        used = max(Wm, y + shelf)
    else:
        Wm += 0.02
S = 0.96 / Wm
print("atlas span m", Wm, "px per m", TEX * S)
for g in groups:
    bm, a, fs, mnx, mny, _, _ = g
    ox, oy = placed[id(g)]
    uvl = bm.loops.layers.uv["UVMap"]
    for f in fs:
        for l in f.loops:
            px, py = proj(l.vert.co, a)
            l[uvl].uv = (0.02 + (ox + PAD + px - mnx) * S, 0.02 + (oy + PAD + py - mny) * S)
for bm in blocks.values():
    uvl = bm.loops.layers.uv["UVMap"]
    for f in bm.faces:
        if f.material_index != 0:
            for l in f.loops:
                l[uvl].uv = (0.995, 0.995)

# ---------------------------------------------------------------- materials
def mk_mat(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.node_tree.nodes.clear()
    return m

mat_bake = mk_mat("tars_bake_proc")
mat_dark = mk_mat("tars_dark")
mat_disp = mk_mat("tars_display")
mat_metal = mk_mat("tars_metal")

objs = {}
coll = sc.collection
for name, bm in blocks.items():
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat_bake)
    me.materials.append(mat_dark)
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    objs[name] = ob

# display quad (UV 0..1)
dm = bpy.data.meshes.new("tars_display")
dbm = bmesh.new()
yq = YF + 0.0012
vs = [dbm.verts.new(p) for p in ((DX0, yq, DZ0), (DX1, yq, DZ0), (DX1, yq, DZ1), (DX0, yq, DZ1))]
fq = dbm.faces.new(vs)
uvl = dbm.loops.layers.uv.new("UVMap")
for l, uv in zip(fq.loops, ((0, 0), (1, 0), (1, 1), (0, 1))):
    l[uvl].uv = uv
dbm.normal_update()
dbm.to_mesh(dm); dbm.free()
dm.materials.append(mat_disp)
dobj = bpy.data.objects.new("tars_display", dm)
coll.objects.link(dobj)

# display material: dark glass with a faint cool emission (the app swaps in a canvas texture)
t = mat_disp.node_tree
o = t.nodes.new("ShaderNodeOutputMaterial"); p = t.nodes.new("ShaderNodeBsdfPrincipled")
p.inputs["Base Color"].default_value = (0.004, 0.006, 0.008, 1)
p.inputs["Roughness"].default_value = 0.4
p.inputs["Specular IOR Level"].default_value = 0.05
p.inputs["Metallic"].default_value = 0.0
p.inputs["Emission Color"].default_value = (0.25, 0.55, 0.6, 1)
p.inputs["Emission Strength"].default_value = 0.0
t.links.new(p.outputs[0], o.inputs[0])

t = mat_dark.node_tree
o = t.nodes.new("ShaderNodeOutputMaterial"); p = t.nodes.new("ShaderNodeBsdfPrincipled")
p.inputs["Base Color"].default_value = (0.02, 0.021, 0.024, 1)
p.inputs["Roughness"].default_value = 0.5
p.inputs["Metallic"].default_value = 0.85
t.links.new(p.outputs[0], o.inputs[0])

# ---------------------------------------------------------------- procedural brushed aluminium (bake source)
t = mat_bake.node_tree
nd, lk = t.nodes, t.links
def M(op, a, b=None, c=None, clamp=False):
    n = nd.new("ShaderNodeMath"); n.operation = op; n.use_clamp = clamp
    for i, v in enumerate((a, b, c)):
        if v is None: continue
        if isinstance(v, (int, float)): n.inputs[i].default_value = v
        else: lk.new(v, n.inputs[i])
    return n.outputs[0]
tc = nd.new("ShaderNodeTexCoord")
sep = nd.new("ShaderNodeSeparateXYZ"); lk.new(tc.outputs["Object"], sep.inputs[0])
ox_, oz_ = sep.outputs[0], sep.outputs[2]
geo = nd.new("ShaderNodeNewGeometry")
sepn = nd.new("ShaderNodeSeparateXYZ"); lk.new(geo.outputs["Normal"], sepn.inputs[0])
ny = sepn.outputs[1]

def noise(scale_vec, scale=1.0, detail=5.0, rough=0.55, rot=0.0, seed=0.0):
    mp = nd.new("ShaderNodeMapping"); mp.vector_type = "POINT"
    mp.inputs["Rotation"].default_value = (0.0, rot, 0.0); mp.inputs["Location"].default_value = (seed, seed * 1.7, seed * 0.6)
    lk.new(tc.outputs["Object"], mp.inputs[0])
    mp.inputs["Scale"].default_value = scale_vec
    n = nd.new("ShaderNodeTexNoise"); n.noise_dimensions = "3D"
    lk.new(mp.outputs[0], n.inputs["Vector"])
    n.inputs["Scale"].default_value = scale
    n.inputs["Detail"].default_value = detail
    n.inputs["Roughness"].default_value = rough
    return n.outputs["Fac"]
n1 = noise((900, 900, 9))       # soft vertical brushing (varies fast across, slowly along z)
n2 = noise((2400, 2400, 22), detail=2.0)
n3 = noise((2.5, 2.5, 2.5), detail=2.0)
sa = noise((420, 420, 5), detail=0.0, rot=0.33, seed=3.0)    # fine scratches, two angled layers
sb = noise((380, 380, 4), detail=0.0, rot=-0.52, seed=11.0)
def ridge(n, w): return M("GREATER_THAN", w, M("ABSOLUTE", M("SUBTRACT", n, 0.5)))
scr = M("ADD", M("MULTIPLY", ridge(sa, 0.018), M("GREATER_THAN", n3, 0.47)), M("MULTIPLY", ridge(sb, 0.015), M("GREATER_THAN", n3, 0.56)), clamp=True)

# grime: soft dark band along the horizontal seam and down each vertical edge
ZS = HEIGHTS[0] * SPLIT
gz = M("SUBTRACT", 1.0, M("DIVIDE", M("ABSOLUTE", M("SUBTRACT", oz_, ZS)), 0.07), clamp=True)
sm = M("MODULO", M("ADD", ox_, 2.5 * PITCH + W / 2), PITCH)
ed = M("MINIMUM", sm, M("SUBTRACT", W, sm))
gx = M("SUBTRACT", 1.0, M("DIVIDE", M("ABSOLUTE", ed), 0.03), clamp=True)
gx = M("MULTIPLY", gx, M("GREATER_THAN", W, sm))
gz = M("MULTIPLY", gz, M("ADD", 0.4, M("MULTIPLY", n3, 0.8)))
gx = M("MULTIPLY", gx, M("ADD", 0.3, M("MULTIPLY", n3, 0.9)))
grime = M("MAXIMUM", gz, gx)
gfoot = M("SUBTRACT", 1.0, M("DIVIDE", oz_, 0.12), clamp=True)   # a little dirt at the foot
grime = M("MAXIMUM", grime, M("MULTIPLY", gfoot, 0.6))

# fine tile-seam grid, like the prop: tiles about 0.11 m wide (two per bar) and 0.15 m tall, rows staggered per bar
TW = W / 2
tx = M("MODULO", sm, TW)
lineX = M("MULTIPLY", M("GREATER_THAN", 0.0013, M("MINIMUM", tx, M("SUBTRACT", TW, tx))), M("GREATER_THAN", M("ABSOLUTE", ny), 0.5))
bi = M("FLOOR", M("DIVIDE", M("ADD", ox_, 2.5 * PITCH + W / 2), PITCH))
tz = M("MODULO", M("ADD", oz_, M("MULTIPLY", bi, 0.043)), 0.15)
lineZ = M("GREATER_THAN", 0.0013, M("MINIMUM", tz, M("SUBTRACT", 0.15, tz)))
lines = M("MAXIMUM", lineX, lineZ)
val = M("ADD", M("MULTIPLY", M("SUBTRACT", n1, 0.5), 0.02), 0.90)
val = M("MULTIPLY", val, M("ADD", M("MULTIPLY", M("SUBTRACT", n3, 0.5), 0.05), 0.97))
val = M("ADD", val, M("MULTIPLY", scr, 0.02))
val = M("MULTIPLY", val, M("SUBTRACT", 1.0, M("MULTIPLY", grime, 0.25)))
val = M("MULTIPLY", val, M("SUBTRACT", 1.0, M("MULTIPLY", lines, 0.6)))
cg = nd.new("ShaderNodeCombineColor")
for k in range(3): lk.new(val, cg.inputs[k])
mx = nd.new("ShaderNodeMix"); mx.data_type = "RGBA"; mx.blend_type = "MULTIPLY"
mx.inputs[0].default_value = 1.0
mx.inputs[6].default_value = (0.30, 0.32, 0.35, 1)
lk.new(cg.outputs[0], mx.inputs[7])
color_out = mx.outputs[2]

FRONT = M("GREATER_THAN", ny, 0.5)
# small stencilled text, rasterised from the font into a mask laid out as the viewer sees the front (u runs along -X)
FW = 4 * W + 3 * GAP
XR = 1.5 * PITCH + W / 2        # +X edge of the whole front = the viewer's left edge
MW, MH = 1024, 2048
mask = np.zeros((MH, MW, 2), np.float32)   # R: dark stencil ink, G: gold identity mark
yy, xx = np.mgrid[0:MH, 0:MW]
def stencil(text, vx, z, h, ch=0, rot=False):
    cu = bpy.data.curves.new("txt", "FONT"); cu.body = text; cu.size = 1.0; cu.space_character = 1.15
    tob = bpy.data.objects.new("txt", cu); sc.collection.objects.link(tob)
    tme = bpy.data.meshes.new_from_object(tob)
    bpy.data.objects.remove(tob)
    tv = [v.co.copy() for v in tme.vertices]
    a0, b0 = min(v.x for v in tv), min(v.y for v in tv); b1 = max(v.y for v in tv)
    k = h / (b1 - b0)
    if rot:   # rotated 90 deg CCW as the viewer sees it: reads bottom to top, glyph tops toward the viewer's left; vx is the baseline (right edge)
        def tomask(v): return ((vx - (v.y - b0) * k) / FW * MW, (z + (v.x - a0) * k) / HEIGHTS[0] * MH)
    else:
        def tomask(v): return ((vx + (v.x - a0) * k) / FW * MW, (z + (v.y - b0) * k) / HEIGHTS[0] * MH)
    tme.calc_loop_triangles()
    for tri in tme.loop_triangles:
        (x0_, y0_), (x1_, y1_), (x2_, y2_) = [tomask(tv[i]) for i in tri.vertices]
        den = (y1_ - y2_) * (x0_ - x2_) + (x2_ - x1_) * (y0_ - y2_)
        if abs(den) < 1e-9: continue
        xa, xb = int(max(0, min(x0_, x1_, x2_) - 1)), int(min(MW, max(x0_, x1_, x2_) + 2))
        ya, yb = int(max(0, min(y0_, y1_, y2_) - 1)), int(min(MH, max(y0_, y1_, y2_) + 2))
        if xb <= xa or yb <= ya: continue
        gx_, gy_ = xx[ya:yb, xa:xb] + 0.5, yy[ya:yb, xa:xb] + 0.5
        l1 = ((y1_ - y2_) * (gx_ - x2_) + (x2_ - x1_) * (gy_ - y2_)) / den
        l2 = ((y2_ - y0_) * (gx_ - x2_) + (x0_ - x2_) * (gy_ - y2_)) / den
        ins = (l1 >= 0) & (l2 >= 0) & (l1 + l2 <= 1)
        mask[ya:yb, xa:xb, ch][ins] = 1.0
bar_vx = lambda i: i * PITCH            # viewer-left edge of bar i
stencil("LOAD 140 KG", bar_vx(2) + 0.030, 0.150, 0.012)
stencil("NO STEP", bar_vx(3) + 0.040, 0.300, 0.014)
# the identity mark: gold TARS, rotated, upper-left of the inner-left bar's top block, 12 cm letters, braille beside it
GX = bar_vx(1) + 0.150
stencil("TARS", GX, 1.17, 0.12, ch=1, rot=True)
BRAILLE = {"T": (2, 3, 4, 5), "A": (1,), "R": (1, 2, 3, 5), "S": (2, 3, 4)}
for kk, chr_ in enumerate("TARS"):
    for dd in BRAILLE[chr_]:
        cc, rr = (dd - 1) // 3, (dd - 1) % 3
        cxp = (GX + 0.034 + cc * 0.021) / FW * MW
        cyp = (1.17 + 0.065 + kk * 0.105 + (1 - rr) * 0.021) / HEIGHTS[0] * MH
        mask[((xx - cxp) ** 2 + (yy - cyp) ** 2) < (0.0060 / FW * MW) ** 2, 1] = 1.0
stencil("SER 0418-T", bar_vx(2) + 0.030, 1.12, 0.010)
mim = bpy.data.images.new("tars_lettermask", MW, MH, alpha=False)
mim.colorspace_settings.name = "Non-Color"
rgba = np.zeros((MH, MW, 4), np.float32); rgba[..., :2] = mask; rgba[..., 3] = 1
mim.pixels.foreach_set(rgba.ravel())
mc = nd.new("ShaderNodeCombineXYZ")
lk.new(M("DIVIDE", M("SUBTRACT", XR, ox_), FW), mc.inputs[0])
lk.new(M("DIVIDE", oz_, HEIGHTS[0]), mc.inputs[1])
mt = nd.new("ShaderNodeTexImage"); mt.image = mim; mt.extension = "EXTEND"; mt.interpolation = "Linear"
lk.new(mc.outputs[0], mt.inputs[0])
msep = nd.new("ShaderNodeSeparateColor"); lk.new(mt.outputs["Color"], msep.inputs[0])
lm = M("MULTIPLY", msep.outputs[0], FRONT)
lm = M("MULTIPLY", lm, M("ADD", 0.62, M("MULTIPLY", n2, 0.5)))
gm = M("MULTIPLY", msep.outputs[1], FRONT)
mz3 = nd.new("ShaderNodeMix"); mz3.data_type = "RGBA"
lk.new(M("MULTIPLY", lm, 0.9, clamp=True), mz3.inputs[0]); lk.new(color_out, mz3.inputs[6]); mz3.inputs[7].default_value = (0.05, 0.055, 0.06, 1)
mz4 = nd.new("ShaderNodeMix"); mz4.data_type = "RGBA"
lk.new(M("MULTIPLY", gm, 1.0, clamp=True), mz4.inputs[0]); lk.new(mz3.outputs[2], mz4.inputs[6]); mz4.inputs[7].default_value = (0.75, 0.46, 0.07, 1)
color_out = mz4.outputs[2]

height = M("SUBTRACT", M("ADD", M("MULTIPLY", n1, 0.04), M("MULTIPLY", n2, 0.02)), M("ADD", M("MULTIPLY", scr, 0.1), M("MULTIPLY", lines, 1.0)))
bump = nd.new("ShaderNodeBump"); bump.inputs["Strength"].default_value = 0.25
bump.inputs["Distance"].default_value = 0.004
lk.new(height, bump.inputs["Height"])
rough = M("ADD", M("ADD", 0.15, M("MULTIPLY", M("SUBTRACT", n1, 0.5), 0.04)),
          M("ADD", M("MULTIPLY", grime, 0.06), M("ADD", M("MULTIPLY", scr, 0.03), M("MULTIPLY", lines, 0.25))), clamp=True)

pb = nd.new("ShaderNodeBsdfPrincipled")
pb.inputs["Metallic"].default_value = 1.0
lk.new(color_out, pb.inputs["Base Color"]); lk.new(rough, pb.inputs["Roughness"])
lk.new(bump.outputs[0], pb.inputs["Normal"])
em = nd.new("ShaderNodeEmission")
mo = nd.new("ShaderNodeOutputMaterial")
imgs = {}
def new_img(name, srgb):
    im = bpy.data.images.new(name, TEX, TEX, alpha=False)
    im.colorspace_settings.name = "sRGB" if srgb else "Non-Color"
    return im
imgs["base"] = new_img("tars_base_raw", True)
imgs["normal"] = new_img("tars_normal", False)
imgs["ao"] = new_img("tars_ao", False)
imgs["rough"] = new_img("tars_rough", False)
tex_bake = nd.new("ShaderNodeTexImage")

# the dark material also needs an active image node for baking
dtex = mat_dark.node_tree.nodes.new("ShaderNodeTexImage")

def set_target(im):
    tex_bake.image = im
    dtex.image = im
    nd.active = tex_bake
    mat_dark.node_tree.nodes.active = dtex

# ---------------------------------------------------------------- bake
sc.render.engine = "CYCLES"
sc.cycles.device = "CPU"
sc.render.threads_mode = "FIXED"; sc.render.threads = 32
sc.render.bake.margin = 6
sc.render.bake.margin_type = "EXTEND"
sc.render.bake.normal_space = "TANGENT"
vl = bpy.context.view_layer
block_objs = list(objs.values())
for o_ in bpy.data.objects: o_.select_set(False)
for o_ in block_objs: o_.select_set(True)
vl.objects.active = block_objs[0]

def surf(node_out):
    for l in list(mo.inputs[0].links): lk.remove(l)
    lk.new(node_out, mo.inputs[0])

# base colour through emission
surf(em.outputs[0]); lk.new(color_out, em.inputs[0])
set_target(imgs["base"]); sc.cycles.samples = 8
bpy.ops.object.bake(type="EMIT")
# roughness through emission
gr = nd.new("ShaderNodeCombineColor")
for k in range(3): lk.new(rough, gr.inputs[k])
lk.new(gr.outputs[0], em.inputs[0])
set_target(imgs["rough"]); bpy.ops.object.bake(type="EMIT")
# tangent normal from the bump
surf(pb.outputs[0])
set_target(imgs["normal"]); sc.cycles.samples = 24
bpy.ops.object.bake(type="NORMAL")
# ambient occlusion
set_target(imgs["ao"]); sc.cycles.samples = 256
bpy.ops.object.bake(type="AO")
print("bake done")

# ---------------------------------------------------------------- assemble final maps
def px(im):
    a = np.empty(TEX * TEX * 4, dtype=np.float32)
    im.pixels.foreach_get(a)
    return a.reshape(TEX, TEX, 4)
base = px(imgs["base"]); ao = px(imgs["ao"])[..., 0]; ro = px(imgs["rough"])[..., 0]
ao_c = np.clip(ao, 0, 1)
base[..., :3] *= (0.55 + 0.45 * ao_c ** 1.5)[..., None]
final_base = bpy.data.images.new("tars_base", TEX, TEX, alpha=False)
final_base.colorspace_settings.name = "sRGB"
base[..., 3] = 1
final_base.pixels.foreach_set(base.ravel()); final_base.update()
orm = np.ones((TEX, TEX, 4), dtype=np.float32)
orm[..., 0] = np.clip(0.25 + 0.75 * ao_c, 0, 1); orm[..., 1] = np.clip(ro, 0.05, 1); orm[..., 2] = 1.0
final_orm = bpy.data.images.new("tars_orm", TEX, TEX, alpha=False)
final_orm.colorspace_settings.name = "Non-Color"
final_orm.pixels.foreach_set(orm.ravel()); final_orm.update()
nrm = imgs["normal"]; nrm.name = "tars_normal_tex"
for nm, im in (("base", final_base), ("orm", final_orm), ("normal", nrm)):
    im.filepath_raw = os.path.join(OUT, f"tars_{nm}.png"); im.file_format = "PNG"; im.save()

# final tars_metal material (glTF-friendly)
t = mat_metal.node_tree; nd, lk = t.nodes, t.links
o = nd.new("ShaderNodeOutputMaterial"); p = nd.new("ShaderNodeBsdfPrincipled")
tb = nd.new("ShaderNodeTexImage"); tb.image = final_base
to = nd.new("ShaderNodeTexImage"); to.image = final_orm
tn = nd.new("ShaderNodeTexImage"); tn.image = nrm
nm_ = nd.new("ShaderNodeNormalMap"); nm_.space = "TANGENT"; nm_.uv_map = "UVMap"
sp = nd.new("ShaderNodeSeparateColor")
lk.new(tb.outputs["Color"], p.inputs["Base Color"])
lk.new(to.outputs["Color"], sp.inputs[0])
lk.new(sp.outputs[1], p.inputs["Roughness"]); lk.new(sp.outputs[2], p.inputs["Metallic"])
lk.new(tn.outputs["Color"], nm_.inputs["Color"]); lk.new(nm_.outputs[0], p.inputs["Normal"])
grp = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
grp.interface.new_socket("Occlusion", socket_type="NodeSocketFloat")
gn = nd.new("ShaderNodeGroup"); gn.node_tree = grp
lk.new(sp.outputs[0], gn.inputs["Occlusion"])
lk.new(p.outputs[0], o.inputs[0])
for ob in block_objs:
    ob.data.materials[0] = mat_metal
dtex_tree = mat_dark.node_tree; dtex_tree.nodes.remove(dtex)
bpy.data.materials.remove(mat_bake)

# ---------------------------------------------------------------- pivots, root, export
root = bpy.data.objects.new("tars", None); coll.objects.link(root)
for i in range(4):
    for part in ("top", "bot"):
        ob = objs[f"tars_s{i}_{part}"]
        pv = Vector((CX[i], 0.0, HEIGHTS[i] if part == "top" else 0.0))
        ob.data.transform(Matrix.Translation(-pv)); ob.location = pv
        ob.parent = root
dc = Vector(((DX0 + DX1) / 2, yq, (DZ0 + DZ1) / 2))
dobj.data.transform(Matrix.Translation(-dc)); dobj.location = dc; dobj.parent = root

tris = sum(len(pl.vertices) - 2 for ob in list(objs.values()) + [dobj] for pl in ob.data.polygons)
print("TRIANGLES", tris)
for o_ in bpy.data.objects: o_.select_set(True)
glb = os.path.join(OUT, "tars.glb")
bpy.ops.export_scene.gltf(filepath=glb, export_format="GLB", use_selection=True,
                          export_image_format="JPEG", export_jpeg_quality=82,
                          export_yup=True, export_apply=False, export_cameras=False,
                          export_lights=False, export_materials="EXPORT")
print("GLB BYTES", os.path.getsize(glb))
