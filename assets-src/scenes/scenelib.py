"""장면 파이프라인 공용 부품. Blender 안에서 돈다(blender -b --factory-startup --python ...).

- 모델·텍스처: Poly Haven(CC0). 캐시 폴더는 환경변수 SCENE_CACHE(기본 D:/workspace/Project/AIChat/scene-cache).
- 툰 셰이딩: 디퓨즈 밝기를 계단으로 끊어 원래 색에 곱한다. 외곽선: 뒤집은 껍질(Solidify).
- 시간대 4개: 같은 장면에서 빛(해, 실내등, 하늘, 간판)만 바꾼다.
- 패스: 전체 배경, 깊이층(back/mid/front), 물건별 레이어.
"""
import json
import math
import os
import sys

import bpy
from mathutils import Euler, Vector

CACHE = os.environ.get('SCENE_CACHE', 'D:/workspace/Project/AIChat/scene-cache')
OUTLINE_COLOR = (0.05, 0.022, 0.014, 1.0)


# ───────────────────────── 기본 ─────────────────────────
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for name in ('back', 'mid', 'front'):
        coll = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(coll)


def coll(name):
    return bpy.data.collections[name]


def rad(*deg):
    return Euler([math.radians(d) for d in deg], 'XYZ')


def lin(c):
    """sRGB(0~1) 튜플을 선형으로. 장면 색은 모두 sRGB로 적는다."""
    f = lambda v: v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    return (f(c[0]), f(c[1]), f(c[2]), c[3] if len(c) > 3 else 1.0)


def new_material(name, color, emission=None, strength=0.0):
    color = lin(color)
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Base Color'].default_value = color
    bsdf.inputs['Roughness'].default_value = 0.8
    if emission:
        bsdf.inputs['Emission Color'].default_value = emission
        bsdf.inputs['Emission Strength'].default_value = strength
    return mat


def textured_material(name, texture, scale=1.0, tint=(1, 1, 1, 1), rotate=0.0, amount=1.0):
    """타일링 텍스처 재질. scale은 텍스처가 몇 m마다 반복되는지의 역수(클수록 촘촘)."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    img = bpy.data.images.load(os.path.join(CACHE, 'textures', texture + '.jpg'))
    tex = nt.nodes.new('ShaderNodeTexImage')
    tex.image = img
    tex.projection = 'BOX'
    tex.projection_blend = 0.25
    coord = nt.nodes.new('ShaderNodeTexCoord')
    mapping = nt.nodes.new('ShaderNodeMapping')
    mapping.inputs['Scale'].default_value = (scale, scale, scale)
    mapping.inputs['Rotation'].default_value = (0, 0, math.radians(rotate))
    nt.links.new(coord.outputs['Object'], mapping.inputs['Vector'])
    nt.links.new(mapping.outputs['Vector'], tex.inputs['Vector'])
    mix = nt.nodes.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    mix.blend_type = 'MULTIPLY'
    mix.inputs[0].default_value = 1.0
    mix.inputs[7].default_value = lin(tint)
    # amount: 텍스처를 얼마나 살릴지. 낮으면 거의 단색(애니 배경처럼 깔끔하게)
    flat = nt.nodes.new('ShaderNodeMix')
    flat.data_type = 'RGBA'
    flat.inputs[0].default_value = 1.0 - amount
    flat.inputs[7].default_value = (1, 1, 1, 1)
    nt.links.new(tex.outputs['Color'], flat.inputs[6])
    nt.links.new(flat.outputs[2], mix.inputs[6])
    nt.links.new(mix.outputs[2], bsdf.inputs['Base Color'])
    return mat


def box(name, size, loc, mat, collection='mid', rot=(0, 0, 0)):
    """size = 가로(x), 깊이(y), 높이(z) m. loc은 상자의 바닥 중앙이 아니라 중심."""
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = size
    obj.rotation_euler = rad(*rot)
    bpy.ops.object.transform_apply(scale=True)
    obj.data.materials.append(mat)
    move_to(obj, collection)
    return obj


def cyl(name, radius, depth, loc, mat, collection='mid', rot=(0, 0, 0), verts=24):
    bpy.ops.mesh.primitive_cylinder_add(radius=radius, depth=depth, location=loc, vertices=verts)
    obj = bpy.context.active_object
    obj.name = name
    obj.rotation_euler = rad(*rot)
    obj.data.materials.append(mat)
    move_to(obj, collection)
    bpy.ops.object.shade_smooth()
    return obj


def sphere(name, radius, loc, mat, collection='mid', scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=radius, location=loc, segments=24, ring_count=16)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    obj.data.materials.append(mat)
    move_to(obj, collection)
    bpy.ops.object.shade_smooth()
    return obj


def move_to(obj, collection):
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    coll(collection).objects.link(obj)


def tag(obj, obj_id):
    """물건 id를 붙인다. 하위 오브젝트까지."""
    obj['obj_id'] = obj_id
    for child in obj.children_recursive:
        child['obj_id'] = obj_id


# ───────────────────────── Poly Haven 모델 ─────────────────────────
# 큰 가구는 Poly Haven 실사 모델 대신 Kenney Furniture Kit(CC0)의 평면색 저폴리로 바꾼다.
# 같은 자리에 들어가도록 Poly Haven 모델의 크기에 맞춰 늘린다.
KENNEY = {
    'wooden_bookshelf_worn': 'bookcaseOpen',
    'vintage_day_bed': 'bedSingle',
    'modern_arm_chair_01': 'loungeChair',
    'painted_wooden_nightstand': 'sideTableDrawers',
    'classic_laptop': 'laptop',
    'potted_plant_01': 'pottedPlant',
    'potted_plant_02': 'plantSmall1',
    'planter_pot_clay': 'plantSmall2',
    'round_wooden_table_01': 'tableRound',
    'wooden_stool_01': 'stoolBar',
    'bar_chair_round_01': 'stoolBar',
    'small_wooden_table_01': 'sideTable',
    'modern_ceiling_lamp_01': 'lampSquareCeiling',
    'throw_pillows_01': 'pillow',
}
UNIFORM = {'classic_laptop', 'potted_plant_01', 'potted_plant_02', 'planter_pot_clay', 'throw_pillows_01',
           'wooden_stool_01', 'bar_chair_round_01', 'modern_ceiling_lamp_01', 'modern_arm_chair_01', 'vintage_day_bed'}
NO_SWAP = {'potted_plant_01', 'potted_plant_02', 'planter_pot_clay', 'modern_ceiling_lamp_01'}
# Kenney 재질 이름 → 장면 팔레트(sRGB). 모델별로 덮어쓸 수 있다.
KCOL = {
    'carpet': (0.62, 0.70, 0.66), 'carpetWhite': (0.95, 0.92, 0.86), 'lamp': (1.0, 0.92, 0.66),
    'metal': (0.72, 0.72, 0.70), 'metalMedium': (0.50, 0.50, 0.50), 'metalDark': (0.30, 0.28, 0.28),
    'plant': (0.52, 0.66, 0.40), 'wood': (0.86, 0.66, 0.44), 'woodDark': (0.68, 0.48, 0.32),
}
KCOL_MODEL = {
    'vintage_day_bed': {'carpet': (0.93, 0.86, 0.74)},
    'modern_arm_chair_01': {'carpet': (0.86, 0.66, 0.36)},
    'throw_pillows_01': {'carpet': (0.78, 0.48, 0.42)},
}
FLAT_SAT = 1.18     # 사진 질감을 평균색으로 눌렀을 때 탁해지는 것을 되돌리는 채도 배율
FLAT_LIFT = 0.08    # 밝기를 조금 올린다


def recolor_kenney(root, override):
    for obj in [root] + list(root.children_recursive):
        if obj.type != 'MESH':
            continue
        for slot in obj.material_slots:
            m = slot.material
            if not m or not m.use_nodes:
                continue
            base = m.name.split('.')[0]
            col = override.get(base) or KCOL.get(base)
            if col is None:
                continue
            bsdf = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
            if bsdf is not None and not bsdf.inputs['Base Color'].is_linked:
                bsdf.inputs['Base Color'].default_value = lin(col + (1,))


def flatten_materials(objs):
    """색 텍스처를 평균색 한 가지로 바꿔 손그림 같은 평면색으로 만든다."""
    import colorsys
    for obj in objs:
        if obj.type != 'MESH':
            continue
        for slot in obj.material_slots:
            mat = slot.material
            if not mat or not mat.use_nodes or mat.get('flat'):
                continue
            nt = mat.node_tree
            bsdf = next((n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED'), None)
            if bsdf is None:
                continue
            base = bsdf.inputs['Base Color']
            if base.is_linked:
                src = base.links[0].from_node
                img = src.image if src.type == 'TEX_IMAGE' else next((n.image for n in nt.nodes if n.type == 'TEX_IMAGE' and n.image), None)
                if img is None:
                    continue
                w, h = img.size
                buf = [0.0] * (w * h * 4)
                img.pixels.foreach_get(buf)
                step = max(1, (w * h) // 4096)
                px = [buf[i * 4:i * 4 + 3] for i in range(0, w * h, step)]
                r, g, b = (sum(p[k] for p in px) / len(px) for k in range(3))
                for l in list(base.links):
                    nt.links.remove(l)
                hh, ss, vv = colorsys.rgb_to_hsv(r, g, b)
                r, g, b = colorsys.hsv_to_rgb(hh, min(1.0, ss * FLAT_SAT), min(1.0, vv + FLAT_LIFT))
                base.default_value = (r, g, b, 1)
            mat['flat'] = True
            if not bsdf.inputs['Normal'].is_linked:
                continue
            for l in list(bsdf.inputs['Normal'].links):
                nt.links.remove(l)


def load_model(name, loc=(0, 0, 0), rot=(0, 0, 0), collection='mid', obj_id=None, skip=()):
    ph = _load_ph(name, collection=collection)
    kn = KENNEY.get(name)
    if kn and os.environ.get('NO_KENNEY') != '1':
        lo, hi = world_bounds(ph)
        dims = hi - lo
        for obj in [ph] + list(ph.children_recursive):
            bpy.data.objects.remove(obj)
        root = bpy.data.objects.new(name + '_root', None)
        coll(collection).objects.link(root)
        kroot = load_kenney(kn, collection=collection)
        kroot.parent = root
        klo, khi = world_bounds(kroot)
        kd = khi - klo
        swap = (dims.x > dims.y) != (kd.x > kd.y) and name not in NO_SWAP
        tx, ty = (dims.y, dims.x) if swap else (dims.x, dims.y)
        fx = [tx / kd[0] if kd[0] > 1e-4 else 1.0, ty / kd[1] if kd[1] > 1e-4 else 1.0, dims.z / kd[2] if kd[2] > 1e-4 else 1.0]
        if name in UNIFORM:   # 식물·소품·의자·침대는 비율을 지킨다
            u = fx[2] if name not in ('vintage_day_bed', 'classic_laptop', 'modern_ceiling_lamp_01', 'throw_pillows_01') else min(fx)
            fx = [u, u, u]
        kroot.scale = tuple(fx)
        if swap:
            kroot.rotation_euler = rad(0, 0, 90)
        bpy.context.view_layer.update()
        recolor_kenney(kroot, KCOL_MODEL.get(name, {}))
    else:
        root = ph
        flatten_materials([root] + list(root.children_recursive))
    root.location = loc
    root.rotation_euler = rad(*rot)
    bpy.context.view_layer.update()
    if obj_id:
        tag(root, obj_id)
    return root


def _load_ph(name, loc=(0, 0, 0), rot=(0, 0, 0), collection='mid', obj_id=None, skip=()):
    """Poly Haven .blend의 오브젝트를 모두 가져와 루트 빈에 묶는다. 크기는 바꾸지 않는다(미터 단위)."""
    path = os.path.join(CACHE, 'models', name, name + '.blend')
    with bpy.data.libraries.load(path) as (src, dst):
        dst.objects = [o for o in src.objects if o not in skip]
    root = bpy.data.objects.new(name + '_root', None)
    coll(collection).objects.link(root)
    kept = []
    for obj in dst.objects:
        if obj is None:
            continue
        if obj.type in ('ARMATURE', 'CAMERA', 'LIGHT'):
            bpy.data.objects.remove(obj)
            continue
        coll(collection).objects.link(obj)
        kept.append(obj)
    for obj in kept:
        if obj.parent is None or obj.parent not in kept:
            obj.parent = root
    root.location = loc
    root.rotation_euler = rad(*rot)
    bpy.context.view_layer.update()
    if obj_id:
        tag(root, obj_id)
    return root


def load_kenney(name, loc=(0, 0, 0), rot=(0, 0, 0), scale=1.0, collection='mid', obj_id=None):
    """Kenney Furniture Kit(CC0) glb를 가져온다. scale은 균일 배율, 크기 단위는 미터."""
    path = os.path.join(CACHE, 'kenney-furniture', 'x', 'Models', 'GLTF format', name + '.glb')
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    new = [o for o in bpy.data.objects if o not in before]
    root = bpy.data.objects.new(name + '_root', None)
    coll(collection).objects.link(root)
    for obj in new:
        for c in list(obj.users_collection):
            c.objects.unlink(obj)
        if obj.type in ('CAMERA', 'LIGHT', 'ARMATURE'):
            bpy.data.objects.remove(obj)
            continue
        coll(collection).objects.link(obj)
    for obj in new:
        if obj.name in bpy.data.objects and (obj.parent is None or obj.parent not in new):
            obj.parent = root
    root.scale = (scale, scale, scale)
    root.location = loc
    root.rotation_euler = rad(*rot)
    bpy.context.view_layer.update()
    if obj_id:
        tag(root, obj_id)
    return root



# ───────────────────────── 직접 모델링한 소품 ─────────────────────────
# 부모 변환을 쓰지 않고 월드 좌표로 바로 만든다(box/cyl/sphere가 월드 좌표를 받는다).
CLOCK_AT = {'day': (13, 10), 'late': (17, 20), 'evening': (20, 5), 'night': (23, 40)}   # 장면 시각에 맞춘 시계


def _tag_all(objs, obj_id):
    if obj_id:
        for o in objs:
            o['obj_id'] = obj_id
    return objs


def _w(loc, rot_z, dx, dy, dz):
    c, s_ = math.cos(math.radians(rot_z)), math.sin(math.radians(rot_z))
    return (loc[0] + dx * c - dy * s_, loc[1] + dx * s_ + dy * c, loc[2] + dz)


def monstera(loc, scale=1.0, collection='mid', seed=3, obj_id=None):
    """잎이 넓은 화분 식물(몬스테라 느낌). 바닥 중앙이 loc."""
    import random
    rnd = random.Random(seed)
    pot = new_material('mpot', (0.80, 0.52, 0.38, 1))
    soil = new_material('msoil', (0.30, 0.21, 0.16, 1))
    leaf = [new_material('mleaf0', (0.28, 0.50, 0.32, 1)), new_material('mleaf1', (0.38, 0.60, 0.36, 1))]
    stem_mat = new_material('mstem', (0.34, 0.50, 0.28, 1))
    objs = [cyl('mpot', 0.15 * scale, 0.30 * scale, (loc[0], loc[1], loc[2] + 0.15 * scale), pot, collection, verts=20),
            cyl('msoil', 0.13 * scale, 0.02 * scale, (loc[0], loc[1], loc[2] + 0.30 * scale), soil, collection, verts=20)]
    for i in range(9):
        a = i * 2.4 + rnd.uniform(-0.2, 0.2)
        r = (0.10 + 0.07 * (i % 3)) * scale
        h = (0.45 + 0.05 * i) * scale
        cx, cy = loc[0] + math.cos(a) * r, loc[1] + math.sin(a) * r
        objs.append(cyl('mstem', 0.007 * scale, h, (loc[0] + math.cos(a) * r * 0.5, loc[1] + math.sin(a) * r * 0.5, loc[2] + 0.3 * scale + h / 2), stem_mat, collection, verts=6))
        lf = sphere('mleaf', 1.0, (cx, cy, loc[2] + 0.3 * scale + h), leaf[i % 2], collection,
                    scale=(0.17 * scale, 0.012 * scale, 0.12 * scale))
        lf.rotation_euler = (math.radians(-18 - 6 * (i % 3)), 0, a + math.pi / 2)
        objs.append(lf)
    return _tag_all(objs, obj_id)


def wall_art(loc, w, h, rot_z=0.0, scheme=0, collection='mid', obj_id=None):
    """벽 액자. 안에 단순한 풍경을 그려 둔다. loc는 액자 중심(벽면), 앞면은 -Y를 rot_z만큼 돌린 방향."""
    frame = new_material('aframe', (0.45, 0.30, 0.20, 1))
    mount = new_material('amount', (0.96, 0.92, 0.84, 1))
    sets = [
        ((0.62, 0.78, 0.88, 1), (0.50, 0.66, 0.44, 1), (0.32, 0.50, 0.36, 1), (0.98, 0.84, 0.50, 1)),
        ((0.95, 0.78, 0.62, 1), (0.78, 0.45, 0.38, 1), (0.45, 0.32, 0.40, 1), (0.99, 0.92, 0.72, 1)),
        ((0.55, 0.62, 0.78, 1), (0.36, 0.46, 0.62, 1), (0.24, 0.30, 0.46, 1), (0.96, 0.88, 0.66, 1)),
    ][scheme % 3]
    sky, far, near, sun = [new_material(f'asky{scheme % 3}{k}', c) for k, c in enumerate(sets)]
    iw, ih = (w - 0.07) * 0.72, (h - 0.07) * 0.72
    objs = [
        box('af', (w, 0.03, h), _w(loc, rot_z, 0, 0, 0), frame, collection, rot=(0, 0, rot_z)),
        box('am', (w - 0.07, 0.03, h - 0.07), _w(loc, rot_z, 0, -0.004, 0), mount, collection, rot=(0, 0, rot_z)),
        box('as', (iw, 0.03, ih), _w(loc, rot_z, 0, -0.010, 0), sky, collection, rot=(0, 0, rot_z)),
        box('afar', (iw, 0.03, ih * 0.42), _w(loc, rot_z, 0, -0.016, -ih * 0.29), far, collection, rot=(0, 0, rot_z)),
        box('anear', (iw * 0.55, 0.03, ih * 0.26), _w(loc, rot_z, iw * 0.18, -0.022, -ih * 0.37), near, collection, rot=(0, 0, rot_z)),
        cyl('asun', ih * 0.14, 0.03, _w(loc, rot_z, -iw * 0.2, -0.018, ih * 0.2), sun, collection, rot=(90, 0, rot_z), verts=20),
    ]
    return _tag_all(objs, obj_id)


def wall_clock(loc, r=0.2, rot_z=0.0, collection='mid', obj_id=None, hand_deg=(40, 200)):
    rim = new_material('crim', (0.42, 0.28, 0.20, 1))
    face = new_material('cface', (0.97, 0.94, 0.86, 1))
    dark = new_material('chand', (0.18, 0.14, 0.12, 1))
    objs = [
        cyl('crim', r, 0.04, _w(loc, rot_z, 0, 0, 0), rim, collection, rot=(90, 0, rot_z), verts=32),
        cyl('cface', r * 0.86, 0.04, _w(loc, rot_z, 0, -0.012, 0), face, collection, rot=(90, 0, rot_z), verts=32),
    ]
    for k in range(12):
        a = math.radians(k * 30)
        big = k % 3 == 0
        objs.append(box('ctick', (0.026 if big else 0.016, 0.012, r * (0.2 if big else 0.11)),
                        _w(loc, rot_z, math.sin(a) * r * 0.68, -0.024, math.cos(a) * r * 0.68), dark, collection, rot=(0, -k * 30, rot_z)))
        objs[-1]['no_outline'] = True
    objs.append(sphere('cpin', r * 0.07, _w(loc, rot_z, 0, -0.04, 0), dark, collection))
    objs[-1]['no_outline'] = True
    objs += clock_hands(loc, r, rot_z, collection, hand_deg)
    return _tag_all(objs, obj_id)


def clock_hands(loc, r, rot_z, collection, hand_deg):
    """시침(짧고 굵게)과 분침. hand_deg=(시침 각도, 분침 각도), 12시 방향이 0도."""
    dark = bpy.data.materials.get('chand') or new_material('chand', (0.18, 0.14, 0.12, 1))
    out = []
    for length, deg, wd in ((r * 0.46, hand_deg[0], 0.03), (r * 0.70, hand_deg[1], 0.02)):
        a = math.radians(deg)
        o = box('chand', (wd, 0.014, length), _w(loc, rot_z, math.sin(a) * length / 2, -0.034, math.cos(a) * length / 2),
                dark, collection, rot=(0, -deg, rot_z))
        o.name = 'chand'
        o['no_outline'] = True
        out.append(o)
    return out


def set_clock_time(loc, r, rot_z, hour, minute, collection='mid', obj_id=None):
    """시계 바늘을 장면 시각으로 다시 놓는다(기존 바늘을 지운다)."""
    for o in [o for o in bpy.data.objects if o.name.startswith('chand')]:
        bpy.data.objects.remove(o, do_unlink=True)
    hands = clock_hands(loc, r, rot_z, collection, ((hour % 12) * 30 + minute * 0.5, minute * 6))
    _tag_all(hands, obj_id)
    return hands


def world_bounds(root):
    pts = []
    for obj in [root] + list(root.children_recursive):
        if obj.type == 'MESH':
            pts += [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    if not pts:
        return Vector((0, 0, 0)), Vector((0, 0, 0))
    lo = Vector((min(p[i] for p in pts) for i in range(3)))
    hi = Vector((max(p[i] for p in pts) for i in range(3)))
    return lo, hi


def drop_to(root, z):
    """모델의 바닥을 z에 맞춘다."""
    lo, _ = world_bounds(root)
    root.location.z += z - lo.z
    bpy.context.view_layer.update()


def put(root, x, y, z=None, rot=None, bottom=True):
    """모델의 바닥 중앙(없으면 z는 바닥)을 (x, y, z)에 둔다."""
    if rot is not None:
        root.rotation_euler = rad(*rot)
        bpy.context.view_layer.update()
    lo, hi = world_bounds(root)
    cx, cy = (lo.x + hi.x) / 2, (lo.y + hi.y) / 2
    root.location.x += x - cx
    root.location.y += y - cy
    root.location.z += (0 if z is None else z) - lo.z
    bpy.context.view_layer.update()
    return world_bounds(root)


# ───────────────────────── 툰 셰이딩 ─────────────────────────
def make_toon_group():
    """툰 셰이딩 노드 그룹. 입력: Color, Steps, Shadow(그림자 색), 출력: Shader."""
    if 'Toon' in bpy.data.node_groups:
        return bpy.data.node_groups['Toon']
    g = bpy.data.node_groups.new('Toon', 'ShaderNodeTree')
    g.interface.new_socket('Color', in_out='INPUT', socket_type='NodeSocketColor').default_value = (0.8, 0.8, 0.8, 1)
    g.interface.new_socket('Emission', in_out='INPUT', socket_type='NodeSocketColor').default_value = (0, 0, 0, 1)
    g.interface.new_socket('Shader', in_out='OUTPUT', socket_type='NodeSocketShader')
    n = g.nodes
    inp = n.new('NodeGroupInput')
    out = n.new('NodeGroupOutput')
    diff = n.new('ShaderNodeBsdfDiffuse')
    diff.inputs['Color'].default_value = (1, 1, 1, 1)
    s2r = n.new('ShaderNodeShaderToRGB')
    g.links.new(diff.outputs['BSDF'], s2r.inputs['Shader'])
    # 밝기 → 계단
    bw = n.new('ShaderNodeRGBToBW')
    g.links.new(s2r.outputs['Color'], bw.inputs['Color'])
    ramp = n.new('ShaderNodeValToRGB')
    ramp.color_ramp.interpolation = 'LINEAR'
    els = ramp.color_ramp.elements
    els[0].position = 0.0
    els[0].color = (0.50, 0.46, 0.60, 1)       # 그림자: 약간 보랏빛
    els[1].position = 1.0
    els[1].color = (1.0, 1.0, 1.0, 1)
    mid = els.new(0.18)
    mid.color = (0.50, 0.46, 0.60, 1)
    mid2 = els.new(0.26)
    mid2.color = (0.80, 0.75, 0.80, 1)
    mid3 = els.new(0.55)
    mid3.color = (0.80, 0.75, 0.80, 1)
    top = els.new(0.62)
    top.color = (1.0, 0.97, 0.92, 1)
    ramp.color_ramp.interpolation = 'EASE'
    g.links.new(bw.outputs['Val'], ramp.inputs['Fac'])
    # 빛 색(채도)을 되살린다: rgb / 밝기
    safe = n.new('ShaderNodeMath')
    safe.operation = 'MAXIMUM'
    safe.inputs[1].default_value = 0.02
    g.links.new(bw.outputs['Val'], safe.inputs[0])
    hue = n.new('ShaderNodeVectorMath')
    hue.operation = 'DIVIDE'
    g.links.new(s2r.outputs['Color'], hue.inputs[0])
    comb = n.new('ShaderNodeCombineXYZ')
    for i in range(3):
        g.links.new(safe.outputs[0], comb.inputs[i])
    g.links.new(comb.outputs['Vector'], hue.inputs[1])
    clamp = n.new('ShaderNodeVectorMath')
    clamp.operation = 'MINIMUM'
    clamp.inputs[1].default_value = (1.6, 1.6, 1.6)
    g.links.new(hue.outputs['Vector'], clamp.inputs[0])
    # 모양 = 색 × 계단 × 빛 색(0.45 섞음)
    softhue = n.new('ShaderNodeMix')
    softhue.data_type = 'RGBA'
    softhue.inputs[0].default_value = 0.55
    softhue.inputs[6].default_value = (1, 1, 1, 1)
    g.links.new(clamp.outputs['Vector'], softhue.inputs[7])
    m1 = n.new('ShaderNodeMix')
    m1.data_type = 'RGBA'
    m1.blend_type = 'MULTIPLY'
    m1.inputs[0].default_value = 1.0
    g.links.new(inp.outputs['Color'], m1.inputs[6])
    g.links.new(ramp.outputs['Color'], m1.inputs[7])
    m2 = n.new('ShaderNodeMix')
    m2.data_type = 'RGBA'
    m2.blend_type = 'MULTIPLY'
    m2.inputs[0].default_value = 1.0
    g.links.new(m1.outputs[2], m2.inputs[6])
    g.links.new(softhue.outputs[2], m2.inputs[7])
    # 발광 더하기
    add = n.new('ShaderNodeMix')
    add.data_type = 'RGBA'
    add.blend_type = 'ADD'
    add.inputs[0].default_value = 1.0
    g.links.new(m2.outputs[2], add.inputs[6])
    g.links.new(inp.outputs['Emission'], add.inputs[7])
    emit = n.new('ShaderNodeEmission')
    g.links.new(add.outputs[2], emit.inputs['Color'])
    g.links.new(emit.outputs['Emission'], out.inputs['Shader'])
    return g


def toonify_material(mat):
    """Principled 재질을 툰 그룹으로 바꾼다. 색 텍스처와 알파, 발광을 이어받는다."""
    if not mat or not mat.use_nodes or mat.get('toon'):
        return
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    if bsdf is None:
        return
    group = nt.nodes.new('ShaderNodeGroup')
    group.node_tree = make_toon_group()
    base = bsdf.inputs['Base Color']
    if base.is_linked:
        nt.links.new(base.links[0].from_socket, group.inputs['Color'])
    else:
        group.inputs['Color'].default_value = base.default_value
    emi = bsdf.inputs['Emission Color']
    strength = bsdf.inputs['Emission Strength']
    if strength.is_linked or strength.default_value > 0.001:
        if emi.is_linked:
            nt.links.new(emi.links[0].from_socket, group.inputs['Emission'])
        else:
            group.inputs['Emission'].default_value = emi.default_value
        if not strength.is_linked and strength.default_value != 1.0:
            mul = nt.nodes.new('ShaderNodeMix')
            mul.data_type = 'RGBA'
            mul.blend_type = 'MULTIPLY'
            mul.inputs[0].default_value = 1.0
            if emi.is_linked:
                nt.links.new(emi.links[0].from_socket, mul.inputs[6])
            else:
                mul.inputs[6].default_value = emi.default_value
            mul.inputs[7].default_value = (strength.default_value,) * 3 + (1,)
            nt.links.new(mul.outputs[2], group.inputs['Emission'])
    out = next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL')
    final = group.outputs['Shader']
    alpha = bsdf.inputs['Alpha']
    if alpha.is_linked or alpha.default_value < 0.99:
        transparent = nt.nodes.new('ShaderNodeBsdfTransparent')
        mix = nt.nodes.new('ShaderNodeMixShader')
        if alpha.is_linked:
            nt.links.new(alpha.links[0].from_socket, mix.inputs['Fac'])
        else:
            mix.inputs['Fac'].default_value = alpha.default_value
        nt.links.new(transparent.outputs['BSDF'], mix.inputs[1])
        nt.links.new(group.outputs['Shader'], mix.inputs[2])
        final = mix.outputs['Shader']
        mat['has_alpha'] = True
    nt.links.new(final, out.inputs['Surface'])
    mat['toon'] = True


def outline_material():
    if 'Outline' in bpy.data.materials:
        return bpy.data.materials['Outline']
    mat = bpy.data.materials.new('Outline')
    mat.use_nodes = True
    nt = mat.node_tree
    for node in list(nt.nodes):
        if node.type != 'OUTPUT_MATERIAL':
            nt.nodes.remove(node)
    emit = nt.nodes.new('ShaderNodeEmission')
    emit.inputs['Color'].default_value = OUTLINE_COLOR
    # 외곽선 껍질은 그림자를 만들지 않는다(그림자 광선에는 투명)
    lp = nt.nodes.new('ShaderNodeLightPath')
    clear = nt.nodes.new('ShaderNodeBsdfTransparent')
    mix = nt.nodes.new('ShaderNodeMixShader')
    nt.links.new(lp.outputs['Is Shadow Ray'], mix.inputs['Fac'])
    nt.links.new(emit.outputs['Emission'], mix.inputs[1])
    nt.links.new(clear.outputs['BSDF'], mix.inputs[2])
    nt.links.new(mix.outputs['Shader'], next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL').inputs['Surface'])
    for attr in ('use_transparent_shadow',):
        if hasattr(mat, attr):
            setattr(mat, attr, True)
    mat.use_backface_culling = True
    return mat


def toonify_all(outline=None, thin=0.0085):
    if outline is None:
        outline = os.environ.get('NO_OUTLINE') != '1'
    """장면 전체를 툰으로. 알파 재질(잎)이 있는 오브젝트에는 외곽선을 넣지 않는다."""
    for mat in list(bpy.data.materials):
        toonify_material(mat)
    if not outline:
        return
    om = outline_material()
    for obj in list(bpy.data.objects):
        if obj.type != 'MESH' or obj.get('no_outline') or obj.name.startswith('_'):
            continue
        if any(m and m.get('has_alpha') for m in obj.data.materials):
            continue
        if not obj.data.materials:
            continue
        ws = obj.matrix_world.to_scale()
        dims = max(obj.dimensions[i] * ws[i] / max(obj.scale[i], 1e-6) for i in range(3))
        if dims < 0.004:
            continue
        # 모디파이어 두께는 오브젝트 로컬 단위라서 부모까지 곱해진 월드 배율로 나눠 맞춘다
        wscale = max(sum(ws) / 3, 1e-6)
        thick = thin * (0.55 + min(dims, 2.5) * 0.55) / wscale
        n = len(obj.data.materials)
        for _ in range(n):
            obj.data.materials.append(om)
        mod = obj.modifiers.new('outline', 'SOLIDIFY')
        mod.thickness = thick
        mod.offset = 1
        mod.use_flip_normals = True
        mod.use_rim = False
        mod.material_offset = n
        mod.use_quality_normals = False


def set_toon_bands(shadow, mid, lit, top=(1, 1, 1)):
    """시간대별 톤 단계 색. 밤에는 어둡고 푸르게, 낮에는 밝게. 모든 재질이 같은 그룹을 쓴다."""
    g = bpy.data.node_groups['Toon']
    ramp = next(n for n in g.nodes if n.type == 'VALTORGB')
    cols = [shadow, shadow, mid, mid, lit, top]
    for el, c in zip(ramp.color_ramp.elements, cols):
        el.color = (*c, 1)


# ───────────────────────── 렌더 설정 ─────────────────────────
def setup_render(width=2560, height=1440, samples=48):
    scene = bpy.context.scene
    engines = [i.identifier for i in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items]
    scene.render.engine = next(e for e in engines if e.startswith('BLENDER_EEVEE'))
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    ee = scene.eevee
    ee.taa_render_samples = samples
    try:
        ee.shadow_pool_size = '1024'
    except Exception:
        pass
    for attr, val in (('use_shadows', True), ('use_raytracing', False), ('shadow_ray_count', 2),
                      ('shadow_step_count', 8), ('use_shadow_jitter_viewport', False)):
        if hasattr(ee, attr):
            try:
                setattr(ee, attr, val)
            except Exception:
                pass
    vs = scene.view_settings
    vs.view_transform = 'Standard'
    vs.look = 'None'
    scene.display_settings.display_device = 'sRGB'
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.render.image_settings.color_depth = '8'
    scene.render.use_freestyle = False


def make_camera(loc, target, lens=32, sensor=36):
    cam_data = bpy.data.cameras.new('cam')
    cam_data.lens = lens
    cam_data.sensor_width = sensor
    cam = bpy.data.objects.new('cam', cam_data)
    bpy.context.scene.collection.objects.link(cam)
    cam.location = loc
    direction = Vector(target) - Vector(loc)
    cam.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
    bpy.context.scene.camera = cam
    return cam


# ───────────────────────── 번지는 빛(헤일로) ─────────────────────────
def halo(name, loc, radius, camera_loc, collection='front'):
    """카메라를 향한 판에 방사형 번짐을 더한다. 강도는 재질의 'Strength' 값 노드(이름 name)로 바꾼다."""
    mat = bpy.data.materials.new('halo_' + name)
    mat.use_nodes = True
    nt = mat.node_tree
    for n in list(nt.nodes):
        if n.type != 'OUTPUT_MATERIAL':
            nt.nodes.remove(n)
    out = next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL')
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sub = nt.nodes.new('ShaderNodeVectorMath')
    sub.operation = 'SUBTRACT'
    sub.inputs[1].default_value = (0.5, 0.5, 0.0)
    nt.links.new(tc.outputs['UV'], sub.inputs[0])
    ln = nt.nodes.new('ShaderNodeVectorMath')
    ln.operation = 'LENGTH'
    nt.links.new(sub.outputs['Vector'], ln.inputs[0])
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.inputs['From Min'].default_value = 0.0
    mr.inputs['From Max'].default_value = 0.5
    mr.inputs['To Min'].default_value = 1.0
    mr.inputs['To Max'].default_value = 0.0
    mr.clamp = True
    nt.links.new(ln.outputs['Value'], mr.inputs['Value'])
    sq = nt.nodes.new('ShaderNodeMath')
    sq.operation = 'POWER'
    sq.inputs[1].default_value = 2.2
    nt.links.new(mr.outputs['Result'], sq.inputs[0])
    strength = nt.nodes.new('ShaderNodeValue')
    strength.name = 'Strength'
    strength.outputs[0].default_value = 0.0
    mul = nt.nodes.new('ShaderNodeMath')
    mul.operation = 'MULTIPLY'
    nt.links.new(sq.outputs[0], mul.inputs[0])
    nt.links.new(strength.outputs[0], mul.inputs[1])
    emit = nt.nodes.new('ShaderNodeEmission')
    emit.name = 'Glow'
    emit.inputs['Color'].default_value = (1.0, 0.62, 0.25, 1)
    clear = nt.nodes.new('ShaderNodeBsdfTransparent')
    mix = nt.nodes.new('ShaderNodeMixShader')
    nt.links.new(mul.outputs[0], mix.inputs['Fac'])
    nt.links.new(clear.outputs['BSDF'], mix.inputs[1])
    nt.links.new(emit.outputs['Emission'], mix.inputs[2])
    nt.links.new(mix.outputs['Shader'], out.inputs['Surface'])
    mat['toon'] = True
    try:
        mat.surface_render_method = 'BLENDED'
    except Exception:
        pass
    bpy.ops.mesh.primitive_plane_add(size=radius * 2, location=loc)
    o = bpy.context.active_object
    o.name = '_halo_' + name
    o.data.materials.append(mat)
    o.visible_shadow = False
    o['no_outline'] = True
    o['halo'] = True
    o.rotation_euler = (Vector(camera_loc) - Vector(loc)).to_track_quat('Z', 'Y').to_euler()
    move_to(o, collection)
    return mat


def set_halo(mat, strength, color=None):
    mat.node_tree.nodes['Strength'].outputs[0].default_value = strength
    if color:
        mat.node_tree.nodes['Glow'].inputs['Color'].default_value = (*color, 1)


# ───────────────────────── 시간대 ─────────────────────────
TIMES = ('day', 'late', 'evening', 'night')


def world_color(color, strength):
    world = bpy.context.scene.world
    if world is None:
        world = bpy.data.worlds.new('w')
        bpy.context.scene.world = world
    world.use_nodes = True
    bg = next(n for n in world.node_tree.nodes if n.type == 'BACKGROUND')
    bg.inputs['Color'].default_value = (*color, 1)
    bg.inputs['Strength'].default_value = strength


def add_light(kind, name, loc, energy, color=(1, 1, 1), size=1.0, rot=(0, 0, 0), spot=None, collection=None):
    data = bpy.data.lights.new(name, kind)
    data.energy = energy
    data.color = color
    if kind == 'SUN':
        data.angle = math.radians(size)
    elif kind in ('POINT', 'SPOT'):
        data.shadow_soft_size = size
        if kind == 'SPOT' and spot:
            data.spot_size = math.radians(spot)
            data.spot_blend = 0.6
    elif kind == 'AREA':
        data.size = size
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = loc
    obj.rotation_euler = rad(*rot)
    return obj


def render_still(path):
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


# ───────────────────────── 패스 ─────────────────────────
def mesh_objects(collection=None):
    src = coll(collection).all_objects if collection else bpy.data.objects
    return [o for o in src if o.type == 'MESH']


def set_visibility(objs, camera=True, holdout=False):
    for o in objs:
        o.visible_camera = camera
        o.is_holdout = holdout


def reset_visibility():
    for o in bpy.data.objects:
        o.visible_camera = True
        o.is_holdout = False
    bpy.context.scene.render.film_transparent = False


def layer_pass(name, path):
    """깊이층 name(back/mid/front)만 투명 배경으로 렌더한다. 시차로 층이 움직여도 구멍이 없도록
    다른 층은 홀드아웃이 아니라 카메라에서만 숨긴다(그림자는 남는다)."""
    reset_visibility()
    for other in ('back', 'mid', 'front'):
        if other == name:
            continue
        set_visibility([o for o in mesh_objects(other)], camera=False)
    bpy.context.scene.render.film_transparent = True
    render_still(path)
    reset_visibility()


def object_pass(obj_id, path):
    """물건 하나만 투명 배경으로 렌더한다. 나머지는 홀드아웃으로 가림만 한다."""
    reset_visibility()
    mine, others = [], []
    for o in bpy.data.objects:
        if o.type != 'MESH':
            continue
        if o.get('halo') or o.name.startswith('_'):
            o.visible_camera = False
        elif o.get('obj_id') == obj_id:
            mine.append(o)
        else:
            others.append(o)
    set_visibility(others, camera=True, holdout=True)
    bpy.context.scene.render.film_transparent = True
    render_still(path)
    reset_visibility()
    return mine


def screen_bbox(objs, width, height):
    """오브젝트들의 화면상 경계 상자(비율). [x, y, w, h]"""
    from bpy_extras.object_utils import world_to_camera_view
    scene = bpy.context.scene
    cam = scene.camera
    xs, ys = [], []
    for o in objs:
        for c in o.bound_box:
            v = world_to_camera_view(scene, cam, o.matrix_world @ Vector(c))
            xs.append(v.x)
            ys.append(1 - v.y)
    x0, x1 = max(0.0, min(xs)), min(1.0, max(xs))
    y0, y1 = max(0.0, min(ys)), min(1.0, max(ys))
    return [round(x0, 4), round(y0, 4), round(x1 - x0, 4), round(y1 - y0, 4)]


def args():
    """-- 뒤의 인자."""
    return sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []


def project(point):
    """월드 좌표 → 화면 비율 (x, y). y는 위에서 아래로."""
    from bpy_extras.object_utils import world_to_camera_view
    bpy.context.view_layer.update()
    v = world_to_camera_view(bpy.context.scene, bpy.context.scene.camera, Vector(point))
    return [round(v.x, 4), round(1 - v.y, 4)]


def region_rect(p0, p1):
    """월드 상자(p0, p1)의 화면 경계 상자 [x, y, w, h]."""
    xs, ys = [], []
    for x in (p0[0], p1[0]):
        for y in (p0[1], p1[1]):
            for z in (p0[2], p1[2]):
                px, py = project((x, y, z))
                xs.append(px)
                ys.append(py)
    return [round(min(xs), 4), round(min(ys), 4), round(max(xs) - min(xs), 4), round(max(ys) - min(ys), 4)]


def render_all(out, apply_time, rig, object_ids, times=TIMES, object_time='day', layers=True, objects=True):
    """시간대별 전체 배경과 깊이층, 물건 레이어를 PNG로 내보낸다(finish.py가 webp로 바꾼다)."""
    os.makedirs(os.path.join(out, 'layers'), exist_ok=True)
    os.makedirs(os.path.join(out, 'objects'), exist_ok=True)
    for t in times:
        apply_time(rig, t)
        reset_visibility()
        render_still(os.path.join(out, f'bg-{t}.png'))
        if layers:
            for name in ('back', 'mid', 'front'):
                layer_pass(name, os.path.join(out, 'layers', f'{name}-{t}.png'))
    if objects:
        apply_time(rig, object_time)
        for oid in object_ids:
            object_pass(oid, os.path.join(out, 'objects', f'{oid}.png'))


# ───────────────────────── 창밖 풍경(층으로 쌓는다) ─────────────────────────
WIN_ON = (1.0, 0.0, 0.7, 0.0, 0.45)      # 밤에 건너편 창 다섯 종류가 켜지는 정도(꺼진 창도 섞는다)
SKY = {   # (꼭대기, 지평선) 하늘 색. 평면색 띠를 쌓아 그라데이션을 만든다.
    'day': ((0.40, 0.68, 0.97), (0.80, 0.92, 1.0)),
    'late': ((0.52, 0.60, 0.84), (1.0, 0.80, 0.52)),
    'evening': ((0.20, 0.18, 0.42), (0.92, 0.50, 0.42)),
    'night': ((0.015, 0.03, 0.10), (0.09, 0.13, 0.28)),
}


def sky_bands(y, z0=-0.5, z1=9.0, n=12):
    """지평선에서 꼭대기까지 n개 띠. 하늘은 그림자를 만들지 않고 외곽선도 없다."""
    mats = []
    dz = (z1 - z0) / n
    for i in range(n):
        m = new_material(f'skyb{i}', (0, 0, 0, 1))
        o = box(f'sky{i}', (90, 0.1, dz + 0.02), (0, y, z0 + dz * (i + 0.5)), m, 'back')
        o.visible_shadow = False
        o['no_outline'] = True
        mats.append(m)
    return mats


def set_sky(mats, when):
    top, hor = SKY[when]
    n = len(mats)
    for i, m in enumerate(mats):
        t = (i / (n - 1)) ** 0.8
        col = tuple(hor[k] + (top[k] - hor[k]) * t for k in range(3))
        grp = next(nd for nd in m.node_tree.nodes if nd.type == 'GROUP')
        grp.inputs['Emission'].default_value = lin(col)


def opposite_building(name, x0, x1, y, h, wall, roof, cols, rows, rnd, win_mats, wz0=0.55, wsize=(0.46, 0.62)):
    """맞은편 건물 하나: 평면색 벽, 지붕 턱, 창 격자. 창은 종류가 섞여 밤에 몇 군데만 켜진다."""
    wm = new_material(name + '_w', wall)
    o = box(name, (x1 - x0, 0.4, h), ((x0 + x1) / 2, y, h / 2), wm, 'back')
    o.visible_shadow = False
    r = box(name + '_roof', (x1 - x0 + 0.2, 0.55, 0.14), ((x0 + x1) / 2, y - 0.08, h + 0.05), new_material(name + '_r', roof), 'back')
    r.visible_shadow = False
    gx = (x1 - x0) / cols
    gz = (h - wz0 - 0.35) / max(rows, 1)
    for ci in range(cols):
        for ri in range(rows):
            m = win_mats[rnd.randrange(len(win_mats))]
            w = box(f'{name}_win', (wsize[0], 0.05, wsize[1]),
                    (x0 + gx * (ci + 0.5), y - 0.22, wz0 + gz * (ri + 0.5) + 0.1), m, 'back')
            w.visible_shadow = False
    return o


def street_tree(name, x, y, scale, trunk_mat, leaf_a, leaf_b):
    """가로수: 굵은 줄기와 뭉친 잎(납작한 구)."""
    t = cyl(name + '_trunk', 0.11 * scale, 2.2 * scale, (x, y, 1.1 * scale), trunk_mat, 'back', verts=10)
    t.visible_shadow = False
    spots = ((0, 3.0, 0.95, leaf_a), (-0.8, 2.6, 0.62, leaf_b), (0.8, 2.7, 0.68, leaf_a), (0.1, 3.7, 0.62, leaf_b),
             (-0.55, 3.35, 0.5, leaf_a), (0.6, 3.4, 0.5, leaf_b), (-1.1, 3.0, 0.42, leaf_a), (1.1, 3.1, 0.4, leaf_b))
    for i, (dx, dz, r, m) in enumerate(spots):
        s = sphere(f'{name}{i}', r * scale, (x + dx * scale, y, dz * scale * 0.85 + 0.15), m, 'back', scale=(1.0, 0.55, 0.9))
        s.visible_shadow = False


def far_skyline(y, rnd, x0=-12, x1=12, color=(0.62, 0.66, 0.80)):
    """아득한 건물 실루엣(공기 때문에 푸르게). 가까운 건물 뒤에서 더 높이 솟는다."""
    sil = new_material('sil', color)
    x = x0
    i = 0
    while x < x1:
        w = rnd.uniform(1.6, 3.0)
        h = rnd.uniform(3.2, 7.5)
        o = box(f'opp_far{i}', (w, 0.3, h), (x + w / 2, y, h / 2), sil, 'back')
        o['no_outline'] = True
        o.visible_shadow = False
        x += w + rnd.uniform(0.0, 0.5)
        i += 1
    return sil


def set_windows(win_mats, level, warm=(0.9, 0.42, 0.08)):
    for m, on in zip(win_mats, WIN_ON):
        g = next(nd for nd in m.node_tree.nodes if nd.type == 'GROUP')
        v = level * on
        g.inputs['Emission'].default_value = (warm[0] * v, warm[1] * v, warm[2] * v, 1)
