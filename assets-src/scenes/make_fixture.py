"""시험용 작은 장면 팩(desktop/tests/fixtures/scene-pack)을 실제 팩에서 줄여 만든다.
사용: python make_fixture.py <실제 팩 폴더> <fixture 폴더>
- 배경 4시간대는 512×288 PNG(색 수를 줄여 작게), 깊이층 3장은 day·night 두 시간대만 WebP로 줄인다.
- 물건: 기존 시험이 쓰는 자리(그림 없음)에 가게 주전자(그림 있음)를 더하고, 먼지는 64px 칸 스프라이트 시트로 줄인다.
- 원본이 CC0·직접 모델링이라 저장소에 둘 수 있다(assets-src/scenes/LICENSES.md).
"""
import json
import os
import shutil
import sys

from PIL import Image

src, dst = sys.argv[1:3]
W, H = 512, 288
TIMES = ('day', 'late', 'evening', 'night')
LAYER_TIMES = ('day', 'night')


def shrink(path, out, size, fmt, **kw):
    im = Image.open(path).convert('RGBA' if fmt == 'WEBP' else 'RGB').resize(size, Image.LANCZOS)
    if fmt == 'PNG':
        im = im.quantize(colors=64, method=Image.MEDIANCUT, dither=Image.NONE)
    im.save(out, fmt, **kw)


for place in ('shop', 'home'):
    scene = json.load(open(os.path.join(dst, 'scenes', place, 'scene.json'), encoding='utf8'))
    real = json.load(open(os.path.join(src, 'scenes', place, 'scene.json'), encoding='utf8'))
    base = os.path.join(dst, 'scenes', place)
    rbase = os.path.join(src, 'scenes', place)
    shutil.rmtree(os.path.join(base, 'layers'), ignore_errors=True)
    shutil.rmtree(os.path.join(base, 'objects'), ignore_errors=True)
    os.makedirs(os.path.join(base, 'layers'))
    os.makedirs(os.path.join(base, 'objects'))
    for t in TIMES:
        shrink(os.path.join(rbase, f'bg-{t}.webp'), os.path.join(base, f'bg-{t}.png'), (W, H), 'PNG', optimize=True)
    layers = {}
    for t in LAYER_TIMES:
        layers[t] = {}
        for n in ('back', 'mid', 'front'):
            shrink(os.path.join(rbase, 'layers', f'{n}-{t}.webp'), os.path.join(base, 'layers', f'{n}-{t}.webp'), (W, H), 'WEBP', quality=60, method=6)
            layers[t][n] = f'layers/{n}-{t}.webp'
    for old in os.listdir(base):
        if old.startswith('outside-'):
            os.remove(os.path.join(base, old))
    outside = {}
    for t in LAYER_TIMES:   # 바깥 그림(있는 장소만): 낮·밤 두 장을 작게
        f = os.path.join(rbase, f'outside-{t}.webp')
        if os.path.exists(f):
            shrink(f, os.path.join(base, f'outside-{t}.webp'), (W, H), 'WEBP', quality=55, method=6)
            outside[t] = f'outside-{t}.webp'
    if outside:
        scene['outside'] = outside
    else:
        scene.pop('outside', None)
    scene['size'] = [W, H]
    scene['layers'] = layers
    scene['ambient'] = {'rain_overlay': True, 'window': real['ambient']['window']}
    objs = [o for o in scene['objects'] if o['id'] != 'dust' and o['id'] != 'counter_kettle']
    if place == 'shop':
        kettle = next(o for o in real['objects'] if o['id'] == 'counter_kettle')
        sc = dict(kettle)
        sc['image'] = 'objects/counter_kettle.webp'
        im = Image.open(os.path.join(rbase, kettle['image'])).convert('RGBA')
        im.thumbnail((96, 96))
        im.save(os.path.join(base, sc['image']), 'WEBP', quality=70, method=6)
        objs.append(sc)
    dust = next(o for o in real['objects'] if o['id'] == 'dust')
    sprite = dict(dust['sprite'])
    sheet = Image.open(os.path.join(rbase, sprite['image'])).convert('RGBA')
    sheet = sheet.resize((sheet.width // 4, sheet.height // 4), Image.LANCZOS)
    sheet.save(os.path.join(base, 'cat.webp'), 'WEBP', quality=70, method=6)
    sprite['image'] = 'cat.webp'
    sprite['frame'] = [sprite['frame'][0] // 4, sprite['frame'][1] // 4]
    d = dict(dust)
    d['rect'] = sprite['spots'][0]
    d['sprite'] = sprite
    objs.append(d)
    scene['objects'] = objs
    json.dump(scene, open(os.path.join(base, 'scene.json'), 'w', encoding='utf8'), ensure_ascii=False, indent=2)
    print(place, len(objs), 'objects')
