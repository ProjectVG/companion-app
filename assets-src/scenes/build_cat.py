"""먼지(회색 고양이) 스프라이트 시트. 저폴리로 모델링해 옆모습을 툰 렌더한다.
행마다 동작 하나: sleep(웅크려 자기, 숨쉬기), tail(엎드려 꼬리 흔들기), sit(앉아서 깜박임), walk(걷기). 오른쪽을 본다(왼쪽은 화면에서 뒤집는다).
사용: blender -b --factory-startup --python build_cat.py -- <출력 폴더> [미리보기: 동작 이름]
출력: cat.png(스프라이트 시트, 투명), cat.json(칸 크기, 행, 프레임 수, 재생 속도). 칸 안 발바닥은 아래에서 12% 위, 가로 가운데.
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

import scenelib as L  # noqa: E402

FRAME = 256
ROWS = [('sleep', 4, 3), ('tail', 6, 8), ('sit', 4, 3), ('walk', 8, 10)]   # 이름, 프레임 수, 초당 프레임
WORLD = 1.05         # 한 칸이 담는 모델 공간(m)
K = 0.9              # 모델 공간 → 실제 길이 배율. 한 칸의 실제 폭은 WORLD*K = 0.63m
M = {}


def materials():
    M['fur'] = L.new_material('fur', (0.56, 0.58, 0.63, 1))
    M['dark'] = L.new_material('dark', (0.40, 0.42, 0.48, 1))
    M['light'] = L.new_material('light', (0.90, 0.89, 0.90, 1))
    M['pink'] = L.new_material('pink', (0.95, 0.68, 0.70, 1))
    M['eye'] = L.new_material('eye', (0.60, 0.82, 0.42, 1))
    M['pupil'] = L.new_material('pupil', (0.07, 0.07, 0.09, 1))


def blob(name, loc, scale, mat, r=1.0):
    return L.sphere(name, r, loc, mat, 'mid', scale=scale)


def limb(name, pivot, angle, length, radius, mat, paw=True):
    """pivot(윗끝)에서 아래로 내려가는 다리. angle은 앞(+X)으로 흔드는 각도."""
    a = math.radians(angle)
    c = (pivot[0] + math.sin(a) * length / 2, pivot[1], pivot[2] - math.cos(a) * length / 2)
    o = L.cyl(name, radius, length, c, mat, 'mid', verts=10)
    o.rotation_euler.y = -a
    if paw:
        blob(name + '_paw', (pivot[0] + math.sin(a) * length, pivot[1], pivot[2] - math.cos(a) * length + radius * 0.3),
             (1.4, 1.1, 0.8), M['light'], r=radius * 1.15)
    return o


def tail(base, heading, bends, seg=0.05, r0=0.026, r1=0.017, y=0.0):
    """꼬리: base에서 heading(도, +X 기준 위가 +)으로 시작해 마디마다 bends만큼 꺾는 매끈한 관. 끝은 둥글다."""
    pts = [Vector(base)]
    phi = heading
    for b in bends:
        phi += b
        pts.append(pts[-1] + Vector((math.cos(math.radians(phi)) * seg, 0, math.sin(math.radians(phi)) * seg)))
    curve = bpy.data.curves.new('tail', 'CURVE')
    curve.dimensions = '3D'
    curve.bevel_depth = (r0 + r1) / 2
    curve.bevel_resolution = 3
    curve.use_fill_caps = True
    spline = curve.splines.new('POLY')
    spline.points.add(len(pts) - 1)
    for point, pos in zip(spline.points, pts):
        point.co = (pos.x, y, pos.z, 1)
    obj = bpy.data.objects.new('tail', curve)
    L.coll('mid').objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target='MESH')
    obj = bpy.context.active_object
    obj.data.materials.append(M['fur'])
    bpy.ops.object.shade_smooth()
    blob('tail_tip', (pts[-1].x, y, pts[-1].z), (1, 1, 1), M['dark'], r=r1 * 1.25)


def head(center, r=0.085, blink=False, closed=False, tilt=0.0):
    x, y, z = center
    blob('head', (x, y, z), (1.0, 0.98, 0.9), M['fur'], r=r)
    blob('muzzle', (x + r * 0.7, -0.012, z - r * 0.3), (0.9, 0.9, 0.7), M['light'], r=r * 0.5)
    for sy in (-1, 1):
        bpy.ops.mesh.primitive_cone_add(vertices=4, radius1=r * 0.48, depth=r * 0.95, location=(x - r * 0.1, sy * r * 0.62, z + r * 0.92))
        ear = bpy.context.active_object
        ear.rotation_euler = (math.radians(-sy * 14), math.radians(-8 + tilt), 0)
        ear.data.materials.append(M['fur'])
        L.move_to(ear, 'mid')
        bpy.ops.mesh.primitive_cone_add(vertices=4, radius1=r * 0.26, depth=r * 0.5, location=(x - r * 0.02, sy * r * 0.60, z + r * 0.88))
        inner = bpy.context.active_object
        inner.rotation_euler = ear.rotation_euler
        inner.data.materials.append(M['pink'])
        L.move_to(inner, 'mid')
        inner['no_outline'] = True
    # 눈(가까운 쪽)과 코
    ex, ey, ez = x + r * 0.62, -r * 0.84, z + r * 0.12
    if closed or blink:
        e = blob('eye', (ex, ey, ez), (1.3, 0.25, 0.16), M['pupil'], r=r * 0.17)
        e['no_outline'] = True
    else:
        e = blob('eye', (ex, ey, ez), (1.0, 0.45, 1.25), M['eye'], r=r * 0.19)
        p = blob('pupil', (ex + r * 0.04, ey - r * 0.05, ez), (0.5, 0.4, 1.3), M['pupil'], r=r * 0.13)
        e['no_outline'] = True
        p['no_outline'] = True
    n = blob('nose', (x + r * 1.02, -0.008, z - r * 0.12), (0.7, 1.2, 0.8), M['pink'], r=r * 0.1)
    n['no_outline'] = True


def pose_sit(i, n):
    t = i / n
    b = math.sin(2 * math.pi * t) * 0.008
    blob('body', (-0.03, 0, 0.17), (0.12, 0.1, 0.17 + b), M['fur'])
    for sy in (-1, 1):
        blob('haunch', (-0.06, sy * 0.075, 0.075), (1.0, 0.8, 1.0), M['fur'], r=0.095)
        limb('foreleg', (0.065, sy * 0.045, 0.2), 0, 0.2, 0.027, M['fur'])
    blob('chest', (0.05, 0, 0.17), (0.7, 0.8, 1.0), M['light'], r=0.085)
    head((0.085, 0, 0.36 + b), blink=(i == 2))
    flick = (i % 4) * 4
    tail((-0.15, 0.0, 0.035), 180, [-2 - flick * 0.3, -4, -8, -12, -16, -16, -12, -6], seg=0.045, y=0.03)


def pose_tail(i, n):
    t = i / n
    b = math.sin(2 * math.pi * t) * 0.004
    blob('body', (0, 0, 0.105), (0.22, 0.125, 0.105 + b), M['fur'])
    blob('haunch', (-0.12, -0.08, 0.085), (1, 0.8, 0.95), M['fur'], r=0.09)
    blob('belly', (0.0, -0.05, 0.05), (1.6, 0.7, 0.5), M['light'], r=0.06)
    for sy in (-1, 1):
        blob('paw', (0.24, sy * 0.05, 0.03), (1.6, 1.0, 0.8), M['light'], r=0.035)
    head((0.215, 0, 0.17))
    swing = math.sin(2 * math.pi * t)
    bends = [4 * swing + 3, 6 * math.sin(2 * math.pi * t + 0.6), 7 * math.sin(2 * math.pi * t + 1.2), 9 * math.sin(2 * math.pi * t + 1.8),
             10 * math.sin(2 * math.pi * t + 2.4), 9 * math.sin(2 * math.pi * t + 3.0), 6, 4]
    tail((-0.2, 0.0, 0.075), 182, [-b for b in bends], seg=0.05, y=-0.02)


def pose_sleep(i, n):
    t = i / n
    b = math.sin(2 * math.pi * t) * 0.007
    blob('body', (0, 0, 0.09), (0.19, 0.18, 0.09 + b), M['fur'])
    blob('belly', (0.04, -0.1, 0.05), (1.2, 0.7, 0.5), M['light'], r=0.07)
    head((0.19, -0.05, 0.085 + b * 0.5), r=0.085, closed=True)
    # 꼬리는 몸 앞쪽으로 감아 코 아래를 지난다
    tail((-0.18, -0.12, 0.04), 5, [2, 3, 4, 6, 8, 10, 6, 2], seg=0.045, y=-0.14)


def pose_walk(i, n):
    phi = 2 * math.pi * i / n
    bob = 0.01 * abs(math.sin(phi))
    blob('body', (0, 0, 0.245 + bob), (0.19, 0.085, 0.085), M['fur'])
    blob('chest', (0.1, 0, 0.245 + bob), (0.9, 0.8, 1.0), M['light'], r=0.08)
    for sy, ph in ((-1, 0.0), (1, math.pi)):
        limb('fore', (0.13, sy * 0.05, 0.26 + bob), 30 * math.sin(phi + ph), 0.26, 0.024, M['fur'])
        limb('hind', (-0.13, sy * 0.05, 0.25 + bob), 30 * math.sin(phi + ph + math.pi), 0.26, 0.026, M['fur'])
    blob('neck', (0.2, 0, 0.30 + bob * 1.2), (1.0, 0.8, 1.2), M['fur'], r=0.06)
    head((0.26, 0, 0.33 + bob * 1.5), r=0.075)
    sway = 8 * math.sin(phi)
    tail((-0.18, 0.0, 0.265 + bob), 125, [sway, 5, 8, 10, 8, 6, 4, 2], seg=0.05, y=0.0)


POSES = {'sleep': pose_sleep, 'tail': pose_tail, 'sit': pose_sit, 'walk': pose_walk}


def render_frame(name, i, n, path):
    L.reset()
    materials()
    POSES[name](i, n)
    L.toonify_all(thin=0.009)
    L.set_toon_bands((0.60, 0.56, 0.70), (0.84, 0.80, 0.85), (1.0, 0.98, 0.94))
    L.setup_render(FRAME, FRAME, 64)
    bpy.context.scene.render.film_transparent = True
    L.world_color((1, 1, 1), 0.55)
    L.add_light('SUN', 'sun', (0, 0, 5), 3.2, rot=(50, 0, -30), size=2)
    L.add_light('AREA', 'fill', (0.4, -2.5, 1.2), 40, size=3.0, rot=(80, 0, 0))
    data = bpy.data.cameras.new('cam')
    data.type = 'ORTHO'
    data.ortho_scale = WORLD
    cam = bpy.data.objects.new('cam', data)
    bpy.context.scene.collection.objects.link(cam)
    # 발바닥이 칸 아래에서 12%, 가로 가운데. 살짝 위에서 본다.
    cam.location = (-0.04, -3.0, WORLD * 0.38 - 0.02)
    cam.rotation_euler = (math.radians(86), 0, 0)
    bpy.context.scene.camera = cam
    L.render_still(path)


def assemble(out):
    """프레임 PNG를 한 장의 시트로 합치고 cat.json을 쓴다(Pillow는 시스템 Python에서)."""
    import json
    import subprocess
    code = (
        'import json,sys\nfrom PIL import Image\nout=sys.argv[1]\nrows=json.loads(sys.argv[2])\nF=int(sys.argv[3])\n'
        'cols=max(n for _,n,_ in rows)\nsheet=Image.new("RGBA",(cols*F,len(rows)*F),(0,0,0,0))\n'
        'for r,(name,n,_) in enumerate(rows):\n    for i in range(n):\n        sheet.paste(Image.open(f"{out}/{name}-{i}.png").convert("RGBA"),(i*F,r*F))\n'
        'sheet.save(f"{out}/cat.png")\n')
    subprocess.run(['python', '-c', code, out, json.dumps(ROWS), str(FRAME)], check=True)
    info = {'frame': [FRAME, FRAME], 'world': round(WORLD * K, 3),
            'rows': {name: {'row': r, 'frames': n, 'fps': fps} for r, (name, n, fps) in enumerate(ROWS)}}
    json.dump(info, open(os.path.join(out, 'cat.json'), 'w', encoding='utf8'), indent=1)


def main():
    a = L.args()
    out = a[0]
    only = a[1] if len(a) > 1 else None
    os.makedirs(out, exist_ok=True)
    for name, n, _ in ROWS:
        if only and name != only:
            continue
        for i in range(n):
            render_frame(name, i, n, os.path.join(out, f'{name}-{i}.png'))
    if not only:
        assemble(out)
    print('cat frames done')


if __name__ == '__main__':
    main()
