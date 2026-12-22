"""서하네 바깥: 망원동 골목의 낮은 빌라. 2층 원룸 창(커튼), 현관과 계단, 우편함이 보인다(V9).
사용: blender -b --factory-startup --python build_outside_home.py -- <preview|render> <time|all> <출력 폴더>
출력: outside-<시간대>.png. finish_outside.py home <폴더> <팩>이 팩 scenes/home/에 넣는다.
빛·시간대 설정과 apply_time은 가게 바깥(build_outside.py)을 그대로 쓴다. 밤에는 서하네 창에 불이 켜진다."""
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402

import scenelib as L  # noqa: E402
import build_outside as O  # noqa: E402

CAMERA = ((-1.2, -11.5, 2.6), (0.2, 0.0, 3.3))
LENS = 26


def build(seed=5):
    rnd = random.Random(seed)
    L.reset()
    m = {n: L.new_material(n, c) for n, c in {
        'walk': (0.70, 0.66, 0.60, 1), 'road': (0.36, 0.37, 0.42, 1), 'curb': (0.82, 0.80, 0.74, 1),
        'wall': (0.90, 0.78, 0.72, 1), 'wall2': (0.82, 0.68, 0.62, 1), 'base': (0.55, 0.45, 0.42, 1), 'frame': (0.96, 0.95, 0.92, 1),
        'dark': (0.24, 0.20, 0.19, 1), 'door': (0.30, 0.40, 0.45, 1), 'rail': (0.22, 0.30, 0.33, 1), 'roof': (0.45, 0.30, 0.28, 1),
        'curtain': (0.95, 0.86, 0.62, 1), 'curtain2': (0.90, 0.72, 0.62, 1), 'mail_a': (0.78, 0.30, 0.25, 1), 'mail_b': (0.28, 0.42, 0.55, 1),
        'ac': (0.88, 0.89, 0.88, 1), 'pot': (0.78, 0.46, 0.34, 1), 'leaf': (0.30, 0.52, 0.30, 1), 'leaf2': (0.22, 0.42, 0.28, 1),
        'trunk': (0.38, 0.27, 0.2, 1), 'pole': (0.2, 0.2, 0.22, 1), 'step': (0.72, 0.70, 0.66, 1), 'glass': (0.35, 0.42, 0.48, 1),
    }.items()}
    pane_mat = L.new_material('pane', (0.35, 0.28, 0.22, 1), (1.0, 0.78, 0.45, 1), 0.0)       # 서하네 창 안쪽 불빛
    door_glass = L.new_material('dglass', (0.35, 0.28, 0.22, 1), (1.0, 0.78, 0.45, 1), 0.0)   # 현관 유리
    sign_mat = L.new_material('sign', (1.0, 0.82, 0.5, 1), (1.0, 0.7, 0.35, 1), 0.0)          # 현관 등
    lamp_mat = L.new_material('lamp', (1.0, 0.85, 0.6, 1), (1.0, 0.8, 0.45, 1), 0.0)
    win_m = [L.new_material(f'ow{i}', (0.55, 0.64, 0.70, 1), (1, 0.8, 0.45, 1), 0.0) for i in range(5)]

    L.box('road', (60, 14, 0.1), (0, -10.2, -0.05), m['road'], 'back')
    L.box('walk', (60, 3.2, 0.14), (0, -1.6, 0.0), m['walk'], 'mid')
    L.box('curb', (60, 0.2, 0.18), (0, -3.25, 0.0), m['curb'], 'mid')
    sky_m = L.sky_bands(34, z0=-1.0, z1=16, n=12)
    L.far_skyline(16.0, rnd, color=(0.62, 0.66, 0.80))
    L.opposite_building('nb_l', -15.5, -4.6, 0.2, 5.4, (0.70, 0.74, 0.66, 1), (0.38, 0.30, 0.28, 1), 5, 3, rnd, win_m, wz0=0.9)
    L.opposite_building('nb_r', 4.8, 14.0, 0.2, 6.6, (0.80, 0.66, 0.55, 1), (0.40, 0.28, 0.24, 1), 6, 3, rnd, win_m, wz0=0.9)

    # 빌라 본체: 1층(받침)과 2층, 옥상 난간
    L.box('floor1', (9.2, 0.6, 3.0), (0, 0.3, 1.5), m['wall2'], 'mid')
    L.box('floor2', (9.2, 0.6, 3.2), (0, 0.3, 4.6), m['wall'], 'mid')
    L.box('slab', (9.5, 0.9, 0.2), (0, 0.0, 3.1), m['frame'], 'mid')
    L.box('parapet', (9.6, 0.8, 0.5), (0, 0.0, 6.45), m['frame'], 'mid')
    L.box('roof_cap', (9.8, 0.9, 0.08), (0, 0.0, 6.74), m['roof'], 'mid')
    L.box('base_band', (9.2, 0.64, 0.5), (0, 0.28, 0.25), m['base'], 'mid')
    # 2층: 서하네 창(커튼) — 왼쪽, 이웃 창 — 오른쪽
    wx0, wx1, wz0, wz1 = -3.4, -0.4, 3.75, 5.6
    wm = (wx0 + wx1) / 2
    L.box('pane', (wx1 - wx0, 0.05, wz1 - wz0), (wm, -0.02, (wz0 + wz1) / 2), pane_mat, 'mid')
    for name, size, loc in (('f_t', (wx1 - wx0 + 0.24, 0.14, 0.12), (wm, -0.06, wz1 + 0.06)), ('f_b', (wx1 - wx0 + 0.4, 0.3, 0.12), (wm, -0.12, wz0 - 0.06)),
                            ('f_l', (0.12, 0.14, wz1 - wz0), (wx0 - 0.06, -0.06, (wz0 + wz1) / 2)), ('f_r', (0.12, 0.14, wz1 - wz0), (wx1 + 0.06, -0.06, (wz0 + wz1) / 2)),
                            ('f_m', (0.07, 0.12, wz1 - wz0), (wm, -0.07, (wz0 + wz1) / 2))):
        L.box(name, size, loc, m['frame'], 'mid')
    # 커튼: 봉, 양옆으로 모은 두 폭(주름은 얇은 세로 판으로)
    L.cyl('rod', 0.025, wx1 - wx0 + 0.5, (wm, -0.14, wz1 + 0.2), m['dark'], 'mid', rot=(0, 90, 0), verts=8)
    for side, (x0, x1) in (('l', (wx0 - 0.05, wx0 + 0.95)), ('r', (wx1 - 0.95, wx1 + 0.05))):
        for k in range(6):
            x = x0 + (x1 - x0) * (k + 0.5) / 6
            L.box(f'cur_{side}{k}', ((x1 - x0) / 6 * 1.05, 0.07, wz1 - wz0 + 0.18 - 0.1 * (k % 2)), (x, -0.13 - 0.02 * (k % 2), (wz0 + wz1) / 2 + 0.06 - 0.05 * (k % 2)),
                  m['curtain'] if k % 2 == 0 else m['curtain2'], 'mid')
    # 창 아래 화분 선반과 실외기
    L.box('sill_shelf', (2.4, 0.28, 0.07), (-1.0, -0.2, 3.55), m['dark'], 'mid')
    for i, x in enumerate((-1.7, -1.1, -0.5)):
        L.cyl(f'pot_s{i}', 0.1, 0.17, (x, -0.2, 3.7), m['pot'], 'mid', verts=10)
        L.sphere(f'pl_s{i}', 0.13, (x, -0.2, 3.9), m['leaf'] if i % 2 == 0 else m['leaf2'], 'mid')
    L.box('ac_unit', (0.9, 0.35, 0.65), (-3.7, -0.28, 3.55), m['ac'], 'mid')
    L.cyl('ac_fan', 0.22, 0.04, (-3.7, -0.48, 3.55), m['dark'], 'mid', rot=(90, 0, 0), verts=14)
    # 이웃 창(불투명 덮개 + 블라인드)
    nx0, nx1 = 1.9, 4.0
    L.box('n_pane', (nx1 - nx0, 0.05, wz1 - wz0 - 0.15), ((nx0 + nx1) / 2, -0.02, (wz0 + wz1) / 2), m['glass'], 'mid')
    for name, size, loc in (('nf_t', (nx1 - nx0 + 0.24, 0.14, 0.12), ((nx0 + nx1) / 2, -0.06, wz1 - 0.02)), ('nf_b', (nx1 - nx0 + 0.3, 0.26, 0.12), ((nx0 + nx1) / 2, -0.1, wz0 + 0.07)),
                            ('nf_l', (0.12, 0.14, wz1 - wz0), (nx0 - 0.06, -0.06, (wz0 + wz1) / 2)), ('nf_r', (0.12, 0.14, wz1 - wz0), (nx1 + 0.06, -0.06, (wz0 + wz1) / 2))):
        L.box(name, size, loc, m['frame'], 'mid')
    for i in range(7):
        L.box(f'blind{i}', (nx1 - nx0 - 0.1, 0.04, 0.09), ((nx0 + nx1) / 2, -0.07, wz1 - 0.2 - i * 0.2), m['curtain2'], 'mid')
    # 2층 발코니 난간(이웃 창 아래)
    L.box('balc_rail', (2.6, 0.06, 0.05), ((nx0 + nx1) / 2, -0.55, 3.95), m['rail'], 'mid')
    for i in range(9):
        L.box(f'balc_bar{i}', (0.035, 0.05, 0.8), (nx0 - 0.2 + i * 0.3, -0.55, 3.55), m['rail'], 'mid')
    L.box('balc_floor', (2.8, 0.6, 0.1), ((nx0 + nx1) / 2, -0.28, 3.15), m['frame'], 'mid')
    # 1층: 현관(왼쪽, 유리문)·차양·우편함(가운데)·철창 창(오른쪽)
    L.box('door_f', (1.5, 0.14, 2.45), (-2.0, -0.02, 1.35), m['frame'], 'mid')
    L.box('door', (1.25, 0.08, 2.3), (-2.0, -0.08, 1.27), m['door'], 'mid')
    L.box('door_glass', (0.85, 0.05, 1.3), (-2.0, -0.13, 1.55), door_glass, 'mid')
    L.cyl('knob', 0.035, 0.06, (-1.5, -0.14, 1.15), m['frame'], 'mid', rot=(90, 0, 0), verts=12)
    L.box('canopy', (2.0, 0.9, 0.08), (-2.0, -0.5, 2.62), m['roof'], 'mid', rot=(-8, 0, 0))
    L.sphere('wall_lamp', 0.11, (-0.85, -0.2, 2.25), lamp_mat, 'mid')
    for k in range(3):   # 계단 3단
        L.box(f'step{k}', (2.2 - 0.2 * k, 0.5, 0.14 * (3 - k)), (-2.0, -0.42 - 0.5 * k, 0.07 * (3 - k)), m['step'], 'mid')
    for sx in (-3.15, -0.85):
        L.cyl(f'hr{sx}', 0.025, 1.0, (sx, -0.7, 0.75), m['rail'], 'mid', verts=8)
    L.box('handrail_l', (0.05, 1.5, 0.05), (-3.15, -0.9, 1.15), m['rail'], 'mid', rot=(-25, 0, 0))
    L.box('handrail_r', (0.05, 1.5, 0.05), (-0.85, -0.9, 1.15), m['rail'], 'mid', rot=(-25, 0, 0))
    L.box('mail_board', (2.1, 0.06, 1.0), (1.0, -0.02, 1.5), m['dark'], 'mid')
    for i in range(6):   # 우편함 2줄×3칸
        x = 0.35 + (i % 3) * 0.65
        z = 1.78 - (i // 3) * 0.5
        L.box(f'mail{i}', (0.55, 0.14, 0.4), (x, -0.1, z), m['mail_a'] if (i + i // 3) % 2 == 0 else m['mail_b'], 'mid')
        L.box(f'mail_slot{i}', (0.32, 0.03, 0.04), (x, -0.19, z + 0.08), m['dark'], 'mid')
    L.box('g_win', (1.5, 0.05, 1.1), (3.2, -0.02, 1.5), m['glass'], 'mid')
    L.box('g_frame_t', (1.7, 0.1, 0.1), (3.2, -0.05, 2.1), m['frame'], 'mid')
    L.box('g_frame_b', (1.7, 0.14, 0.1), (3.2, -0.07, 0.9), m['frame'], 'mid')
    for i in range(5):
        L.box(f'g_bar{i}', (0.04, 0.06, 1.1), (2.5 + i * 0.35, -0.08, 1.5), m['rail'], 'mid')
    # 자전거 대신 화분과 가로등·가로수
    for i, x in enumerate((-4.1, 4.4)):
        L.cyl(f'pot{i}', 0.24, 0.4, (x, -0.7, 0.27), m['pot'], 'mid', verts=14)
        for k, (dx, dz, r) in enumerate(((0, 0.55, 0.28), (-0.15, 0.4, 0.2), (0.15, 0.42, 0.2))):
            L.sphere(f'pl{i}{k}', r, (x + dx, -0.7, 0.4 + dz), m['leaf'] if k % 2 == 0 else m['leaf2'], 'mid', scale=(1, 0.8, 1))
    L.cyl('pole', 0.05, 3.8, (-5.6, -2.9, 2.0), m['pole'], 'mid', verts=10)
    bulb = L.sphere('street_bulb', 0.2, (-5.6, -2.9, 3.95), L.new_material('street_bulb', (1, 0.9, 0.6, 1), (1, 0.8, 0.45, 1), 0.0), 'mid')
    L.cyl('t_trunk', 0.14, 2.8, (5.9, -2.6, 1.4), m['trunk'], 'mid', verts=10)
    for i, (dx, dz, r) in enumerate(((0, 3.5, 1.1), (-0.9, 3.0, 0.7), (0.9, 3.1, 0.75), (0.1, 4.3, 0.7), (-0.5, 3.9, 0.55), (0.6, 4.0, 0.55))):
        L.sphere(f'tree{i}', r, (5.9 + dx, -2.6, dz), m['leaf'] if i % 2 == 0 else m['leaf2'], 'mid', scale=(1.0, 0.6, 0.9))

    sun = L.add_light('SUN', 'sun', (0, -8, 8), 3.0, size=1.5)
    fill = L.add_light('AREA', 'fill', (-1.0, -10.0, 4.0), 700, size=10.0, rot=(85, 0, 0))
    street = L.add_light('POINT', 'street', (-5.6, -3.2, 3.95), 0, color=(1, 0.8, 0.5), size=0.2)
    lamp_l = L.add_light('POINT', 'wall_lamp_l', (-0.85, -0.6, 2.25), 0, color=(1, 0.78, 0.5), size=0.15)
    sign_l = L.add_light('AREA', 'sign_l', (-2.0, -1.4, 2.4), 0, color=(1.0, 0.75, 0.4), size=2.0, rot=(90, 0, 0))
    halos = {
        'street': L.halo('street', (-5.6, -2.95, 3.95), 0.7, CAMERA[0], 'mid'),
        'lamp': L.halo('lamp', (-0.85, -0.3, 2.25), 0.4, CAMERA[0], 'mid'),
        'sign': L.halo('sign', (-2.0, -0.4, 2.4), 0.5, CAMERA[0], 'mid'),
    }
    for o in bpy.data.objects:
        if o.name.startswith(('tree', 'nb_', 'opp_', 'sky', 't_trunk')):
            o.visible_shadow = False
    L.toonify_all()
    return dict(sun=sun, fill=fill, street=street, lamp=lamp_l, sign_l=sign_l, halos=halos, pane=pane_mat, dglass=door_glass,
                sign=sign_mat, lampmat=lamp_mat, bulb=bulb.data.materials[0], skyp=sky_m, opp=win_m)


def main():
    a = L.args()
    mode, which, out = a[0], a[1], a[2]
    rig = build()
    final = mode == 'render'
    L.setup_render(2560 if final else 1280, 1440 if final else 720, 64 if final else 16)
    L.make_camera(*CAMERA, lens=LENS)
    os.makedirs(out, exist_ok=True)
    for t in (L.TIMES if which == 'all' else (which,)):
        O.apply_time(rig, t)
        # 서하네 창은 저녁·밤에 확실히 켜져 있어야 한다(커튼 사이로 새는 불빛)
        O._emit(rig['pane'], (1.0, 0.78, 0.45), {'day': 0.25, 'late': 0.7, 'evening': 1.3, 'night': 1.9}[t])
        L.reset_visibility()
        L.render_still(os.path.join(out, f'outside-{t}.png'))


if __name__ == '__main__':
    main()
