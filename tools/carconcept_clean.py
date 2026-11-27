"""CarConcept -> game asset: Khronos logos removed (they are not under its CC-BY), textures capped at 512 px,
variants extension dropped (paint is set per car in the game)."""
import io, json, struct, sys
import numpy as np
from PIL import Image

src, dst = sys.argv[1], sys.argv[2]
b = open(src, 'rb').read(); n = struct.unpack('<I', b[12:16])[0]; j = json.loads(b[20:20 + n]); blob = b[28 + n:]

def ring_average(a, normal):
    """Average each texel over its ring around the centre: keeps the sidewall's rings, wipes the lettering on it."""
    h, w = a.shape[:2]; y, x = np.mgrid[0:h, 0:w]; dx, dy = x - w / 2 + 0.5, y - h / 2 + 0.5
    r = np.hypot(dx, dy).astype(int); c, s = dx / np.maximum(np.hypot(dx, dy), 1e-6), dy / np.maximum(np.hypot(dx, dy), 1e-6)
    cnt = np.bincount(r.ravel())
    mean = lambda v: (np.bincount(r.ravel(), v.ravel()) / np.maximum(cnt, 1))[r]
    if not normal:
        return np.stack([mean(a[..., k].astype(float)) for k in range(3)], -1)
    n = a.astype(float) / 127.5 - 1; nr = n[..., 0] * c + n[..., 1] * s   # radial component; the tangential one is the text
    nr, nz = mean(nr), mean(n[..., 2])
    return (np.stack([nr * c, nr * s, nz], -1) + 1) * 127.5

out, views = bytearray(), []
for i, im in enumerate(j['images']):
    bv = j['bufferViews'][im['bufferView']]; o = bv.get('byteOffset', 0)
    I = Image.open(io.BytesIO(blob[o:o + bv['byteLength']]))
    if i == 3: I = Image.new('RGB', I.size, 0)   # Khronos logo: plate texture and logo emission on hardware/rims
    elif i in (10, 11): I = Image.fromarray(np.clip(ring_average(np.asarray(I.convert('RGB')), i == 11), 0, 255).astype(np.uint8))
    I.thumbnail((512, 512))
    buf = io.BytesIO()
    if I.mode in ('RGB', 'L', 'P', '1') and i not in (0, 4, 5, 7, 9, 11, 12):   # normal maps stay lossless
        I.convert('L' if I.mode in ('L', '1') else 'RGB').save(buf, 'JPEG', quality=88); im['mimeType'] = 'image/jpeg'
    else:
        I.convert('RGB').save(buf, 'PNG', optimize=True); im['mimeType'] = 'image/png'
    views.append(buf.getvalue())
# rebuild the buffer: geometry views as they were, image views replaced
img_views = {im['bufferView']: k for k, im in enumerate(j['images'])}
for vi, bv in enumerate(j['bufferViews']):
    data = views[img_views[vi]] if vi in img_views else blob[bv.get('byteOffset', 0):bv.get('byteOffset', 0) + bv['byteLength']]
    while len(out) % 4: out.append(0)
    bv['byteOffset'], bv['byteLength'] = len(out), len(data); out += data
while len(out) % 4: out.append(0)
j['buffers'] = [{'byteLength': len(out)}]
j.get('extensions', {}).pop('KHR_materials_variants', None)
for m in j.get('meshes', []):
    for p in m['primitives']: p.get('extensions', {}).pop('KHR_materials_variants', None)
j['extensionsUsed'] = [e for e in j['extensionsUsed'] if e != 'KHR_materials_variants']
js = json.dumps(j, separators=(',', ':')).encode(); js += b' ' * (-len(js) % 4)
open(dst, 'wb').write(struct.pack('<III', 0x46546C67, 2, 28 + len(js) + len(out)) + struct.pack('<I', len(js)) + b'JSON' + js + struct.pack('<I', len(out)) + b'BIN\x00' + bytes(out))
