"""Packs the baked PNGs into the shipped JPEG atlas set (system python: numpy + PIL).
  python3 tools/ranger/pack_tex.py BAKEDIR OUTDIR
ranger_base.jpg (sRGB), ranger_normal.jpg (tangent, +Y up, 4:4:4), ranger_orm.jpg (R ambient occlusion, G roughness, B metallic)"""
import os
import sys

import numpy as np
from PIL import Image

src, out = sys.argv[1:3]
os.makedirs(out, exist_ok=True)
ld = lambda n: Image.open(os.path.join(src, n + '.png')).convert('RGB')
ld('bc').save(os.path.join(out, 'ranger_base.jpg'), quality=90, subsampling=0, optimize=True)
ld('normal').save(os.path.join(out, 'ranger_normal.jpg'), quality=93, subsampling=0, optimize=True)
ao = np.asarray(ld('ao'))[..., 0]
ro = np.asarray(ld('rough'))[..., 0]
me = np.asarray(ld('metal'))[..., 0]
Image.fromarray(np.stack([ao, ro, me], -1)).save(os.path.join(out, 'ranger_orm.jpg'), quality=90, subsampling=0, optimize=True)
for f in sorted(os.listdir(out)):
    print(f, os.path.getsize(os.path.join(out, f)) // 1024, 'KB', Image.open(os.path.join(out, f)).size)
