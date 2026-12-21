"""가게: 망원동 골목의 작은 책방 겸 카페 '느린 서가'. 카메라는 터진 앞벽에서 안쪽(창쪽 벽)을 본다.
사용: blender -b --factory-startup --python build_shop.py -- <preview|render> <time|all> <출력>
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

import scenelib as L  # noqa: E402

W, H = 6.6, 4.8          # 방 가로(x), 깊이(y)
CEIL = 3.05
FAR = H                   # 창쪽 벽의 안쪽 면
CAMERA = ((-0.9, -3.1, 1.5), (0.45, 3.6, 1.25))
LENS = 30


def build(seed=7):
    rnd = random.Random(seed)
    L.reset()
    mat = {
        'floor': L.textured_material('floor', 'plank_flooring_02', 0.55, (1.0, 0.86, 0.68, 1), rotate=90, amount=0.45),
        'plaster': L.textured_material('plaster', 'white_plaster_02', 0.5, (0.98, 0.90, 0.74, 1), amount=0.35),
        'wain': L.new_material('wain', (0.45, 0.58, 0.50, 1)),
        'trim': L.new_material('trim', (0.50, 0.33, 0.21, 1)),
        'ceil': L.new_material('ceil', (0.96, 0.90, 0.78, 1)),
        'beam': L.textured_material('beam', 'dark_wood', 0.6, (0.95, 0.74, 0.55, 1), amount=0.35),
        'counter': L.new_material('counter', (0.33, 0.47, 0.41, 1)),
        'ctop': L.textured_material('ctop', 'oak_veneer_01', 0.7, (0.95, 0.78, 0.58, 1)),
        'rug': L.new_material('rug', (0.72, 0.42, 0.32, 1)),
        'rug2': L.new_material('rug2', (0.93, 0.80, 0.55, 1)),
        'out_wall': L.textured_material('out_wall', 'painted_plaster_wall', 0.35, (0.95, 0.82, 0.70, 1)),
        'out_brick': L.textured_material('out_brick', 'brick_wall_006', 0.4, (0.85, 0.55, 0.45, 1)),
        'road': L.new_material('road', (0.52, 0.50, 0.50, 1)),
        'glass_frame': L.new_material('gframe', (0.30, 0.20, 0.14, 1)),
        'cushion': L.new_material('cushion', (0.85, 0.55, 0.40, 1)),
        'curtain': L.new_material('curtain', (0.93, 0.80, 0.62, 1)),
        'pot': L.new_material('pot', (0.78, 0.45, 0.32, 1)),
        'paper': L.new_material('paper', (0.97, 0.94, 0.86, 1)),
        'leaf': L.new_material('leaf', (0.30, 0.52, 0.30, 1)),
    }
    # ── 구조(back) ──
    L.box('floor', (W, H + 0.4, 0.1), (0, H / 2 - 0.2, -0.05), mat['floor'], 'back')
    # 창쪽 벽: 창 구멍 x -2.9..-0.5, z 0.9..2.5
    wx0, wx1, wz0, wz1 = -2.95, -0.45, 0.9, 2.55
    t = 0.25
    cy = FAR + t / 2
    L.box('wall_r', (W / 2 - wx1 + 0.0, t, CEIL), ((wx1 + W / 2) / 2, cy, CEIL / 2), mat['plaster'], 'back')
    L.box('wall_l', (wx0 + W / 2, t, CEIL), ((wx0 - W / 2) / 2, cy, CEIL / 2), mat['plaster'], 'back')
    L.box('wall_b', (wx1 - wx0, t, wz0), ((wx0 + wx1) / 2, cy, wz0 / 2), mat['plaster'], 'back')
    L.box('wall_t', (wx1 - wx0, t, CEIL - wz1), ((wx0 + wx1) / 2, cy, (wz1 + CEIL) / 2), mat['plaster'], 'back')
    # 판벽(아래 1.05m 세이지색)
    L.box('wain_far', (W, 0.04, 1.05), (0, FAR - 0.02, 0.525), mat['wain'], 'back')
    L.box('wain_far_trim', (W, 0.06, 0.05), (0, FAR - 0.03, 1.07), mat['trim'], 'back')
    # 옆벽
    for side, x in (('l', -W / 2 - 0.125), ('r', W / 2 + 0.125)):
        L.box('side_' + side, (0.25, H + 0.4, CEIL), (x, H / 2 - 0.2, CEIL / 2), mat['plaster'], 'back')
        sx = -W / 2 + 0.02 if side == 'l' else W / 2 - 0.02
        L.box('wain_' + side, (0.04, H, 1.05), (sx, H / 2, 0.525), mat['wain'], 'back')
        L.box('wain_trim_' + side, (0.06, H, 0.05), (sx * 0.995, H / 2, 1.07), mat['trim'], 'back')
    L.box('ceil', (W + 0.5, H + 0.6, 0.15), (0, H / 2 - 0.2, CEIL + 0.07), mat['ceil'], 'back')
    for i, y in enumerate((0.9, 2.2, 3.5)):
        L.box(f'beam{i}', (W, 0.22, 0.2), (0, y, CEIL - 0.1), mat['beam'], 'back')
    L.box('baseboard', (W, 0.05, 0.1), (0, FAR - 0.025, 0.05), mat['trim'], 'back')
    # 창틀·살
    fy = FAR - 0.03
    for name, size, loc in (
        ('f_top', (wx1 - wx0 + 0.16, 0.12, 0.08), ((wx0 + wx1) / 2, fy, wz1 + 0.04)),
        ('f_bot', (wx1 - wx0 + 0.3, 0.2, 0.07), ((wx0 + wx1) / 2, fy - 0.04, wz0 - 0.035)),
        ('f_l', (0.08, 0.12, wz1 - wz0), (wx0 - 0.04, fy, (wz0 + wz1) / 2)),
        ('f_r', (0.08, 0.12, wz1 - wz0), (wx1 + 0.04, fy, (wz0 + wz1) / 2)),
        ('f_mid', (0.05, 0.08, wz1 - wz0), ((wx0 + wx1) / 2, fy + 0.05, (wz0 + wz1) / 2)),
        ('f_h', (wx1 - wx0, 0.08, 0.05), ((wx0 + wx1) / 2, fy + 0.05, wz0 + (wz1 - wz0) * 0.68)),
    ):
        L.box(name, size, loc, mat['glass_frame'], 'back')
    # 창 밖: 하늘 띠, 아득한 건물, 맞은편 건물 셋, 가로수, 길
    L.box('road', (40, 9, 0.1), (0, FAR + 4.5, -0.05), mat['road'], 'back')
    OPP = FAR + 8.0
    sky_m = L.sky_bands(FAR + 30)
    L.far_skyline(OPP + 4.0, rnd)
    win_m = [L.new_material(f'ow{i}', (0.55, 0.64, 0.70, 1), (1, 0.8, 0.45, 1), 0.0) for i in range(5)]
    L.opposite_building('opp_a', -8.0, -3.4, OPP, 3.1, (0.90, 0.80, 0.62, 1), (0.50, 0.33, 0.21, 1), 4, 2, rnd, win_m)
    L.opposite_building('opp_b', -3.3, -0.5, OPP, 2.15, (0.72, 0.38, 0.30, 1), (0.36, 0.22, 0.18, 1), 3, 1, rnd, win_m, wz0=0.5)
    L.opposite_building('opp_c', -0.4, 4.5, OPP, 3.6, (0.58, 0.70, 0.62, 1), (0.34, 0.30, 0.28, 1), 5, 3, rnd, win_m)
    L.box('opp_door', (0.9, 0.06, 1.6), (-1.9, OPP - 0.22, 0.8), mat['trim'], 'back')
    L.box('opp_awning', (2.0, 0.8, 0.08), (-1.9, OPP - 0.6, 1.75), L.new_material('awn', (0.7, 0.3, 0.25, 1)), 'back')
    leaf2 = L.new_material('leaf2', (0.22, 0.42, 0.28, 1))
    L.street_tree('tree', -3.9, FAR + 4.4, 0.8, L.new_material('trunk', (0.38, 0.27, 0.2, 1)), mat['leaf'] if 'leaf' in mat else leaf2, leaf2)
    lamp_pole = L.cyl('lamp_pole', 0.05, 3.4, (2.4, FAR + 3.3, 1.7), L.new_material('pole', (0.2, 0.2, 0.2, 1)), 'back')
    st_mat = L.new_material('street_bulb', (1, 0.9, 0.6, 1), (1, 0.8, 0.45, 1), 0.0)
    L.sphere('street_bulb', 0.18, (2.4, FAR + 3.3, 3.5), st_mat, 'back')
    # ── 창가 선반, 방석 ──
    L.box('sill_shelf', (1.6, 0.34, 0.06), (-1.15, FAR - 0.17, 0.92), mat['trim'], 'back')
    # ── 가구(mid) ──
    # 오른쪽 책장 둘 + 판자
    shelves = []
    for i, x in enumerate((0.85, 2.28)):
        r = L.load_model('wooden_bookshelf_worn', collection='mid', obj_id='shelf_poetry')
        L.put(r, x, FAR - 0.32, 0, rot=(0, 0, 180))
        shelves.append(r)
    lo, hi = L.world_bounds(shelves[0])
    print('SHELF bounds', tuple(lo), tuple(hi))
    print('SHELF levels')
    # 책(상자 묶음)을 칸에 채운다
    book_mats = [L.new_material(f'bk{i}', c) for i, c in enumerate((
        (0.55, 0.27, 0.22, 1), (0.28, 0.40, 0.45, 1), (0.85, 0.72, 0.45, 1), (0.36, 0.45, 0.33, 1),
        (0.72, 0.52, 0.40, 1), (0.88, 0.85, 0.75, 1), (0.30, 0.28, 0.40, 1), (0.78, 0.40, 0.35, 1)))]
    # 책은 색 3~4가지로 묶어 덩어리로 놓고, 칸마다 빈자리·눕힌 책으로 리듬을 만든다
    fams = [(book_mats[0], book_mats[7]), (book_mats[1], book_mats[6]), (book_mats[2], book_mats[5]), (book_mats[3], book_mats[4])]
    for si, sx in enumerate((0.85, 2.28)):
        for zi, z in enumerate((0.40, 0.82, 1.25, 1.68)):
            x = sx - 0.60
            end = sx + 0.60 - (0.45 if (si + zi) % 4 == 3 else 0.0)   # 몇 칸은 반만 채운다
            while x < end - 0.06:
                if rnd.random() < 0.22:
                    gap = rnd.uniform(0.14, 0.28)
                    if rnd.random() < 0.6:   # 빈자리에 눕힌 책 더미
                        for k in range(rnd.randint(2, 3)):
                            bb = L.box('book', (min(gap, 0.2), 0.2, 0.035), (x + gap / 2, FAR - 0.30, z + 0.012 + 0.018 + k * 0.037),
                                       fams[rnd.randrange(4)][k % 2], 'mid', rot=(0, 0, rnd.uniform(-6, 6)))
                            bb['obj_id'] = 'shelf_poetry'
                    x += gap
                    continue
                fam = fams[rnd.randrange(4)]
                base_h = rnd.uniform(0.22, 0.30)
                for k in range(rnd.randint(3, 7)):
                    if x > end - 0.06:
                        break
                    w = rnd.uniform(0.035, 0.055)
                    h = base_h + rnd.uniform(-0.025, 0.025)
                    b = L.box('book', (w, 0.22, h), (x + w / 2, FAR - 0.30, z + h / 2 + 0.012), fam[k % 2], 'mid')
                    b['obj_id'] = 'shelf_poetry'
                    x += w + 0.003
                if rnd.random() < 0.4:   # 덩어리 끝의 기운 책
                    w, h = 0.04, base_h
                    bb = L.box('book', (w, 0.22, h), (x + 0.05, FAR - 0.30, z + h / 2 + 0.012), fam[0], 'mid', rot=(0, 14, 0))
                    bb['obj_id'] = 'shelf_poetry'
                    x += 0.1
    # 창가 테이블 + 의자
    table = L.load_model('round_wooden_table_01', obj_id='window_table')
    table.scale = (0.8, 0.8, 0.8)
    L.put(table, -2.25, 3.15, 0)
    st1 = L.load_model('wooden_stool_01', obj_id='window_table')
    L.put(st1, -2.95, 3.0, 0, rot=(0, 0, 20))
    st2 = L.load_model('bar_chair_round_01', obj_id='window_table')
    L.put(st2, -1.55, 3.3, 0, rot=(0, 0, -15))
    tea = L.load_model('tea_set_01', obj_id='window_table')
    L.put(tea, -2.22, 3.15, 0.74)
    # 칠판
        # 천장 등
    lamps = []
    for x, y in ((-2.25, 3.15), (1.6, 3.2)):
        lamp = L.load_model('hanging_industrial_lamp')
        lamp.scale = (0.7, 0.7, 0.7)
        L.put(lamp, x, y, 0)
        lo, hi = L.world_bounds(lamp)
        lamp.location.z += CEIL - hi.z - 0.12
        bpy.context.view_layer.update()
        lamps.append((lamp, world_center(lamp)))
    # 벽 장식: 시계와 액자(그림이 들어 있다)
    L.wall_clock((0.05, FAR - 0.04, 2.28), r=0.2)
    L.wall_art((2.45, FAR - 0.03, 2.1), 0.5, 0.65, 0, scheme=0)
    L.wall_art((3.05, FAR - 0.03, 2.15), 0.4, 0.4, 0, scheme=2)
    L.wall_art((W / 2 - 0.03, 3.3, 1.7), 0.5, 0.62, -90, scheme=1)
    # 바닥 깔개
    rug = L.box('rug', (2.6, 1.7, 0.012), (-1.55, 3.0, 0.006), mat['rug'], 'back')
    L.box('rug_in', (2.3, 1.4, 0.014), (-1.55, 3.0, 0.007), mat['rug2'], 'back')
    # 고양이 방석(창가)
    L.cyl('cushion', 0.34, 0.09, (-0.15, 3.0, 0.045), mat['cushion'], 'mid', verts=28)      # 카운터 옆 바닥 방석(먼지 자리)
    # 서하가 잠깐 비운 자리: 벽 고리에 앞치마가 걸려 있다
    ap = L.new_material('apron', (0.36, 0.52, 0.42, 1))
    hem = L.new_material('apron_hem', (0.90, 0.86, 0.74, 1))
    L.cyl('hook', 0.02, 0.1, (-0.12, FAR - 0.07, 2.02), mat['trim'], 'mid', rot=(90, 0, 0), verts=10)
    for name, size, loc, m in (('apron_skirt', (0.44, 0.03, 0.36), (-0.12, FAR - 0.09, 1.50), ap),
                               ('apron_bib', (0.24, 0.03, 0.26), (-0.12, FAR - 0.09, 1.80), ap),
                               ('apron_pocket', (0.26, 0.02, 0.12), (-0.12, FAR - 0.115, 1.42), hem),
                               ('apron_waist', (0.46, 0.035, 0.04), (-0.12, FAR - 0.085, 1.68), hem),
                               ('apron_strap_l', (0.025, 0.02, 0.16), (-0.19, FAR - 0.085, 2.0), hem),
                               ('apron_strap_r', (0.025, 0.02, 0.16), (-0.05, FAR - 0.085, 2.0), hem)):
        L.box(name, size, loc, m, 'mid')
    # ── 앞(front): 카운터와 위 물건, 왼쪽 앞 화분 ──
    cz, cd = 1.02, 0.62
    cxm = 1.55
    L.box('counter_body', (3.2, cd, cz - 0.05), (cxm, 3.05, (cz - 0.05) / 2), mat['counter'], 'front')
    L.box('counter_top', (3.35, cd + 0.12, 0.06), (cxm, 3.05, cz), mat['ctop'], 'front')
    for i in range(5):
        L.box(f'panel{i}', (0.55, 0.02, cz - 0.3), (cxm - 1.3 + i * 0.65, 3.05 - cd / 2 - 0.005, (cz - 0.05) / 2),
              L.new_material(f'pn{i}', (0.29, 0.42, 0.36, 1)), 'front')
    L.box('counter_foot', (3.2, cd + 0.02, 0.08), (cxm, 3.05, 0.04), mat['trim'], 'front')
    top = cz + 0.03
    reg = L.load_model('CashRegister_01', collection='front', obj_id='counter_ledger')
    L.put(reg, 2.55, 3.05, top, rot=(0, 0, 200))
    kettle = L.load_model('vintage_electric_kettle', collection='front', obj_id='counter_kettle')
    L.put(kettle, 0.75, 3.1, top)
    cup_mat = L.new_material('cup', (0.95, 0.93, 0.88, 1))
    cup = L.cyl('mug', 0.045, 0.09, (1.12, 2.95, top + 0.045), cup_mat, 'front', verts=20)
    cup['obj_id'] = 'counter_kettle'
    ledger = L.box('ledger', (0.30, 0.22, 0.035), (1.65, 2.95, top + 0.018), L.new_material('ledger', (0.45, 0.30, 0.25, 1)), 'front', rot=(0, 0, 8))
    ledger['obj_id'] = 'counter_ledger'
    pages = L.box('ledger_pages', (0.27, 0.2, 0.02), (1.65, 2.95, top + 0.040), mat['paper'], 'front', rot=(0, 0, 8))
    pages['obj_id'] = 'counter_ledger'
    stack = []
    for i, c in enumerate(((0.55, 0.27, 0.22, 1), (0.28, 0.40, 0.45, 1), (0.85, 0.72, 0.45, 1))):
        s = L.box(f'stack{i}', (0.26 - i * 0.02, 0.18, 0.04), (2.0, 3.25, top + 0.02 + i * 0.042),
                  L.new_material(f'st{i}', c), 'front', rot=(0, 0, rnd.uniform(-10, 10)))
    L.monstera((2.55, 1.45, 0), scale=0.85, collection='front')
    basket = L.load_model('wicker_basket_01', collection='front')
    L.put(basket, -1.9, 1.2, 0)
    # ── 줄전구(보 아래로 늘어뜨린 작은 전구) ──
    fairy_mat = L.new_material('fairy', (1.0, 0.9, 0.6, 1), (1.0, 0.75, 0.35, 1), 0.0)
    n_bulbs = 15
    for i in range(n_bulbs):
        u = i / (n_bulbs - 1)
        x = -3.0 + 6.0 * u
        z = 2.78 - 0.20 * math.sin(math.pi * u)
        b = L.sphere(f'fairy{i}', 0.035, (x, FAR - 0.25, z), fairy_mat, 'mid')
        b['no_outline'] = True
        b.visible_shadow = False
    # ── 간판(창 안쪽에 붙인 불빛 글자) ──
    sign_mat = L.new_material('sign', (1.0, 0.82, 0.5, 1), (1.0, 0.7, 0.35, 1), 0.0)
    fnt = bpy.data.fonts.load('C:/Windows/Fonts/malgunbd.ttf')
    bpy.ops.object.text_add(location=(-1.7, FAR - 0.1, 2.12), rotation=L.rad(90, 0, 0))
    txt = bpy.context.active_object
    txt.name = 'sign_text'
    txt.data.body = '느린 서가'
    txt.data.font = fnt
    txt.data.size = 0.2
    txt.data.extrude = 0.012
    txt.data.align_x = 'CENTER'
    txt.scale.x = -1   # 바깥에서 읽도록 유리 안쪽 면에 칠한 글씨: 안에서는 거울상으로 보인다
    txt.data.materials.append(sign_mat)
    bpy.ops.object.convert(target='MESH')
    txt = bpy.context.active_object
    txt['no_outline'] = True
    txt['obj_id'] = 'sign'
    L.move_to(txt, 'mid')
    # 간판 발광 재질은 시간대에 따라 강도를 바꾼다
    sign_mat['sign'] = True
    # ── 빛 ──
    sun = L.add_light('SUN', 'sun', (0, FAR + 6, 6), 3.0, size=1.5)
    fill = L.add_light('AREA', 'fill', (0.2, -3.0, 2.4), 300, size=7.0, rot=(80, 0, 0))
    fill2 = L.add_light('AREA', 'fill2', (0.0, 2.2, 2.9), 60, size=5.0, rot=(0, 0, 0))
    pls = []
    for i, (lamp, c) in enumerate(lamps):
        pls.append(L.add_light('POINT', f'lamp{i}', (c.x, c.y, c.z - 0.1), 60, color=(1, 0.78, 0.5), size=0.15))
    pls.append(L.add_light('POINT', 'counter_lamp', (1.5, 3.3, 1.5), 30, color=(1, 0.75, 0.45), size=0.2))
    street = L.add_light('POINT', 'street', (2.4, FAR + 3.3, 3.5), 0, color=(1, 0.8, 0.5), size=0.2)
    halos = {}
    for i, (lamp, c) in enumerate(lamps):
        lo, hi = L.world_bounds(lamp)
        halos[f'lamp{i}'] = L.halo(f'lamp{i}', (c.x, c.y - 0.2, lo.z + 0.18), 1.1, CAMERA[0])
    halos['sign'] = L.halo('sign', (-1.7, FAR - 0.2, 2.18), 1.4, CAMERA[0])
    halos['street'] = L.halo('street', (2.4, FAR + 3.3, 3.5), 1.6, CAMERA[0], 'back')
    for o in bpy.data.objects:
        if o.name.startswith(('tree', 'opp_awning', 'lamp_pole', 'street_bulb', 'opp_wall')):
            o.visible_shadow = False   # 골목 건너편은 햇빛을 막지 않는다(실제론 더 멀고 낮다)
    L.toonify_all()
    return dict(halos=halos, sun=sun, fill=fill, fill2=fill2, lamps=pls, street=street, sign=sign_mat,
                street_bulb=st_mat, fairy=fairy_mat, skyp=sky_m, opp=win_m)


def world_center(root):
    lo, hi = L.world_bounds(root)
    return (lo + hi) / 2


# 시간대: 해 고도·방위, 해 세기·색, 하늘 색·세기, 채움, 실내등, 간판, 가로등, 노출
CFG = {
    'day': dict(el=32, az=15, skycolor=(0.55, 0.78, 0.98), sun=(4.0, (1.0, 0.95, 0.85)), sky=((0.62, 0.78, 1.0), 0.30), fill=(22, (1.0, 0.96, 0.9)),
                lamps=0.0, sign=0.0, street=0.0, exp=0.0, windows=0.0),
    'late': dict(el=25, az=18, skycolor=(0.98, 0.74, 0.50), sun=(4.6, (1.0, 0.72, 0.42)), sky=((0.95, 0.72, 0.55), 0.28), fill=(18, (1.0, 0.85, 0.7)),
                 lamps=0.45, sign=0.0, street=0.0, exp=0.0, windows=0.0),
    'evening': dict(el=3, az=-30, skycolor=(0.42, 0.34, 0.62), sun=(0.7, (1.0, 0.55, 0.35)), sky=((0.55, 0.38, 0.45), 0.10), fill=(12, (0.95, 0.75, 0.75)),
                    lamps=1.0, sign=1.0, street=1.0, exp=-0.25, windows=1.0),
    'night': dict(el=-5, az=0, skycolor=(0.05, 0.08, 0.20), sun=(0.0, (0.5, 0.6, 1.0)), sky=((0.05, 0.08, 0.22), 0.025), fill=(0.6, (0.40, 0.50, 1.0)),
                  lamps=1.9, sign=0.0, street=1.0, exp=-0.55, windows=1.0, moon=(1.1, (0.40, 0.55, 1.0))),
}


BANDS = {
    'day': ((0.62, 0.58, 0.72), (0.86, 0.82, 0.86), (1.0, 0.98, 0.94)),
    'late': ((0.56, 0.48, 0.64), (0.84, 0.74, 0.76), (1.0, 0.93, 0.84)),
    'evening': ((0.38, 0.28, 0.38), (0.62, 0.48, 0.52), (0.98, 0.83, 0.68)),
    'night': ((0.07, 0.10, 0.26), (0.20, 0.24, 0.48), (1.0, 0.78, 0.55)),
}


def apply_time(rig, t):
    c = CFG[t]
    L.set_toon_bands(*BANDS[t])
    sun = rig['sun']
    el, az = math.radians(c['el']), math.radians(c['az'])
    d = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), -math.sin(el)))
    if c['el'] < 0:   # 밤: 달빛(약하게, 위에서)
        e, col = c.get('moon', (0.0, (0.5, 0.6, 1)))
        d = Vector((0.3, -0.5, -0.8)).normalized()
    else:
        e, col = c['sun']
    sun.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    sun.data.energy = e
    sun.data.color = col
    L.world_color(*c['sky'])
    rig['fill'].data.energy, rig['fill'].data.color = c['fill'][0], c['fill'][1]
    rig['fill2'].data.energy = c['fill'][0] * 0.05
    rig['fill2'].data.color = c['fill'][1]
    for lamp in rig['lamps']:
        lamp.data.energy = (60 if lamp.name != 'counter_lamp' else 30) * c['lamps'] * 2.2
    rig['street'].data.energy = 400 * c['street']
    for m in (rig['sign'],):
        node = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
        node.inputs['Emission Strength'].default_value = 4.0 * c['sign']
        grp = next((n for n in m.node_tree.nodes if n.type == 'GROUP'), None)
        if grp:
            grp.inputs['Emission'].default_value = (1.0 * c['sign'], 0.72 * c['sign'], 0.35 * c['sign'], 1)
    grp = next(n for n in rig['fairy'].node_tree.nodes if n.type == 'GROUP')
    on = 1.0 if c['lamps'] > 0.3 else 0.0
    grp.inputs['Emission'].default_value = (1.0 * on, 0.72 * on, 0.32 * on, 1)
    L.set_sky(rig['skyp'], t)
    grp = next(n for n in rig['street_bulb'].node_tree.nodes if n.type == 'GROUP')
    grp.inputs['Emission'].default_value = (1.0 * c['street'], 0.85 * c['street'], 0.5 * c['street'], 1)
    L.set_windows(rig['opp'], c['windows'])
    bpy.context.scene.view_settings.exposure = c['exp']
    hc = (1.0, 0.62, 0.25)
    L.set_clock_time((0.05, FAR - 0.04, 2.28), 0.2, 0.0, *L.CLOCK_AT[t], obj_id=None)
    L.set_halo(rig['halos']['lamp0'], 0.9 * min(c['lamps'], 1.0), hc)
    L.set_halo(rig['halos']['lamp1'], 0.9 * min(c['lamps'], 1.0), hc)
    L.set_halo(rig['halos']['sign'], 0.55 * c['sign'], (1.0, 0.7, 0.3))
    L.set_halo(rig['halos']['street'], 0.8 * c['street'], (1.0, 0.8, 0.45))


def stand_in():
    """미리보기용 서하 대역(키 1.6m)."""
    m = L.new_material('_stand', (0.30, 0.31, 0.38, 1))
    o = L.cyl('_seoha', 0.22, 1.6, (1.55, 3.85, 0.8), m, 'mid')
    o['no_outline'] = True
    return o


from defs_shop import OBJECTS  # noqa: E402
SEOHA_FOOT = (1.55, 3.85, 0.0)
CAT_BOX = ((-1.42, FAR - 0.42, 1.0), (-0.88, FAR - 0.1, 1.38))
# 먼지가 앉는 자리(발 위치): 방석, 창턱 오른쪽
CAT_SPOTS = [(-0.15, 3.0, 0.09), (0.75, 2.3, 0.0)]


def meta():
    """scene.json에 들어갈 화면 좌표. 카메라가 만들어진 뒤에 부른다."""
    foot = L.project(SEOHA_FOOT)
    head = L.project((SEOHA_FOOT[0], SEOHA_FOOT[1], 1.62))
    return {
        'character': {'anchor': foot, 'scale': round((foot[1] - head[1]) * 1.06, 3)},
        'cat': L.region_rect(*CAT_BOX),
        'cat_spots': [L.region_rect((x - 0.4725, y, z - 0.1134), (x + 0.4725, y, z + 0.8316)) for x, y, z in CAT_SPOTS],
        'window': L.region_rect((-2.95, FAR, 0.9), (-0.45, FAR, 2.55)),
    }


# 피드 사진 카메라. cam, target은 월드 좌표(m), lens는 mm(세로 사진은 센서 36이 세로에 걸린다)
PHOTOS = [
    dict(name='shop-counter-coffee', shape='sq', cam=(1.1, 1.9, 1.45), target=(1.9, 3.9, 1.0), lens=48, time='day',
         tags=['shop', 'counter', 'coffee'], desc='카운터 위 주전자와 찻잔, 오후 빛'),
    dict(name='shop-bookshelf', shape='por', cam=(1.7, 1.5, 1.5), target=(1.5, 4.6, 1.5), lens=34, time='late',
         tags=['shop', 'books', 'shelf'], desc='저녁 빛이 드는 시집 책장'),
    dict(name='shop-window-rain', shape='sq', cam=(-1.0, 2.0, 1.3), target=(-1.7, 4.7, 1.6), lens=34, time='day', rain=True,
         tags=['shop', 'window', 'rain'], desc='비 오는 날 가게 창가'),
    dict(name='shop-evening-lamps', shape='por', cam=(-0.2, 1.2, 1.4), target=(0.4, 4.4, 2.0), lens=30, time='evening',
         tags=['shop', 'lamps', 'evening'], desc='불이 켜지기 시작한 저녁 가게의 조명'),
    dict(name='shop-plant-corner', shape='sq', cam=(1.6, 0.9, 1.15), target=(2.6, 1.6, 0.95), lens=40, time='late',
         tags=['shop', 'plant', 'corner'], desc='가게 구석 화분'),
    dict(name='shop-night-sign', shape='por', cam=(-1.4, 1.4, 1.7), target=(-1.7, 4.8, 2.1), lens=34, time='night',
         tags=['shop', 'sign', 'night'], desc='밤에 불 켜진 가게 간판'),
    dict(name='shop-table-rain', shape='por', cam=(-1.8, 1.0, 1.25), target=(-2.2, 3.0, 0.8), lens=36, time='evening', rain=True,
         tags=['shop', 'table', 'rain'], desc='비 오는 저녁 창가 테이블'),
]
PHOTO_WINDOW = ((-2.95, FAR, 0.9), (-0.45, FAR, 2.55))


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
