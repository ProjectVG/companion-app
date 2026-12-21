# 장면 파이프라인 (Blender)

놀러 가기 장면(가게 `shop`, 서하네 `home`)을 스크립트로 짓고 렌더한다. 기준은 [제품 품질 기준](../../docs/desktop/design/quality-bar.md) V1~V10. 결과 그림은 저장소 밖 팩 폴더(`<팩>/scenes/<장소>/`)에 두고, 저장소에는 이 스크립트와 [미리보기](preview.jpg), [자산 출처](LICENSES.md)만 둔다.

![미리보기](preview.jpg)

## 만드는 법

필요한 것: Blender 4.5, Python 3(Pillow). 모델·텍스처는 CC0만 쓴다: 큰 가구는 [Kenney Furniture Kit](https://kenney.nl/assets/furniture-kit)(`<캐시>/kenney-furniture/x/Models/GLTF format/*.glb`, 사이트에서 직접 받아 푼다), 소품과 바닥·벽 질감은 Poly Haven. `SCENE_CACHE` 기본 `D:/workspace/Project/AIChat/scene-cache`.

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
| `scenelib.py` | Kenney 가구 가져오기(`KENNEY`: Poly Haven 모델 이름 → Kenney 모델, 같은 크기로 맞추고 `KCOL` 팔레트로 다시 칠함), Poly Haven 소품의 질감을 평균색으로 눌러 평면색으로(`flatten_materials`), 직접 만든 소품(몬스테라 화분, 그림이 든 액자, 벽시계), 툰 셰이딩(디퓨즈 밝기를 계단으로 끊어 색에 곱함), 외곽선(뒤집은 껍질, 그림자는 만들지 않음), 번지는 빛, 시간대 톤 단계, 깊이층·물건 패스 렌더 |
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
- Poly Haven 소품(주전자, 계산기, 바구니, 조명)은 평균색으로 눌러도 모양이 실사라 가구보다 사실적이다. 필요하면 Kenney 모델이나 직접 모델링으로 바꾼다.

## 피드 사진 경로(준비만, 연결 안 함)

같은 장면에서 카메라만 바꿔 찍으면 서하의 피드 사진도 같은 세계에서 나온다. 아직 렌더하지 않는다. 약속만 적어 둔다.

- 스크립트: `build_*.py`에 `PHOTOS = {이름: (카메라 위치, 바라보는 곳, 렌즈, 필요한 시간대 목록)}`를 둔다. 후보: 가게 `bookshelf_corner`(책장 구석), `counter_coffee`(카운터 위 커피), `window_seat`(창가 자리). 서하네 `desk_close`, `window_sill`.
- 출력: `scenes/<장소>/photos/<이름>-<시간>.webp`(1600×1200, 4:3, 서하 없음) 와 `scene.json`의 `photos: [{id, time, caption_hint}]`.
- 렌더는 `render_all`과 같은 시간대 빛을 쓰고, 깊이층·물건 패스는 건너뛴다(한 장짜리).
