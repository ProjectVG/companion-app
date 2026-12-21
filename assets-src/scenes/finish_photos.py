"""피드 사진 마무리: photolib가 뽑은 PNG에 (비 오는 날) 창 유리 빗줄기를 얹고 JPEG로 팩의 photos/에 넣는다.
사용: python finish_photos.py <PNG·photos-meta.json 폴더> <팩 폴더> <장소 접두사(shop|home)>
photos/photos.json은 같은 장소의 옛 항목을 지우고 새로 쓴다(다른 장소는 그대로 둔다).
"""
import json
import os
import random
import sys

from PIL import Image, ImageDraw, ImageFilter

src, pack, place = sys.argv[1:4]
meta = json.load(open(os.path.join(src, 'photos-meta.json'), encoding='utf8'))
dst = os.path.join(pack, 'photos')
os.makedirs(dst, exist_ok=True)
listing_path = os.path.join(dst, 'photos.json')
listing = json.load(open(listing_path, encoding='utf8')) if os.path.exists(listing_path) else []
listing = [item for item in listing if not item['id'].startswith(place + '-')]


def rain_on_glass(img, rect, seed):
    """창 영역에 빗줄기와 맺힌 물방울. 장면 안 비 효과(캔버스)와 같은 분위기로 가늘고 기울어진 줄."""
    w, h = img.size
    x0, y0 = int(rect[0] * w), int(rect[1] * h)
    x1, y1 = int((rect[0] + rect[2]) * w), int((rect[1] + rect[3]) * h)
    x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, w), min(y1, h)
    if x1 - x0 < 20 or y1 - y0 < 20:
        return img
    rnd = random.Random(seed)
    layer = Image.new('RGBA', img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    n = int((x1 - x0) * (y1 - y0) / 1800)
    for _ in range(n):
        x = rnd.uniform(x0, x1)
        y = rnd.uniform(y0, y1)
        ln = rnd.uniform(0.03, 0.14) * (y1 - y0)
        d.line([(x, y), (x - ln * 0.12, y + ln)], fill=(235, 242, 255, rnd.randint(50, 120)), width=max(1, int(w / 800)))
    for _ in range(n // 6):    # 맺힌 물방울
        x = rnd.uniform(x0, x1)
        y = rnd.uniform(y0, y1)
        r = rnd.uniform(1.5, 4.5) * w / 1600
        d.ellipse([x - r, y - r * 1.3, x + r, y + r * 1.3], fill=(240, 246, 255, rnd.randint(70, 140)))
    clip = Image.new('L', img.size, 0)
    ImageDraw.Draw(clip).rectangle([x0, y0, x1, y1], fill=255)
    layer.putalpha(Image.composite(layer.getchannel('A'), Image.new('L', img.size, 0), clip))
    layer = layer.filter(ImageFilter.GaussianBlur(0.6))
    return Image.alpha_composite(img.convert('RGBA'), layer).convert('RGB')


for i, item in enumerate(meta):
    img = Image.open(os.path.join(src, item['name'] + '.png')).convert('RGB')
    if item['rain']:
        img = rain_on_glass(img, item['window'], i)
    file = item['name'] + '.jpg'
    img.save(os.path.join(dst, file), quality=90, optimize=True)
    listing.append({'id': item['name'], 'file': file, 'tags': item['tags'], 'season': ['all'], 'time': [item['time']],
                    'weather': ['rain' if item['rain'] else 'clear'], 'desc': item['desc']})
    print('photo', item['name'], img.size)
json.dump(listing, open(listing_path, 'w', encoding='utf8'), ensure_ascii=False, indent=1)
