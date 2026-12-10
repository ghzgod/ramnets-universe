"""Packs the raw Blender export into public/ship/craft.glb: normals int8, vertex colour uint8, 16-bit indices where they fit, and the two
texture sets attached as JPEG images: the baked hull atlas (material `ranger`) and the cabin cell atlas (every `i_*` surface material).
  python3 tools/ranger/pack.py RAW.glb HULLTEX INTTEX OUT.glb
HULLTEX has ranger_base.jpg ranger_normal.jpg ranger_orm.jpg (pack_tex.py); INTTEX has int_base.jpg int_normal.jpg int_orm.jpg int_emissive.jpg
(int_atlas.py). system python: numpy."""
import json
import struct
import sys

import numpy as np

CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}
NO_TEX = ('glass', 'i_lamp_warm', 'i_lamp_cool', 'i_lamp_amber')


def main(raw, htex, itex, out):
    d = open(raw, 'rb').read()
    jl, = struct.unpack_from('<I', d, 12)
    js = json.loads(d[20:20 + jl])
    bl, = struct.unpack_from('<I', d, 20 + jl)
    binc = d[28 + jl:28 + jl + bl]
    new = bytearray()
    bvs = []

    def add(data, target=None):
        while len(new) % 4:
            new.append(0)
        bv = dict(buffer=0, byteOffset=len(new), byteLength=len(data))
        if target:
            bv['target'] = target
        bvs.append(bv)
        new.extend(data)
        return len(bvs) - 1

    names = {}
    for me in js['meshes']:
        for p in me['primitives']:
            for k, i in p['attributes'].items():
                names[i] = k
    idx = {p['indices'] for me in js['meshes'] for p in me['primitives'] if 'indices' in p}
    for ai, a in enumerate(js['accessors']):
        bv = js['bufferViews'][a['bufferView']]
        dt, n = np.dtype(CT[a['componentType']]), NC[a['type']]
        off = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        stride = bv.get('byteStride', n * dt.itemsize)
        if stride == n * dt.itemsize:
            arr = np.frombuffer(binc, dtype=dt, count=a['count'] * n, offset=off).reshape(a['count'], n)
        else:
            rb = np.frombuffer(binc, dtype=np.uint8, count=a['count'] * stride, offset=off).reshape(a['count'], stride)
            arr = np.ascontiguousarray(rb[:, :n * dt.itemsize]).view(dt).reshape(a['count'], n)
        nm = names.get(ai)
        if nm == 'NORMAL':
            q = np.clip(np.round(arr * 127), -127, 127).astype(np.int8)
            arr = np.concatenate([q, np.zeros((len(q), 1), np.int8)], 1)
            a.update(componentType=5120, type='VEC4', normalized=True)
        elif nm == 'COLOR_0':
            q = np.clip(np.round(arr[:, :3] * 255), 0, 255).astype(np.uint8)
            arr = np.concatenate([q, np.full((len(q), 1), 255, np.uint8)], 1)
            a.update(componentType=5121, type='VEC4', normalized=True)
        elif ai in idx and a['componentType'] == 5125 and int(arr.max()) < 65535:
            arr = arr.astype(np.uint16)
            a['componentType'] = 5123
        a.pop('min', None)
        a.pop('max', None)
        if nm == 'POSITION':
            a['min'], a['max'] = arr.min(0).astype(float).tolist(), arr.max(0).astype(float).tolist()
        a['bufferView'] = add(np.ascontiguousarray(arr).tobytes(), 34963 if ai in idx else 34962)
        a.pop('byteOffset', None)
    js['samplers'] = [dict(magFilter=9729, minFilter=9987, wrapS=10497, wrapT=10497)]
    js['images'], js['textures'] = [], []

    def img(path, name):
        js['images'].append(dict(bufferView=add(open(path, 'rb').read()), mimeType='image/jpeg', name=name))
        js['textures'].append(dict(source=len(js['images']) - 1, sampler=0))
        return dict(index=len(js['textures']) - 1)

    hull = dict(base=img(f'{htex}/ranger_base.jpg', 'hull_base'), nrm=img(f'{htex}/ranger_normal.jpg', 'hull_normal'), orm=img(f'{htex}/ranger_orm.jpg', 'hull_orm'))
    cab = dict(base=img(f'{itex}/int_base.jpg', 'int_base'), nrm=img(f'{itex}/int_normal.jpg', 'int_normal'), orm=img(f'{itex}/int_orm.jpg', 'int_orm'), emi=img(f'{itex}/int_emissive.jpg', 'int_emissive'))
    for m in js['materials']:
        nm = m['name']
        if nm in NO_TEX or not (nm == 'ranger' or nm.startswith('i_')):
            continue
        t = hull if nm == 'ranger' else cab
        pbr = m.setdefault('pbrMetallicRoughness', {})
        pbr['baseColorTexture'], pbr['metallicRoughnessTexture'], m['normalTexture'] = t['base'], t['orm'], t['nrm']
        pbr['baseColorFactor'], pbr['metallicFactor'], pbr['roughnessFactor'] = [1, 1, 1, 1], 1.0, 1.0
        if 'emi' in t:
            m['emissiveTexture'], m['emissiveFactor'] = t['emi'], [1, 1, 1]
    js['bufferViews'] = bvs
    js['buffers'] = [dict(byteLength=len(new))]
    js['asset']['generator'] = 'tools/ranger/pack.py'
    jb = json.dumps(js, separators=(',', ':')).encode()
    jb += b' ' * (-len(jb) % 4)
    new += b'\0' * (-len(new) % 4)
    with open(out, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(jb) + 8 + len(new)))
        f.write(struct.pack('<II', len(jb), 0x4E4F534A) + jb)
        f.write(struct.pack('<II', len(new), 0x004E4942) + bytes(new))
    tri = sum(js['accessors'][p['indices']]['count'] // 3 for me in js['meshes'] for p in me['primitives'] if 'indices' in p)
    print('packed', out, len(jb) + len(new), 'bytes', tri, 'triangles')


if __name__ == '__main__':
    main(*sys.argv[1:5])
