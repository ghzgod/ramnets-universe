"""Packs the Blender export into public/ship/craft.glb: attributes quantised (normals int8, colour uint8), the atlases added as
JPEG images and wired to every material (hull set for the exterior, interior set for the `i_` materials).
  python3 tools/ship/pack_glb.py RAW.glb TEXDIR OUT.glb      ( system python: numpy + PIL )"""
import io
import json
import struct
import sys

import numpy as np
from PIL import Image

CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
Q = dict(base=85, orm=76, normal=77, emissive=85)


def jpeg(path, q):
    im = Image.open(path).convert('RGB')
    b = io.BytesIO()
    im.save(b, 'JPEG', quality=q, subsampling=0 if q == Q['normal'] else 2, optimize=True)
    return b.getvalue()


def main(raw, texdir, out):
    d = open(raw, 'rb').read()
    jl, = struct.unpack_from('<I', d, 12)
    js = json.loads(d[20:20 + jl])
    bl, = struct.unpack_from('<I', d, 20 + jl)
    binc = d[28 + jl:28 + jl + bl]
    new = bytearray()
    bvs = []

    def add(data):
        while len(new) % 4:
            new.append(0)
        bvs.append(dict(buffer=0, byteOffset=len(new), byteLength=len(data)))
        new.extend(data)
        return len(bvs) - 1

    attr_names = {}
    for me in js['meshes']:
        for p in me['primitives']:
            for k, a in p['attributes'].items():
                attr_names[a] = k
    for ai, a in enumerate(js['accessors']):
        if 'bufferView' not in a:
            continue
        bv = js['bufferViews'][a['bufferView']]
        n = NC[a['type']]
        dt = CT[a['componentType']]
        isz = np.dtype(dt).itemsize
        stride = bv.get('byteStride', n * isz)
        off = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        if stride == n * isz:
            arr = np.frombuffer(binc, dtype=dt, count=a['count'] * n, offset=off).reshape(a['count'], n)
        else:
            raw_ = np.frombuffer(binc, dtype=np.uint8, count=a['count'] * stride, offset=off).reshape(a['count'], stride)
            arr = np.ascontiguousarray(raw_[:, :n * isz]).view(dt).reshape(a['count'], n)
        name = attr_names.get(ai)
        if name == 'NORMAL':
            q = np.clip(np.round(arr * 127), -127, 127).astype(np.int8)
            q = np.concatenate([q, np.zeros((len(q), 1), np.int8)], 1)
            a['componentType'], a['type'], a['normalized'] = 5120, 'VEC4', True
            arr = q
            a.pop('min', None)
            a.pop('max', None)
        elif name == 'COLOR_0':
            q = np.clip(np.round(arr[:, :3] * 255), 0, 255).astype(np.uint8)
            q = np.concatenate([q, np.full((len(q), 1), 255, np.uint8)], 1)
            a['componentType'], a['type'], a['normalized'] = 5121, 'VEC4', True
            arr = q
            a.pop('min', None)
            a.pop('max', None)
        data = np.ascontiguousarray(arr).tobytes()
        a['bufferView'] = add(data)
        a.pop('byteOffset', None)
        bvs[-1]['target'] = 34963 if (attr_names.get(ai) is None and a['type'] == 'SCALAR') else 34962
    # images: hull set and interior set
    sets = {'hull': ('hull_base', 'hull_normal', 'hull_orm', None), 'int': ('int_base', 'int_normal', 'int_orm', 'int_emissive')}
    js['images'], js['textures'], js['samplers'] = [], [], [dict(magFilter=9729, minFilter=9987, wrapS=33071, wrapT=33071)]
    tex = {}
    for sname, (b, n, o, e) in sets.items():
        def img(nm, q):
            js['images'].append(dict(bufferView=add(jpeg(f'{texdir}/{nm}.png', q)), mimeType='image/jpeg', name=nm))
            js['textures'].append(dict(source=len(js['images']) - 1, sampler=0))
            return dict(index=len(js['textures']) - 1)
        t = dict(base=img(b, Q['base']), normal=img(n, Q['normal']), orm=img(o, Q['orm']))
        if e:
            t['emissive'] = img(e, Q['emissive'])
        tex[sname] = t
    for m in js['materials']:
        nm = m['name']
        if nm in ('glass',) or nm.startswith('light_') or nm.startswith('i_lamp_'):
            continue
        t = tex['int'] if nm.startswith('i_') else tex['hull']
        pbr = m.setdefault('pbrMetallicRoughness', {})
        pbr['baseColorTexture'] = t['base']
        pbr['metallicRoughnessTexture'] = t['orm']
        m['normalTexture'] = t['normal']
        m['occlusionTexture'] = t['orm']
        if 'emissive' in t:
            m['emissiveTexture'] = t['emissive']
            m['emissiveFactor'] = [1, 1, 1]
    js['bufferViews'] = bvs
    js['buffers'] = [dict(byteLength=len(new))]
    js['asset']['generator'] = 'tools/ship/build_ship.py'
    jb = json.dumps(js, separators=(',', ':')).encode()
    jb += b' ' * (-len(jb) % 4)
    new += b'\0' * (-len(new) % 4)
    total = 12 + 8 + len(jb) + 8 + len(new)
    with open(out, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total))
        f.write(struct.pack('<II', len(jb), 0x4E4F534A) + jb)
        f.write(struct.pack('<II', len(new), 0x004E4942) + bytes(new))
    print('packed', out, total, 'bytes')


if __name__ == '__main__':
    main(*sys.argv[1:4])
