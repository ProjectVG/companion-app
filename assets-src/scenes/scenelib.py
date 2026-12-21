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
def load_model(name, loc=(0, 0, 0), rot=(0, 0, 0), collection='mid', obj_id=None, skip=()):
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


def toonify_all(outline=None, thin=0.012):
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
        dims = max(obj.dimensions)
        if dims < 0.004:
            continue
        thick = thin * (0.55 + min(dims, 2.5) * 0.55)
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
