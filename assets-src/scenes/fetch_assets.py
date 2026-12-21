"""Poly Haven(CC0) 자산을 캐시 폴더에 받는다. 사용: python -I fetch_assets.py <캐시폴더>
받은 자산 목록은 LICENSES.md 생성에 쓴다. 모델은 .blend(1k), 텍스처는 Diffuse jpg(2k)만 받는다."""
import json, os, sys, urllib.request

MODELS = [
    # 가게
    'wooden_bookshelf_worn', 'painted_wooden_shelves', 'wooden_display_shelves_01', 'round_wooden_table_01',
    'wooden_stool_01', 'bar_chair_round_01', 'potted_plant_01', 'pachira_aquatica_01', 'vintage_electric_kettle',
    'desk_lamp_arm_01', 'CashRegister_01', 'hanging_industrial_lamp', 'decorative_book_set_01',
    'book_encyclopedia_set_01', 'wall_clock', 'standing_chalkboard_01', 'wicker_basket_01', 'tea_set_01',
    'wooden_crate_01', 'WoodenTable_01', 'fancy_picture_frame_01', 'stationery_supplies', 'postcard_set_01',
    # 집
    'vintage_day_bed', 'painted_wooden_nightstand', 'modern_arm_chair_01', 'small_wooden_table_01',
    'potted_plant_02', 'throw_pillows_01', 'vintage_cabinet_01', 'alarm_clock_01', 'classic_laptop',
    'wooden_stool_02', 'planter_pot_clay', 'standing_picture_frame_01', 'modern_ceiling_lamp_01',
]
TEXTURES = ['plank_flooring_02', 'white_plaster_02', 'plastered_wall_03', 'beige_wall_001', 'wood_floor',
            'brick_wall_006', 'wooden_floor_02', 'painted_plaster_wall', 'dark_wood', 'oak_veneer_01']
UA = {'User-Agent': 'companion-scene-pipeline/1.0'}

def get(url, dest=None):
    request = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(request, timeout=60) as r:
        data = r.read()
    if dest:
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with open(dest, 'wb') as f:
            f.write(data)
    return data

def model(cache, name):
    info = json.loads(get(f'https://api.polyhaven.com/files/{name}'))
    for res in ('1k', '2k'):
        entry = info.get('blend', {}).get(res, {}).get('blend')
        if entry:
            break
    else:
        print('no blend', name); return
    root = os.path.join(cache, 'models', name)
    get(entry['url'], os.path.join(root, f'{name}.blend'))
    for rel, inc in entry.get('include', {}).items():
        get(inc['url'], os.path.join(root, rel))
    print('model', name, res)

def texture(cache, name):
    info = json.loads(get(f'https://api.polyhaven.com/files/{name}'))
    diff = info['Diffuse']
    res = '2k' if '2k' in diff else sorted(diff)[0]
    url = diff[res]['jpg']['url']
    get(url, os.path.join(cache, 'textures', f'{name}.jpg'))
    print('texture', name, res)

if __name__ == '__main__':
    cache = sys.argv[1]
    for n in MODELS:
        try: model(cache, n)
        except Exception as e: print('FAIL', n, e)
    for n in TEXTURES:
        try: texture(cache, n)
        except Exception as e: print('FAIL', n, e)
