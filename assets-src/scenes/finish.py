"""Blender가 낸 PNG를 팩 폴더(scenes/<장소>/)의 webp로 바꾸고 scene.json을 쓴다.
사용: python -I finish.py <장소> <렌더폴더> <팩폴더>
물건 이미지는 불투명 영역으로 잘라 rect(비율)를 정한다. 알파가 곧 누를 영역 마스크다."""
import json, os, sys
from PIL import Image

import importlib.util

place, src, pack = sys.argv[1:4]
spec = importlib.util.spec_from_file_location('defs', os.path.join(os.path.dirname(os.path.abspath(__file__)), f'defs_{place}.py'))
defs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(defs)

dst = os.path.join(pack, 'scenes', place)
os.makedirs(os.path.join(dst, 'objects'), exist_ok=True)
os.makedirs(os.path.join(dst, 'layers'), exist_ok=True)
meta = json.load(open(os.path.join(src, 'meta.json'), encoding='utf8'))
size = None
backgrounds = {}
for t in ('day', 'late', 'evening', 'night'):
    f = os.path.join(src, f'bg-{t}.png')
    if not os.path.exists(f):
        continue
    im = Image.open(f).convert('RGB')
    size = im.size
    im.save(os.path.join(dst, f'bg-{t}.webp'), quality=90, method=6)
    backgrounds[t] = f'bg-{t}.webp'
    for layer in ('back', 'mid', 'front'):
        lf = os.path.join(src, 'layers', f'{layer}-{t}.png')
        if os.path.exists(lf):
            Image.open(lf).convert('RGBA').save(os.path.join(dst, 'layers', f'{layer}-{t}.webp'), quality=90, method=6, exact=True)
W, H = size
objects = []
for oid, name, desc, verbs in defs.OBJECTS:
    f = os.path.join(src, 'objects', f'{oid}.png')
    im = Image.open(f).convert('RGBA')
    box = im.getchannel('A').point(lambda v: 255 if v > 24 else 0).getbbox()
    if not box:
        print('EMPTY object', oid)
        continue
    pad = 6
    box = (max(0, box[0] - pad), max(0, box[1] - pad), min(W, box[2] + pad), min(H, box[3] + pad))
    im.crop(box).save(os.path.join(dst, 'objects', f'{oid}.webp'), quality=90, method=6, exact=True)
    objects.append({'id': oid, 'name': name, 'rect': [round(box[0] / W, 4), round(box[1] / H, 4), round((box[2] - box[0]) / W, 4), round((box[3] - box[1]) / H, 4)],
                    'image': f'objects/{oid}.webp', 'verbs': verbs, 'desc': desc})
cat = meta['cat']
dust = {'id': 'dust', 'name': '먼지', 'rect': cat, 'actor': 'cat', 'verbs': ['pet', 'look'], 'desc': '회색 고양이'}
cat_dir = os.environ.get('CAT_DIR', 'D:/workspace/Project/AIChat/scene-out/cat')
if os.path.exists(os.path.join(cat_dir, 'cat.json')) and meta.get('cat_spots'):
    info = json.load(open(os.path.join(cat_dir, 'cat.json'), encoding='utf8'))
    Image.open(os.path.join(cat_dir, 'cat.png')).convert('RGBA').save(os.path.join(dst, 'cat.webp'), quality=92, method=6, exact=True)
    dust['rect'] = meta['cat_spots'][0]
    dust['sprite'] = {'image': 'cat.webp', 'frame': info['frame'], 'rows': info['rows'], 'spots': meta['cat_spots']}
objects.append(dust)
scene = {'place': place, 'name': defs.NAME, 'backgrounds': backgrounds, 'size': [W, H],
         'character': meta['character'], 'objects': objects, 'ambient': {'rain_overlay': True, 'window': meta.get('window')},
         'layers': {t: {l: f'layers/{l}-{t}.webp' for l in ('back', 'mid', 'front')} for t in backgrounds}}
json.dump(scene, open(os.path.join(dst, 'scene.json'), 'w', encoding='utf8'), ensure_ascii=False, indent=2)
print('wrote', dst, size, len(objects))
