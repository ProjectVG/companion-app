# 장면 파이프라인 (Blender)

놀러 가기 장면(가게 `shop`, 서하네 `home`)을 스크립트로 짓고 렌더한다. 기준은 [제품 품질 기준](../../docs/desktop/design/quality-bar.md) V1~V10. 결과 그림은 저장소 밖 팩 폴더(`<팩>/scenes/<장소>/`)에 두고, 저장소에는 이 스크립트와 [미리보기](preview.jpg), [자산 출처](LICENSES.md)만 둔다.

![미리보기](preview.jpg)

## 만드는 법

필요한 것: Blender 4.5, Python 3(Pillow). 모델·텍스처는 Poly Haven(CC0)에서 받는다(`SCENE_CACHE` 기본 `D:/workspace/Project/AIChat/scene-cache`).

```powershell
python fetch_assets.py D:\workspace\Project\AIChat\scene-cache            # CC0 모델·텍스처 받기
$blender = "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe"
& $blender -b --factory-startup --python build_shop.py -- render all D:\work\scene-out\shop
python finish.py shop D:\work\scene-out\shop D:\work\seoha-pack           # webp 변환, 물건 자르기, scene.json
# 미리보기(1280px, 한 시간대): ... -- preview day <폴더>   (서하 자리에 붉은 기둥 대역이 선다)
python make_licenses.py > LICENSES.md                                     # 쓴 자산 목록
```

## 파일

| 파일 | 하는 일 |
|---|---|
| `scenelib.py` | 툰 셰이딩(디퓨즈 밝기를 계단으로 끊어 색에 곱함), 외곽선(뒤집은 껍질, 그림자는 만들지 않음), 번지는 빛, 시간대 톤 단계, 깊이층·물건 패스 렌더 |
| `build_shop.py`, `build_home.py` | 장면을 짓는다. `CFG`가 시간대 4개(day, late, evening, night)의 빛(해, 채움, 실내등, 간판, 가로등, 하늘)이다 |
| `defs_*.py` | 물건 목록(id, 이름, 설명, 행동). Blender 없이 `finish.py`가 읽는다 |
| `finish.py` | PNG → webp, 물건 레이어를 불투명 영역으로 잘라 `rect`를 정하고 `scene.json`을 쓴다 |
| `fetch_assets.py`, `make_licenses.py` | CC0 자산 받기와 출처 목록 |

## 출력 (팩 형식 `character-pack.md` 3절)

```text
scenes/<장소>/
  scene.json               장소, 배경 4개, 물건 rect, 서하 자리, 층 목록(layers)
  bg-{day,late,evening,night}.webp        2560×1440 전체 배경
  layers/{back,mid,front}-{시간}.webp     깊이층(투명 배경). 층끼리 구멍이 없어 시차로 움직여도 비지 않는다
  objects/<id>.webp                       물건 하나만(투명 배경, 잘라 냄). 알파가 곧 누를 영역 마스크
```

- `layers`는 `scene.json`의 추가 키다. 앱의 검증은 모르는 키를 무시하므로 이전 앱도 `bg-*`만으로 돈다.
- 층 구성: `back`(벽·바닥·창 밖·깔개), `mid`(가구·소품·조명), `front`(앞 화분·카운터). 서하는 `mid`와 `front` 사이에 선다.
- 먼지(고양이) 자리는 `rect`만 정해 두고 그림은 2단계의 스프라이트가 그린다.

## 알려진 한계

- EEVEE에는 전역 조명이 없다. 어두운 면은 채움 빛과 톤 단계 색으로 맞춘다.
- 모델 일부(Poly Haven 가구)는 실사 텍스처라 손그림보다 거칠다. 톤 단계와 외곽선으로 화풍을 맞췄다.
