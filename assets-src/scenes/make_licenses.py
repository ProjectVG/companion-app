"""장면 스크립트가 실제로 쓴 Poly Haven 자산을 찾아 LICENSES.md를 만든다(CC0). 사용: python make_licenses.py > LICENSES.md"""
import json, os, re, urllib.request

here = os.path.dirname(os.path.abspath(__file__))
models, textures = set(), set()
for f in ('build_shop.py', 'build_home.py'):
    src = open(os.path.join(here, f), encoding='utf8').read()
    models |= set(re.findall(r"load_model\('([^']+)'", src))
    textures |= set(re.findall(r"textured_material\('[^']+', '([^']+)'", src))

# 큰 가구는 Kenney Furniture Kit으로 대체됐다(scenelib.KENNEY). 대체된 Poly Haven 모델은 목록에서 뺀다.
sl = open(os.path.join(here, 'scenelib.py'), encoding='utf8').read()
kmap = dict(re.findall(r"^    '([a-z0-9_]+)': '([A-Za-z0-9]+)',$", sl, re.M))
kenney = sorted({v for k, v in kmap.items() if k in models})
models -= set(kmap)


def info(name):
    req = urllib.request.Request(f'https://api.polyhaven.com/info/{name}', headers={'User-Agent': 'companion-scene-pipeline/1.0'})
    return json.loads(urllib.request.urlopen(req, timeout=60).read().decode('utf8'))

print('# 장면 자산 출처\n')
print('장면(가게·서하네)은 Blender 스크립트(`build_*.py`)로 짓고 렌더한다. 외부 자산은 아래 [Poly Haven](https://polyhaven.com)과 [Kenney](https://kenney.nl)의 **CC0**(저작자 표시 의무 없음)뿐이며, '
      '나머지 형상(벽·바닥·카운터·책·커튼·침구·냉장고·고양이 등)은 스크립트로 직접 모델링했다. 생성 이미지(AI)는 쓰지 않았다.\n')
for title, names in (('모델', sorted(models)), ('텍스처', sorted(textures))):
    print(f'## {title}\n\n| 자산 | 작가 | 주소 | 라이선스 |\n|---|---|---|---|')
    for n in names:
        try:
            d = info(n)
            authors = ', '.join(d.get('authors', {}).keys()) or '-'
        except Exception:
            authors = '?'
        print(f'| {n} | {authors} | https://polyhaven.com/a/{n} | CC0 1.0 |')
    print()
print('## 모델 (Kenney Furniture Kit)\n\n[Furniture Kit 2.0](https://kenney.nl/assets/furniture-kit) — Kenney, CC0 1.0. 쓴 모델: ' + ', '.join(kenney) + '. 색은 장면 팔레트로 다시 칠했다.\n')
print('## 소리\n\n장소 소리(가게 낮은 음악·웅성임·종이·물 끓는 소리, 집 시계·냉장고, 비)는 외부 음원 없이 앱이 Web Audio로 합성한다(`desktop/src/renderer/app/visit/ambience.ts`). 내려받은 음원이 없어 별도 라이선스 표기가 필요 없다.\n\n## 먼지(고양이)\n\n`build_cat.py`가 Blender 기본 도형으로 직접 모델링해 렌더한 스프라이트 시트다. 외부 에셋 없음.\n')
