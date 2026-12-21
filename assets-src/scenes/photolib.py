"""피드 사진: 같은 장면에서 카메라만 바꿔 찍는다(서하 없음, 한 장짜리).
세로 4:5(1600×2000)와 정사각 1:1(1600×1600)을 섞는다. 피드는 사진의 원본 비율을 따른다.
사진 하나 = dict(name, shape('sq'|'por'), cam, target, lens, time, rain, tags, desc)
"""
import json
import math
import os

import bpy

import scenelib as L

SIZES = {'sq': (1600, 1600), 'por': (1600, 2000)}
TIME_WORD = {'day': 'noon', 'late': 'afternoon', 'evening': 'evening', 'night': 'night'}
L.SKY['rain'] = ((0.46, 0.51, 0.58), (0.70, 0.74, 0.79))      # 비 오는 날의 흐린 하늘


def rain_look(rig):
    """비 오는 날: 햇빛을 거의 죽이고 하늘을 회색으로, 건너편 창은 불을 켠다."""
    rig['sun'].data.energy *= 0.18
    rig['fill'].data.energy *= 0.85
    L.set_sky(rig['skyp'], 'rain')
    L.set_windows(rig['opp'], 0.8)
    bpy.context.scene.world.node_tree.nodes['Background'].inputs['Strength'].default_value *= 0.8


def render_photos(out, specs, apply_time, rig, window_box, which='all', preview=False):
    os.makedirs(out, exist_ok=True)
    meta = []
    for spec in specs:
        if which != 'all' and spec['name'] != which:
            continue
        w, h = SIZES[spec['shape']]
        k = 0.4 if preview else 1.0
        L.setup_render(int(w * k), int(h * k), 12 if preview else 64)
        for o in [o for o in bpy.data.objects if o.type == 'CAMERA']:
            bpy.data.objects.remove(o, do_unlink=True)
        L.make_camera(spec['cam'], spec['target'], lens=spec['lens'])
        apply_time(rig, spec['time'])
        if spec.get('rain'):
            rain_look(rig)
        L.reset_visibility()
        L.render_still(os.path.join(out, spec['name'] + '.png'))
        rect = L.region_rect(*window_box)
        meta.append(dict(name=spec['name'], shape=spec['shape'], time=TIME_WORD[spec['time']], rain=bool(spec.get('rain')),
                         window=rect, tags=spec['tags'], desc=spec['desc']))
    json.dump(meta, open(os.path.join(out, 'photos-meta.json'), 'w', encoding='utf8'), ensure_ascii=False, indent=1)
