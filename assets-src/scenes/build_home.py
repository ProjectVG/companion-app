"""서하네: 망원동 빌라 원룸. 카메라는 터진 앞벽에서 안쪽(창쪽 벽)을 본다. 왼쪽 벽은 주방, 오른쪽 벽은 책장.
사용: blender -b --factory-startup --python build_home.py -- <preview|render> <time|all> <출력>
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

import scenelib as L  # noqa: E402
from defs_home import OBJECTS  # noqa: E402

W, H = 5.0, 4.3
CEIL = 2.65
FAR = H
CAMERA = ((-1.15, -2.3, 1.38), (0.55, 3.5, 1.12))
LENS = 30
SEOHA_FOOT = (0.3, 2.7, 0.0)
CAT_BOX = ((1.6, FAR - 0.95, 0.62), (2.1, FAR - 0.25, 0.98))
# 먼지가 앉는 자리(발 위치): 침대 오른쪽, 왼쪽
CAT_SPOTS = [(0.95, FAR - 0.6, 0.55), (1.15, 2.2, 0.013)]


def srgb(*c):
    return c


def build(seed=11):
    rnd = random.Random(seed)
    L.reset()
    mat = {
        'floor': L.textured_material('floor', 'wooden_floor_02', 0.6, (1.0, 0.88, 0.72, 1), rotate=90, amount=0.45),
        'plaster': L.textured_material('plaster', 'white_plaster_02', 0.5, (0.98, 0.88, 0.70, 1), amount=0.3),
        'wain': L.new_material('wain', (0.78, 0.55, 0.50, 1)),
        'trim': L.new_material('trim', (0.93, 0.88, 0.78, 1)),
        'ceil': L.new_material('ceil', (0.95, 0.89, 0.78, 1)),
        'wood': L.textured_material('wood', 'oak_veneer_01', 0.7, (0.95, 0.78, 0.58, 1), amount=0.6),
        'rug': L.new_material('rug', (0.52, 0.66, 0.60, 1)),
        'rug2': L.new_material('rug2', (0.93, 0.86, 0.70, 1)),
        'curtain': L.new_material('curtain', (0.96, 0.84, 0.66, 1)),
        'curtain2': L.new_material('curtain2', (0.90, 0.74, 0.56, 1)),
        'frame': L.new_material('frame', (0.93, 0.90, 0.84, 1)),
        'fridge': L.new_material('fridge', (0.88, 0.90, 0.88, 1)),
        'handle': L.new_material('handle', (0.55, 0.57, 0.58, 1)),
        'counter': L.new_material('counter', (0.78, 0.66, 0.50, 1)),
        'blanket': L.new_material('blanket', (0.55, 0.66, 0.62, 1)),
        'blanket2': L.new_material('blanket2', (0.92, 0.80, 0.62, 1)),
        'paper': L.new_material('paper', (0.97, 0.94, 0.86, 1)),
        'leaf': L.new_material('leaf', (0.30, 0.52, 0.30, 1)),
        'out_brick': L.textured_material('out_brick', 'brick_wall_006', 0.4, (0.85, 0.60, 0.50, 1)),
        'road': L.new_material('road', (0.52, 0.50, 0.50, 1)),
        'dark': L.new_material('dark', (0.28, 0.20, 0.15, 1)),
        'mug': L.new_material('mug', (0.95, 0.93, 0.88, 1)),
    }
    # ── 구조(back) ──
    L.box('floor', (W, H + 0.4, 0.1), (0, H / 2 - 0.2, -0.05), mat['floor'], 'back')
    wx0, wx1, wz0, wz1 = -2.0, -0.45, 0.95, 2.15
    t = 0.25
    cy = FAR + t / 2
    L.box('wall_r', (W / 2 - wx1, t, CEIL), ((wx1 + W / 2) / 2, cy, CEIL / 2), mat['plaster'], 'back')
    L.box('wall_l', (wx0 + W / 2, t, CEIL), ((wx0 - W / 2) / 2, cy, CEIL / 2), mat['plaster'], 'back')
    L.box('wall_b', (wx1 - wx0, t, wz0), ((wx0 + wx1) / 2, cy, wz0 / 2), mat['plaster'], 'back')
    L.box('wall_t', (wx1 - wx0, t, CEIL - wz1), ((wx0 + wx1) / 2, cy, (wz1 + CEIL) / 2), mat['plaster'], 'back')
    L.box('wain_far', (W, 0.04, 0.9), (0, FAR - 0.02, 0.45), mat['wain'], 'back')
    L.box('wain_far_trim', (W, 0.06, 0.05), (0, FAR - 0.03, 0.92), mat['trim'], 'back')
    for side, x in (('l', -W / 2 - 0.125), ('r', W / 2 + 0.125)):
        L.box('side_' + side, (0.25, H + 0.4, CEIL), (x, H / 2 - 0.2, CEIL / 2), mat['plaster'], 'back')
        sx = -W / 2 + 0.02 if side == 'l' else W / 2 - 0.02
        L.box('wain_' + side, (0.04, H, 0.9), (sx, H / 2, 0.45), mat['wain'], 'back')
        L.box('wain_trim_' + side, (0.06, H, 0.05), (sx * 0.995, H / 2, 0.92), mat['trim'], 'back')
    L.box('ceil', (W + 0.5, H + 0.6, 0.15), (0, H / 2 - 0.2, CEIL + 0.07), mat['ceil'], 'back')
    L.box('baseboard', (W, 0.05, 0.1), (0, FAR - 0.025, 0.05), mat['trim'], 'back')
    for side in (-1, 1):
        L.box('base_s', (0.05, H, 0.1), (side * (W / 2 - 0.025), H / 2, 0.05), mat['trim'], 'back')
    # 창틀
    fy = FAR - 0.03
    for name, size, loc in (
        ('f_top', (wx1 - wx0 + 0.14, 0.12, 0.07), ((wx0 + wx1) / 2, fy, wz1 + 0.035)),
        ('f_bot', (wx1 - wx0 + 0.24, 0.18, 0.06), ((wx0 + wx1) / 2, fy - 0.03, wz0 - 0.03)),
        ('f_l', (0.07, 0.12, wz1 - wz0), (wx0 - 0.035, fy, (wz0 + wz1) / 2)),
        ('f_r', (0.07, 0.12, wz1 - wz0), (wx1 + 0.035, fy, (wz0 + wz1) / 2)),
        ('f_mid', (0.05, 0.08, wz1 - wz0), ((wx0 + wx1) / 2, fy + 0.05, (wz0 + wz1) / 2)),
        ('f_h', (wx1 - wx0, 0.08, 0.05), ((wx0 + wx1) / 2, fy + 0.05, wz0 + (wz1 - wz0) * 0.62)),
    ):
        L.box(name, size, loc, mat['frame'], 'back')
    # 창 밖: 하늘 띠, 아득한 건물, 맞은편 빌라 둘, 가로수
    OPP = FAR + 7.0
    L.box('road', (40, 8, 0.1), (0, FAR + 4.0, -0.05), mat['road'], 'back')
    sky_m = L.sky_bands(FAR + 30)
    L.far_skyline(OPP + 4.0, random.Random(5))
    win_m = [L.new_material(f'ow{i}', (0.55, 0.64, 0.70, 1), (1, 0.8, 0.45, 1), 0.0) for i in range(5)]
    rnd = random.Random(11)
    L.opposite_building('opp_a', -7.0, -2.3, OPP, 2.45, (0.92, 0.84, 0.70, 1), (0.40, 0.30, 0.26, 1), 4, 2, rnd, win_m)
    L.opposite_building('opp_b', -2.2, 2.0, OPP, 1.75, (0.76, 0.46, 0.38, 1), (0.34, 0.24, 0.22, 1), 4, 1, rnd, win_m, wz0=0.45)
    L.opposite_building('opp_c', 2.1, 7.0, OPP, 3.2, (0.62, 0.72, 0.66, 1), (0.34, 0.30, 0.28, 1), 5, 3, rnd, win_m)
    leaf2 = L.new_material('leaf2', (0.22, 0.42, 0.28, 1))
    L.street_tree('tree', -2.4, FAR + 3.8, 0.7, L.new_material('trunk', (0.38, 0.27, 0.2, 1)), mat['leaf'], leaf2)
    # 둥근 깔개
    L.cyl('rug', 1.25, 0.012, (0.15, 2.3, 0.006), mat['rug'], 'back', verts=40)
    L.cyl('rug_in', 1.0, 0.014, (0.15, 2.3, 0.007), mat['rug2'], 'back', verts=40)
    # ── 커튼(window 물건) ──
    cz0, cz1 = 0.55, 2.4
    for name, x0, x1, m in (('curtain_l', wx0 - 0.5, wx0 + 0.02, 'curtain'), ('curtain_r', wx1 - 0.02, wx1 + 0.5, 'curtain2')):
        for k in range(5):   # 주름
            xx = x0 + (x1 - x0) * (k + 0.5) / 5
            c = L.box(f'{name}{k}', ((x1 - x0) / 5 + 0.01, 0.06 + (k % 2) * 0.03, cz1 - cz0), (xx, FAR - 0.12 - (k % 2) * 0.02, (cz0 + cz1) / 2), mat[m], 'mid')
            c['obj_id'] = 'window'
    rod = L.cyl('rod', 0.015, wx1 - wx0 + 1.2, ((wx0 + wx1) / 2, FAR - 0.1, cz1 + 0.04), mat['dark'], 'mid', rot=(0, 90, 0))
    rod['obj_id'] = 'window'
    sill = L.box('sill', (wx1 - wx0 + 0.3, 0.3, 0.05), ((wx0 + wx1) / 2, FAR - 0.16, wz0 - 0.02), mat['frame'], 'mid')
    sill['obj_id'] = 'window'
    pot = L.load_model('planter_pot_clay', obj_id='window')
    L.put(pot, -0.8, FAR - 0.2, wz0 + 0.0)
    # ── 책상(desk) ──
    dk_x, dk_y = -1.2, FAR - 0.42
    top = L.box('desk_top', (1.35, 0.6, 0.045), (dk_x, dk_y, 0.74), mat['wood'], 'mid')
    top['obj_id'] = 'desk'
    for sx in (-0.62, 0.62):
        for sy in (-0.25, 0.25):
            lg = L.box('desk_leg', (0.045, 0.045, 0.72), (dk_x + sx, dk_y + sy, 0.36), mat['wood'], 'mid')
            lg['obj_id'] = 'desk'
    lap = L.load_model('classic_laptop', obj_id='desk')
    L.put(lap, dk_x + 0.2, dk_y + 0.05, 0.765, rot=(0, 0, 8))
    mug = L.cyl('mug', 0.04, 0.09, (dk_x - 0.35, dk_y - 0.12, 0.81), mat['mug'], 'mid', verts=20)
    mug['obj_id'] = 'desk'
    for i, c in enumerate(((0.55, 0.27, 0.22, 1), (0.28, 0.40, 0.45, 1), (0.85, 0.72, 0.45, 1))):
        b = L.box(f'dbook{i}', (0.24 - 0.02 * i, 0.17, 0.035), (dk_x - 0.5, dk_y + 0.12, 0.78 + 0.036 * i), L.new_material(f'db{i}', c), 'mid', rot=(0, 0, rnd.uniform(-12, 12)))
        b['obj_id'] = 'desk'
    # 스탠드(책상 등)
    lamp_mat = L.new_material('desklamp', (0.95, 0.85, 0.6, 1), (1.0, 0.8, 0.45, 1), 0.0)
    L.cyl('dl_base', 0.07, 0.02, (dk_x - 0.55, dk_y + 0.18, 0.775), mat['dark'], 'mid')['obj_id'] = 'desk'
    L.cyl('dl_arm', 0.008, 0.38, (dk_x - 0.55, dk_y + 0.18, 0.97), mat['dark'], 'mid')['obj_id'] = 'desk'
    sh = L.cyl('dl_shade', 0.09, 0.1, (dk_x - 0.5, dk_y + 0.16, 1.18), lamp_mat, 'mid')
    sh['obj_id'] = 'desk'
    # 의자(전경 왼쪽, 책상 쪽을 향함)
    chair = L.load_model('modern_arm_chair_01', obj_id='desk')
    L.put(chair, -0.3, FAR - 1.15, 0, rot=(0, 0, 160))
    clo, chi = L.world_bounds(chair)
    cxm, cym = (clo.x + chi.x) / 2, (clo.y + chi.y) / 2
    seat_z = clo.z + (chi.z - clo.z) * 0.45
    # 서하가 잠깐 비운 자리: 의자에 접힌 담요를 걸쳐 두었다
    # 접힌 담요: 의자 등받이 위에 줄무늬 천을 접어 걸치고 한 자락을 앞(카메라 쪽)으로 늘어뜨린다
    fold = [mat['blanket'], L.new_material('throw2', (0.86, 0.62, 0.45, 1)), mat['blanket']]
    top = chi.z + 0.03
    for i, (size, off, rot) in enumerate((((0.50, 0.14, 0.05), (0.0, 0.0, 0.0), 3), ((0.48, 0.13, 0.045), (0.0, 0.0, 0.05), -3),
                                          ((0.46, 0.12, 0.04), (0.01, 0.0, 0.095), 4))):
        b = L.box(f'throw{i}', size, (cxm + off[0], clo.y + 0.12 + off[1], top + off[2]), fold[i], 'mid', rot=(0, 0, rot))
        b['obj_id'] = 'desk'
    for k in range(3):   # 늘어진 자락(등받이 앞면)
        t = L.box(f'throw_tail{k}', (0.12, 0.035, 0.30 - 0.04 * k), (cxm - 0.14 + 0.14 * k, clo.y + 0.03, top - 0.16 + 0.02 * k),
                  fold[(k + 1) % 2], 'mid', rot=(0, 0, 0))
        t['obj_id'] = 'desk'
    # ── 침대(bed) ──
    bed = L.load_model('vintage_day_bed', obj_id='bed')
    L.put(bed, 1.4, FAR - 0.55, 0, rot=(0, 0, 0))
    lo, hi = L.world_bounds(bed)
    print('BED', tuple(lo), tuple(hi))
    for i, (px, c) in enumerate(((0.75, 'blanket'), (0.95, 'blanket2'))):
        pl = L.load_model('throw_pillows_01', obj_id='bed')
        L.put(pl, 0.85 + i * 0.5, FAR - 0.55, hi.z * 0.45 if False else 0.42, rot=(0, 0, 10 * (i * 2 - 1)))
    blanket = L.box('blanket', (1.0, 0.7, 0.07), (1.65, FAR - 0.55, 0.50), mat['blanket'], 'mid', rot=(0, 0, 0))
    blanket['obj_id'] = 'bed'
    # 협탁
    ns = L.load_model('painted_wooden_nightstand')
    L.put(ns, 0.1, FAR - 0.35, 0)
    clock_mat = L.new_material('aclock', (0.12, 0.12, 0.14, 1), (0.4, 1.0, 0.6, 1), 0.0)
    ac = L.box('alarm_clock', (0.14, 0.06, 0.09), (0.1, FAR - 0.35, 0.72), clock_mat, 'mid')
    ac['no_outline'] = True
    # ── 오른쪽 벽: 책장(bookshelf) ──
    book_mats = [L.new_material(f'bk{i}', c) for i, c in enumerate((
        (0.55, 0.27, 0.22, 1), (0.28, 0.40, 0.45, 1), (0.85, 0.72, 0.45, 1), (0.36, 0.45, 0.33, 1),
        (0.72, 0.52, 0.40, 1), (0.88, 0.85, 0.75, 1), (0.30, 0.28, 0.40, 1), (0.78, 0.40, 0.35, 1)))]
    for yy in (3.4,):
        sh = L.load_model('wooden_bookshelf_worn', obj_id='bookshelf')
        L.put(sh, W / 2 - 0.34, yy - 0.15, 0, rot=(0, 0, 90))
    bx = W / 2 - 0.3
    for yy in (3.4,):
        for z in (0.40, 0.82, 1.25, 1.68):
            y = yy - 0.15 - 0.6
            while y < yy - 0.15 + 0.58:
                w = rnd.uniform(0.03, 0.06)
                h = rnd.uniform(0.2, 0.3)
                if rnd.random() < 0.08:
                    y += 0.12
                    continue
                b = L.box('book', (0.2, w, h), (bx, y + w / 2, z + h / 2 + 0.012), rnd.choice(book_mats), 'mid')
                b['obj_id'] = 'bookshelf'
                y += w + 0.004
    # ── 왼쪽 벽: 주방(fridge) ──
    fr = L.box('fridge', (0.68, 0.66, 1.62), (-W / 2 + 0.4, 3.3, 0.81), mat['fridge'], 'mid')
    fr['obj_id'] = 'fridge'
    L.box('fridge_line', (0.69, 0.67, 0.012), (-W / 2 + 0.4, 3.3, 1.12), mat['handle'], 'mid')['obj_id'] = 'fridge'
    L.box('fridge_h1', (0.03, 0.03, 0.34), (-W / 2 + 0.72, 3.62, 1.3), mat['handle'], 'mid')['obj_id'] = 'fridge'
    L.box('fridge_h2', (0.03, 0.03, 0.34), (-W / 2 + 0.72, 3.62, 0.82), mat['handle'], 'mid')['obj_id'] = 'fridge'
    for i, c in enumerate(((0.9, 0.5, 0.35, 1), (0.4, 0.6, 0.7, 1), (0.95, 0.85, 0.4, 1))):
        L.box(f'magnet{i}', (0.02, 0.07, 0.07), (-W / 2 + 0.75, 3.3 - 0.08 + i * 0.09, 1.45 + 0.03 * (i % 2)), L.new_material(f'mg{i}', c), 'mid')['obj_id'] = 'fridge'
    L.box('kcounter', (0.62, 1.1, 0.9), (-W / 2 + 0.37, 2.2, 0.45), mat['counter'], 'mid')
    L.box('kcounter_top', (0.68, 1.16, 0.04), (-W / 2 + 0.37, 2.2, 0.92), mat['wood'], 'mid')
    kettle = L.load_model('vintage_electric_kettle')
    L.put(kettle, -W / 2 + 0.4, 2.0, 0.94)
    # 벽 장식
    L.wall_clock((0.9, FAR - 0.04, 1.95), r=0.18, obj_id='clock')
    # 포스터와 줄전구(침대 위)
    for i, (px, pz, pw, ph, c) in enumerate(((0.95, 1.6, 0.36, 0.5, (0.85, 0.55, 0.40, 1)), (1.45, 1.75, 0.45, 0.32, (0.45, 0.60, 0.65, 1)),
                                           (1.95, 1.55, 0.3, 0.42, (0.90, 0.80, 0.50, 1)))):
        L.box(f'poster{i}', (pw + 0.04, 0.02, ph + 0.04), (px, FAR - 0.015, pz), mat['frame'], 'mid')
        L.box(f'poster_in{i}', (pw, 0.02, ph), (px, FAR - 0.03, pz), L.new_material(f'ps{i}', c), 'mid')
    fairy = L.new_material('fairy', (1.0, 0.9, 0.6, 1), (1.0, 0.75, 0.35, 1), 0.0)
    for i in range(13):
        u = i / 12
        b = L.sphere(f'fairy{i}', 0.03, (0.4 + 2.0 * u, FAR - 0.1, 2.3 - 0.16 * math.sin(math.pi * u)), fairy, 'mid')
        b['no_outline'] = True
        b.visible_shadow = False
    pl3 = L.load_model('potted_plant_01')
    L.put(pl3, 2.0, 1.0, 0)
    # ── 앞(front): 화분과 방석 ──
    L.monstera((-1.85, 0.8, 0), scale=0.6, collection='front')
    # ── 천장등 ──
    ceil_lamp = L.load_model('modern_ceiling_lamp_01')
    L.put(ceil_lamp, 0.1, 3.2, 0)
    lo, hi = L.world_bounds(ceil_lamp)
    ceil_lamp.location.z += CEIL - hi.z
    bpy.context.view_layer.update()
    cc = (lambda lo_hi: (lo_hi[0] + lo_hi[1]) / 2)(L.world_bounds(ceil_lamp))
    # ── 빛 ──
    sun = L.add_light('SUN', 'sun', (0, FAR + 6, 6), 3.0, size=1.5)
    fill = L.add_light('AREA', 'fill', (0.1, -2.2, 2.2), 100, size=6.0, rot=(80, 0, 0))
    fill2 = L.add_light('AREA', 'fill2', (0.0, 2.0, 2.5), 40, size=4.0)
    ceil_pt = L.add_light('POINT', 'ceil_pt', (cc.x, cc.y, cc.z - 0.15), 80, color=(1, 0.88, 0.65), size=0.2)
    desk_pt = L.add_light('POINT', 'desk_pt', (dk_x - 0.5, dk_y + 0.1, 1.05), 18, color=(1, 0.8, 0.5), size=0.08)
    L.toonify_all()
    halos = {
        'ceil': L.halo('ceil', (cc.x, cc.y - 0.2, cc.z - 0.2), 0.9, CAMERA[0]),
        'desk': L.halo('desk', (dk_x - 0.5, dk_y - 0.1, 1.15), 0.8, CAMERA[0]),
        'clock': L.halo('clock', (0.1, FAR - 0.35 - 0.25, 0.74), 0.45, CAMERA[0]),
    }
    for o in bpy.data.objects:
        if o.name.startswith(('tree', 'opp_', 'sky')):
            o.visible_shadow = False
    return dict(fairy=fairy, halos=halos, sun=sun, fill=fill, fill2=fill2, lamps=[ceil_pt], desk=desk_pt,
                lampmat=lamp_mat, clockmat=clock_mat, skyp=sky_m,
                opp=win_m)


CFG = {
    'day': dict(el=34, az=20, skycolor=(0.55, 0.78, 0.98), sun=(4.0, (1.0, 0.95, 0.85)), sky=((0.62, 0.78, 1.0), 0.30),
                fill=(75, (1.0, 0.96, 0.9)), lamp=0.0, exp=0.0, win=0.0),
    'late': dict(el=24, az=14, skycolor=(0.98, 0.74, 0.50), sun=(4.4, (1.0, 0.72, 0.42)), sky=((0.95, 0.72, 0.55), 0.28),
                 fill=(45, (1.0, 0.86, 0.72)), lamp=0.35, exp=0.0, win=0.0),
    'evening': dict(el=3, az=-10, skycolor=(0.42, 0.34, 0.62), sun=(0.7, (1.0, 0.55, 0.35)), sky=((0.58, 0.40, 0.42), 0.10),
                    fill=(18, (1.0, 0.82, 0.66)), lamp=1.0, exp=-0.15, win=1.0),
    'night': dict(el=-5, az=0, skycolor=(0.05, 0.08, 0.20), sun=(0.0, (0.5, 0.6, 1.0)), sky=((0.05, 0.08, 0.20), 0.06),
                  fill=(2, (0.5, 0.6, 1.0)), lamp=0.0, exp=-0.5, win=1.0, moon=(1.0, (0.45, 0.58, 1.0))),
}
BANDS = {
    'day': ((0.62, 0.58, 0.72), (0.86, 0.82, 0.86), (1.0, 0.98, 0.94)),
    'late': ((0.56, 0.48, 0.64), (0.84, 0.74, 0.76), (1.0, 0.93, 0.84)),
    'evening': ((0.46, 0.32, 0.34), (0.76, 0.56, 0.50), (1.0, 0.85, 0.66)),
    'night': ((0.13, 0.16, 0.30), (0.25, 0.30, 0.48), (0.85, 0.68, 0.52)),
}


def apply_time(rig, t):
    c = CFG[t]
    L.set_toon_bands(*BANDS[t])
    sun = rig['sun']
    el, az = math.radians(c['el']), math.radians(c['az'])
    d = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), -math.sin(el)))
    if c['el'] < 0:
        e, col = c['moon']
        d = Vector((0.45, -0.5, -0.74)).normalized()
    else:
        e, col = c['sun']
    sun.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    sun.data.energy, sun.data.color = e, col
    L.world_color(*c['sky'])
    rig['fill'].data.energy, rig['fill'].data.color = c['fill'][0], c['fill'][1]
    rig['fill2'].data.energy, rig['fill2'].data.color = c['fill'][0] * 0.1, c['fill'][1]
    rig['lamps'][0].data.energy = 130 * c['lamp']
    rig['desk'].data.energy = 40 * c['lamp']
    g = next(n for n in rig['lampmat'].node_tree.nodes if n.type == 'GROUP')
    g.inputs['Emission'].default_value = (1.0 * c['lamp'], 0.8 * c['lamp'], 0.45 * c['lamp'], 1)
    g = next(n for n in rig['fairy'].node_tree.nodes if n.type == 'GROUP')
    f_on = 1.0 if t in ('late', 'evening') else 0.0
    g.inputs['Emission'].default_value = (1.0 * f_on, 0.72 * f_on, 0.32 * f_on, 1)
    g = next(n for n in rig['clockmat'].node_tree.nodes if n.type == 'GROUP')
    on = 1.0 if t in ('evening', 'night') else 0.0
    g.inputs['Emission'].default_value = (0.9 * 0.35 * on, 0.2 * 0.35 * on, 0.1 * 0.35 * on, 1)   # 탁상시계 숫자는 은은한 붉은빛. 번짐은 없다
    L.set_sky(rig['skyp'], t)
    L.set_windows(rig['opp'], c['win'])
    bpy.context.scene.view_settings.exposure = c['exp']
    L.set_clock_time((0.9, FAR - 0.04, 1.95), 0.18, 0.0, *L.CLOCK_AT[t], obj_id='clock')
    L.set_halo(rig['halos']['ceil'], 0.55 * c['lamp'], (1.0, 0.7, 0.35))
    L.set_halo(rig['halos']['desk'], 0.8 * c['lamp'], (1.0, 0.75, 0.4))
    L.set_halo(rig['halos']['clock'], 0.0, (0.4, 1.0, 0.6))


def stand_in():
    m = L.new_material('_stand', (0.9, 0.3, 0.3, 1))
    o = L.cyl('_seoha', 0.2, 1.6, (SEOHA_FOOT[0], SEOHA_FOOT[1], 0.8), m, 'mid')
    o['no_outline'] = True


def meta():
    foot = L.project(SEOHA_FOOT)
    head = L.project((SEOHA_FOOT[0], SEOHA_FOOT[1], 1.62))
    return {'character': {'anchor': foot, 'scale': round((foot[1] - head[1]) * 1.06, 3)},
            'cat': L.region_rect(*CAT_BOX),
            'cat_spots': [L.region_rect((x - 0.4725, y, z - 0.1134), (x + 0.4725, y, z + 0.8316)) for x, y, z in CAT_SPOTS],
            'window': L.region_rect((-2.0, FAR, 0.95), (-0.45, FAR, 2.15))}


PHOTOS = [
    dict(name='home-desk-close', shape='sq', cam=(-0.5, 2.4, 1.3), target=(-1.3, 4.1, 0.95), lens=45, time='evening',
         tags=['home', 'desk', 'laptop'], desc='창가 책상 위 노트북과 스탠드'),
    dict(name='home-window-rain', shape='por', cam=(-0.7, 2.4, 1.4), target=(-1.3, 4.2, 1.5), lens=38, time='day', rain=True,
         tags=['home', 'window', 'rain'], desc='비 내리는 창가'),
    dict(name='home-bed-blanket', shape='por', cam=(0.9, 2.3, 1.3), target=(1.5, 4.0, 0.6), lens=34, time='late',
         tags=['home', 'bed', 'blanket'], desc='오후 빛이 드는 침대와 담요'),
    dict(name='home-shelf', shape='sq', cam=(0.6, 1.8, 1.4), target=(2.1, 3.4, 1.2), lens=36, time='day',
         tags=['home', 'books', 'shelf'], desc='방 책장'),
    dict(name='home-night-lights', shape='por', cam=(0.3, 2.0, 1.3), target=(-1.2, 4.2, 1.35), lens=32, time='night',
         tags=['home', 'night', 'lights'], desc='밤에 천장 쪽 전구 불빛'),
]
PHOTO_WINDOW = ((-2.0, FAR, 0.95), (-0.45, FAR, 2.15))


def main():
    a = L.args()
    mode, which, out = a[0], a[1], a[2]
    rig = build()
    final = mode == 'render'
    L.setup_render(2560 if final else 1280, 1440 if final else 720, 64 if final else 16)
    L.make_camera(*CAMERA, lens=LENS)
    os.makedirs(out, exist_ok=True)
    times = L.TIMES if which == 'all' else (which,)
    if mode in ('photo', 'photo-preview'):
        import photolib
        photolib.render_photos(out, PHOTOS, apply_time, rig, PHOTO_WINDOW, which, preview=mode == 'photo-preview')
        return
    if mode == 'meta':   # 렌더 없이 화면 좌표만(scene.json의 ambient.window 등)
        L.json.dump(meta(), open(os.path.join(out, 'meta.json'), 'w', encoding='utf8'), ensure_ascii=False, indent=1)
        return
    if final:
        L.json.dump(meta(), open(os.path.join(out, 'meta.json'), 'w', encoding='utf8'), ensure_ascii=False, indent=1)
        L.render_all(out, apply_time, rig, [o[0] for o in OBJECTS], times)
    else:
        stand_in()
        for t in times:
            apply_time(rig, t)
            L.render_still(os.path.join(out, f'bg-{t}.png'))


if __name__ == '__main__':
    main()
