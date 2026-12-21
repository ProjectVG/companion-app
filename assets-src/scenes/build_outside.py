"""가게 바깥: 골목에서 본 '느린 서가' 정면. 놀러 가기에서 나갈 때 잠깐 보이는 그림(V9).
사용: blender -b --factory-startup --python build_outside.py -- <preview|render> <time|all> <출력 폴더>
출력: outside-<시간대>.png(2560×1440). finish_outside.py가 webp로 바꿔 팩의 scenes/shop/에 넣고 scene.json에 outside를 적는다.
간판은 안쪽 장면(build_shop.py)의 '느린 서가'와 같다. 밤은 가게가 닫혀 간판이 꺼지고 창이 어둡다.
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

import scenelib as L  # noqa: E402

CAMERA = ((-1.6, -8.6, 1.55), (-0.5, 0.0, 1.75))
LENS = 28

CFG = {
    'day': dict(el=48, az=-35, sun=(4.2, (1.0, 0.95, 0.85)), sky=((0.62, 0.78, 1.0), 0.32), fill=(1.0, (1.0, 0.97, 0.92)), pane=0.25,
                lamps=0.0, sign=0.0, windows=0.0, exp=0.0),
    'late': dict(el=22, az=-48, sun=(4.6, (1.0, 0.72, 0.42)), sky=((0.95, 0.72, 0.55), 0.28), fill=(1.0, (1.0, 0.85, 0.7)), pane=0.7,
                 lamps=0.5, sign=0.0, windows=0.0, exp=0.0),
    'evening': dict(el=4, az=-60, sun=(0.9, (1.0, 0.55, 0.35)), sky=((0.55, 0.38, 0.45), 0.12), fill=(0.7, (0.95, 0.75, 0.75)), pane=1.0,
                    lamps=1.0, sign=1.0, windows=1.0, exp=-0.15),
    'night': dict(el=-5, az=0, sun=(0.0, (0.5, 0.6, 1.0)), sky=((0.05, 0.08, 0.22), 0.03), fill=(0.25, (0.40, 0.50, 1.0)), pane=0.55,
                  lamps=1.6, sign=0.0, windows=1.0, exp=-0.4, moon=(1.0, (0.40, 0.55, 1.0))),
}
BANDS = {
    'day': ((0.62, 0.58, 0.72), (0.86, 0.82, 0.86), (1.0, 0.98, 0.94)),
    'late': ((0.56, 0.48, 0.64), (0.84, 0.74, 0.76), (1.0, 0.93, 0.84)),
    'evening': ((0.38, 0.28, 0.38), (0.62, 0.48, 0.52), (0.98, 0.83, 0.68)),
    'night': ((0.07, 0.10, 0.26), (0.20, 0.24, 0.48), (1.0, 0.78, 0.55)),
}


def build(seed=3):
    rnd = random.Random(seed)
    L.reset()
    m = {
        'walk': L.new_material('walk', (0.70, 0.66, 0.60, 1)),
        'road': L.new_material('road', (0.36, 0.37, 0.42, 1)),
        'curb': L.new_material('curb', (0.82, 0.80, 0.74, 1)),
        'wall': L.new_material('wall', (0.93, 0.84, 0.66, 1)),
        'base': L.new_material('base', (0.30, 0.47, 0.42, 1)),
        'wood': L.new_material('wood', (0.45, 0.30, 0.20, 1)),
        'frame': L.new_material('frame', (0.24, 0.18, 0.15, 1)),
        'door': L.new_material('door', (0.26, 0.42, 0.36, 1)),
        'awn_a': L.new_material('awn_a', (0.78, 0.36, 0.28, 1)),
        'awn_b': L.new_material('awn_b', (0.95, 0.90, 0.78, 1)),
        'pot': L.new_material('pot', (0.78, 0.46, 0.34, 1)),
        'leaf': L.new_material('leaf', (0.30, 0.52, 0.30, 1)),
        'leaf2': L.new_material('leaf2', (0.22, 0.42, 0.28, 1)),
        'trunk': L.new_material('trunk', (0.38, 0.27, 0.2, 1)),
        'chalk': L.new_material('chalk', (0.16, 0.20, 0.19, 1)),
        'pole': L.new_material('pole', (0.2, 0.2, 0.22, 1)),
        'book_a': L.new_material('book_a', (0.55, 0.27, 0.22, 1)),
        'book_b': L.new_material('book_b', (0.28, 0.40, 0.45, 1)),
        'book_c': L.new_material('book_c', (0.85, 0.72, 0.45, 1)),
        'inside': L.new_material('inside', (0.20, 0.14, 0.10, 1)),
    }
    pane_mat = L.new_material('pane', (0.35, 0.28, 0.22, 1), (1.0, 0.78, 0.45, 1), 0.0)
    door_glass = L.new_material('dglass', (0.35, 0.28, 0.22, 1), (1.0, 0.78, 0.45, 1), 0.0)
    sign_mat = L.new_material('sign', (1.0, 0.82, 0.5, 1), (1.0, 0.7, 0.35, 1), 0.0)
    lamp_mat = L.new_material('lamp', (1.0, 0.85, 0.6, 1), (1.0, 0.8, 0.45, 1), 0.0)
    win_m = [L.new_material(f'ow{i}', (0.55, 0.64, 0.70, 1), (1, 0.8, 0.45, 1), 0.0) for i in range(5)]

    # 길과 보도
    L.box('road', (60, 12, 0.1), (0, -9.2, -0.05), m['road'], 'back')
    L.box('walk', (60, 3.2, 0.14), (0, -1.6, 0.0), m['walk'], 'mid')
    L.box('curb', (60, 0.2, 0.18), (0, -3.25, 0.0), m['curb'], 'mid')
    for i in range(14):
        L.box(f'tile{i}', (0.04, 3.2, 0.005), (-9 + i * 1.4, -1.6, 0.072), m['curb'], 'mid')
    # 하늘·아득한 건물·옆 건물
    sky_m = L.sky_bands(34, z0=-1.0, z1=14, n=12)
    L.far_skyline(14.0, rnd, color=(0.62, 0.66, 0.80))
    L.opposite_building('nb_l', -13.5, -3.6, 0.2, 4.6, (0.80, 0.62, 0.52, 1), (0.40, 0.28, 0.24, 1), 5, 3, rnd, win_m, wz0=0.9)
    L.opposite_building('nb_r', 3.7, 12.0, 0.2, 3.5, (0.62, 0.72, 0.66, 1), (0.34, 0.30, 0.28, 1), 6, 2, rnd, win_m, wz0=0.9)
    # 가게 정면
    L.box('facade', (7.4, 0.5, 3.7), (0, 0.25, 1.85), m['wall'], 'mid')
    L.box('facade_base', (7.4, 0.54, 0.75), (0, 0.23, 0.45), m['base'], 'mid')
    L.box('cornice', (7.7, 0.7, 0.16), (0, -0.05, 3.72), m['frame'], 'mid')
    # 큰 유리창(왼쪽): 안쪽 불빛이 비치는 판과 창살, 책 그림자
    wx0, wx1, wz0, wz1 = -3.1, -0.55, 0.95, 2.55
    wm = (wx0 + wx1) / 2
    L.box('pane', (wx1 - wx0, 0.05, wz1 - wz0), (wm, -0.02, (wz0 + wz1) / 2), pane_mat, 'mid')
    for i, x in enumerate((wm - 0.62, wm + 0.62)):
        for j, z in enumerate((1.18, 1.58, 1.98)):
            for k in range(5):
                L.box(f'bk{i}{j}{k}', (0.1, 0.04, 0.22 + 0.04 * ((k * 3 + j) % 3)), (x - 0.4 + k * 0.2, -0.05, z),
                      m[('book_a', 'book_b', 'book_c')[(k + j + i) % 3]], 'mid')
        L.box(f'bsh{i}', (1.0, 0.05, 0.03), (x, -0.045, 1.06), m['frame'], 'mid')
    for name, size, loc in (('f_t', (wx1 - wx0 + 0.2, 0.12, 0.1), (wm, -0.06, wz1 + 0.05)), ('f_b', (wx1 - wx0 + 0.3, 0.2, 0.1), (wm, -0.1, wz0 - 0.05)),
                            ('f_l', (0.1, 0.12, wz1 - wz0), (wx0 - 0.05, -0.06, (wz0 + wz1) / 2)), ('f_r', (0.1, 0.12, wz1 - wz0), (wx1 + 0.05, -0.06, (wz0 + wz1) / 2)),
                            ('f_m', (0.06, 0.1, wz1 - wz0), (wm, -0.07, (wz0 + wz1) / 2)), ('f_h', (wx1 - wx0, 0.1, 0.06), (wm, -0.07, wz0 + (wz1 - wz0) * 0.72))):
        L.box(name, size, loc, m['frame'], 'mid')
    # 문(오른쪽)
    L.box('door', (1.15, 0.08, 2.35), (1.5, -0.05, 1.18), m['door'], 'mid')
    L.box('door_glass', (0.8, 0.05, 1.1), (1.5, -0.1, 1.55), door_glass, 'mid')
    L.box('door_f', (1.35, 0.12, 2.5), (1.5, -0.01, 1.25), m['frame'], 'mid')
    L.box('door_f_in', (1.2, 0.1, 2.38), (1.5, -0.06, 1.19), m['door'], 'mid')
    L.box('door_glass2', (0.82, 0.05, 1.12), (1.5, -0.12, 1.55), door_glass, 'mid')
    L.cyl('knob', 0.035, 0.05, (1.98, -0.12, 1.1), m['frame'], 'mid', rot=(90, 0, 0), verts=12)
    L.box('step', (1.5, 0.45, 0.12), (1.5, -0.35, 0.06), m['curb'], 'mid')
    # 차양(줄무늬)과 간판
    for i in range(14):
        x = -3.4 + i * 0.52
        a = L.box(f'awn{i}', (0.52, 1.0, 0.07), (x + 0.26, -0.55, 2.78), m['awn_a'] if i % 2 == 0 else m['awn_b'], 'mid', rot=(-12, 0, 0))
    L.box('sign_board', (3.5, 0.14, 0.62), (-1.8, -0.1, 3.3), m['wood'], 'mid')
    fnt = bpy.data.fonts.load('C:/Windows/Fonts/malgunbd.ttf')
    bpy.ops.object.text_add(location=(-1.8, -0.2, 3.3), rotation=L.rad(90, 0, 0))
    txt = bpy.context.active_object
    txt.name = 'sign_text'
    txt.data.body = '느린 서가'
    txt.data.font = fnt
    txt.data.size = 0.36
    txt.data.extrude = 0.02
    txt.data.align_x = 'CENTER'
    txt.data.align_y = 'CENTER'
    txt.data.materials.append(sign_mat)
    bpy.ops.object.convert(target='MESH')
    txt = bpy.context.active_object
    txt['no_outline'] = True
    L.move_to(txt, 'mid')
    # 벽등과 화분, 입간판
    L.sphere('wall_lamp', 0.12, (0.45, -0.25, 2.3), lamp_mat, 'mid')
    L.cyl('wl_arm', 0.015, 0.25, (0.45, -0.12, 2.3), m['frame'], 'mid', rot=(90, 0, 0), verts=8)
    for i, (x, s) in enumerate(((-3.5, 1.0), (2.75, 0.85))):
        L.cyl(f'pot{i}', 0.24 * s, 0.4 * s, (x, -0.55, 0.2 + 0.07), m['pot'], 'mid', verts=14)
        for k, (dx, dz, r) in enumerate(((0, 0.55, 0.28), (-0.15, 0.4, 0.2), (0.15, 0.42, 0.2))):
            L.sphere(f'pl{i}{k}', r * s, (x + dx * s, -0.55, 0.3 + dz * s + 0.1), m['leaf'] if k % 2 == 0 else m['leaf2'], 'mid', scale=(1, 0.8, 1))
    L.box('chalk_board', (0.6, 0.05, 0.85), (-0.2, -1.5, 0.62), m['chalk'], 'mid', rot=(-8, 0, 12))
    L.box('chalk_frame', (0.66, 0.04, 0.91), (-0.2, -1.47, 0.62), m['wood'], 'mid', rot=(-8, 0, 12))
    for sx in (-0.45, 0.05):
        L.box('chalk_leg', (0.04, 0.5, 0.05), (sx, -1.28, 0.16), m['wood'], 'mid', rot=(-30, 0, 12))
    # 가로등과 가로수
    L.cyl('pole', 0.05, 3.6, (-4.7, -2.9, 1.9), m['pole'], 'mid', verts=10)
    bulb = L.sphere('street_bulb', 0.2, (-4.7, -2.9, 3.8), L.new_material('street_bulb', (1, 0.9, 0.6, 1), (1, 0.8, 0.45, 1), 0.0), 'mid')
    L.cyl('t_trunk', 0.13, 2.4, (4.9, -2.6, 1.2), m['trunk'], 'mid', verts=10)
    for i, (dx, dz, r) in enumerate(((0, 3.1, 1.0), (-0.8, 2.7, 0.65), (0.8, 2.8, 0.7), (0.1, 3.8, 0.65), (-0.5, 3.4, 0.5), (0.6, 3.5, 0.5))):
        L.sphere(f'tree{i}', r, (4.9 + dx, -2.6, dz), m['leaf'] if i % 2 == 0 else m['leaf2'], 'mid', scale=(1.0, 0.6, 0.9))

    sun = L.add_light('SUN', 'sun', (0, -8, 8), 3.0, size=1.5)
    fill = L.add_light('AREA', 'fill', (-1.0, -9.0, 3.5), 700, size=9.0, rot=(85, 0, 0))
    street = L.add_light('POINT', 'street', (-4.7, -3.2, 3.8), 0, color=(1, 0.8, 0.5), size=0.2)
    lamp_l = L.add_light('POINT', 'wall_lamp_l', (0.45, -0.6, 2.3), 0, color=(1, 0.78, 0.5), size=0.15)
    sign_l = L.add_light('AREA', 'sign_l', (-1.8, -1.2, 3.3), 0, color=(1.0, 0.75, 0.4), size=3.0, rot=(90, 0, 0))
    halos = {
        'street': L.halo('street', (-4.7, -2.95, 3.8), 0.7, CAMERA[0], 'mid'),
        'lamp': L.halo('lamp', (0.45, -0.3, 2.3), 0.45, CAMERA[0], 'mid'),
        'sign': L.halo('sign', (-1.8, -0.3, 3.3), 2.2, CAMERA[0], 'mid'),
    }
    for o in bpy.data.objects:
        if o.name.startswith(('tree', 'nb_', 'opp_', 'sky', 't_trunk')):
            o.visible_shadow = False
    L.toonify_all()
    return dict(sun=sun, fill=fill, street=street, lamp=lamp_l, sign_l=sign_l, halos=halos, pane=pane_mat, dglass=door_glass,
                sign=sign_mat, lampmat=lamp_mat, bulb=bulb.data.materials[0], skyp=sky_m, opp=win_m)


def _emit(mat, rgb, k):
    g = next(n for n in mat.node_tree.nodes if n.type == 'GROUP')
    g.inputs['Emission'].default_value = (rgb[0] * k, rgb[1] * k, rgb[2] * k, 1)


def apply_time(rig, t):
    c = CFG[t]
    L.set_toon_bands(*BANDS[t])
    el, az = math.radians(c['el']), math.radians(c['az'])
    d = Vector((math.sin(-az) * math.cos(el), math.cos(az) * math.cos(el), -math.sin(el)))   # 앞(길)쪽에서 정면으로 비춘다
    if c['el'] < 0:
        e, col = c.get('moon', (0.0, (0.5, 0.6, 1)))
        d = Vector((0.3, 0.5, -0.8)).normalized()
    else:
        e, col = c['sun']
    rig['sun'].rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    rig['sun'].data.energy, rig['sun'].data.color = e, col
    L.world_color(*c['sky'])
    rig['fill'].data.energy, rig['fill'].data.color = 700 * c['fill'][0], c['fill'][1]
    rig['street'].data.energy = 300 * c['lamps']
    rig['lamp'].data.energy = 40 * c['lamps']
    rig['sign_l'].data.energy = 220 * c['sign']
    L.set_sky(rig['skyp'], t)
    L.set_windows(rig['opp'], c['windows'])
    _emit(rig['pane'], (1.0, 0.78, 0.45), 1.0 * c['pane'])
    _emit(rig['dglass'], (1.0, 0.78, 0.45), 0.9 * c['pane'])
    _emit(rig['sign'], (1.0, 0.72, 0.35), 1.0 * (0.12 + 0.88 * c['sign']))   # 낮에도 글씨가 읽히도록 약하게 남긴다
    _emit(rig['lampmat'], (1.0, 0.8, 0.45), min(c['lamps'], 1.0))
    _emit(rig['bulb'], (1.0, 0.85, 0.5), min(c['lamps'], 1.0))
    bpy.context.scene.view_settings.exposure = c['exp']
    L.set_halo(rig['halos']['street'], 0.8 * min(c['lamps'], 1.0), (1.0, 0.8, 0.45))
    L.set_halo(rig['halos']['lamp'], 0.6 * min(c['lamps'], 1.0), (1.0, 0.7, 0.35))
    L.set_halo(rig['halos']['sign'], 0.5 * c['sign'], (1.0, 0.7, 0.3))


def main():
    a = L.args()
    mode, which, out = a[0], a[1], a[2]
    rig = build()
    final = mode == 'render'
    L.setup_render(2560 if final else 1280, 1440 if final else 720, 64 if final else 16)
    L.make_camera(*CAMERA, lens=LENS)
    os.makedirs(out, exist_ok=True)
    for t in (L.TIMES if which == 'all' else (which,)):
        apply_time(rig, t)
        L.reset_visibility()
        L.render_still(os.path.join(out, f'outside-{t}.png'))


if __name__ == '__main__':
    main()
