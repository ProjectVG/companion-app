"""build_outside.py가 낸 outside-<시간대>.png를 팩의 scenes/<장소>/outside-<시간대>.webp로 바꾸고 scene.json에 outside를 적는다.
사용: python -I finish_outside.py <장소> <렌더폴더> <팩폴더>
scene.json의 다른 부분은 건드리지 않는다."""
import json
import os
import sys
from PIL import Image

place, src, pack = sys.argv[1:4]
dst = os.path.join(pack, 'scenes', place)
path = os.path.join(dst, 'scene.json')
scene = json.load(open(path, encoding='utf8'))
outside = {}
for t in ('day', 'late', 'evening', 'night'):
    f = os.path.join(src, f'outside-{t}.png')
    if os.path.exists(f):
        Image.open(f).convert('RGB').save(os.path.join(dst, f'outside-{t}.webp'), quality=88, method=6)
        outside[t] = f'outside-{t}.webp'
scene['outside'] = outside
json.dump(scene, open(path, 'w', encoding='utf8'), ensure_ascii=False, indent=2)
print('outside', sorted(outside), '->', dst)
