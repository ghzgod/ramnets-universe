"""Side-by-side comparisons: render left, reference right, same size (reference resized to the render).
  python3 tools/ranger/compare.py RENDERDIR OUTDIR     ( system python + PIL )"""
import os
import sys

from PIL import Image, ImageDraw

REFS = os.path.join(os.environ['RANGER_REFS'], '')  # reference photo folder, from tools/local.env
PAIRS = {
    'top': 'prior/extra_ref12.jpg',
    'side': 'bnickrang145.jpg',
    'front': 'bnickrang115a.jpg',
    'rear': 'bnickrang138.jpg',
    'threeq': 'bnickrang142.jpg',
    'under': 'bnickrang102.jpg',
}
rd, out = sys.argv[1:3]
os.makedirs(out, exist_ok=True)
for k, ref in PAIRS.items():
    p = os.path.join(rd, k + '.png')
    if not os.path.exists(p):
        continue
    a = Image.open(p).convert('RGB')
    b = Image.open(REFS + ref).convert('RGB').resize(a.size, Image.LANCZOS)
    im = Image.new('RGB', (a.width * 2 + 8, a.height), (255, 0, 255))
    im.paste(a, (0, 0))
    im.paste(b, (a.width + 8, 0))
    d = ImageDraw.Draw(im)
    d.text((6, 6), 'render ' + k, fill=(255, 255, 0))
    d.text((a.width + 14, 6), 'ref ' + ref, fill=(255, 255, 0))
    im.save(os.path.join(out, 'cmp_%s.jpg' % k), quality=88)
    print('wrote', k)
